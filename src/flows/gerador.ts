import type { Resposta } from '../ai/answer.js';
import { TIPOS, type Classificacao, type TipoMaterial } from '../ai/classify.js';
import type { Contato, Store } from '../store.js';
import { normalizar } from '../rules/search.js';
import { distanciaM, limparCodigo, maisProximo, type Embalagem, type PontoEntrega } from '../pontos.js';
import { peso, trilha, trilhaEmTexto } from '../rastreio.js';

/**
 * Atendimento do gerador (morador, zelador, comércio) pelo WhatsApp.
 * Não conhece o Baileys: recebe uma mensagem já lida e devolve as respostas em texto.
 * Por isso dá para testar tudo sem celular.
 */

export interface Entrada {
  jid: string;
  texto?: string;
  imagem?: { buffer: Buffer; mime: string };
  /** Localização enviada pelo WhatsApp (clipe → Localização). */
  local?: { lat: number; lng: number };
}

export interface Dependencias {
  store: Store;
  nomeBot: string;
  responder: (pergunta: string) => Promise<Resposta>;
  classificar: (imagem: Buffer, mime: string) => Promise<Classificacao | null>;
  /** Containers com QR. Vazio desliga o descarte em ponto de entrega. */
  pontos?: PontoEntrega[];
  embalagens?: Embalagem[];
}

