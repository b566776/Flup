import { z } from 'zod';

/**
 * Classificação do material pela foto. A IA só PROPÕE: o gerador confirma ou corrige
 * no WhatsApp antes de qualquer registro (impacto baixo e fácil de desfazer).
 */

export const TIPOS = ['Plástico', 'Papel e papelão', 'Vidro', 'Metal', 'Longa vida', 'Misturado', 'Não reciclável'] as const;
export type TipoMaterial = (typeof TIPOS)[number];

export const classificacaoSchema = z.object({
  tipo: z.enum(TIPOS),
  descricao: z.string(),
  confianca: z.enum(['alta', 'media', 'baixa']).default('baixa'),
});
export type Classificacao = z.infer<typeof classificacaoSchema>;

export const INSTRUCAO_CLASSIFICACAO = [
  'Você identifica materiais recicláveis em fotos enviadas por moradores.',
  `Escolha "tipo" exatamente entre: ${TIPOS.join(', ')}.`,
  'Em "descricao" diga em até 8 palavras o que você vê (ex.: "garrafas PET e sacolas plásticas").',
  'Em "confianca" use alta, media ou baixa. Se a foto não mostra resíduo, use baixa.',
  'Devolva apenas JSON: {"tipo": string, "descricao": string, "confianca": string}.',
].join('\n');

export type Visao = (instrucao: string, pergunta: string, imagem: Buffer, mime: string) => Promise<unknown>;

export async function classificarFoto(imagem: Buffer, mime: string, visao: Visao): Promise<Classificacao | null> {
  try {
    const bruto = await visao(INSTRUCAO_CLASSIFICACAO, 'Que material é este?', imagem, mime);
    const lido = classificacaoSchema.safeParse(bruto);
    return lido.success ? lido.data : null;
  } catch {
    return null;
  }
}
