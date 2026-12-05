import { readFileSync } from 'node:fs';
import type { Resposta } from '../ai/answer.js';
import { TIPOS, type Classificacao, type TipoMaterial } from '../ai/classify.js';
import { extrairLocalizacao } from '../localizacao.js';
import { formatarPesoContribuicao, parteDoGerador } from '../rastreio.js';
import type { Contato, Store } from '../store.js';
import { normalizar } from '../rules/search.js';

export interface CodigoBarrasCatalogo {
  ean: string;
  tipo: TipoMaterial;
  resina: string;
  descricao: string;
}

const catalogoCodigos: readonly CodigoBarrasCatalogo[] = (() => {
  try {
    const arquivo = new URL('../data/codigos.json', import.meta.url);
    return (JSON.parse(readFileSync(arquivo, 'utf8')) as { codigos: CodigoBarrasCatalogo[] }).codigos;
  } catch {
    return [];
  }
})();

/** Extrai código de barras numérico (EAN de 8 a 14 dígitos) de uma mensagem. */
export function extrairEan(texto: string): string | null {
  const limpo = texto.replace(/[\s-]+/g, '').trim();
  return /^\d{8,14}$/.test(limpo) ? limpo : null;
}

/** Busca um código de barras no catálogo local de embalagens. */
export function buscarCodigoBarras(ean: string): CodigoBarrasCatalogo | undefined {
  return catalogoCodigos.find((c) => c.ean === ean);
}

/** Lista o catálogo local de códigos de barras de exemplo. */
export function listarCodigosBarras(): readonly CodigoBarrasCatalogo[] {
  return catalogoCodigos;
}

/**
 * Atendimento do gerador (morador, zelador, comércio) pelo WhatsApp.
 * Não conhece o Baileys: recebe uma mensagem já lida e devolve as respostas em texto.
 * Por isso dá para testar tudo sem celular.
 */

export interface Entrada {
  jid: string;
  texto?: string;
  imagem?: { buffer: Buffer; mime: string };
}

export interface Dependencias {
  store: Store;
  nomeBot: string;
  responder: (pergunta: string) => Promise<Resposta>;
  classificar: (imagem: Buffer, mime: string) => Promise<Classificacao | null>;
}

const VOLUMES = ['Até 2 sacos', '3 a 5 sacos', 'Mais de 5 sacos ou volume grande'];
const JANELAS = ['Manhã (8h às 12h)', 'Tarde (13h às 17h)', 'Qualquer horário'];

const lista = (itens: readonly string[]) => itens.map((t, i) => `${i + 1}. ${t}`).join('\n');

function escolha(texto: string, total: number): number | null {
  const n = Number.parseInt(normalizar(texto).trim(), 10);
  return Number.isInteger(n) && n >= 1 && n <= total ? n - 1 : null;
}

const ehSim = (t: string) => ['sim', 's', '1', 'concordo', 'ok', 'aceito'].includes(normalizar(t).trim());
const ehNao = (t: string) => ['nao', 'n', '2'].includes(normalizar(t).trim());

