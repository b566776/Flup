import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express, { type Express, type Request, type Response } from 'express';
import { config } from '../config.js';
import type { Nucleo } from '../core.js';
import { atender } from '../flows/gerador.js';
import type { Envio } from '../mcp/server.js';
import { carregarEmbalagens, carregarPontos } from '../pontos.js';
import { avisoDoLote, geradoresDoLote, peso, trilha } from '../rastreio.js';
import { ErroDeRegra, etapasDoMaterial, RESINAS, type Lote, type Resina } from '../store.js';

const require = createRequire(import.meta.url);
const QRCode = require('qrcode-terminal/vendor/QRCode') as new (
  typeNumber: number,
  errorCorrectLevel: number,
) => {
  addData(data: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
};
const QRErrorCorrectLevel = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel') as {
  L: number;
};

interface MensagemSimulada {
  de: 'gerador' | 'bot' | 'atendente';
  texto: string;
  imagem?: string;
  em: string;
}

const historicoSimulador = new Map<string, MensagemSimulada[]>();

export interface Empresa {
  id: string;
  nome: string;
  segmento: string;
  cidade: string;
  desde: string;
  icone: string;
}

/** Empresas parceiras da cooperativa. Base de exemplo até a cooperativa trazer as reais. */
const empresas: Empresa[] = (() => {
  try {
    const arquivo = new URL('../data/empresas.json', import.meta.url);
    return (JSON.parse(readFileSync(arquivo, 'utf8')) as { empresas: Empresa[] }).empresas;
  } catch {
    return [];
  }
})();

export interface Pessoa {
  id: string;
  nome: string;
  papel: string;
  bairro: string;
  desde: string;
  frase: string;
  foto: string;
  fotoFonte: string;
}

/** Histórias de catadores e de quem atende no WhatsApp. Fotos de banco de imagens: ver o aviso no JSON. */
const pessoas: Pessoa[] = (() => {
  try {
    const arquivo = new URL('../data/pessoas.json', import.meta.url);
    return (JSON.parse(readFileSync(arquivo, 'utf8')) as { pessoas: Pessoa[] }).pessoas;
  } catch {
    return [];
  }
})();

interface ItemCatalogo {
  id: string;
  nome: string;
  fabricante: string;
  categoria: string;
  material: string;
  descricao: string;
  pesoKgPorUnidade: number;
  foto: string;
  fotoFonte: string;
  fotoAutor: string;
  fotoLicenca: string;
}

/** Catálogo de onde sai o produto quando um bag vira item do marketplace. */
const catalogo: ItemCatalogo[] = (() => {
  try {
    return (JSON.parse(readFileSync(new URL('../data/produtos.json', import.meta.url), 'utf8')) as { produtos: ItemCatalogo[] }).produtos;
  } catch {
    return [];
  }
})();

const pontos = carregarPontos();
const embalagens = carregarEmbalagens();
const COOPERATIVA = 'Cooperativa Giro · Ceilândia';

/** Tag RFID nova para um bag. No piloto vem do leitor; aqui é gerada para a demonstração. */
const novaTag = () => `E280-1160-${randomBytes(2).toString('hex').toUpperCase()}-${randomBytes(2).toString('hex').toUpperCase()}`;

const MESES_CURTOS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

/** Chave AAAA-MM de uma data ISO, sem depender de fuso. */
function chaveMes(iso: string): string {
  return String(iso).slice(0, 7);
}

function ehSimulado(jid: string): boolean {
  return jid.endsWith('@web.local');
}

function obterHistorico(jid: string): MensagemSimulada[] {
  let lista = historicoSimulador.get(jid);
  if (!lista) {
    lista = [];
    historicoSimulador.set(jid, lista);
  }
  return lista;
}

