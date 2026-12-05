import { readFileSync } from 'node:fs';

export interface Regra {
  id: string;
  titulo: string;
  palavras: string[];
  texto: string;
  fonte: string;
}

export interface Resultado {
  regra: Regra;
  pontos: number;
}

const STOPWORDS = new Set(
  'a o as os um uma uns umas de da do das dos em no na nos nas e ou que se para pra por com sem eu meu minha isso esse essa este esta isto vai vao pode posso devo como onde qual quais e ja nao sim tem ter ser sao foi ao aos'.split(
    ' ',
  ),
);

/** Minúsculas, sem acento, sem pontuação. */
export function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
}

/** Radical simples: tira plural e algumas terminações comuns. Basta para a busca de um protótipo. */
function radical(palavra: string): string {
  return palavra.replace(/(oes|aes|ais|eis)$/, 'a').replace(/(s|zinha|zinho|inha|inho)$/, '');
}

export function tokens(texto: string): string[] {
  return normalizar(texto)
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(radical);
}

export class BaseDeRegras {
  readonly regras: Regra[];
  private indice: { regra: Regra; chave: Set<string>; corpo: Set<string> }[];

  constructor(regras: Regra[]) {
    this.regras = regras;
    this.indice = regras.map((regra) => ({
      regra,
      chave: new Set([...regra.palavras.flatMap(tokens), ...tokens(regra.titulo)]),
      corpo: new Set(tokens(regra.texto)),
    }));
  }

  static carregar(arquivo = new URL('./regras.json', import.meta.url)): BaseDeRegras {
    const json = JSON.parse(readFileSync(arquivo, 'utf8')) as { regras: Regra[] };
    return new BaseDeRegras(json.regras);
  }

  porId(id: string): Regra | undefined {
    return this.regras.find((r) => r.id === id);
  }

  /** Palavra-chave ou título vale 2 pontos; palavra do texto vale 1. */
  buscar(pergunta: string, limite = 4): Resultado[] {
    const termos = [...new Set(tokens(pergunta))];
    return this.indice
      .map(({ regra, chave, corpo }) => {
        let pontos = 0;
        for (const t of termos) {
          if (chave.has(t)) pontos += 2;
          else if (corpo.has(t)) pontos += 1;
        }
        return { regra, pontos };
      })
      .filter((r) => r.pontos > 0)
      .sort((a, b) => b.pontos - a.pontos)
      .slice(0, limite);
  }
}
