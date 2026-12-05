import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import express, { type Express, type Request, type Response } from 'express';
import { config } from '../config.js';
import type { Nucleo } from '../core.js';
import { TIPOS, type TipoMaterial } from '../ai/classify.js';
import { verificarIntegridade } from '../auditoria.js';
import { calcularEsg, gerarRelatorioEsgMarkdown } from '../esg.js';
import { atender, buscarCodigoBarras, extrairEan, listarCodigosBarras } from '../flows/gerador.js';
import { extrairLocalizacao } from '../localizacao.js';
import type { Envio } from '../mcp/server.js';
import { formatarPesoContribuicao, parteDoGerador } from '../rastreio.js';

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

  app.get('/', (_req: Request, res: Response) => {
    const html = readFileSync(htmlPath, 'utf8');
    res.type('html').send(html);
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
    res.json({ total: nucleo.store.listarLotes().length, lotes: nucleo.store.listarLotes() });
  });

  /** Emite certificação de origem de um lote enfardado/industrializado e registra na trilha SHA-256. */
  app.post('/api/lotes/:id/certificar', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const certificadora = typeof req.body?.certificadora === 'string' ? req.body.certificadora : undefined;
    const observacao = typeof req.body?.observacao === 'string' ? req.body.observacao : undefined;
    const resultado = nucleo.store.certificarLote(id, { certificadora, observacao });
    if (!resultado.ok) {
      res.status(resultado.codigo).json({ erro: resultado.erro });
      return;
    }
    res.json({
      ok: true,
      lote: resultado.lote,
      evento: resultado.evento,
      integridade: verificarIntegridade(nucleo.store.listarTrilha()),
    });
  });

  app.get('/api/esg', (_req: Request, res: Response) => {
    const relatorio = calcularEsg({
      retiradas: nucleo.store.listarRetiradas(),
      lotes: nucleo.store.listarLotes(),
      produtos: nucleo.store.listarProdutos(),
      trilha: nucleo.store.listarTrilha(),
    });
    res.json(relatorio);
  });

  app.get('/api/esg/relatorio', (req: Request, res: Response) => {
    const relatorio = calcularEsg({
      retiradas: nucleo.store.listarRetiradas(),
      lotes: nucleo.store.listarLotes(),
      produtos: nucleo.store.listarProdutos(),
      trilha: nucleo.store.listarTrilha(),
    });
    const md = gerarRelatorioEsgMarkdown(relatorio);
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', 'attachment; filename="relatorio-esg-flup.md"');
    }
    res.type('text/markdown; charset=utf-8').send(md);
  });

  app.get('/api/auditoria', (req: Request, res: Response) => {
    const referenciaId = typeof req.query.referenciaId === 'string' ? req.query.referenciaId.trim() : '';
    const limiteRaw = Number.parseInt(String(req.query.limite ?? ''), 10);
    const trilhaCompleta = nucleo.store.listarTrilha();
    const integridade = verificarIntegridade(trilhaCompleta);
    const filtrados = referenciaId ? nucleo.store.listarTrilha(referenciaId) : trilhaCompleta;
    const eventos = Number.isInteger(limiteRaw) && limiteRaw > 0 ? filtrados.slice(-limiteRaw) : filtrados;
    res.json({
      integridade,
      totalEventos: trilhaCompleta.length,
      totalFiltrado: filtrados.length,
      eventos,
    });
  });

  /** A cadeia inteira de um protocolo: o que o gerador entregou e no que isso virou. */
  app.get('/api/rastrear', (req: Request, res: Response) => {
    const protocolo = String(req.query.protocolo ?? '').trim().toUpperCase();
    if (!protocolo) {
      res.status(400).json({ erro: 'Informe o protocolo, ex.: RT-00001.' });
      return;
    }

    const retirada = nucleo.store.retirada(protocolo);
    if (!retirada) {
      res.status(404).json({ erro: `Protocolo ${protocolo} não encontrado.` });
      return;
    }

    const lote = retirada.lote ? nucleo.store.lote(retirada.lote) : undefined;
    const produtos = lote ? nucleo.store.produtosDoLote(lote.id) : [];

    const meuPeso = retirada.pesoKg ?? 0;
    const trilhaCompleta = nucleo.store.listarTrilha();
    const refs = new Set<string>([retirada.protocolo, ...(lote ? [lote.id] : []), ...produtos.map((p) => p.id)]);
    const trilhaAuditoria = trilhaCompleta.filter((e) => refs.has(e.referenciaId));
    const integridadeTrilha = verificarIntegridade(trilhaCompleta);

    res.json({
      protocolo,
      etapas: [
        { etapa: 'entregue', titulo: 'Você pediu a retirada', em: retirada.criadoEm, detalhe: `${retirada.tipo} · ${retirada.volume}`, feito: true },
        { etapa: 'recolhido', titulo: 'A cooperativa recolheu e pesou', em: retirada.concluidaEm ?? null, detalhe: retirada.pesoKg ? `${retirada.pesoKg} kg na balança do galpão` : 'aguardando pesagem', feito: retirada.status === 'concluida' },
        { etapa: 'enfardado', titulo: 'Entrou no fardo', em: lote?.criadoEm ?? null, detalhe: lote ? `${lote.id} · ${lote.pesoKg} kg de ${lote.material}` : 'ainda não enfardado', feito: Boolean(lote) },
        { etapa: 'industrializado', titulo: 'Virou matéria-prima', em: lote?.industrializadoEm ?? null, detalhe: lote?.status === 'industrializado' ? 'lote industrializado' : 'aguardando a indústria', feito: lote?.status === 'industrializado' },
        { etapa: 'produto', titulo: 'Virou produto novo', em: produtos[0]?.criadoEm ?? null, detalhe: produtos.length ? produtos.map((p) => p.nome).join(', ') : 'ainda não', feito: produtos.length > 0 },
      ],
      retirada,
      lote: lote ?? null,
      certificacao: lote?.certificacao ?? null,
      trilhaAuditoria,
      integridadeTrilha,
      produtos: produtos.map((p) => {
        const parte = parteDoGerador(meuPeso, p, (id) => nucleo.store.lote(id)?.pesoKg);
        return {
          ...p,
          entradaTotalKg: parte.entradaTotalKg,
          suaParteKg: parte.suaParteKg,
          suaParteTexto: parte.suaParteTexto,
          suaParteFormatada: meuPeso > 0 ? formatarPesoContribuicao(parte.suaParteKg) : null,
        };
      }),
    });
  });

  /** Avisa pelo WhatsApp os geradores cujo material virou este produto. É o laço que fecha o ciclo. */
  app.post('/api/produtos/:id/avisar', async (req: Request, res: Response) => {
    const produto = nucleo.store.produto(String(req.params.id ?? ''));
    if (!produto) {
      res.status(404).json({ erro: 'Produto não encontrado.' });
      return;
    }

    const protocolos = new Set(produto.lotes.flatMap((id) => nucleo.store.lote(id)?.protocolos ?? []));
    const porJid = new Map<string, { protocolos: string[]; pesoTotalKg: number }>();
    for (const pr of protocolos) {
      const r = nucleo.store.retirada(pr);
      if (!r) continue;
      const atual = porJid.get(r.jid) ?? { protocolos: [], pesoTotalKg: 0 };
      atual.protocolos.push(pr);
      if (r.status === 'concluida' && typeof r.pesoKg === 'number' && Number.isFinite(r.pesoKg) && r.pesoKg > 0) {
        atual.pesoTotalKg += r.pesoKg;
      }
      porJid.set(r.jid, atual);
    }

    let enviados = 0;
    const falhas: string[] = [];
    for (const [jid, info] of porJid) {
      const linhas = [
        `Boa notícia! O material que você separou virou *${produto.nome}*.`,
        '',
        `Fabricante: ${produto.fabricante}`,
        `Seus pedidos neste lote: ${info.protocolos.join(', ')}`,
      ];

      if (info.pesoTotalKg > 0) {
        const parte = parteDoGerador(info.pesoTotalKg, produto, (id) => nucleo.store.lote(id)?.pesoKg);
        if (parte.suaParteKg > 0) {
          const pesoFmt = formatarPesoContribuicao(parte.suaParteKg);
          const pct = Math.round(parte.fracao * 1000) / 10;
          linhas.push(`Sua contribuição: *${pesoFmt}* (${pct}% do material deste produto)`);
        }
      }

      linhas.push('', 'Obrigado por separar direito — é isso que faz o material valer.');
      const texto = linhas.join('\n');

      if (ehSimulado(jid)) {
        obterHistorico(jid).push({ de: 'bot', texto, em: new Date().toISOString() });
        enviados++;
        continue;
      }
      try {
        await whatsapp.enviar(jid, texto);
        enviados++;
      } catch (e) {
        falhas.push(`${jid}: ${(e as Error).message}`);
      }
    }

    res.json({ produto: produto.id, geradores: porJid.size, enviados, falhas });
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

  app.get('/api/codigos', (_req: Request, res: Response) => {
    const codigos = listarCodigosBarras();
    res.json({ total: codigos.length, codigos });
  });

  /** Identifica embalagem por código de barras (EAN) ou foto sem gravar nada: o cidadão sempre confirma antes. */
  app.post('/api/scanner/identificar', async (req: Request, res: Response) => {
    const eanBruto = typeof req.body?.ean === 'string' ? req.body.ean.trim() : '';
    const imagemDataUrl = typeof req.body?.imagemDataUrl === 'string' ? req.body.imagemDataUrl : '';

    if (eanBruto) {
      const ean = extrairEan(eanBruto);
      if (!ean) {
        res.status(400).json({ erro: 'Código de barras inválido. Informe de 8 a 14 dígitos numéricos.' });
        return;
      }
      const item = buscarCodigoBarras(ean);
      if (item) {
        res.json({
          encontrado: true,
          origem: 'ean',
          ean,
          tipo: item.tipo,
          resina: item.resina,
          descricao: `${item.descricao} (${item.resina})`,
          classificadoPorIA: false,
        });
        return;
      }
      res.json({
        encontrado: false,
        origem: 'ean',
        ean,
        mensagem: `Código ${ean} não encontrado no catálogo local. Escolha o material abaixo para confirmar o descarte.`,
        tipos: TIPOS,
      });
      return;
    }

    if (imagemDataUrl) {
      const m = /^data:([^;]+);base64,(.+)$/.exec(imagemDataUrl);
      if (!m) {
        res.status(400).json({ erro: 'Formato de imagem inválido.' });
        return;
      }
      const c = await nucleo.deps.classificar(Buffer.from(m[2], 'base64'), m[1]);
      if (c) {
        res.json({
          encontrado: true,
          origem: 'foto',
          tipo: c.tipo,
          descricao: c.descricao,
          confianca: c.confianca,
          classificadoPorIA: true,
        });
        return;
      }
      res.json({
        encontrado: false,
        origem: 'foto',
        mensagem: 'Não foi possível classificar a foto automaticamente. Escolha o material abaixo para confirmar.',
        tipos: TIPOS,
      });
      return;
    }

    res.status(400).json({ erro: 'Envie um código de barras (ean) ou uma foto (imagemDataUrl).' });
  });

  /** Registra descarte confirmado pelo cidadão no App Scanner. Nasce sempre como aguardando_coordenador. */
  app.post('/api/scanner/descarte', (req: Request, res: Response) => {
    const jid = typeof req.body?.jid === 'string' && req.body.jid.trim() ? req.body.jid.trim() : 'app-cidadao@web.local';
    const tipo = typeof req.body?.tipo === 'string' ? req.body.tipo.trim() : '';
    const descricao = typeof req.body?.descricao === 'string' && req.body.descricao.trim() ? req.body.descricao.trim() : tipo;
    const volume = typeof req.body?.volume === 'string' && req.body.volume.trim() ? req.body.volume.trim() : 'Até 2 sacos';
    const janela = typeof req.body?.janela === 'string' && req.body.janela.trim() ? req.body.janela.trim() : 'Manhã (8h às 12h)';
    const endereco = typeof req.body?.endereco === 'string' ? req.body.endereco.trim() : '';
    const classificadoPorIA = Boolean(req.body?.classificadoPorIA);
    const eanBruto = typeof req.body?.codigoBarras === 'string' ? req.body.codigoBarras.trim() : '';
    const codigoBarras = eanBruto ? extrairEan(eanBruto) ?? undefined : undefined;

    if (!TIPOS.includes(tipo as TipoMaterial)) {
      res.status(400).json({ erro: 'Tipo de material inválido.' });
      return;
    }
    if (tipo === 'Não reciclável') {
      res.status(400).json({ erro: 'Material não reciclável não pode gerar pedido de coleta seletiva.' });
      return;
    }
    if (endereco.length < 5) {
      res.status(400).json({ erro: 'Informe o endereço da retirada (com rua/quadra e, se puder, RA ou CEP).' });
      return;
    }

    const loc = extrairLocalizacao(endereco);
    const retirada = nucleo.store.criarRetirada({
      jid,
      endereco,
      tipo: tipo as TipoMaterial,
      descricao,
      classificadoPorIA,
      confirmadoPeloGerador: true,
      volume,
      janela,
      ...(codigoBarras ? { codigoBarras } : {}),
      ...(loc.cep ? { cep: loc.cep } : {}),
      ...(loc.regiao ? { regiao: loc.regiao } : {}),
    });

    const trilha = nucleo.store.listarTrilha();
    res.status(201).json({
      ok: true,
      retirada,
      evento: trilha.at(-1) ?? null,
      integridade: verificarIntegridade(trilha),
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

    let imagem: { buffer: Buffer; mime: string } | undefined;
    if (imagemDataUrl) {
      const m = /^data:([^;]+);base64,(.+)$/.exec(imagemDataUrl);
      if (m) {
        imagem = { mime: m[1], buffer: Buffer.from(m[2], 'base64') };
      }
    }

    if (!texto && !imagem) {
      res.status(400).json({ erro: 'Envie um texto ou uma imagem.' });
      return;
    }

    const hist = obterHistorico(jid);
    hist.push({
      de: 'gerador',
      texto: texto || (imagem ? '[Foto enviada]' : ''),
      imagem: imagemDataUrl || undefined,
      em: new Date().toISOString(),
    });

    try {
      const respostas = await atender({ jid, texto: texto || undefined, imagem }, nucleo.deps);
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
