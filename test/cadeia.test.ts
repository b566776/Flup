import assert from 'node:assert/strict';
import test from 'node:test';
import { atender, type Dependencias } from '../src/flows/gerador.js';
import { distanciaM, type Embalagem, type PontoEntrega } from '../src/pontos.js';
import { avisoDoLote, geradoresDoLote, trilha, trilhaEmTexto } from '../src/rastreio.js';
import { ErroDeRegra, Store } from '../src/store.js';

const PONTO: PontoEntrega = {
  id: 'PEV-T-01',
  nome: 'Container de teste',
  endereco: 'Rua de teste',
  lat: -15.827,
  lng: -47.929,
  raioM: 60,
  resina: 'PET',
  material: 'Plástico',
  tag: 'E280-TESTE',
  cooperativa: 'Cooperativa de teste',
};
const EMBALAGENS: Embalagem[] = [
  { codigo: '2000000000015', item: 'Garrafa PET 2 L', resina: 'PET', gramas: 45 },
  { codigo: '2000000000039', item: 'Tampa de garrafa', resina: 'PP', gramas: 2 },
];
/** ~1,1 km ao norte do ponto. */
const LONGE = { lat: -15.817, lng: -47.929 };
const PERTO = { lat: -15.82702, lng: -47.92905 };

function montar() {
  const store = new Store(null);
  const deps: Dependencias = {
    store,
    nomeBot: 'Giro',
    responder: async () => ({ tipo: 'humano', motivo: 'sem_base' }),
    classificar: async () => null,
    pontos: [PONTO],
    embalagens: EMBALAGENS,
  };
  const de = (jid: string) => (texto?: string, local?: { lat: number; lng: number }) => atender({ jid, texto, local }, deps);
  return { store, deps, de };
}

async function comConsentimento(enviar: (t?: string) => Promise<string[]>) {
  await enviar('oi');
  await enviar('sim');
}

/** Pede uma retirada de plástico completa e devolve o protocolo. */
async function pedirRetirada(enviar: (t?: string) => Promise<string[]>): Promise<string> {
  await comConsentimento(enviar);
  await enviar('2');
  await enviar('pular');
  await enviar('1'); // Plástico
  await enviar('1');
  await enviar('QNN 18 conjunto D casa 3');
  const [ok] = await enviar('1');
  return /RT-\d{5}/.exec(ok!)![0];
}

test('cerca: haversine dá a distância em metros', () => {
  assert.equal(distanciaM(PONTO.lat, PONTO.lng, PONTO.lat, PONTO.lng), 0);
  const d = distanciaM(PONTO.lat, PONTO.lng, LONGE.lat, LONGE.lng);
  assert.ok(d > 1000 && d < 1200, `esperava ~1,1 km, deu ${d} m`);
});

test('a cadeia anda na ordem e recusa pular etapa', () => {
  const { store } = montar();
  const r = store.criarRetirada({ jid: 'a@web.local', endereco: 'x', tipo: 'Plástico', descricao: 'x', classificadoPorIA: false, confirmadoPeloGerador: true, volume: 'v', janela: 'j' });

  assert.throws(() => store.registrarColeta(r.protocolo, 0), ErroDeRegra);
  const lote = store.abrirLote({ material: 'Plástico', resina: 'PET', cooperativa: 'C', processo: 'completo', tag: 'T1' });
  // Sem coleta não entra no bag: ninguém pesou.
  assert.throws(() => store.colocarRetiradaNoLote(r.protocolo, lote.id), /ainda não foi recolhido/);

  store.registrarColeta(r.protocolo, 12);
  assert.throws(() => store.registrarColeta(r.protocolo, 12), /já foi recolhido/);
  store.colocarRetiradaNoLote(r.protocolo, lote.id);
  assert.equal(store.lote(lote.id)!.pesoKg, 12);

  assert.throws(() => store.registrarEvento(lote.id, 'pellet'), /próxima etapa .* é triagem/);
  assert.throws(() => store.definirDestino(lote.id, { tipo: 'aterro', motivo: 'x' }), /Feche o bag/);
  for (const e of ['triagem', 'lavagem', 'trituracao', 'extrusao', 'pellet'] as const) store.registrarEvento(lote.id, e);
  assert.equal(store.lote(lote.id)!.status, 'industrializado');

  assert.throws(() => store.definirDestino(lote.id, { tipo: 'industria', empresa: 'X' }), /empresa e UF/);
  store.definirDestino(lote.id, { tipo: 'industria', empresa: 'Recicladora · Anápolis', uf: 'go' });
  assert.equal(store.lote(lote.id)!.destino!.uf, 'GO');
  assert.throws(() => store.definirDestino(lote.id, { tipo: 'aterro', motivo: 'x' }), /já tem destino/);

  const t = trilha(store, r.protocolo)!;
  assert.ok(t.etapas.every((e) => e.feito));
  assert.match(t.etapas.at(-1)!.detalhe, /saiu do DF/);
});

