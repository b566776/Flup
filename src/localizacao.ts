/**
 * Extração pura de CEP e Região Administrativa (RA) do Distrito Federal
 * a partir do texto livre de endereço informado pelo gerador.
 */

export const REGIAO_NAO_INFORMADA = 'Não informada';

export interface LocalizacaoExtraida {
  cep?: string;
  regiao?: string;
}

const REGIOES_POR_NOME: ReadonlyArray<{ nome: string; padroes: readonly RegExp[] }> = [
  { nome: 'Ceilândia', padroes: [/\bceilandia\b/] },
  { nome: 'Taguatinga', padroes: [/\btaguatinga\b/] },
  { nome: 'Samambaia', padroes: [/\bsamambaia\b/] },
  { nome: 'Águas Claras', padroes: [/\baguas\s+claras\b/] },
  { nome: 'Plano Piloto', padroes: [/\bplano\s+piloto\b/, /\basa\s+norte\b/, /\basa\s+sul\b/] },
  { nome: 'Guará', padroes: [/\bguara\b/] },
  { nome: 'Gama', padroes: [/\bgama\b/] },
  { nome: 'Sobradinho', padroes: [/\bsobradinho\b/] },
  { nome: 'Planaltina', padroes: [/\bplanaltina\b/] },
  { nome: 'Santa Maria', padroes: [/\bsanta\s+maria\b/] },
  { nome: 'Recanto das Emas', padroes: [/\brecanto\s+das\s+emas\b/] },
  { nome: 'Riacho Fundo', padroes: [/\briacho\s+fundo\b/] },
  { nome: 'Núcleo Bandeirante', padroes: [/\bnucleo\s+bandeirante\b/] },
  { nome: 'Brazlândia', padroes: [/\bbrazlandia\b/] },
  { nome: 'Lago Sul', padroes: [/\blago\s+sul\b/] },
  { nome: 'Lago Norte', padroes: [/\blago\s+norte\b/] },
  { nome: 'Paranoá', padroes: [/\bparanoa\b/] },
  { nome: 'São Sebastião', padroes: [/\bsao\s+sebastiao\b/] },
  { nome: 'Vicente Pires', padroes: [/\bvicente\s+pires\b/] },
  { nome: 'Cruzeiro', padroes: [/\bcruzeiro\b/] },
  { nome: 'Sudoeste', padroes: [/\bsudoeste\b/, /\boctogonal\b/] },
  { nome: 'SIA', padroes: [/\bsia\b/] },
];

/** Faixas de prefixo de 5 dígitos de CEP do Distrito Federal (Correios). */
const FAIXAS_CEP_DF: ReadonlyArray<{ inicio: number; fim: number; regiao: string }> = [
  { inicio: 70000, fim: 70999, regiao: 'Plano Piloto' },
  { inicio: 71000, fim: 71099, regiao: 'Guará' },
  { inicio: 71100, fim: 71199, regiao: 'Cruzeiro' },
  { inicio: 71200, fim: 71299, regiao: 'SIA' },
  { inicio: 71500, fim: 71569, regiao: 'Lago Norte' },
  { inicio: 71570, fim: 71599, regiao: 'Paranoá' },
  { inicio: 71600, fim: 71689, regiao: 'Lago Sul' },
  { inicio: 71690, fim: 71699, regiao: 'São Sebastião' },
  { inicio: 71700, fim: 71799, regiao: 'Núcleo Bandeirante' },
  { inicio: 71800, fim: 71899, regiao: 'Riacho Fundo' },
  { inicio: 71900, fim: 71999, regiao: 'Águas Claras' },
  { inicio: 72000, fim: 72199, regiao: 'Taguatinga' },
  { inicio: 72200, fim: 72299, regiao: 'Ceilândia' },
  { inicio: 72300, fim: 72399, regiao: 'Samambaia' },
  { inicio: 72400, fim: 72499, regiao: 'Gama' },
  { inicio: 72500, fim: 72599, regiao: 'Santa Maria' },
  { inicio: 72600, fim: 72699, regiao: 'Recanto das Emas' },
  { inicio: 72700, fim: 72799, regiao: 'Brazlândia' },
  { inicio: 73000, fim: 73299, regiao: 'Sobradinho' },
  { inicio: 73300, fim: 73499, regiao: 'Planaltina' },
];

function limparAcentos(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Extrai o primeiro CEP brasileiro (formato 00000-000) encontrado no texto. */
export function extrairCep(texto: string): string | undefined {
  const m = /\b(\d{5})-?(\d{3})\b/.exec(texto);
  if (!m) return undefined;
  return `${m[1]}-${m[2]}`;
}

/** Infere a Região Administrativa do DF a partir de um CEP. */
export function inferirRegiaoPorCep(cep: string): string | undefined {
  const digitos = cep.replace(/\D/g, '');
  if (digitos.length !== 8) return undefined;
  const prefixo = Number.parseInt(digitos.slice(0, 5), 10);
  for (const faixa of FAIXAS_CEP_DF) {
    if (prefixo >= faixa.inicio && prefixo <= faixa.fim) return faixa.regiao;
  }
  return undefined;
}

/** Infere a Região Administrativa pelo nome no endereço ou, em seguida, pelo CEP. */
export function inferirRegiao(endereco: string, cep?: string): string | undefined {
  const limpo = limparAcentos(endereco);
  for (const item of REGIOES_POR_NOME) {
    if (item.padroes.some((re) => re.test(limpo))) return item.nome;
  }
  if (cep) return inferirRegiaoPorCep(cep);
  return undefined;
}

/** Extrai CEP e Região Administrativa do DF de um endereço livre, sem falhar. */
export function extrairLocalizacao(endereco: string): LocalizacaoExtraida {
  const cep = extrairCep(endereco);
  const regiao = inferirRegiao(endereco, cep);
  return {
    ...(cep ? { cep } : {}),
    ...(regiao ? { regiao } : {}),
  };
}
