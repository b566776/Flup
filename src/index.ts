import { mkdirSync } from 'node:fs';
import { transcrever } from './ai/llm.js';
import { config } from './config.js';
import { montarNucleo } from './core.js';
import { atender } from './flows/gerador.js';
import { iniciarHttpMcp } from './mcp/server.js';
import { WhatsApp } from './whatsapp/connection.js';

if (!config.llm.apiKey) console.warn('Aviso: LLM_API_KEY vazia. O bot conecta, mas toda dúvida vai para a fila humana.');
if (!config.mcp.token || config.mcp.token === 'troque-este-token') {
  console.error('Defina MCP_TOKEN no .env antes de subir o servidor MCP.');
  process.exit(1);
}

mkdirSync(config.authDir, { recursive: true });
const nucleo = montarNucleo();

// Uma fila por contato: mensagens da mesma pessoa são tratadas na ordem em que chegam.
const filas = new Map<string, Promise<void>>();

const whatsapp = new WhatsApp(config.authDir, async (msg) => {
  const anterior = filas.get(msg.jid) ?? Promise.resolve();
  const atual = anterior.then(async () => {
    let texto = msg.texto;
    if (msg.audio) {
      try {
        texto = await transcrever(msg.audio.buffer, msg.audio.mime);
      } catch {
        await whatsapp.enviar(msg.jid, 'Não consegui ouvir o áudio. Pode mandar por escrito?');
        return;
      }
    }
    await whatsapp.digitando(msg.jid);
    const respostas = await atender({ jid: msg.jid, texto, imagem: msg.imagem, local: msg.local }, nucleo.deps);
    for (const r of respostas) await whatsapp.enviar(msg.jid, r);
  });
  filas.set(
    msg.jid,
    atual.catch((err) => console.error('Erro no atendimento:', err)),
  );
  await atual.catch(() => undefined);
});

await whatsapp.iniciar();
iniciarHttpMcp(nucleo, whatsapp, config.mcp.port, config.mcp.token);

const sair = () => {
  nucleo.store.gravarAgora();
  process.exit(0);
};
process.on('SIGINT', sair);
process.on('SIGTERM', sair);
