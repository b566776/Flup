import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Resposta } from '../src/ai/answer.js';
import type { Classificacao } from '../src/ai/classify.js';
import { atender, type Dependencias } from '../src/flows/gerador.js';
import { Store } from '../src/store.js';

function montar(opcoes: { resposta?: Resposta; classificacao?: Classificacao | null } = {}) {
  const store = new Store(null);
  const deps: Dependencias = {
    store,
    nomeBot: 'Giro',
    responder: async () => opcoes.resposta ?? { tipo: 'humano', motivo: 'sem_base' },
    classificar: async () => (opcoes.classificacao === undefined ? null : opcoes.classificacao),
  };
  const enviar = (texto?: string, imagem?: boolean) =>
    atender({ jid: 'gerador@s.whatsapp.net', texto, imagem: imagem ? { buffer: Buffer.from('x'), mime: 'image/jpeg' } : undefined }, deps);
  return { store, enviar };
}

test('pede consentimento antes de tudo e só segue com SIM', async () => {
  const { enviar, store } = montar();
  const [primeira] = await enviar('caixa de pizza vai?');
  assert.match(primeira, /Você concorda/);
  const [recusa] = await enviar('talvez');
  assert.match(recusa, /não guardo nada/);
  const respostas = await enviar('sim');
  assert.match(respostas.at(-1)!, /Como posso ajudar/);
  assert.equal(store.contato('gerador@s.whatsapp.net').consentiu, true);
});

test('dúvida sem fonte abre atendimento humano e o bot fica quieto depois', async () => {
  const { enviar, store } = montar();
  await enviar('oi');
  await enviar('sim');
  const [msg] = await enviar('posso jogar remédio vencido no reciclável?');
  assert.match(msg, /prefiro não chutar/);
  assert.equal(store.listarAtendimentos('aberto').length, 1);
  assert.deepEqual(await enviar('alô?'), []);
  const at = store.listarAtendimentos('aberto')[0];
  assert.equal(at.mensagens.at(-1)!.texto, 'alô?');
});

test('pedido de retirada: foto, confirmação, volume, endereço, janela, protocolo', async () => {
  const { enviar, store } = montar({ classificacao: { tipo: 'Plástico', descricao: 'garrafas PET', confianca: 'alta' } });
  await enviar('oi');
  await enviar('sim');
  assert.match((await enviar('2'))[0], /foto/);
  assert.match((await enviar(undefined, true))[0], /garrafas PET/);
  assert.match((await enviar('1'))[0], /Quanto material/);
  assert.match((await enviar('2'))[0], /endereço/);
  assert.match((await enviar('QR 210 Conjunto 3 Casa 12'))[0], /melhor horário/);
  const [final] = await enviar('1');
  assert.match(final, /RT-00001/);

  const [r] = store.listarRetiradas();
  assert.equal(r.tipo, 'Plástico');
  assert.equal(r.classificadoPorIA, true);
  assert.equal(r.confirmadoPeloGerador, true);
  assert.equal(r.status, 'aguardando_coordenador');
});

test('gerador corrige a IA escolhendo o tipo na lista', async () => {
  const { enviar, store } = montar({ classificacao: { tipo: 'Vidro', descricao: 'potes', confianca: 'baixa' } });
  await enviar('oi');
  await enviar('sim');
  await enviar('2');
  await enviar(undefined, true);
  assert.match((await enviar('2'))[0], /Qual é o material/);
  await enviar('4'); // Metal
  await enviar('1');
  await enviar('Rua 5, 100');
  await enviar('3');
  const [r] = store.listarRetiradas();
  assert.equal(r.tipo, 'Metal');
  assert.equal(r.classificadoPorIA, false);
});

test('menu volta de qualquer etapa', async () => {
  const { enviar } = montar();
  await enviar('oi');
  await enviar('sim');
  await enviar('2');
  assert.match((await enviar('menu'))[0], /Como posso ajudar/);
});