export const textos = {
  consentimento: (bot: string) =>
    `Olá! Eu sou o ${bot}. Tiro dúvidas sobre separação de recicláveis e peço a retirada para a cooperativa.\n\n` +
    'Para atender, guardo seu número e o que você me enviar, só para este serviço. Você concorda? Responda *SIM* para continuar.',
  semConsentimento:
    'Tudo bem. Sem o seu ok eu não guardo nada do que você mandar. Quando quiser, é só responder *SIM*.',
  menu:
    'Como posso ajudar?\n1. Tirar uma dúvida de separação\n2. Pedir retirada de recicláveis\n3. Falar com uma pessoa\n4. Acompanhar meu descarte\n\n' +
    'Pode mandar texto, áudio ou foto. Digite *menu* a qualquer momento para voltar aqui.',
  pedirDuvida: 'Pode perguntar. Exemplo: "caixa de pizza vai no reciclável?". Vale texto, áudio ou foto.',
  maisDuvida: 'Mais alguma dúvida? Pode mandar. Para voltar, digite *menu*.',
  paraHumano: (id: string) =>
    'Não achei essa resposta nas regras que eu tenho, e prefiro não chutar. ' +
    `Passei sua pergunta para uma pessoa da cooperativa, que responde por aqui. Protocolo *${id}*.`,
  pedidoHumano: (id: string) => `Certo, chamei uma pessoa da cooperativa. Ela responde por aqui. Protocolo *${id}*.`,
  fotoNaoEntendida: 'Não consegui entender a foto. Pode me dizer em texto o que é?',
  pedirFoto:
    'Mande uma foto do material separado ou o código de barras (EAN) da embalagem. Se preferir, digite *pular* e escolha o tipo numa lista.',
  precisaFoto:
    'Preciso de uma foto do material, do código de barras (8 a 14 dígitos) ou digite *pular* para escolher o tipo.',
  confirmar: (c: Classificacao) => `Pela foto, entendi: *${c.descricao}* (${c.tipo}). Está certo?\n1. Sim\n2. Não, quero escolher o tipo`,
  confirmarCodigoBarras: (ean: string, descricao: string, resina: string, tipo: TipoMaterial) =>
    `Pelo código de barras *${ean}*, encontrei: *${descricao}* — ${resina} (${tipo}). Está certo?\n1. Sim\n2. Não, quero escolher o tipo`,
  codigoBarrasDesconhecido: (ean: string) =>
    `Não encontrei o código de barras *${ean}* no catálogo local, mas guardei o código no seu pedido.`,
  escolherTipo: `Qual é o material?\n${lista(TIPOS)}`,
  naoReciclavel:
    'Esse material não vai na coleta seletiva, então não dá para pedir retirada dele. Se quiser, tire a dúvida comigo: digite *1* no menu.',
  pedirVolume: `Quanto material, mais ou menos?\n${lista(VOLUMES)}`,
  pedirEndereco: 'Qual o endereço da retirada? (rua ou quadra, número, bloco e, se puder, RA ou CEP)',
  pedirJanela: (endereco: string) => `Endereço: ${endereco}\n\nQual o melhor horário?\n${lista(JANELAS)}`,
  pedirProtocolo: 'Qual é o protocolo da sua retirada? Exemplo: *RT-00001*. Digite *menu* para voltar.',
  protocoloNaoEncontrado: (protocolo: string) =>
    `Não encontrei o protocolo *${protocolo}*. Confira o código e envie outro, ou digite *menu* para voltar.`,
  opcaoInvalida: (total: number) => `Responda com um número de 1 a ${total}.`,
  confirmado: (p: string, tipo: string, volume: string, janela: string, endereco: string) =>
    `Pedido registrado. Protocolo *${p}*.\n${tipo} · ${volume} · ${janela}\n${endereco}\n\n` +
    'A cooperativa decide quem vai buscar e avisa por aqui.',
};

