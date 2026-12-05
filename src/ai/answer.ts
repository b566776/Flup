import { z } from 'zod';
import type { BaseDeRegras, Regra } from '../rules/search.js';

/**
 * Regra central do projeto: sem fonte, a IA não responde.
 *
 * Isso é cobrado aqui, em código, e não só pedido no prompt:
 *  1. Se a busca não acha regra com pontuação mínima, nem chamamos a IA.
 *  2. A IA precisa devolver os ids das regras que usou.
 *  3. Cada id citado tem que estar entre as regras que mandamos para ela.
 *  4. O trecho da fonte que vai para o usuário sai da base, não do texto da IA.
 * Se qualquer passo falha, a pergunta vai para a fila humana.
 */

export type Resposta =
  | { tipo: 'respondida'; texto: string; regras: Regra[] }
  | { tipo: 'humano'; motivo: 'sem_base' | 'ia_sem_resposta' | 'citacao_invalida' | 'erro_ia' };

/** Função que conversa com o modelo. Injetada para dar para testar sem rede. */
export type Modelo = (sistema: string, usuario: string) => Promise<unknown>;

const saidaDoModelo = z.object({
  resposta: z.string().default(''),
  regras_citadas: z.array(z.string()).default([]),
  sem_resposta: z.boolean().default(false),
});

export function promptSistema(nomeBot: string): string {
  return [
    `Você é ${nomeBot}, um atendente de WhatsApp que tira dúvidas de separação de lixo reciclável no Distrito Federal.`,
    'Responda SOMENTE com base nas REGRAS fornecidas. Não use conhecimento próprio.',
    'Se as regras não respondem a pergunta, devolva sem_resposta = true.',
    'Escreva em português simples, no máximo 3 frases curtas, sem emoji.',
    'Devolva apenas JSON: {"resposta": string, "regras_citadas": string[], "sem_resposta": boolean}.',
    'regras_citadas deve listar os ids (ex.: "R03") de todas as regras usadas na resposta.',
  ].join('\n');
}

export function montarPergunta(pergunta: string, regras: Regra[]): string {
  const blocos = regras.map((r) => `[${r.id}] ${r.titulo}: ${r.texto}`).join('\n');
  return `REGRAS:\n${blocos}\n\nPERGUNTA: ${pergunta}`;
}

export function formatarComFonte(texto: string, regras: Regra[]): string {
  const fontes = regras.map((r) => `• ${r.titulo}: "${r.texto}" (${r.fonte})`).join('\n');
  return `${texto.trim()}\n\nFonte:\n${fontes}`;
}

export async function responderComFonte(
  pergunta: string,
  base: BaseDeRegras,
  modelo: Modelo,
  opcoes: { nomeBot: string; pontuacaoMinima: number },
): Promise<Resposta> {
  const candidatas = base.buscar(pergunta).filter((r) => r.pontos >= opcoes.pontuacaoMinima);
  if (candidatas.length === 0) return { tipo: 'humano', motivo: 'sem_base' };

  const regrasEnviadas = candidatas.map((c) => c.regra);
  let bruto: unknown;
  try {
    bruto = await modelo(promptSistema(opcoes.nomeBot), montarPergunta(pergunta, regrasEnviadas));
  } catch {
    return { tipo: 'humano', motivo: 'erro_ia' };
  }

  const lido = saidaDoModelo.safeParse(bruto);
  if (!lido.success) return { tipo: 'humano', motivo: 'erro_ia' };
  const { resposta, regras_citadas, sem_resposta } = lido.data;

  if (sem_resposta || resposta.trim() === '') return { tipo: 'humano', motivo: 'ia_sem_resposta' };

  const enviadas = new Map(regrasEnviadas.map((r) => [r.id, r]));
  const citadas = [...new Set(regras_citadas)];
  if (citadas.length === 0 || citadas.some((id) => !enviadas.has(id))) {
    return { tipo: 'humano', motivo: 'citacao_invalida' };
  }

  const regras = citadas.map((id) => enviadas.get(id)!);
  return { tipo: 'respondida', texto: formatarComFonte(resposta, regras), regras };
}
