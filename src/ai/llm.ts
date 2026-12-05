import { config } from '../config.js';

/**
 * Cliente mínimo para qualquer API compatível com OpenAI.
 * Só três operações: chat que devolve JSON, chat com imagem e transcrição de áudio.
 */

type Conteudo = string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[];

interface Mensagem {
  role: 'system' | 'user' | 'assistant';
  content: Conteudo;
}

function cabecalhos(extra: Record<string, string> = {}): Record<string, string> {
  if (!config.llm.apiKey) throw new Error('LLM_API_KEY não configurada');
  return { Authorization: `Bearer ${config.llm.apiKey}`, ...extra };
}

export async function chatJson(mensagens: Mensagem[], modelo = config.llm.model): Promise<unknown> {
  const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: cabecalhos({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      model: modelo,
      messages: mensagens,
      temperature: 0,
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { choices: { message: { content: string } }[] };
  const texto = data.choices[0]?.message?.content ?? '';
  return JSON.parse(texto);
}

export async function chatJsonComImagem(
  instrucao: string,
  pergunta: string,
  imagem: Buffer,
  mime: string,
): Promise<unknown> {
  const url = `data:${mime};base64,${imagem.toString('base64')}`;
  return chatJson(
    [
      { role: 'system', content: instrucao },
      {
        role: 'user',
        content: [
          { type: 'text', text: pergunta },
          { type: 'image_url', image_url: { url } },
        ],
      },
    ],
    config.llm.visionModel,
  );
}

export async function transcrever(audio: Buffer, mime: string): Promise<string> {
  const form = new FormData();
  const extensao = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'mp3';
  form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `audio.${extensao}`);
  form.append('model', config.llm.transcribeModel);
  form.append('language', 'pt');
  const res = await fetch(`${config.llm.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: cabecalhos(),
    body: form,
  });
  if (!res.ok) throw new Error(`Transcrição ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { text: string };
  return data.text.trim();
}
