import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';

const arquivo = join(tmpdir(), `nr-store-${process.pid}.json`);
const limpar = () => existsSync(arquivo) && unlinkSync(arquivo);

test('grava o que este processo mudou', () => {
  limpar();
  const store = new Store(arquivo);
  store.contato('5561999999999@s.whatsapp.net');
  store.gravarAgora();

  const salvo = JSON.parse(readFileSync(arquivo, 'utf8'));
  assert.equal(Object.keys(salvo.contatos).length, 1);
  limpar();
});

test('processo ocioso não sobrescreve mudança feita por fora', () => {
  limpar();
  // Servidor sobe e lê o arquivo, mas ninguém manda mensagem nenhuma.
  writeFileSync(arquivo, JSON.stringify({ contatos: {}, atendimentos: [], retiradas: [], sequencia: { atendimento: 0, retirada: 0 } }));
  const servidorOcioso = new Store(arquivo);

  // Enquanto isso o seed reescreve o arquivo com dados de exemplo.
  const semeado = { contatos: {}, atendimentos: [], retiradas: [{ protocolo: 'RT-00001' }], sequencia: { atendimento: 0, retirada: 1 } };
  writeFileSync(arquivo, JSON.stringify(semeado));

  // O servidor é parado: o handler de saída chama gravarAgora().
  servidorOcioso.gravarAgora();

  const depois = JSON.parse(readFileSync(arquivo, 'utf8'));
  assert.equal(depois.retiradas.length, 1, 'o seed foi sobrescrito por um processo que não mudou nada');
  limpar();
});

test('processo que mudou algo ainda grava na saída', () => {
  limpar();
  const store = new Store(arquivo);
  store.contato('alguem@s.whatsapp.net');
  store.gravarAgora();
  store.abrirAtendimento('alguem@s.whatsapp.net', 'pedido_do_gerador', 'quero falar com uma pessoa');
  store.gravarAgora();

  const depois = JSON.parse(readFileSync(arquivo, 'utf8'));
  assert.equal(depois.atendimentos.length, 1);
  assert.equal(depois.atendimentos[0].id, 'AT-00001');
  limpar();
});
