import { readFileSync } from 'node:fs';
import type { TipoMaterial } from './ai/classify.js';
import type { Resina } from './store.js';

/** Container com QR num lugar fixo. A cerca (raio) prova que a pessoa estava lá ao registrar. */
export interface PontoEntrega {
  id: string;
  nome: string;
  endereco: string;
  lat: number;
  lng: number;
  raioM: number;
  /** O container é de uma resina só: o que entra nele vai para o bag dessa resina. */
  resina: Resina;
  material: TipoMaterial;
  tag: string;
  cooperativa: string;
}

/** Embalagem conhecida pelo código de barras: dá o tipo de plástico e o peso do item. */
export interface Embalagem {
  codigo: string;
  item: string;
  resina: Resina;
  gramas: number;
}

function ler<T>(nome: string, chave: string): T[] {
  try {
    const bruto = JSON.parse(readFileSync(new URL(`./data/${nome}`, import.meta.url), 'utf8')) as Record<string, T[]>;
    return bruto[chave] ?? [];
  } catch {
    return [];
  }
}

export const carregarPontos = (): PontoEntrega[] => ler<PontoEntrega>('pontos.json', 'pontos');
export const carregarEmbalagens = (): Embalagem[] => ler<Embalagem>('embalagens.json', 'embalagens');

/** Distância em metros entre duas coordenadas (haversine). */
export function distanciaM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const rad = (g: number) => (g * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

/** Ponto mais perto de uma coordenada, com a distância até ele. */
export function maisProximo(pontos: PontoEntrega[], lat: number, lng: number): { ponto: PontoEntrega; distanciaM: number } | null {
  let melhor: { ponto: PontoEntrega; distanciaM: number } | null = null;
  for (const ponto of pontos) {
    const d = distanciaM(lat, lng, ponto.lat, ponto.lng);
    if (!melhor || d < melhor.distanciaM) melhor = { ponto, distanciaM: d };
  }
  return melhor;
}

/** Só dígitos, para aceitar "2000 0000 0001 5" digitado com espaços. */
export const limparCodigo = (texto: string) => texto.replace(/\D/g, '');
