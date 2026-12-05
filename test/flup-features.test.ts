import assert from 'node:assert/strict';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import {
  CERTIFICADORA_PADRAO,
  criarEventoTrilha,
  verificarIntegridade,
  type EventoTrilha,
} from '../src/auditoria.js';
import { calcularEsg, gerarRelatorioEsgMarkdown } from '../src/esg.js';
import { atender, type Dependencias } from '../src/flows/gerador.js';
import { extrairLocalizacao, REGIAO_NAO_INFORMADA } from '../src/localizacao.js';
import { iniciarHttpMcp, type Envio } from '../src/mcp/server.js';
import { formatarPesoContribuicao } from '../src/rastreio.js';
import { BaseDeRegras } from '../src/rules/search.js';
import { Store, type Lote, type Produto, type Retirada } from '../src/store.js';
import { registrarPainelWeb } from '../src/web/panel.js';

function criarStoreComDados(dados: {
  retiradas?: Retirada[];
  lotes?: Lote[];
  produtos?: Produto[];
  trilha?: EventoTrilha[];
}): Store {
  const arquivo = join(tmpdir(), `flup-test-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(
    arquivo,
    JSON.stringify({
      contatos: {},
      atendimentos: [],
      retiradas: dados.retiradas ?? [],
      lotes: dados.lotes ?? [],
      produtos: dados.produtos ?? [],
      trilha: dados.trilha ?? [],
      sequencia: { atendimento: 0, retirada: dados.retiradas?.length ?? 0 },
    }),
  );
  const store = new Store(arquivo);
  if (existsSync(arquivo)) unlinkSync(arquivo);
  // Desliga gravação em disco após carregar o snapshot inicial.
  (store as unknown as { arquivo: string | null }).arquivo = null;
  return store;
}

function montarBot(store = new Store(null)) {
  const deps: Dependencias = {
    store,
    nomeBot: 'Flup',
    responder: async () => ({ tipo: 'humano', motivo: 'sem_base' }),
    classificar: async () => null,
  };
  const enviar = (texto?: string) => atender({ jid: 'gerador@s.whatsapp.net', texto }, deps);
  return { store, deps, enviar };
}

test('FLUP-01: opção 4 e atalho rastrear no bot devolvem etapas, lote e contribuição em g/kg', async () => {
  const retiradaGramas: Retirada = {
    protocolo: 'RT-00001',
    jid: 'gerador@s.whatsapp.net',
    endereco: 'QNM 34, Ceilândia - 72210-340',
    cep: '72210-340',
    regiao: 'Ceilândia',
    tipo: 'Plástico',
    descricao: 'Plástico',
    classificadoPorIA: false,
    confirmadoPeloGerador: true,
    volume: 'Até 2 sacos',
    janela: 'Manhã (8h às 12h)',
    status: 'concluida',
    criadoEm: '2026-06-01T10:00:00.000Z',
    concluidaEm: '2026-06-02T10:00:00.000Z',
    pesoKg: 0.4,
    lote: 'LT-0001',
  };
  const retiradaQuilos: Retirada = {
    ...retiradaGramas,
    protocolo: 'RT-00002',
    pesoKg: 5,
  };
  const lote: Lote = {
    id: 'LT-0001',
    material: 'Plástico',
    pesoKg: 100,
    protocolos: ['RT-00001', 'RT-00002'],
    cooperativa: 'Cooperativa FLUP · Ceilândia',
    status: 'industrializado',
    criadoEm: '2026-06-05T10:00:00.000Z',
    industrializadoEm: '2026-06-25T10:00:00.000Z',
  };
  const produto: Produto = {
    id: 'PR-01',
    nome: 'Banco de jardim reciclado',
    fabricante: 'EcoPlast DF',
    categoria: 'Mobiliário',
    material: 'Plástico',
    descricao: 'Banco feito com PET e PEAD reciclados',
    foto: '/img/produtos/banco.jpg',
    fotoFonte: 'https://example.com',
    fotoAutor: 'Autor',
    fotoLicenca: 'CC BY',
    lotes: ['LT-0001'],
    pesoKgUsado: 100,
    unidades: 5,
    criadoEm: '2026-07-01T10:00:00.000Z',
  };

  const store = criarStoreComDados({ retiradas: [retiradaGramas, retiradaQuilos], lotes: [lote], produtos: [produto] });
  const { enviar } = montarBot(store);

  await enviar('Oi');
  const [, menu] = await enviar('SIM');
  assert.match(menu, /4\. Acompanhar meu descarte/);

  // Fluxo via opção 4
  const [pedeProto] = await enviar('4');
  assert.match(pedeProto, /protocolo/i);

  const [r1] = await enviar('RT-00001');
  assert.match(r1, /RT-00001/);
  assert.match(r1, /LT-0001/);
  assert.match(r1, /Banco de jardim reciclado/);
  assert.match(r1, /400 g/);
  assert.match(r1, /0\.4%/);

  // Protocolo inexistente
  const [inexistente] = await enviar('RT-99999');
  assert.match(inexistente, /Não encontrei/i);
  assert.match(inexistente, /menu/i);

  // Atalho direto rastrear RT-00002 (contribuição >= 1 kg) e com pontuação ("rastrear: RT-00001")
  const [r2] = await enviar('rastrear RT-00002');
  assert.match(r2, /RT-00002/);
  assert.match(r2, /5 kg/);
  assert.match(r2, /5%/);

  await enviar('menu');
  const [rPont] = await enviar('rastrear: RT-00001');
  assert.match(rPont, /RT-00001/);
  assert.match(rPont, /400 g/);

  // Pergunta em texto livre começando com "rastrear " não é sequestrada pelo atalho
  await enviar('menu');
  const [duvidaLivre] = await enviar('rastrear como funciona a coleta seletiva?');
  assert.match(duvidaLivre, /prefiro não chutar/);
  assert.equal(store.contato('gerador@s.whatsapp.net').estado, 'humano');

  // Em atendimento humano, "rastrear: RT-00001" NÃO sequestra a sessão e é registrado no atendimento
  assert.deepEqual(await enviar('rastrear: RT-00001'), []);
  assert.equal(store.contato('gerador@s.whatsapp.net').estado, 'humano');
  const at = store.listarAtendimentos('aberto')[0];
  assert.equal(at.mensagens.at(-1)!.texto, 'rastrear: RT-00001');
});

test('FLUP-01b: formatarRastreioBot omite contribuição quando parte.suaParteKg é 0', async () => {
  const store = criarStoreComDados({
    retiradas: [
      {
        protocolo: 'RT-00001',
        jid: 'gerador@s.whatsapp.net',
        endereco: 'QNM 34, Ceilândia',
        tipo: 'Plástico',
        descricao: 'Plástico',
        classificadoPorIA: false,
        confirmadoPeloGerador: true,
        volume: 'Até 2 sacos',
        janela: 'Manhã (8h às 12h)',
        status: 'concluida',
        criadoEm: '2026-06-01T10:00:00.000Z',
        concluidaEm: '2026-06-02T10:00:00.000Z',
        pesoKg: 2,
        lote: 'LT-0001',
      },
    ],
    lotes: [
      {
        id: 'LT-0001',
        material: 'Plástico',
        pesoKg: 0,
        protocolos: ['RT-00001'],
        cooperativa: 'Cooperativa FLUP · Ceilândia',
        status: 'industrializado',
        criadoEm: '2026-06-05T10:00:00.000Z',
        industrializadoEm: '2026-06-25T10:00:00.000Z',
      },
    ],
    produtos: [
      {
        id: 'PR-01',
        nome: 'Banco reciclado',
        fabricante: 'EcoPlast DF',
        categoria: 'Mobiliário',
        material: 'Plástico',
        descricao: 'Banco',
        foto: '/img/produtos/banco.jpg',
        fotoFonte: 'https://example.com',
        fotoAutor: 'Autor',
        fotoLicenca: 'CC BY',
        lotes: ['LT-0001'],
        pesoKgUsado: 100,
        unidades: 5,
        criadoEm: '2026-07-01T10:00:00.000Z',
      },
    ],
  });
  const { enviar } = montarBot(store);
  await enviar('Oi');
  await enviar('SIM');
  const [msg] = await enviar('rastrear RT-00001');
  assert.match(msg, /Banco reciclado/);
  assert.doesNotMatch(msg, /sua contribuição/i);
  assert.doesNotMatch(msg, /0 g/);
});

test('FLUP-02: código de barras EAN conhecido propõe material e EAN desconhecido preserva código no rascunho', async () => {
  // Caso 1: EAN presente em codigos.json (7894900011517 -> Garrafa PET 2L)
  {
    const { enviar, store } = montarBot();
    await enviar('Oi');
    await enviar('SIM');
    await enviar('2');
    const [proposta] = await enviar('7894900011517');
    assert.match(proposta, /7894900011517/);
    assert.match(proposta, /Garrafa PET 2L/);
    assert.match(proposta, /Plástico/);

    await enviar('1'); // Sim, confirma
    await enviar('1'); // Volume
    await enviar('QNM 34 casa 12, Ceilândia - 72210-340');
    await enviar('1'); // Janela

    const [ret] = store.listarRetiradas();
    assert.equal(ret.tipo, 'Plástico');
    assert.equal(ret.codigoBarras, '7894900011517');
    assert.equal(ret.confirmadoPeloGerador, true);
  }

  // Caso 2: EAN desconhecido mantém codigoBarras no rascunho e vai para retirada_tipo
  {
    const { enviar, store } = montarBot();
    await enviar('Oi');
    await enviar('SIM');
    await enviar('2');
    const msgs = await enviar('7890000999999');
    assert.match(msgs[0], /Não encontrei/i);
    assert.match(msgs[1], /Qual é o material/);

    await enviar('4'); // Metal
    await enviar('2'); // Volume
    await enviar('CSB 6 lote 4, Taguatinga');
    await enviar('2'); // Janela

    const [ret] = store.listarRetiradas();
    assert.equal(ret.tipo, 'Metal');
    assert.equal(ret.codigoBarras, '7890000999999');
    assert.equal(ret.regiao, 'Taguatinga');
  }
});

test('FLUP-03: extração de CEP e Região Administrativa do DF sem etapa extra no fluxo', async () => {
  assert.deepEqual(extrairLocalizacao('QNM 34 conjunto H casa 12 - 72210-340'), {
    cep: '72210-340',
    regiao: 'Ceilândia',
  });
  assert.deepEqual(extrairLocalizacao('CSB 6 lote 4, Taguatinga'), {
    regiao: 'Taguatinga',
  });
  assert.deepEqual(extrairLocalizacao('QR 418 conjunto 7, Samambaia 72323418'), {
    cep: '72323-418',
    regiao: 'Samambaia',
  });
  assert.deepEqual(extrairLocalizacao('Rua 5, 100'), {});

  // Integração no fluxo: endereço sem CEP/RA omite cep/regiao; ESG agrupa como Não informada
  const { enviar, store } = montarBot();
  await enviar('Oi');
  await enviar('SIM');
  await enviar('2');
  await enviar('pular');
  await enviar('1'); // Plástico
  await enviar('1'); // Volume
  await enviar('Rua 5, 100');
  await enviar('1'); // Janela

  const [r] = store.listarRetiradas();
  assert.equal(r.cep, undefined);
  assert.equal(r.regiao, undefined);
});

test('FLUP-04: cálculo ESG soma apenas retiradas pesadas, calcula CO₂ por material e trata base vazia sem NaN', () => {
  // Base vazia: tudo zero, sem NaN
  const vazio = calcularEsg({ retiradas: [], lotes: [], produtos: [], trilha: [] });
  assert.equal(vazio.totalPesadoKg, 0);
  assert.equal(vazio.co2EvitadoKg, 0);
  assert.equal(vazio.governanca.percentualLotesCertificados, 0);
  assert.equal(Number.isNaN(vazio.co2EvitadoKg), false);
  assert.equal(Number.isNaN(vazio.governanca.percentualLotesCertificados), false);

  const retiradas: Retirada[] = [
    {
      protocolo: 'RT-00001',
      jid: 'a@exemplo.local',
      endereco: 'QNM 34, Ceilândia - 72210-340',
      cep: '72210-340',
      regiao: 'Ceilândia',
      tipo: 'Plástico',
      descricao: 'Plástico',
      classificadoPorIA: false,
      confirmadoPeloGerador: true,
      volume: '3 a 5 sacos',
      janela: 'Manhã (8h às 12h)',
      status: 'concluida',
      criadoEm: '2026-06-01T10:00:00.000Z',
      concluidaEm: '2026-06-02T10:00:00.000Z',
      pesoKg: 10, // 10 * 1.5 = 15 kg CO2
    },
    {
      protocolo: 'RT-00002',
      jid: 'b@exemplo.local',
      endereco: 'Rua sem RA, 100',
      tipo: 'Metal',
      descricao: 'Metal',
      classificadoPorIA: false,
      confirmadoPeloGerador: true,
      volume: 'Até 2 sacos',
      janela: 'Tarde (13h às 17h)',
      status: 'concluida',
      criadoEm: '2026-06-01T11:00:00.000Z',
      concluidaEm: '2026-06-02T11:00:00.000Z',
      pesoKg: 5, // 5 * 4.0 = 20 kg CO2
    },
    {
      protocolo: 'RT-00003',
      jid: 'c@exemplo.local',
      endereco: 'CSB 6, Taguatinga',
      regiao: 'Taguatinga',
      tipo: 'Plástico',
      descricao: 'Plástico',
      classificadoPorIA: false,
      confirmadoPeloGerador: true,
      volume: 'Mais de 5 sacos ou volume grande',
      janela: 'Qualquer horário',
      status: 'aguardando_coordenador', // NÃO pesada — não entra no total nem em regioesAtendidas!
      criadoEm: '2026-06-03T10:00:00.000Z',
    },
    {
      protocolo: 'RT-00004',
      jid: 'legado@exemplo.local',
      endereco: 'QR 418 conjunto 7, Samambaia', // registro legado sem campo regiao
      tipo: 'Papel e papelão',
      descricao: 'Papel e papelão',
      classificadoPorIA: false,
      confirmadoPeloGerador: true,
      volume: 'Até 2 sacos',
      janela: 'Manhã (8h às 12h)',
      status: 'concluida',
      criadoEm: '2026-06-04T10:00:00.000Z',
      concluidaEm: '2026-06-05T10:00:00.000Z',
      pesoKg: 10, // 10 * 0.9 = 9 kg CO2
    },
    {
      protocolo: 'RT-00005',
      jid: 'cancelado@exemplo.local',
      endereco: 'QE 30, Guará',
      regiao: 'Guará',
      tipo: 'Vidro',
      descricao: 'Vidro',
      classificadoPorIA: false,
      confirmadoPeloGerador: true,
      volume: 'Até 2 sacos',
      janela: 'Tarde (13h às 17h)',
      status: 'cancelada', // excluída de geradoresUnicos e regioesAtendidas
      criadoEm: '2026-06-04T12:00:00.000Z',
    },
  ];

  const rel = calcularEsg({ retiradas, lotes: [], produtos: [], trilha: [] });
  assert.equal(rel.totalPesadoKg, 25);
  assert.equal(rel.co2EvitadoKg, 44); // 15 + 20 + 9
  assert.equal(rel.social.retiradasConcluidas, 3);
  assert.equal(rel.social.retiradasAguardandoCoordenador, 1);
  assert.equal(rel.social.geradoresUnicos, 4); // a, b, c, legado (exclui cancelado)
  assert.equal(rel.social.regioesAtendidas, 2); // Ceilândia e Samambaia (exclui Não informada, aguardando e cancelada)

  const regCeilandia = rel.porRegiao.find((r) => r.regiao === 'Ceilândia');
  const regSamambaia = rel.porRegiao.find((r) => r.regiao === 'Samambaia');
  const regNaoInf = rel.porRegiao.find((r) => r.regiao === REGIAO_NAO_INFORMADA);
  assert.ok(regCeilandia);
  assert.equal(regCeilandia.pesoKg, 10);
  assert.equal(regCeilandia.co2EvitadoKg, 15);
  assert.ok(regSamambaia);
  assert.equal(regSamambaia.pesoKg, 10);
  assert.equal(regSamambaia.co2EvitadoKg, 9);
  assert.ok(regNaoInf);
  assert.equal(regNaoInf.pesoKg, 5);
  assert.equal(regNaoInf.co2EvitadoKg, 20);

  const md = gerarRelatorioEsgMarkdown(rel);
  assert.match(md, /Relatório ESG/);
  assert.match(md, /Ceilândia/);
  assert.match(md, /44 kg CO₂e/);
});

test('FLUP-05: cadeia SHA-256 detecta adulteração e POST /api/lotes/:id/certificar respeita regras', async () => {
  // Teste unitário de integridade e detecção de adulteração
  const ev0 = criarEventoTrilha(undefined, {
    tipo: 'retirada_criada',
    referenciaId: 'RT-00001',
    resumo: 'Plástico · Até 2 sacos',
    timestamp: '2026-06-01T10:00:00.000Z',
  });
  const ev1 = criarEventoTrilha(ev0, {
    tipo: 'lote_criado',
    referenciaId: 'LT-0001',
    resumo: 'Fardo Plástico · 50 kg',
    timestamp: '2026-06-05T10:00:00.000Z',
  });
  assert.equal(verificarIntegridade([ev0, ev1]).valida, true);

  const adulterada = [ev0, { ...ev1, resumo: 'Fardo adulterado · 500 kg' }];
  const resAdulterada = verificarIntegridade(adulterada);
  assert.equal(resAdulterada.valida, false);
  assert.equal(resAdulterada.erroNoIndice, 1);

  // Teste de API REST com Express
  const store = criarStoreComDados({
    lotes: [
      {
        id: 'LT-0001',
        material: 'Plástico',
        pesoKg: 80,
        protocolos: ['RT-00001'],
        cooperativa: 'Cooperativa FLUP · Ceilândia',
        status: 'enfardado',
        criadoEm: '2026-06-05T10:00:00.000Z',
      },
      {
        id: 'LT-0002',
        material: 'Metal',
        pesoKg: 20,
        protocolos: ['RT-00002'],
        cooperativa: 'Cooperativa FLUP · Ceilândia',
        status: 'em_triagem',
        criadoEm: '2026-06-06T10:00:00.000Z',
      },
    ],
    trilha: [ev0, ev1],
  });

  const base = BaseDeRegras.carregar();
  const nucleo = {
    store,
    base,
    responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
    deps: {
      store,
      nomeBot: 'Flup',
      responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
      classificar: async () => null,
    },
  };
  const whatsapp: Envio = { conectado: false, numero: null, enviar: async () => undefined };

  const app = express();
  app.use(express.json());
  registrarPainelWeb(app, nucleo, whatsapp);

  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const url = (p: string) => `http://127.0.0.1:${port}${p}`;

    // Lote inexistente -> 404
    const r404 = await fetch(url('/api/lotes/LT-9999/certificar'), { method: 'POST' });
    assert.equal(r404.status, 404);

    // Lote em_triagem -> 409
    const r409 = await fetch(url('/api/lotes/LT-0002/certificar'), { method: 'POST' });
    assert.equal(r409.status, 409);

    // Lote enfardado -> 200 com selo ONG Amigos da Vida e cadeia válida
    const r200 = await fetch(url('/api/lotes/LT-0001/certificar'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(r200.status, 200);
    const body = (await r200.json()) as {
      ok: boolean;
      lote: Lote;
      evento: EventoTrilha;
      integridade: { valida: boolean };
    };
    assert.equal(body.ok, true);
    assert.equal(body.lote.certificacao?.certificadora, CERTIFICADORA_PADRAO);
    assert.equal(body.evento.hashAnterior, ev1.hash);
    assert.equal(body.integridade.valida, true);
    assert.equal(verificarIntegridade(store.listarTrilha()).valida, true);

    // Auditoria GET /api/auditoria
    const rAud = await fetch(url('/api/auditoria'));
    assert.equal(rAud.status, 200);
    const aud = (await rAud.json()) as { integridade: { valida: boolean }; totalEventos: number };
    assert.equal(aud.integridade.valida, true);
    assert.equal(aud.totalEventos, 3);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('FLUP-06: POST /api/produtos/:id/avisar inclui contribuição em g/kg e % ou omite se retirada sem peso', async () => {
  assert.equal(formatarPesoContribuicao(0.35), '350 g');
  assert.equal(formatarPesoContribuicao(1), '1 kg');
  assert.equal(formatarPesoContribuicao(2.5), '2.5 kg');

  const store = criarStoreComDados({
    retiradas: [
      {
        protocolo: 'RT-00001',
        jid: 'gerador-gramas@s.whatsapp.net',
        endereco: 'QNM 34, Ceilândia',
        regiao: 'Ceilândia',
        tipo: 'Plástico',
        descricao: 'Plástico',
        classificadoPorIA: false,
        confirmadoPeloGerador: true,
        volume: 'Até 2 sacos',
        janela: 'Manhã (8h às 12h)',
        status: 'concluida',
        criadoEm: '2026-06-01T10:00:00.000Z',
        concluidaEm: '2026-06-02T10:00:00.000Z',
        pesoKg: 0.5,
        lote: 'LT-0001',
      },
      {
        protocolo: 'RT-00002',
        jid: 'gerador-quilos@s.whatsapp.net',
        endereco: 'CSB 6, Taguatinga',
        regiao: 'Taguatinga',
        tipo: 'Plástico',
        descricao: 'Plástico',
        classificadoPorIA: false,
        confirmadoPeloGerador: true,
        volume: '3 a 5 sacos',
        janela: 'Tarde (13h às 17h)',
        status: 'concluida',
        criadoEm: '2026-06-01T11:00:00.000Z',
        concluidaEm: '2026-06-02T11:00:00.000Z',
        pesoKg: 10,
        lote: 'LT-0001',
      },
      {
        protocolo: 'RT-00003',
        jid: 'gerador-sem-peso@s.whatsapp.net',
        endereco: 'QR 418, Samambaia',
        regiao: 'Samambaia',
        tipo: 'Plástico',
        descricao: 'Plástico',
        classificadoPorIA: false,
        confirmadoPeloGerador: true,
        volume: 'Até 2 sacos',
        janela: 'Manhã (8h às 12h)',
        status: 'aguardando_coordenador',
        pesoKg: 99, // retirada não concluída nunca deve entrar na conta de contribuição
        criadoEm: '2026-06-01T12:00:00.000Z',
        lote: 'LT-0001',
      },
    ],
    lotes: [
      {
        id: 'LT-0001',
        material: 'Plástico',
        pesoKg: 50,
        protocolos: ['RT-00001', 'RT-00002', 'RT-00003'],
        cooperativa: 'Cooperativa FLUP · Ceilândia',
        status: 'industrializado',
        criadoEm: '2026-06-05T10:00:00.000Z',
        industrializadoEm: '2026-06-25T10:00:00.000Z',
      },
      {
        id: 'LT-0002',
        material: 'Plástico',
        pesoKg: 50,
        protocolos: ['RT-00002'], // protocolo repetido entre lotes não deve dobrar o peso do gerador
        cooperativa: 'Cooperativa FLUP · Ceilândia',
        status: 'industrializado',
        criadoEm: '2026-06-06T10:00:00.000Z',
        industrializadoEm: '2026-06-26T10:00:00.000Z',
      },
    ],
    produtos: [
      {
        id: 'PR-01',
        nome: 'Lixeira coletiva 60L',
        fabricante: 'EcoPlast DF',
        categoria: 'Utilidades',
        material: 'Plástico',
        descricao: 'Lixeira reciclada',
        foto: '/img/produtos/lixeira.jpg',
        fotoFonte: 'https://example.com',
        fotoAutor: 'Autor',
        fotoLicenca: 'CC BY',
        lotes: ['LT-0001', 'LT-0002'],
        pesoKgUsado: 100,
        unidades: 20,
        criadoEm: '2026-07-01T10:00:00.000Z',
      },
    ],
  });

  const enviadas = new Map<string, string>();
  const whatsapp: Envio = {
    conectado: true,
    numero: '5561999990000',
    enviar: async (jid, texto) => {
      enviadas.set(jid, texto);
    },
  };
  const base = BaseDeRegras.carregar();
  const nucleo = {
    store,
    base,
    responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
    deps: {
      store,
      nomeBot: 'Flup',
      responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
      classificar: async () => null,
    },
  };

  const app = express();
  app.use(express.json());
  registrarPainelWeb(app, nucleo, whatsapp);

  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/produtos/PR-01/avisar`, { method: 'POST' });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { enviados: number; geradores: number; falhas: string[] };
    assert.equal(body.enviados, 3);
    assert.equal(body.falhas.length, 0);

    const msgGramas = enviadas.get('gerador-gramas@s.whatsapp.net')!;
    assert.match(msgGramas, /500 g/);
    assert.match(msgGramas, /0\.5%/);

    const msgQuilos = enviadas.get('gerador-quilos@s.whatsapp.net')!;
    assert.match(msgQuilos, /10 kg/);
    assert.match(msgQuilos, /10%/);

    const msgSemPeso = enviadas.get('gerador-sem-peso@s.whatsapp.net')!;
    assert.doesNotMatch(msgSemPeso, /Sua contribuição/);
    assert.doesNotMatch(msgSemPeso, /%/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('MCP e endpoints REST expõem relatorio_esg, consultar_auditoria e relatório Markdown', async () => {
  const store = criarStoreComDados({
    retiradas: [
      {
        protocolo: 'RT-00001',
        jid: 'g1@exemplo.local',
        endereco: 'QNM 34, Ceilândia - 72210-340',
        cep: '72210-340',
        regiao: 'Ceilândia',
        tipo: 'Plástico',
        descricao: 'Plástico',
        classificadoPorIA: false,
        confirmadoPeloGerador: true,
        volume: '3 a 5 sacos',
        janela: 'Manhã (8h às 12h)',
        status: 'concluida',
        criadoEm: '2026-06-01T10:00:00.000Z',
        concluidaEm: '2026-06-02T10:00:00.000Z',
        pesoKg: 12,
      },
    ],
  });
  const base = BaseDeRegras.carregar();
  const nucleo = {
    store,
    base,
    responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
    deps: {
      store,
      nomeBot: 'Flup',
      responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
      classificar: async () => null,
    },
  };
  const whatsapp: Envio = { conectado: false, numero: null, enviar: async () => undefined };
  const token = 'test-flup-token';
  const server = iniciarHttpMcp(nucleo, whatsapp, 0, token);

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // REST /api/esg e /api/esg/relatorio
    const esgRes = await fetch(`${baseUrl}/api/esg`);
    assert.equal(esgRes.status, 200);
    const esg = (await esgRes.json()) as { totalPesadoKg: number; co2EvitadoKg: number };
    assert.equal(esg.totalPesadoKg, 12);
    assert.equal(esg.co2EvitadoKg, 18);

    const mdRes = await fetch(`${baseUrl}/api/esg/relatorio`);
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.match(mdText, /# Relatório ESG/);
    assert.match(mdText, /Ceilândia/);

    // MCP tools/call relatorio_esg
    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'relatorio_esg', arguments: {} },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpJson = (await mcpRes.json()) as { result: { content: Array<{ text: string }> } };
    const payload = JSON.parse(mcpJson.result.content[0].text) as { totalPesadoKg: number; co2EvitadoKg: number };
    assert.equal(payload.totalPesadoKg, 12);
    assert.equal(payload.co2EvitadoKg, 18);

    // MCP tools/call consultar_auditoria
    const audMcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'consultar_auditoria', arguments: {} },
      }),
    });
    assert.equal(audMcpRes.status, 200);
    const audMcpJson = (await audMcpRes.json()) as { result: { content: Array<{ text: string }> } };
    const audPayload = JSON.parse(audMcpJson.result.content[0].text) as { integridade: { valida: boolean } };
    assert.equal(audPayload.integridade.valida, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('App Cidadão (Scanner): identifica EAN/foto e registra descarte confirmado na trilha SHA-256', async () => {
  const store = criarStoreComDados({});
  const base = BaseDeRegras.carregar();
  const nucleo = {
    store,
    base,
    responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
    deps: {
      store,
      nomeBot: 'Flup',
      responder: async () => ({ tipo: 'humano' as const, motivo: 'sem_base' as const }),
      classificar: async () => ({ tipo: 'Plástico' as const, descricao: 'garrafa PET transparente', confianca: 'alta' as const }),
    },
  };
  const whatsapp: Envio = { conectado: false, numero: null, enviar: async () => undefined };

  const app = express();
  app.use(express.json());
  registrarPainelWeb(app, nucleo, whatsapp);

  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const url = (p: string) => `http://127.0.0.1:${port}${p}`;

    // Catálogo de códigos
    const codRes = await fetch(url('/api/codigos'));
    assert.equal(codRes.status, 200);
    const codBody = (await codRes.json()) as { total: number; codigos: Array<{ ean: string }> };
    assert.ok(codBody.total >= 5);

    // Identificar EAN conhecido (não grava ainda)
    const idOk = await fetch(url('/api/scanner/identificar'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ean: '7894900011517' }),
    });
    assert.equal(idOk.status, 200);
    const idOkBody = (await idOk.json()) as { encontrado: boolean; tipo: string; resina: string };
    assert.equal(idOkBody.encontrado, true);
    assert.equal(idOkBody.tipo, 'Plástico');
    assert.match(idOkBody.resina, /PET/);
    assert.equal(store.listarRetiradas().length, 0);

    // Identificar EAN desconhecido e inválido
    const idDesc = await fetch(url('/api/scanner/identificar'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ean: '7899999999999' }),
    });
    assert.equal(idDesc.status, 200);
    assert.equal(((await idDesc.json()) as { encontrado: boolean }).encontrado, false);

    const idBad = await fetch(url('/api/scanner/identificar'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ean: '123' }),
    });
    assert.equal(idBad.status, 400);

    // Identificar foto via classificador
    const idFoto = await fetch(url('/api/scanner/identificar'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imagemDataUrl: 'data:image/jpeg;base64,Zm90bw==' }),
    });
    assert.equal(idFoto.status, 200);
    const idFotoBody = (await idFoto.json()) as { encontrado: boolean; tipo: string; classificadoPorIA: boolean };
    assert.equal(idFotoBody.encontrado, true);
    assert.equal(idFotoBody.tipo, 'Plástico');
    assert.equal(idFotoBody.classificadoPorIA, true);

    // Rejeitar Não reciclável e endereço curto
    const rNaoRec = await fetch(url('/api/scanner/descarte'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tipo: 'Não reciclável', endereco: 'QNM 34, Ceilândia - 72210-340' }),
    });
    assert.equal(rNaoRec.status, 400);

    const rEndCurto = await fetch(url('/api/scanner/descarte'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tipo: 'Plástico', endereco: 'abc' }),
    });
    assert.equal(rEndCurto.status, 400);

    // Registrar descarte confirmado -> nasce aguardando_coordenador + CEP/RA + trilha SHA-256 válida
    const rDesc = await fetch(url('/api/scanner/descarte'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tipo: 'Plástico',
        descricao: 'Garrafa PET 2L refrigerante (PET (1))',
        codigoBarras: '7894900011517',
        endereco: 'QNM 34 conjunto H casa 12, Ceilândia - 72210-340',
        volume: 'Até 2 sacos',
        janela: 'Manhã (8h às 12h)',
      }),
    });
    assert.equal(rDesc.status, 201);
    const descBody = (await rDesc.json()) as {
      ok: boolean;
      retirada: Retirada;
      integridade: { valida: boolean; totalEventos: number };
    };
    assert.equal(descBody.ok, true);
    assert.equal(descBody.retirada.status, 'aguardando_coordenador');
    assert.equal(descBody.retirada.confirmadoPeloGerador, true);
    assert.equal(descBody.retirada.codigoBarras, '7894900011517');
    assert.equal(descBody.retirada.cep, '72210-340');
    assert.equal(descBody.retirada.regiao, 'Ceilândia');
    assert.equal(descBody.integridade.valida, true);
    assert.equal(descBody.integridade.totalEventos, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