function qrParaSvg(texto: string): string {
  const qr = new QRCode(-1, QRErrorCorrectLevel.L);
  qr.addData(texto);
  qr.make();
  const n = qr.getModuleCount();
  const margem = 3;
  const tamanho = n + margem * 2;
  const retangulos: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) {
        retangulos.push(`<rect x="${c + margem}" y="${r + margem}" width="1" height="1"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${tamanho} ${tamanho}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><g fill="#0f172a">${retangulos.join('')}</g></svg>`;
}

export function registrarPainelWeb(app: Express, nucleo: Nucleo, whatsapp: Envio): void {
  const htmlPath = new URL('./index.html', import.meta.url);
  const { store } = nucleo;

  /**
   * Manda um aviso ao gerador pelo canal certo. Simulador: aparece no chat do navegador.
   * Contato de exemplo (@exemplo.local): não é ninguém, não manda nada.
   */
  async function notificar(jid: string, texto: string): Promise<'enviado' | 'simulado' | 'exemplo' | 'falha'> {
    if (ehSimulado(jid)) {
      obterHistorico(jid).push({ de: 'bot', texto, em: new Date().toISOString() });
      return 'simulado';
    }
    if (jid.endsWith('@exemplo.local')) return 'exemplo';
    try {
      await whatsapp.enviar(jid, texto);
      return 'enviado';
    } catch {
      return 'falha';
    }
  }

  /** Avisa todo mundo que tem material no bag, cada um com os próprios protocolos. */
  async function avisarLote(lote: Lote, marco: 'triagem' | 'pellet' | 'destino') {
    const conta = { enviado: 0, simulado: 0, exemplo: 0, falha: 0 };
    const produtos = store.produtosDoLote(lote.id);
    for (const [jid, seus] of geradoresDoLote(store, lote)) {
      const texto = avisoDoLote(lote, marco, seus, produtos);
      if (texto) conta[await notificar(jid, texto)]++;
    }
    return conta;
  }

  /** Erro de regra vira 409 com a mensagem; o resto é erro de verdade. */
  const tratar =
    (fn: (req: Request, res: Response) => Promise<void> | void) =>
    async (req: Request, res: Response) => {
      try {
        await fn(req, res);
      } catch (e) {
        if (e instanceof ErroDeRegra) res.status(409).json({ erro: e.message });
        else res.status(500).json({ erro: (e as Error).message });
      }
    };

  const resumoLote = (l: Lote) => {
    const feitas = (l.eventos ?? []).length;
    return {
      ...l,
      geradores: geradoresDoLote(store, l).size,
      proximaEtapa:
        l.destino || l.status === 'em_triagem' || l.processo === 'entrada_saida' ? null : (etapasDoMaterial(l.material)[feitas] ?? null),
    };
  };

  app.get('/', (_req: Request, res: Response) => {
    const html = readFileSync(htmlPath, 'utf8');
    res.set('Cache-Control', 'no-store').type('html').send(html);
  });

  app.get('/api/estado', (_req: Request, res: Response) => {
    const filaAberta = nucleo.store.listarAtendimentos('aberto').length;
    const filaTotal = nucleo.store.listarAtendimentos().length;
    const retiradasAguardando = nucleo.store.listarRetiradas('aguardando_coordenador').length;
    const retiradasTotal = nucleo.store.listarRetiradas().length;

    let qrSvg: string | null = null;
    if (!whatsapp.conectado && whatsapp.ultimoQr) {
      try {
        qrSvg = qrParaSvg(whatsapp.ultimoQr);
      } catch {
        qrSvg = null;
      }
    }

    res.json({
      botName: config.botName,
      llmConfigured: Boolean(config.llm.apiKey),
      llmModel: config.llm.model,
      minRuleScore: config.minRuleScore,
      mcpPort: config.mcp.port,
      whatsapp: {
        conectado: whatsapp.conectado,
        numero: whatsapp.numero,
        temQr: Boolean(qrSvg),
        qrSvg,
      },
      resumo: {
        filaAberta,
        filaTotal,
        retiradasAguardando,
        retiradasTotal,
        regrasTotal: nucleo.base.regras.length,
      },
    });
  });

  app.get('/api/fila', (req: Request, res: Response) => {
    const status = req.query.status === 'aberto' || req.query.status === 'encerrado' ? req.query.status : undefined;
    const lista = [...nucleo.store.listarAtendimentos(status)].reverse();
    res.json(lista);
  });

  app.post('/api/fila/:id/responder', async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const mensagem = typeof req.body?.mensagem === 'string' ? req.body.mensagem.trim() : '';
    const encerrar = Boolean(req.body?.encerrar);

    if (!mensagem) {
      res.status(400).json({ erro: 'Escreva uma mensagem antes de enviar.' });
      return;
    }

    const at = nucleo.store.atendimento(id);
    if (!at) {
      res.status(404).json({ erro: `Atendimento ${id} não encontrado.` });
      return;
    }
    if (at.status === 'encerrado') {
      res.status(409).json({ erro: `Atendimento ${id} já foi encerrado.` });
      return;
    }

    if (ehSimulado(at.jid)) {
      obterHistorico(at.jid).push({ de: 'atendente', texto: mensagem, em: new Date().toISOString() });
    } else {
      try {
        await whatsapp.enviar(at.jid, mensagem);
      } catch (e) {
        res.status(503).json({ erro: `Não foi possível enviar pelo WhatsApp: ${(e as Error).message}` });
        return;
      }
    }

    nucleo.store.registrarNoAtendimento(id, 'atendente', mensagem);
    if (encerrar) {
      nucleo.store.encerrarAtendimento(id);
      nucleo.store.atualizarContato(at.jid, { estado: 'menu', atendimentoAberto: undefined });
      const avisoFim = 'Se precisar de mais alguma coisa, digite *menu*.';
      if (ehSimulado(at.jid)) {
        obterHistorico(at.jid).push({ de: 'bot', texto: avisoFim, em: new Date().toISOString() });
      } else {
        await whatsapp.enviar(at.jid, avisoFim).catch(() => undefined);
      }
    }

    res.json({ ok: true, atendimento: nucleo.store.atendimento(id) });
  });

  app.get('/api/retiradas', (req: Request, res: Response) => {
    const status =
      req.query.status === 'aguardando_coordenador' ||
      req.query.status === 'atribuida' ||
      req.query.status === 'concluida' ||
      req.query.status === 'cancelada'
        ? req.query.status
        : undefined;
    const lista = [...nucleo.store.listarRetiradas(status)].reverse();
    res.json(lista);
  });

  app.get('/api/regras', (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length >= 2) {
      const encontradas = nucleo.base.buscar(q, 20).map(({ regra, pontos }) => ({ ...regra, pontos }));
      res.json({ busca: q, total: encontradas.length, regras: encontradas });
      return;
    }
    res.json({
      busca: '',
      total: nucleo.base.regras.length,
      regras: nucleo.base.regras.map((r) => ({ ...r, pontos: null })),
    });
  });

  // As fotos das histórias moram ao lado do index.html.
  app.use('/img', express.static(fileURLToPath(new URL('./img', import.meta.url)), { maxAge: '1h' }));

  app.get('/api/pessoas', (_req: Request, res: Response) => {
    res.json({ total: pessoas.length, pessoas });
  });

  app.get('/api/empresas', (_req: Request, res: Response) => {
    res.json({ total: empresas.length, empresas });
  });

  app.get('/api/produtos', (_req: Request, res: Response) => {
    const produtos = nucleo.store.listarProdutos().map((p) => {
      const lotes = p.lotes.map((id) => nucleo.store.lote(id)).filter((l) => l !== undefined);
      const protocolos = lotes.flatMap((l) => l.protocolos);
      return {
        ...p,
        totalPedidos: protocolos.length,
        totalGeradores: new Set(
          protocolos.map((pr) => nucleo.store.retirada(pr)?.jid).filter((j) => j !== undefined),
        ).size,
      };
    });
    res.json({ total: produtos.length, produtos });
  });

  app.get('/api/lotes', (_req: Request, res: Response) => {
    const lotes = [...store.listarLotes()].reverse().map(resumoLote);
    res.json({ total: lotes.length, lotes });
  });

  /** A cadeia inteira de um protocolo (RT- ou DC-): o que entrou e no que virou. */
  app.get('/api/rastrear', (req: Request, res: Response) => {
    const protocolo = String(req.query.protocolo ?? '').trim().toUpperCase();
    if (!protocolo) {
      res.status(400).json({ erro: 'Informe o protocolo, ex.: RT-00001 ou DC-00001.' });
      return;
    }
    const t = trilha(store, protocolo, pontos);
    if (!t) {
      res.status(404).json({ erro: `Protocolo ${protocolo} não encontrado.` });
      return;
    }
    res.json(t);
  });

  // ---------- COOPERATIVA: COLETA, BAG, ETAPAS, DESTINO ----------

  /** O coordenador registra a coleta com o peso da balança. O gerador é avisado. */
  app.post(
    '/api/retiradas/:protocolo/coleta',
    tratar(async (req, res) => {
      const r = store.registrarColeta(String(req.params.protocolo).toUpperCase(), Number(req.body?.pesoKg));
      const aviso = await notificar(
        r.jid,
        `Recolhemos seu material (*${r.protocolo}*): ${peso(r.pesoKg!)} na balança do galpão. Para acompanhar o caminho dele, digite *acompanhar*.`,
      );
      res.json({ retirada: r, aviso });
    }),
  );

  /** Na esteira: a retirada entra no bag aberto do material (e da resina, se for plástico). */
  app.post(
    '/api/retiradas/:protocolo/triagem',
    tratar(async (req, res) => {
      const r = store.retirada(String(req.params.protocolo).toUpperCase());
      if (!r) throw new ErroDeRegra('Protocolo não encontrado.');
      const resina = r.tipo === 'Plástico' ? (String(req.body?.resina ?? 'PET').toUpperCase() as Resina) : undefined;
      if (resina && !RESINAS.includes(resina)) throw new ErroDeRegra(`Resina inválida. Use: ${RESINAS.join(', ')}.`);
      const lote =
        store.loteAberto(r.tipo, resina) ??
        store.abrirLote({ material: r.tipo, resina, cooperativa: COOPERATIVA, processo: 'completo', tag: novaTag() });
      res.json({ lote: resumoLote(store.colocarRetiradaNoLote(r.protocolo, lote.id)) });
    }),
  );

  /** Próxima etapa do bag (lê a tag e avança). Avisa no fechamento e no pellet. */
  app.post(
    '/api/lotes/:id/eventos',
    tratar(async (req, res) => {
      const id = String(req.params.id).toUpperCase();
      const atual = store.lote(id);
      if (!atual) throw new ErroDeRegra(`Bag ${id} não encontrado.`);
      if (atual.processo === 'entrada_saida') {
        const lote = store.fecharLote(id);
        res.json({ lote: resumoLote(lote), avisos: await avisarLote(lote, 'triagem') });
        return;
      }
      const etapa = req.body?.etapa ?? etapasDoMaterial(atual.material)[(atual.eventos ?? []).length];
      const detalhe = typeof req.body?.detalhe === 'string' ? req.body.detalhe.slice(0, 200) : undefined;
      // O pellet vai para um bag novo, com outra tag.
      const tag = etapa === 'pellet' ? novaTag() : undefined;
      const lote = store.registrarEvento(id, etapa, { detalhe, tag });
      const avisos = etapa === 'triagem' || etapa === 'pellet' ? await avisarLote(lote, etapa) : null;
      res.json({ lote: resumoLote(lote), avisos });
    }),
  );

  /** Destino final: produto local, venda para indústria (com UF) ou aterro. Todos são avisados. */
  app.post(
    '/api/lotes/:id/destino',
    tratar(async (req, res) => {
      const id = String(req.params.id).toUpperCase();
      const tipo = req.body?.tipo;
      if (!['marketplace', 'industria', 'aterro'].includes(tipo)) throw new ErroDeRegra('Destino deve ser marketplace, industria ou aterro.');

      if (tipo === 'marketplace') {
        const item = catalogo.find((c) => c.id === req.body?.catalogo);
        const lote = store.lote(id);
        if (!item) throw new ErroDeRegra('Escolha um produto do catálogo.');
        if (!lote) throw new ErroDeRegra(`Bag ${id} não encontrado.`);
        const unidades = Math.floor(lote.pesoKg / item.pesoKgPorUnidade);
        if (unidades < 1) {
          throw new ErroDeRegra(`O bag tem ${peso(lote.pesoKg)} e cada ${item.nome} usa ${peso(item.pesoKgPorUnidade)}.`);
        }
        store.definirDestino(id, { tipo: 'marketplace', empresa: item.fabricante, uf: 'DF' });
        store.criarProduto({
          nome: item.nome,
          fabricante: item.fabricante,
          categoria: item.categoria,
          material: lote.material,
          descricao: item.descricao,
          foto: item.foto,
          fotoFonte: item.fotoFonte,
          fotoAutor: item.fotoAutor,
          fotoLicenca: item.fotoLicenca,
          lotes: [id],
          pesoKgUsado: Math.round(unidades * item.pesoKgPorUnidade * 100) / 100,
          unidades,
        });
      } else {
        store.definirDestino(id, {
          tipo,
          empresa: typeof req.body?.empresa === 'string' ? req.body.empresa.slice(0, 80) : undefined,
          uf: typeof req.body?.uf === 'string' ? req.body.uf.slice(0, 2) : undefined,
          motivo: typeof req.body?.motivo === 'string' ? req.body.motivo.slice(0, 200) : undefined,
        });
      }
      const lote = store.lote(id)!;
      res.json({ lote: resumoLote(lote), produtos: store.produtosDoLote(id), avisos: await avisarLote(lote, 'destino') });
    }),
  );

  /** Reenvia o aviso de produto. Útil quando o WhatsApp estava desconectado na hora. */
  app.post(
    '/api/produtos/:id/avisar',
    tratar(async (req, res) => {
      const produto = store.produto(String(req.params.id ?? ''));
      if (!produto) {
        res.status(404).json({ erro: 'Produto não encontrado.' });
        return;
      }
      const conta = { enviado: 0, simulado: 0, exemplo: 0, falha: 0 };
      let geradores = 0;
      for (const loteId of produto.lotes) {
        const lote = store.lote(loteId);
        if (!lote) continue;
        for (const [jid, seus] of geradoresDoLote(store, lote)) {
          geradores++;
          const texto = `Boa notícia! O material que você separou (${seus.join(', ')}) virou *${produto.nome}*, de ${produto.fabricante}. Veja no marketplace da cooperativa.`;
          conta[await notificar(jid, texto)]++;
        }
      }
      res.json({ produto: produto.id, geradores, ...conta, enviados: conta.enviado + conta.simulado, falhas: conta.falha });
    }),
  );

  /** Catálogo disponível para virar produto, com o peso de cada unidade. */
  app.get('/api/catalogo', (_req: Request, res: Response) => {
    res.json({ itens: catalogo.map(({ id, nome, fabricante, material, pesoKgPorUnidade, foto }) => ({ id, nome, fabricante, material, pesoKgPorUnidade, foto })) });
  });

  // ---------- PONTOS DE ENTREGA ----------

  app.get('/api/pontos', (_req: Request, res: Response) => {
    const numero = whatsapp.numero?.replace(/\D/g, '');
    res.json({
      pontos: pontos.map((p) => {
        // O QR abre o WhatsApp da cooperativa com a mensagem pronta. Sem número pareado, só o texto.
        const texto = `DESCARTE ${p.id}`;
        const conteudo = numero ? `https://wa.me/${numero}?text=${encodeURIComponent(texto)}` : texto;
        const descartes = store.listarDescartes(p.id);
        return {
          ...p,
          qrConteudo: conteudo,
          qrSvg: qrParaSvg(conteudo),
          qrComNumero: Boolean(numero),
          pendentes: descartes.filter((d) => !d.lote).length,
          gramasPendentes: descartes.filter((d) => !d.lote).reduce((t, d) => t + (d.gramas ?? 0), 0),
          total: descartes.length,
        };
      }),
      embalagens,
    });
  });

  /** A cooperativa lê a tag do container e recolhe: o conteúdo entra no bag aberto da resina. */
  app.post(
    '/api/pontos/:id/coleta',
    tratar(async (req, res) => {
      const ponto = pontos.find((p) => p.id === String(req.params.id).toUpperCase());
      if (!ponto) throw new ErroDeRegra('Ponto de entrega não encontrado.');
      const lote =
        store.loteAberto(ponto.material, ponto.resina) ??
        store.abrirLote({ material: ponto.material, resina: ponto.resina, cooperativa: ponto.cooperativa, processo: 'completo', tag: novaTag() });
      const recolhidos = store.coletarPonto(ponto.id, Number(req.body?.pesoKg), lote.id);
      const atualizado = store.lote(lote.id)!;
      const conta = { enviado: 0, simulado: 0, exemplo: 0, falha: 0 };
      const porJid = new Map<string, string[]>();
      for (const d of recolhidos) porJid.set(d.jid, [...(porJid.get(d.jid) ?? []), d.protocolo]);
      for (const [jid, seus] of porJid) {
        const texto =
          `A cooperativa recolheu o container *${ponto.nome}* (tag ${ponto.tag}). ` +
          `Seu descarte (${seus.join(', ')}) está no bag *${atualizado.id}* de ${atualizado.resina}, que já tem ${peso(atualizado.pesoKg)}. Digite *acompanhar* para ver o caminho.`;
        conta[await notificar(jid, texto)]++;
      }
      res.json({ lote: resumoLote(atualizado), recolhidos: recolhidos.length, avisos: conta });
    }),
  );

  /**
   * Para onde foi o material, em kg. É o número que sustenta a conversa de política pública:
   * quanto virou produto no DF, quanto saiu do DF, quanto foi para o aterro.
   */
  app.get('/api/destinos', (_req: Request, res: Response) => {
    const kg = { produtoDf: 0, industriaDf: 0, foraDf: 0, aterro: 0, emProcessamento: 0 };
    const porUf = new Map<string, number>();
    for (const l of store.listarLotes()) {
      const d = l.destino;
      if (!d) kg.emProcessamento += l.pesoKg;
      else if (d.tipo === 'aterro') kg.aterro += l.pesoKg;
      else if (d.tipo === 'marketplace') kg.produtoDf += l.pesoKg;
      else if (d.uf === 'DF') kg.industriaDf += l.pesoKg;
      else {
        kg.foraDf += l.pesoKg;
        porUf.set(d.uf ?? '?', (porUf.get(d.uf ?? '?') ?? 0) + l.pesoKg);
      }
    }
    const comDestino = kg.produtoDf + kg.industriaDf + kg.foraDf + kg.aterro;
    const arred = (n: number) => Math.round(n);
    res.json({
      kg: Object.fromEntries(Object.entries(kg).map(([k, v]) => [k, arred(v)])),
      comDestinoKg: arred(comDestino),
      foraPorUf: [...porUf.entries()].map(([uf, v]) => ({ uf, kg: arred(v) })).sort((a, b) => b.kg - a.kg),
    });
  });

  app.get('/api/metricas', (_req: Request, res: Response) => {
    const retiradas = nucleo.store.listarRetiradas();
    const atendimentos = nucleo.store.listarAtendimentos();

    const porMesRetirada = new Map<string, number>();
    for (const r of retiradas) porMesRetirada.set(chaveMes(r.criadoEm), (porMesRetirada.get(chaveMes(r.criadoEm)) ?? 0) + 1);
    const porMesAtendimento = new Map<string, number>();
    for (const a of atendimentos) porMesAtendimento.set(chaveMes(a.criadoEm), (porMesAtendimento.get(chaveMes(a.criadoEm)) ?? 0) + 1);

    // Janela fixa de 12 meses terminando no mês corrente.
    const hoje = new Date();
    const serie = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(hoje.getFullYear(), hoje.getMonth() - i, 1);
      const mes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      serie.push({
        mes,
        rotulo: MESES_CURTOS[d.getMonth()],
        ano: d.getFullYear(),
        retiradas: porMesRetirada.get(mes) ?? 0,
        atendimentos: porMesAtendimento.get(mes) ?? 0,
        atual: i === 0,
      });
    }

    const mesCorrente = serie[serie.length - 1]!;
    const porMaterial = new Map<string, number>();
    for (const r of retiradas) porMaterial.set(r.tipo, (porMaterial.get(r.tipo) ?? 0) + 1);

    res.json({
      totalRetiradas: retiradas.length,
      totalAtendimentos: atendimentos.length,
      totalEmpresas: empresas.length,
      geradoresAtendidos: new Set([...retiradas.map((r) => r.jid), ...atendimentos.map((a) => a.jid)]).size,
      mesAtual: { retiradas: mesCorrente.retiradas, atendimentos: mesCorrente.atendimentos, rotulo: mesCorrente.rotulo },
      serie,
      porMaterial: [...porMaterial.entries()]
        .map(([tipo, total]) => ({ tipo, total }))
        .sort((a, b) => b.total - a.total),
      atualizadoEm: new Date().toISOString(),
    });
  });

  app.get('/api/simulador/historico', (req: Request, res: Response) => {
    const jid = typeof req.query.jid === 'string' && req.query.jid.trim() ? req.query.jid.trim() : 'simulador@web.local';
    const contato = nucleo.store.contato(jid);
    res.json({
      jid,
      estado: contato.estado,
      consentiu: contato.consentiu,
      atendimentoAberto: contato.atendimentoAberto ?? null,
      mensagens: obterHistorico(jid),
    });
  });

  app.post('/api/simulador/mensagem', async (req: Request, res: Response) => {
    const jid = typeof req.body?.jid === 'string' && req.body.jid.trim() ? req.body.jid.trim() : 'simulador@web.local';
    const texto = typeof req.body?.texto === 'string' ? req.body.texto.trim() : '';
    const imagemDataUrl = typeof req.body?.imagemDataUrl === 'string' ? req.body.imagemDataUrl : '';
    const lat = Number(req.body?.local?.lat);
    const lng = Number(req.body?.local?.lng);
    const local = Number.isFinite(lat) && Number.isFinite(lng) && req.body?.local ? { lat, lng } : undefined;

    let imagem: { buffer: Buffer; mime: string } | undefined;
    if (imagemDataUrl) {
      const m = /^data:([^;]+);base64,(.+)$/.exec(imagemDataUrl);
      if (m) {
        imagem = { mime: m[1], buffer: Buffer.from(m[2], 'base64') };
      }
    }

    if (!texto && !imagem && !local) {
      res.status(400).json({ erro: 'Envie um texto, uma imagem ou uma localização.' });
      return;
    }

    const hist = obterHistorico(jid);
    hist.push({
      de: 'gerador',
      texto: texto || (imagem ? '[Foto enviada]' : local ? `[Localização] ${lat.toFixed(5)}, ${lng.toFixed(5)}` : ''),
      imagem: imagemDataUrl || undefined,
      em: new Date().toISOString(),
    });

    try {
      const respostas = await atender({ jid, texto: texto || undefined, imagem, local }, nucleo.deps);
      for (const r of respostas) {
        hist.push({ de: 'bot', texto: r, em: new Date().toISOString() });
      }
      const contato = nucleo.store.contato(jid);
      res.json({
        jid,
        estado: contato.estado,
        consentiu: contato.consentiu,
        atendimentoAberto: contato.atendimentoAberto ?? null,
        respostas,
        mensagens: hist,
      });
    } catch (e) {
      res.status(500).json({ erro: `Erro ao processar mensagem: ${(e as Error).message}` });
    }
  });
}
