import type { Produto } from './store.js';

/**
 * Quanto do material de UM gerador entrou num produto.
 *
 * Esse número vai para o comprovante que o cidadão recebe, então ele precisa ser
 * defensável: não é marketing, é uma conta de rateio sobre peso pesado em balança.
 */
export interface ParteDoGerador {
  /** Soma do peso de TODOS os fardos que entraram no produto. */
  entradaTotalKg: number;
  /** Fração do produto que veio deste gerador, entre 0 e 1. */
  fracao: number;
  /** Quilos deste gerador que viraram produto. Nunca passa do que ele entregou. */
  suaParteKg: number;
  suaParteTexto: string;
}

/**
 * @param meuPeso quilos pesados na balança do galpão para a retirada do gerador.
 * @param produto o produto feito com os fardos.
 * @param pesoDoLote peso de um fardo pelo id; undefined para fardo desconhecido.
 */
export function parteDoGerador(
  meuPeso: number,
  produto: Pick<Produto, 'lotes' | 'pesoKgUsado'>,
  pesoDoLote: (id: string) => number | undefined,
): ParteDoGerador {
  // A fração é sobre TODO o material que entrou no produto, não sobre um fardo só:
  // dividir por um fardo daria ao gerador uma fatia muito maior do que a real.
  const entradaTotalKg = produto.lotes.reduce((t, id) => t + (pesoDoLote(id) ?? 0), 0);
  const fracao = entradaTotalKg > 0 ? Math.min(1, meuPeso / entradaTotalKg) : 0;
  // Ninguém pode ter contribuído com mais do que entregou, mesmo se o cadastro
  // do produto disser que ele consumiu mais material do que entrou nos fardos.
  const suaParteKg = Math.round(Math.min(meuPeso, produto.pesoKgUsado * fracao) * 100) / 100;

  return {
    entradaTotalKg,
    fracao,
    suaParteKg,
    suaParteTexto: `${Math.round(fracao * 1000) / 10}% do material deste produto veio de você`,
  };
}

/**
 * Formata a contribuição em peso de forma legível para o cidadão:
 * usa gramas (`g`) quando menor que 1 kg e quilogramas (`kg`) a partir de 1 kg.
 */
export function formatarPesoContribuicao(kg: number): string {
  if (!Number.isFinite(kg) || kg <= 0) return '0 g';
  if (kg < 1) {
    const gramas = Math.round(kg * 1000);
    if (gramas >= 1000) return '1 kg';
    return `${gramas} g`;
  }
  const arredondado = Math.round(kg * 100) / 100;
  return `${arredondado} kg`;
}