export async function atender(entrada: Entrada, deps: Dependencias): Promise<string[]> {
  const { store } = deps;
  const contato = store.contato(entrada.jid);
  const texto = (entrada.texto ?? '').trim();
  const comando = normalizar(texto).trim();

  // 1. Consentimento antes de qualquer coisa (LGPD: mínimo necessário).
  if (!contato.consentiu) {
    if (!contato.pediuConsentimento) {
      store.atualizarContato(contato.jid, { estado: 'consentimento', pediuConsentimento: true });
      return [textos.consentimento(deps.nomeBot)];
    }
    if (ehSim(texto)) {
      store.atualizarContato(contato.jid, { consentiu: true, estado: 'menu' });
      return ['Obrigado!', textos.menu];
    }
    return [textos.semConsentimento];
  }

  // 2. Comandos que valem em qualquer etapa.
  if (['menu', 'voltar', 'inicio', 'oi', 'ola'].includes(comando)) {
    store.atualizarContato(contato.jid, { estado: 'menu', rascunho: {} });
    return [textos.menu];
  }
  if (['atendente', 'pessoa', 'humano'].includes(comando)) {
    return chamarHumano(contato, 'pedido_do_gerador', texto, deps);
  }
  const matchRastrear =
    contato.estado !== 'humano' ? /^rastrear(?:[\s:\-]+([a-z]{2}-?\d+))?$/i.exec(texto) : null;
  if (matchRastrear) {
    const protocolo = matchRastrear[1]?.trim();
    store.atualizarContato(contato.jid, { estado: 'rastrear', rascunho: {} });
    if (protocolo) return [formatarRastreioBot(protocolo, store)];
    return [textos.pedirProtocolo];
  }

  switch (contato.estado) {
    case 'humano': {
      // Uma pessoa está cuidando. O bot só registra e fica quieto.
      if (contato.atendimentoAberto) store.registrarNoAtendimento(contato.atendimentoAberto, 'gerador', texto || '[foto]');
      return [];
    }

    case 'menu': {
      if (entrada.imagem) return duvidaPorFoto(contato, entrada, deps);
      const n = escolha(texto, 4);
      if (n === 0) {
        store.atualizarContato(contato.jid, { estado: 'duvida' });
        return [textos.pedirDuvida];
      }
      if (n === 1) {
        store.atualizarContato(contato.jid, { estado: 'retirada_foto', rascunho: {} });
        return [textos.pedirFoto];
      }
      if (n === 2) return chamarHumano(contato, 'pedido_do_gerador', 'Pediu para falar com uma pessoa', deps);
      if (n === 3) {
        store.atualizarContato(contato.jid, { estado: 'rastrear', rascunho: {} });
        return [textos.pedirProtocolo];
      }
      // Texto livre no menu é tratado como dúvida, sem obrigar a pessoa a digitar "1".
      if (texto) return duvidaPorTexto(contato, texto, deps);
      return [textos.menu];
    }

    case 'rastrear': {
      if (!texto) return [textos.pedirProtocolo];
      const protocolo = texto.replace(/^rastrear[\s:\-]+/i, '').trim();
      return [formatarRastreioBot(protocolo, store)];
    }

    case 'duvida': {
      if (entrada.imagem) return duvidaPorFoto(contato, entrada, deps);
      if (!texto) return [textos.pedirDuvida];
      return duvidaPorTexto(contato, texto, deps);
    }

    case 'retirada_foto': {
      if (entrada.imagem) {
        const c = await deps.classificar(entrada.imagem.buffer, entrada.imagem.mime);
        if (!c) {
          store.atualizarContato(contato.jid, { estado: 'retirada_tipo' });
          return ['Não consegui identificar o material pela foto.', textos.escolherTipo];
        }
        store.atualizarContato(contato.jid, {
          estado: 'retirada_confirma',
          rascunho: { tipo: c.tipo, descricao: c.descricao, classificadoPorIA: true },
        });
        return [textos.confirmar(c)];
      }
      const ean = extrairEan(texto);
      if (ean) {
        const item = buscarCodigoBarras(ean);
        if (item) {
          const descricao = `${item.descricao} (${item.resina})`;
          store.atualizarContato(contato.jid, {
            estado: 'retirada_confirma',
            rascunho: { tipo: item.tipo, descricao, classificadoPorIA: false, codigoBarras: ean },
          });
          return [textos.confirmarCodigoBarras(ean, item.descricao, item.resina, item.tipo)];
        }
        store.atualizarContato(contato.jid, {
          estado: 'retirada_tipo',
          rascunho: { codigoBarras: ean },
        });
        return [textos.codigoBarrasDesconhecido(ean), textos.escolherTipo];
      }
      if (comando === 'pular') {
        store.atualizarContato(contato.jid, { estado: 'retirada_tipo' });
        return [textos.escolherTipo];
      }
      return [textos.precisaFoto];
    }

    case 'retirada_confirma': {
      if (ehSim(texto)) return depoisDoTipo(contato, contato.rascunho.tipo!, deps);
      if (ehNao(texto)) {
        store.atualizarContato(contato.jid, { estado: 'retirada_tipo' });
        return [textos.escolherTipo];
      }
      return [textos.opcaoInvalida(2)];
    }

    case 'retirada_tipo': {
      const n = escolha(texto, TIPOS.length);
      if (n === null) return [textos.opcaoInvalida(TIPOS.length)];
      const tipo = TIPOS[n];
      store.atualizarContato(contato.jid, {
        rascunho: { ...contato.rascunho, tipo, descricao: tipo, classificadoPorIA: false },
      });
      return depoisDoTipo(contato, tipo, deps);
    }

    case 'retirada_volume': {
      const n = escolha(texto, VOLUMES.length);
      if (n === null) return [textos.opcaoInvalida(VOLUMES.length)];
      const rascunho = { ...contato.rascunho, volume: VOLUMES[n] };
      if (!contato.endereco) {
        store.atualizarContato(contato.jid, { estado: 'retirada_endereco', rascunho });
        return [textos.pedirEndereco];
      }
      store.atualizarContato(contato.jid, { estado: 'retirada_janela', rascunho });
      return [textos.pedirJanela(contato.endereco)];
    }

    case 'retirada_endereco': {
      if (texto.length < 5) return [textos.pedirEndereco];
      store.atualizarContato(contato.jid, { estado: 'retirada_janela', endereco: texto });
      return [textos.pedirJanela(texto)];
    }

    case 'retirada_janela': {
      const n = escolha(texto, JANELAS.length);
      if (n === null) return [textos.opcaoInvalida(JANELAS.length)];
      const r = contato.rascunho;
      const loc = extrairLocalizacao(contato.endereco!);
      const retirada = store.criarRetirada({
        jid: contato.jid,
        endereco: contato.endereco!,
        tipo: r.tipo!,
        descricao: r.descricao ?? r.tipo!,
        classificadoPorIA: Boolean(r.classificadoPorIA),
        confirmadoPeloGerador: true,
        volume: r.volume!,
        janela: JANELAS[n],
        ...(r.codigoBarras ? { codigoBarras: r.codigoBarras } : {}),
        ...(loc.cep ? { cep: loc.cep } : {}),
        ...(loc.regiao ? { regiao: loc.regiao } : {}),
      });
      store.atualizarContato(contato.jid, { estado: 'menu', rascunho: {} });
      return [textos.confirmado(retirada.protocolo, retirada.tipo, retirada.volume, retirada.janela, retirada.endereco)];
    }

    default: {
      store.atualizarContato(contato.jid, { estado: 'menu' });
      return [textos.menu];
    }
  }
}

