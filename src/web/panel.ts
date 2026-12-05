import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Express, Request, Response } from 'express';
import { config } from '../config.js';
import type { Nucleo } from '../core.js';
import { atender } from '../flows/gerador.js';
import type { Envio } from '../mcp/server.js';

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
