import { responderComFonte, type Resposta } from './ai/answer.js';
import { classificarFoto } from './ai/classify.js';
import { chatJson, chatJsonComImagem } from './ai/llm.js';
import { config } from './config.js';
import type { Dependencias } from './flows/gerador.js';
import { carregarEmbalagens, carregarPontos } from './pontos.js';
import { BaseDeRegras } from './rules/search.js';
import { Store } from './store.js';

/** Monta as peças compartilhadas pelo bot do WhatsApp e pelo servidor MCP. */
export function montarNucleo() {
  const store = new Store(config.dbFile);
  const base = BaseDeRegras.carregar();

  const responder = (pergunta: string): Promise<Resposta> =>
    responderComFonte(
      pergunta,
      base,
      (sistema, usuario) =>
        chatJson([
          { role: 'system', content: sistema },
          { role: 'user', content: usuario },
        ]),
      { nomeBot: config.botName, pontuacaoMinima: config.minRuleScore },
    );

  const deps: Dependencias = {
    store,
    nomeBot: config.botName,
    responder,
    classificar: (imagem, mime) => classificarFoto(imagem, mime, chatJsonComImagem),
    pontos: carregarPontos(),
    embalagens: carregarEmbalagens(),
  };

  return { store, base, responder, deps };
}

export type Nucleo = ReturnType<typeof montarNucleo>;