function depoisDoTipo(contato: Contato, tipo: TipoMaterial, deps: Dependencias): string[] {
  if (tipo === 'Não reciclável') {
    deps.store.atualizarContato(contato.jid, { estado: 'menu', rascunho: {} });
    return [textos.naoReciclavel];
  }
  deps.store.atualizarContato(contato.jid, { estado: 'retirada_volume' });
  return [textos.pedirVolume];
}

async function duvidaPorTexto(contato: Contato, pergunta: string, deps: Dependencias): Promise<string[]> {
  const resposta = await deps.responder(pergunta);
  if (resposta.tipo === 'humano') return chamarHumano(contato, resposta.motivo, pergunta, deps);
  deps.store.atualizarContato(contato.jid, { estado: 'duvida' });
  return [resposta.texto, textos.maisDuvida];
}

async function duvidaPorFoto(contato: Contato, entrada: Entrada, deps: Dependencias): Promise<string[]> {
  const c = await deps.classificar(entrada.imagem!.buffer, entrada.imagem!.mime);
  if (!c) {
    deps.store.atualizarContato(contato.jid, { estado: 'duvida' });
    return [textos.fotoNaoEntendida];
  }
  const legenda = (entrada.texto ?? '').trim();
  const pergunta = `${legenda} Como descartar ${c.descricao} (${c.tipo})?`.trim();
  const respostas = await duvidaPorTexto(contato, pergunta, deps);
  return [`Pela foto, parece: ${c.descricao}.`, ...respostas];
}

function chamarHumano(contato: Contato, motivo: string, pergunta: string, deps: Dependencias): string[] {
  const at = deps.store.abrirAtendimento(contato.jid, motivo, pergunta);
  deps.store.atualizarContato(contato.jid, { estado: 'humano', atendimentoAberto: at.id });
  const msg = motivo === 'pedido_do_gerador' ? textos.pedidoHumano(at.id) : textos.paraHumano(at.id);
  deps.store.registrarNoAtendimento(at.id, 'bot', msg);
  return [msg];
}

function formatarRastreioBot(protocoloRaw: string, store: Store): string {
  const chave = protocoloRaw.trim().toUpperCase();
  const retirada = store.retirada(chave);
  if (!retirada) return textos.protocoloNaoEncontrado(chave);

  const lote = retirada.lote ? store.lote(retirada.lote) : undefined;
  const produtos = lote ? store.produtosDoLote(lote.id) : [];
  const meuPeso = retirada.pesoKg ?? 0;

  const cabecalho = [
    `Rastreio do protocolo *${retirada.protocolo}*`,
    `${retirada.tipo} · ${retirada.volume}${retirada.regiao ? ` · ${retirada.regiao}` : ''}`,
    '',
    `✓ Pedido registrado`,
    `${retirada.status === 'concluida' ? '✓' : '○'} Coleta e pesagem: ${retirada.pesoKg ? `${retirada.pesoKg} kg na balança` : 'aguardando coordenador / pesagem'}`,
    `${lote ? '✓' : '○'} Fardo/Lote: ${lote ? `${lote.id} (${lote.pesoKg} kg)${lote.certificacao ? ` · Selo ${lote.certificacao.certificadora}` : ''}` : 'ainda não enfardado'}`,
    `${lote?.status === 'industrializado' ? '✓' : '○'} Industrialização: ${lote?.status === 'industrializado' ? 'lote industrializado' : 'aguardando a indústria'}`,
  ];

  if (produtos.length === 0) {
    cabecalho.push('○ Produto novo: ainda não virou produto');
  } else {
    cabecalho.push('✓ Produto novo:');
    for (const p of produtos) {
      const parte = meuPeso > 0 ? parteDoGerador(meuPeso, p, (id) => store.lote(id)?.pesoKg) : null;
      if (parte && parte.suaParteKg > 0) {
        const pesoFmt = formatarPesoContribuicao(parte.suaParteKg);
        const pct = Math.round(parte.fracao * 1000) / 10;
        cabecalho.push(`  • *${p.nome}* (${p.fabricante}) — sua contribuição: *${pesoFmt}* (${pct}%)`);
      } else {
        cabecalho.push(`  • *${p.nome}* (${p.fabricante})`);
      }
    }
  }

  cabecalho.push('', 'Envie outro protocolo para consultar ou digite *menu* para voltar.');
  return cabecalho.join('\n');
}
