import assert from 'node:assert/strict';
import { test } from 'node:test';
import { responderComFonte, type Modelo } from '../src/ai/answer.js';
import { BaseDeRegras } from '../src/rules/search.js';

const base = BaseDeRegras.carregar();
const opcoes = { nomeBot: 'Giro', pontuacaoMinima: 2 };

test('busca acha a regra da caixa de pizza', () => {
  const [primeira] = base.buscar('caixa de pizza engordurada vai no reciclável?');
  assert.equal(primeira.regra.id, 'R02');
});

test('pergunta fora da base vai para humano sem chamar a IA', async () => {
  let chamou = false;
  const modelo: Modelo = async () => {
    chamou = true;
    return {};
  };
  const r = await responderComFonte('qual o horário do jogo do Flamengo?', base, modelo, opcoes);
  assert.deepEqual(r, { tipo: 'humano', motivo: 'sem_base' });
  assert.equal(chamou, false);
});

test('resposta com citação válida sai com o trecho da base', async () => {
  const modelo: Modelo = async () => ({ resposta: 'A parte limpa vai, a engordurada não.', regras_citadas: ['R02'] });
  const r = await responderComFonte('caixa de pizza vai no reciclável?', base, modelo, opcoes);
  assert.equal(r.tipo, 'respondida');
  if (r.tipo === 'respondida') {
    assert.match(r.texto, /Fonte:/);
    assert.ok(r.texto.includes(base.porId('R02')!.texto), 'o trecho citado vem da base, não da IA');
  }
});

test('resposta sem citação é descartada', async () => {
  const modelo: Modelo = async () => ({ resposta: 'Pode jogar tudo junto.', regras_citadas: [] });
  const r = await responderComFonte('caixa de pizza vai no reciclável?', base, modelo, opcoes);
  assert.deepEqual(r, { tipo: 'humano', motivo: 'citacao_invalida' });
});

test('citação inventada ou de regra que não foi enviada é descartada', async () => {
  const modelo: Modelo = async () => ({ resposta: 'Sim.', regras_citadas: ['R02', 'R99'] });
  const r = await responderComFonte('caixa de pizza vai no reciclável?', base, modelo, opcoes);
  assert.deepEqual(r, { tipo: 'humano', motivo: 'citacao_invalida' });
});

test('IA que diz não saber vai para humano', async () => {
  const modelo: Modelo = async () => ({ resposta: '', regras_citadas: [], sem_resposta: true });
  const r = await responderComFonte('caixa de pizza vai no reciclável?', base, modelo, opcoes);
  assert.deepEqual(r, { tipo: 'humano', motivo: 'ia_sem_resposta' });
});

test('erro da IA vai para humano', async () => {
  const modelo: Modelo = async () => {
    throw new Error('timeout');
  };
  const r = await responderComFonte('caixa de pizza vai no reciclável?', base, modelo, opcoes);
  assert.deepEqual(r, { tipo: 'humano', motivo: 'erro_ia' });
});
