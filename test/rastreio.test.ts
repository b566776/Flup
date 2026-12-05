import assert from 'node:assert/strict';
import test from 'node:test';
import { parteDoGerador } from '../src/rastreio.js';

/** Fardos de exemplo: id -> peso em quilos. */
const pesos: Record<string, number> = { 'LT-0001': 100, 'LT-0002': 300 };
const peso = (id: string) => pesos[id];

test('a fração é sobre todo o material do produto, não sobre um fardo só', () => {
  // 8 kg num produto feito de 400 kg = 2%. Se dividisse só pelo LT-0001 daria 8%.
  const r = parteDoGerador(8, { lotes: ['LT-0001', 'LT-0002'], pesoKgUsado: 400 }, peso);
  assert.equal(r.entradaTotalKg, 400);
  assert.equal(r.suaParteKg, 8);
  assert.match(r.suaParteTexto, /^2% /);
});

test('ninguém contribui com mais quilos do que entregou', () => {
  // Produto cadastrado consumindo mais do que entrou nos fardos: o excesso não vira
  // crédito do gerador. Sem o teto, 10 kg virariam 20 kg no comprovante.
  const r = parteDoGerador(10, { lotes: ['LT-0001'], pesoKgUsado: 200 }, peso);
  assert.equal(r.suaParteKg, 10);
});

test('parte menor quando o produto usa só uma fatia do material', () => {
  // 10 de 100 kg entraram no fardo, mas o produto levou apenas 50 kg: 5 kg são deste gerador.
  const r = parteDoGerador(10, { lotes: ['LT-0001'], pesoKgUsado: 50 }, peso);
  assert.equal(r.suaParteKg, 5);
});

test('fardo desconhecido não inventa peso', () => {
  const r = parteDoGerador(10, { lotes: ['LT-9999'], pesoKgUsado: 50 }, peso);
  assert.equal(r.entradaTotalKg, 0);
  assert.equal(r.fracao, 0);
  assert.equal(r.suaParteKg, 0);
});

test('retirada ainda não pesada não gera comprovante', () => {
  const r = parteDoGerador(0, { lotes: ['LT-0001'], pesoKgUsado: 50 }, peso);
  assert.equal(r.suaParteKg, 0);
  assert.match(r.suaParteTexto, /^0% /);
});