test('metal não passa por extrusão nem pellet', () => {
  const { store } = montar();
  const r = store.criarRetirada({ jid: 'a@web.local', endereco: 'x', tipo: 'Metal', descricao: 'x', classificadoPorIA: false, confirmadoPeloGerador: true, volume: 'v', janela: 'j' });
  store.registrarColeta(r.protocolo, 10);
  const lote = store.abrirLote({ material: 'Metal', cooperativa: 'C', processo: 'completo', tag: 'T' });
  store.colocarRetiradaNoLote(r.protocolo, lote.id);
  store.registrarEvento(lote.id, 'triagem');
  assert.deepEqual(trilha(store, r.protocolo)!.etapas.map((e) => e.etapa), ['pedido', 'coleta', 'bag', 'triagem', 'destino']);
  assert.throws(() => store.registrarEvento(lote.id, 'lavagem'), /todas as etapas/);
});

test('cooperativa de entrada e saída: o rastreio não inventa as etapas do meio', () => {
  const { store } = montar();
  const r = store.criarRetirada({ jid: 'a@web.local', endereco: 'x', tipo: 'Papel e papelão', descricao: 'x', classificadoPorIA: false, confirmadoPeloGerador: true, volume: 'v', janela: 'j' });
  store.registrarColeta(r.protocolo, 5);
  const lote = store.abrirLote({ material: 'Papel e papelão', cooperativa: 'Sol Nascente', processo: 'entrada_saida', tag: 'T' });
  store.colocarRetiradaNoLote(r.protocolo, lote.id);
  assert.throws(() => store.registrarEvento(lote.id, 'triagem'), /só entrada e saída/);
  store.fecharLote(lote.id);

  const etapas = trilha(store, r.protocolo)!.etapas.map((e) => e.etapa);
  assert.deepEqual(etapas, ['pedido', 'coleta', 'bag', 'processamento', 'destino']);
});

test('aterro aparece na trilha e no aviso, com o motivo', () => {
  const { store } = montar();
  const r = store.criarRetirada({ jid: 'a@web.local', endereco: 'x', tipo: 'Misturado', descricao: 'x', classificadoPorIA: false, confirmadoPeloGerador: true, volume: 'v', janela: 'j' });
  store.registrarColeta(r.protocolo, 5);
  const lote = store.abrirLote({ material: 'Misturado', cooperativa: 'C', processo: 'completo', tag: 'T' });
  store.colocarRetiradaNoLote(r.protocolo, lote.id);
  store.registrarEvento(lote.id, 'triagem');
  store.definirDestino(lote.id, { tipo: 'aterro', motivo: 'sujo de comida' });

  const ultima = trilha(store, r.protocolo)!.etapas.at(-1)!;
  assert.equal(ultima.alerta, true);
  assert.match(avisoDoLote(store.lote(lote.id)!, 'destino', [r.protocolo])!, /aterro.*sujo de comida/);
});

test('descarte em ponto: fora da cerca recusa, dentro registra com o peso do código de barras', async () => {
  const { store, de } = montar();
  const enviar = de('pessoa@web.local');
  await comConsentimento(enviar);

  const [pede] = await enviar('DESCARTE PEV-T-01');
  assert.match(pede!, /mande sua localização/);
  const [fora] = await enviar(undefined, LONGE);
  assert.match(fora!, /1,1 km de \*Container de teste\*/);
  assert.equal(store.listarDescartes().length, 0);

  const [dentro] = await enviar(undefined, PERTO);
  assert.match(dentro!, /Localização conferida/);

  // Tampa é PP e o container é de PET: não registra.
  const [errado] = await enviar('2000000000039');
  assert.match(errado!, /é de PP/);
  assert.equal(store.listarDescartes().length, 0);

  const [ok] = await enviar('2000 0000 0001 5');
  assert.match(ok!, /DC-00001/);
  const d = store.descarte('DC-00001')!;
  assert.equal(d.gramas, 45);
  assert.ok(d.distanciaM <= PONTO.raioM);
});

test('container recolhido: 45 g aparecem como parte de um bag de muitos quilos', async () => {
  const { store, de } = montar();
  const enviar = de('pessoa@web.local');
  await comConsentimento(enviar);
  await enviar('DESCARTE PEV-T-01');
  await enviar(undefined, PERTO);
  await enviar('2000000000015');

  const lote = store.abrirLote({ material: 'Plástico', resina: 'PET', cooperativa: 'C', processo: 'completo', tag: 'T' });
  store.coletarPonto(PONTO.id, 380, lote.id);
  assert.equal(store.lote(lote.id)!.pesoKg, 380);
  assert.equal(geradoresDoLote(store, store.lote(lote.id)!).size, 1);

  const texto = trilhaEmTexto(trilha(store, 'DC-00001', [PONTO])!);
  assert.match(texto, /Sua parte: 45 g dos 380 kg/);
});

test('acompanhar pelo WhatsApp mostra só os protocolos da própria pessoa', async () => {
  const { de } = montar();
  const ana = de('ana@web.local');
  const bia = de('bia@web.local');
  const protocolo = await pedirRetirada(ana);

  const [minha] = await ana('acompanhar');
  assert.match(minha!, new RegExp(`\\*${protocolo}\\*`));
  assert.match(minha!, /○ A cooperativa recolheu e pesou/);

  await comConsentimento(bia);
  const [alheia] = await bia(protocolo);
  assert.match(alheia!, /Não encontrei/);
  assert.doesNotMatch(alheia!, /QNN/);
});
