import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Nucleo } from '../core.js';
import { verificarIntegridade } from '../auditoria.js';
import { calcularEsg, gerarRelatorioEsgMarkdown } from '../esg.js';
import { parteDoGerador } from '../rastreio.js';
import { registrarPainelWeb } from '../web/panel.js';

/**
 * Servidor MCP no mesmo processo do bot, por HTTP (Streamable HTTP, sem sessão).
 * Assim um agente (Claude, um painel, outro sistema) consulta as regras, vê a fila
 * humana e responde o gerador pelo mesmo número de WhatsApp.
 *
 * De propósito NÃO existe ferramenta para escolher o catador ou distribuir carga:
 * essa decisão mexe na renda de uma pessoa e fica com o coordenador da cooperativa.
 */

export interface Envio {
  conectado: boolean;
  numero: string | null;
  ultimoQr?: string | null;
  enviar(jid: string, texto: string): Promise<void>;
}

const json = (dados: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(dados, null, 2) }] });
const erro = (mensagem: string) => ({ content: [{ type: 'text' as const, text: mensagem }], isError: true });

export function criarServidorMcp(nucleo: Nucleo, whatsapp: Envio): McpServer {
  const { store, base, responder } = nucleo;
  const server = new McpServer({ name: 'flup-reciclagem', version: '0.1.0' });

  server.registerTool(
    'consultar_regras',
    {
      title: 'Consultar regras de separação',
      description: 'Busca na base de regras de separação de recicláveis. Devolve as regras com id, texto e fonte.',
      inputSchema: { pergunta: z.string().min(2).describe('Dúvida em linguagem natural') },
      annotations: { readOnlyHint: true },
    },
    async ({ pergunta }) =>
      json(base.buscar(pergunta).map(({ regra, pontos }) => ({ id: regra.id, titulo: regra.titulo, texto: regra.texto, fonte: regra.fonte, pontos }))),
  );

  server.registerTool(
    'responder_duvida',
    {
      title: 'Responder dúvida com fonte',
      description:
        'Roda a mesma resposta que o bot dá no WhatsApp. Se não houver regra que sustente a resposta, devolve tipo "humano" em vez de responder.',
      inputSchema: { pergunta: z.string().min(2) },
      annotations: { readOnlyHint: true },
    },
    async ({ pergunta }) => json(await responder(pergunta)),
  );

  server.registerTool(
    'listar_fila_humana',
    {
      title: 'Listar fila humana',
      description: 'Atendimentos que a IA não respondeu (sem fonte) ou que o gerador pediu para falar com uma pessoa.',
      inputSchema: { status: z.enum(['aberto', 'encerrado']).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ status }) => json(store.listarAtendimentos(status ?? 'aberto')),
  );

  server.registerTool(
    'responder_fila_humana',
    {
      title: 'Responder atendimento da fila humana',
      description:
        'Envia a resposta de uma pessoa da cooperativa ao gerador pelo WhatsApp. Com encerrar=true, fecha o atendimento e devolve o gerador ao menu do bot.',
      inputSchema: {
        id: z.string().describe('Id do atendimento, ex.: AT-00001'),
        mensagem: z.string().min(1),
        encerrar: z.boolean().default(false),
      },
    },
    async ({ id, mensagem, encerrar }) => {
      const at = store.atendimento(id);
      if (!at) return erro(`Atendimento ${id} não existe.`);
      if (at.status === 'encerrado') return erro(`Atendimento ${id} já foi encerrado.`);
      try {
        await whatsapp.enviar(at.jid, mensagem);
      } catch (e) {
        return erro(`Não foi possível enviar: ${(e as Error).message}`);
      }
      store.registrarNoAtendimento(id, 'atendente', mensagem);
      if (encerrar) {
        store.encerrarAtendimento(id);
        store.atualizarContato(at.jid, { estado: 'menu', atendimentoAberto: undefined });
        await whatsapp.enviar(at.jid, 'Se precisar de mais alguma coisa, digite *menu*.').catch(() => undefined);
      }
      return json({ enviado: true, encerrado: encerrar });
    },
  );

  server.registerTool(
    'listar_retiradas',
    {
      title: 'Listar pedidos de retirada',
      description: 'Pedidos de retirada feitos pelos geradores. A atribuição a um catador é feita pelo coordenador, fora daqui.',
      inputSchema: { status: z.enum(['aguardando_coordenador', 'atribuida', 'concluida', 'cancelada']).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ status }) => json(store.listarRetiradas(status)),
  );

  server.registerTool(
    'listar_produtos',
    {
      title: 'Listar produtos do marketplace',
      description: 'Produtos feitos com o material rastreado, com os fardos que entraram em cada um.',
      annotations: { readOnlyHint: true },
    },
    async () => json(store.listarProdutos()),
  );

  server.registerTool(
    'rastrear_pedido',
    {
      title: 'Rastrear um pedido de retirada',
      description:
        'A cadeia de um protocolo: o que o gerador entregou, em que fardo entrou e em que produto virou. ' +
        'Devolve também quantos quilos dele entraram em cada produto. Só diz o que está registrado: ' +
        'o que ainda não aconteceu volta como etapa não feita, sem estimativa.',
      inputSchema: { protocolo: z.string().describe('Protocolo da retirada, ex.: RT-00001') },
      annotations: { readOnlyHint: true },
    },
    async ({ protocolo }) => {
      const chave = protocolo.trim().toUpperCase();
      const retirada = store.retirada(chave);
      if (!retirada) return erro(`Protocolo ${chave} não encontrado.`);

      const lote = retirada.lote ? store.lote(retirada.lote) : undefined;
      const produtos = lote ? store.produtosDoLote(lote.id) : [];
      const meuPeso = retirada.pesoKg ?? 0;

      return json({
        protocolo: chave,
        retirada,
        lote: lote ?? null,
        produtos: produtos.map((p) => {
          const parte = parteDoGerador(meuPeso, p, (id) => store.lote(id)?.pesoKg);
          return { id: p.id, nome: p.nome, fabricante: p.fabricante, entradaTotalKg: parte.entradaTotalKg, suaParteKg: parte.suaParteKg };
        }),
      });
    },
  );

  server.registerTool(
    'relatorio_esg',
    {
      title: 'Relatório ESG e CO₂ evitado',
      description:
        'Calcula indicadores ESG (Ambiental, Social e Governança) exclusivamente sobre retiradas concluídas e pesadas em balança, ' +
        'incluindo CO₂ evitado por material e por Região Administrativa do DF.',
      inputSchema: {
        formato: z.enum(['json', 'markdown']).optional().describe('Formato da saída: json (padrão) ou markdown'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ formato }) => {
      const relatorio = calcularEsg({
        retiradas: store.listarRetiradas(),
        lotes: store.listarLotes(),
        produtos: store.listarProdutos(),
        trilha: store.listarTrilha(),
      });
      if (formato === 'markdown') {
        return { content: [{ type: 'text' as const, text: gerarRelatorioEsgMarkdown(relatorio) }] };
      }
      return json(relatorio);
    },
  );

  server.registerTool(
    'consultar_auditoria',
    {
      title: 'Consultar trilha auditável SHA-256',
      description:
        'Verifica a integridade criptográfica (cadeia SHA-256) da trilha de rastreabilidade e lista os eventos registrados.',
      inputSchema: {
        referenciaId: z.string().optional().describe('Protocolo ou ID do lote para filtrar, ex.: RT-00001 ou LT-0001'),
        limite: z.number().int().min(1).max(200).optional().describe('Número máximo de eventos recentes a retornar'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ referenciaId, limite }) => {
      const trilhaCompleta = store.listarTrilha();
      const integridade = verificarIntegridade(trilhaCompleta);
      const filtrados = referenciaId ? store.listarTrilha(referenciaId) : trilhaCompleta;
      const maximo = limite ?? 50;
      const eventos = filtrados.slice(-maximo);
      return json({
        integridade,
        totalEventos: trilhaCompleta.length,
        totalFiltrado: filtrados.length,
        eventos,
      });
    },
  );

  server.registerTool(
    'status_whatsapp',
    {
      title: 'Status do WhatsApp',
      description: 'Diz se o número da cooperativa está conectado.',
      annotations: { readOnlyHint: true },
    },
    async () => json({ conectado: whatsapp.conectado, numero: whatsapp.numero }),
  );

  return server;
}

function exigirToken(token: string) {
  const esperado = Buffer.from(`Bearer ${token}`);
  return (req: Request, res: Response, next: NextFunction) => {
    const recebido = Buffer.from(req.headers.authorization ?? '');
    if (!token || recebido.length !== esperado.length || !timingSafeEqual(recebido, esperado)) {
      res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Não autorizado' }, id: null });
      return;
    }
    next();
  };
}

export function iniciarHttpMcp(nucleo: Nucleo, whatsapp: Envio, porta: number, token: string) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  registrarPainelWeb(app, nucleo, whatsapp);

  app.get('/saude', (_req, res) => {
    res.json({ ok: true, whatsapp: whatsapp.conectado });
  });

  app.post('/mcp', exigirToken(token), async (req, res) => {
    // Sem sessão: um servidor e um transporte por requisição.
    const server = criarServidorMcp(nucleo, whatsapp);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: (e as Error).message }, id: null });
      }
    }
  });

  const metodoNaoPermitido = (_req: Request, res: Response) => {
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST' }, id: null });
  };
  app.get('/mcp', metodoNaoPermitido);
  app.delete('/mcp', metodoNaoPermitido);

  return app.listen(porta, () => {
    console.log(`Painel web em http://localhost:${porta}`);
    console.log(`MCP em http://localhost:${porta}/mcp`);
  });
}