/** Quanto tempo a localização conferida vale para registrar itens sem mandar de novo. */
const VALIDADE_LOCAL_MS = 15 * 60 * 1000;
const PROTOCOLO = /\b(RT|DC)-\d{5}\b/i;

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
    'Como posso ajudar?\n1. Tirar uma dúvida de separação\n2. Pedir retirada de recicláveis\n3. Falar com uma pessoa\n' +
    '4. Acompanhar meu material\n5. Descartar num ponto de entrega\n\n' +
    'Pode mandar texto, áudio ou foto. Digite *menu* a qualquer momento para voltar aqui.',
  pedirDuvida: 'Pode perguntar. Exemplo: "caixa de pizza vai no reciclável?". Vale texto, áudio ou foto.',
  maisDuvida: 'Mais alguma dúvida? Pode mandar. Para voltar, digite *menu*.',
  paraHumano: (id: string) =>
    'Não achei essa resposta nas regras que eu tenho, e prefiro não chutar. ' +
    `Passei sua pergunta para uma pessoa da cooperativa, que responde por aqui. Protocolo *${id}*.`,
  pedidoHumano: (id: string) => `Certo, chamei uma pessoa da cooperativa. Ela responde por aqui. Protocolo *${id}*.`,
  fotoNaoEntendida: 'Não consegui entender a foto. Pode me dizer em texto o que é?',
  pedirFoto: 'Mande uma foto do material separado. Se preferir, digite *pular* e escolha o tipo numa lista.',
  precisaFoto: 'Preciso de uma foto do material, ou digite *pular* para escolher o tipo.',
  confirmar: (c: Classificacao) => `Pela foto, entendi: *${c.descricao}* (${c.tipo}). Está certo?\n1. Sim\n2. Não, quero escolher o tipo`,
  escolherTipo: `Qual é o material?\n${lista(TIPOS)}`,
  naoReciclavel:
    'Esse material não vai na coleta seletiva, então não dá para pedir retirada dele. Se quiser, tire a dúvida comigo: digite *1* no menu.',
  pedirVolume: `Quanto material, mais ou menos?\n${lista(VOLUMES)}`,
  pedirEndereco: 'Qual o endereço da retirada? (rua ou quadra, número, bloco)',
  pedirJanela: (endereco: string) => `Endereço: ${endereco}\n\nQual o melhor horário?\n${lista(JANELAS)}`,
  opcaoInvalida: (total: number) => `Responda com um número de 1 a ${total}.`,
  confirmado: (p: string, tipo: string, volume: string, janela: string, endereco: string) =>
    `Pedido registrado. Protocolo *${p}*.\n${tipo} · ${volume} · ${janela}\n${endereco}\n\n` +
    'A cooperativa decide quem vai buscar e avisa por aqui. Para acompanhar o material, digite *acompanhar*.',
  semProtocolos: 'Você ainda não tem material registrado. Peça uma retirada (opção 2) ou descarte num ponto de entrega (opção 5).',
  protocoloAlheio: (p: string) => `Não encontrei ${p} entre os seus pedidos. Confira o número que recebeu aqui.`,
  pedirLocal: (nome?: string) =>
    (nome ? `Você está no ponto *${nome}*. ` : '') +
    'Para confirmar que o descarte é aí, mande sua localização: toque no clipe, *Localização* e *Enviar localização atual*.',
  semPontos: 'Ainda não há pontos de entrega cadastrados.',
  foraDaCerca: (nome: string, m: number) =>
    `Sua localização está a ${m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${m} m`} de *${nome}*. ` +
    'Para registrar, mande a localização quando estiver no ponto.',
  pedirCodigo: (nome: string) =>
    `Localização conferida: você está em *${nome}*.\n\nAgora mande os números do código de barras da embalagem ` +
    '(os que ficam embaixo das barras). Se não tiver código, digite *sem código*.',
  resinaErrada: (item: string, resina: string, nome: string, certo?: string) =>
    `${item} é de ${resina}, e o container *${nome}* recebe outro tipo de plástico.` +
    (certo ? ` Use o ponto *${certo}*.` : ' Guarde para outro ponto ou peça uma retirada.'),
  descarteOk: (p: string, desc: string, nome: string) =>
    `Registrado. Protocolo *${p}*.\n${desc} em *${nome}*.\n\n` +
    'Quando a cooperativa recolher o container, você recebe o caminho do material por aqui. ' +
    'Outro item? Mande o próximo código. Para sair, *menu*.',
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
  // O QR do container abre o WhatsApp com "DESCARTE PEV-UNIP-01" já escrito.
  const qr = /^descarte\s+(\S+)/i.exec(texto);
  if (qr && contato.estado !== 'humano') return iniciarDescarte(contato, qr[1]!.toUpperCase(), deps);
  if (['acompanhar', 'rastrear', 'meu material'].includes(comando) && contato.estado !== 'humano') {
    return acompanhar(contato, '', deps);
  }

  switch (contato.estado) {
    case 'humano': {
      // Uma pessoa está cuidando. O bot só registra e fica quieto.
      if (contato.atendimentoAberto) store.registrarNoAtendimento(contato.atendimentoAberto, 'gerador', texto || '[foto]');
      return [];
    }

    case 'menu': {
      if (entrada.imagem) return duvidaPorFoto(contato, entrada, deps);
      if (entrada.local) return descarteComLocal(contato, entrada.local, deps);
      if (PROTOCOLO.test(texto)) return acompanhar(contato, texto, deps);
      const n = escolha(texto, 5);
      if (n === 0) {
        store.atualizarContato(contato.jid, { estado: 'duvida' });
        return [textos.pedirDuvida];
      }
      if (n === 1) {
        store.atualizarContato(contato.jid, { estado: 'retirada_foto', rascunho: {} });
        return [textos.pedirFoto];
      }
      if (n === 2) return chamarHumano(contato, 'pedido_do_gerador', 'Pediu para falar com uma pessoa', deps);
      if (n === 3) return acompanhar(contato, '', deps);
      if (n === 4) return iniciarDescarte(contato, '', deps);
      // Texto livre no menu é tratado como dúvida, sem obrigar a pessoa a digitar "1".
      if (texto) return duvidaPorTexto(contato, texto, deps);
      return [textos.menu];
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
        rascunho: { tipo, descricao: tipo, classificadoPorIA: false },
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
      const retirada = store.criarRetirada({
        jid: contato.jid,
        endereco: contato.endereco!,
        tipo: r.tipo!,
        descricao: r.descricao ?? r.tipo!,
        classificadoPorIA: Boolean(r.classificadoPorIA),
        confirmadoPeloGerador: true,
        volume: r.volume!,
        janela: JANELAS[n],
      });
      store.atualizarContato(contato.jid, { estado: 'menu', rascunho: {} });
      return [textos.confirmado(retirada.protocolo, retirada.tipo, retirada.volume, retirada.janela, retirada.endereco)];
    }

    case 'acompanhar': {
      return acompanhar(contato, texto, deps);
    }

    case 'descarte_local': {
      if (entrada.local) return descarteComLocal(contato, entrada.local, deps);
      const nome = deps.pontos?.find((p) => p.id === contato.rascunho.ponto)?.nome;
      return [textos.pedirLocal(nome)];
    }

    case 'descarte_item': {
      if (entrada.local) return descarteComLocal(contato, entrada.local, deps);
      return registrarItem(contato, texto, deps);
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

// ---------- ACOMPANHAR ----------

/** Mostra a trilha de um protocolo da própria pessoa, ou a lista dos protocolos dela. */
function acompanhar(contato: Contato, texto: string, deps: Dependencias): string[] {
  const { store } = deps;
  const meus = [
    ...store.retiradasDoContato(contato.jid).map((r) => r.protocolo),
    ...store.descartesDoContato(contato.jid).map((d) => d.protocolo),
  ];
  const pedido = PROTOCOLO.exec(texto)?.[0]?.toUpperCase();

  if (pedido) {
    // Só a própria pessoa vê a trilha pelo WhatsApp: o protocolo não é senha.
    if (!meus.includes(pedido)) return [textos.protocoloAlheio(pedido)];
    store.atualizarContato(contato.jid, { estado: 'menu' });
    const t = trilha(store, pedido, deps.pontos);
    return t ? [trilhaEmTexto(t)] : [textos.protocoloAlheio(pedido)];
  }

  if (!meus.length) {
    store.atualizarContato(contato.jid, { estado: 'menu' });
    return [textos.semProtocolos];
  }
  if (meus.length === 1) {
    store.atualizarContato(contato.jid, { estado: 'menu' });
    return [trilhaEmTexto(trilha(store, meus[0]!, deps.pontos)!)];
  }

  const ultimos = meus.slice(-6).reverse();
  const linhas = ultimos.map((p) => {
    const t = trilha(store, p, deps.pontos)!;
    const atual = [...t.etapas].reverse().find((e) => e.feito)!;
    return `*${p}* · ${t.material} · ${atual.titulo}`;
  });
  store.atualizarContato(contato.jid, { estado: 'acompanhar' });
  return [`Seus registros mais recentes:\n${linhas.join('\n')}\n\nMande o protocolo para ver o caminho completo.`];
}

// ---------- DESCARTE EM PONTO DE ENTREGA ----------

function iniciarDescarte(contato: Contato, pontoId: string, deps: Dependencias): string[] {
  const pontos = deps.pontos ?? [];
  if (!pontos.length) return [textos.semPontos];
  const ponto = pontos.find((p) => p.id === pontoId);
  deps.store.atualizarContato(contato.jid, { estado: 'descarte_local', rascunho: { ponto: ponto?.id } });
  return [textos.pedirLocal(ponto?.nome)];
}

/** Confere a cerca. Sem QR, usa o ponto mais perto; com QR, exige estar perto daquele ponto. */
function descarteComLocal(contato: Contato, local: { lat: number; lng: number }, deps: Dependencias): string[] {
  const pontos = deps.pontos ?? [];
  if (!pontos.length) return [textos.semPontos];
  const lido = pontos.find((p) => p.id === contato.rascunho.ponto);
  const alvo = lido
    ? { ponto: lido, distanciaM: distanciaM(local.lat, local.lng, lido.lat, lido.lng) }
    : maisProximo(pontos, local.lat, local.lng)!;

  if (alvo.distanciaM > alvo.ponto.raioM) {
    deps.store.atualizarContato(contato.jid, { estado: 'descarte_local', rascunho: { ponto: lido?.id } });
    return [textos.foraDaCerca(alvo.ponto.nome, alvo.distanciaM)];
  }
  deps.store.atualizarContato(contato.jid, {
    estado: 'descarte_item',
    rascunho: { ponto: alvo.ponto.id, local: { ...local, distanciaM: alvo.distanciaM, em: new Date().toISOString() } },
  });
  return [textos.pedirCodigo(alvo.ponto.nome)];
}

function registrarItem(contato: Contato, texto: string, deps: Dependencias): string[] {
  const { local, ponto: pontoId } = contato.rascunho;
  const ponto = deps.pontos?.find((p) => p.id === pontoId);
  if (!ponto || !local || Date.now() - new Date(local.em).getTime() > VALIDADE_LOCAL_MS) {
    // Localização velha não prova que a pessoa continua no ponto.
    deps.store.atualizarContato(contato.jid, { estado: 'descarte_local', rascunho: { ponto: pontoId } });
    return [textos.pedirLocal(ponto?.nome)];
  }

  const codigo = limparCodigo(texto);
  const semCodigo = ['sem codigo', 'nao tem'].includes(normalizar(texto).trim());
  if (!semCodigo && codigo.length < 8) return [textos.pedirCodigo(ponto.nome)];

  const emb = semCodigo ? undefined : deps.embalagens?.find((e) => e.codigo === codigo);
  if (emb && emb.resina !== ponto.resina) {
    const certo = deps.pontos?.find((p) => p.resina === emb.resina && distanciaM(p.lat, p.lng, ponto.lat, ponto.lng) < 500);
    return [textos.resinaErrada(emb.item, emb.resina, ponto.nome, certo?.nome)];
  }

  const d = deps.store.criarDescarte({
    jid: contato.jid,
    ponto: ponto.id,
    codigoBarras: semCodigo ? undefined : codigo,
    item: emb?.item,
    resina: emb?.resina ?? ponto.resina,
    gramas: emb?.gramas,
    lat: local.lat,
    lng: local.lng,
    distanciaM: local.distanciaM,
  });
  const desc = emb
    ? `${emb.item} · ${peso(emb.gramas / 1000)} de ${emb.resina}`
    : 'Item sem código conhecido: entra no container, mas sem o seu peso no cálculo';
  return [textos.descarteOk(d.protocolo, desc, ponto.nome)];
}
