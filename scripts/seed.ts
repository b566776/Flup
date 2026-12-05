/**
 * Popula data/db.json com dados de EXEMPLO para demonstração do painel.
 *
 *   npm run seed            # recusa se já houver dados
 *   npm run seed -- --force # sobrescreve
 *
 * Nada aqui vai para o WhatsApp: são contatos fictícios com sufixo @exemplo.local,
 * para o painel não ficar vazio numa demonstração. Apague data/db.json para zerar.
 */
import { connect } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../src/config.js';
import { TIPOS, type TipoMaterial } from '../src/ai/classify.js';
import type { Descarte, Lote, Resina } from '../src/store.js';

const forcar = process.argv.includes('--force');
const arquivo = config.dbFile;

/** O servidor mantém o banco inteiro em memória e o regrava ao sair, inclusive no Ctrl+C.
 *  Semear com ele no ar não adianta: ao parar, ele despeja o estado antigo por cima. */
function portaOcupada(porta: number): Promise<boolean> {
  return new Promise((resolve) => {
    const soquete = connect({ port: porta, host: '127.0.0.1' })
      .on('connect', () => {
        soquete.destroy();
        resolve(true);
      })
      .on('error', () => resolve(false));
    soquete.setTimeout(700, () => {
      soquete.destroy();
      resolve(false);
    });
  });
}

if (await portaOcupada(config.mcp.port)) {
  console.error(`Tem um servidor rodando na porta ${config.mcp.port}.`);
  console.error('Pare ele ANTES de semear: ele guarda o banco em memória e regrava o arquivo ao sair,');
  console.error('desfazendo o seed. A ordem certa é: parar o servidor, rodar o seed, subir de novo.');
  process.exit(1);
}

if (existsSync(arquivo) && !forcar) {
  console.error(`${arquivo} já existe. Rode "npm run seed -- --force" para sobrescrever.`);
  process.exit(1);
}

/** Gerador pseudoaleatório com semente: o mesmo seed sai igual toda vez. */
let semente = 20261204;
const rnd = () => {
  semente = (semente * 1664525 + 1013904223) % 4294967296;
  return semente / 4294967296;
};
const escolher = <T>(lista: readonly T[]): T => lista[Math.floor(rnd() * lista.length)]!;
const inteiro = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1));

const VOLUMES = ['Até 2 sacos', '3 a 5 sacos', 'Mais de 5 sacos ou volume grande'];
const JANELAS = ['Manhã (8h às 12h)', 'Tarde (13h às 17h)', 'Qualquer horário'];
const MATERIAIS = TIPOS.filter((t) => t !== 'Não reciclável') as readonly TipoMaterial[];

const RUAS = [
  'QNM 34 conjunto H casa 12, Ceilândia',
  'QNN 18 conjunto D casa 3, Ceilândia',
  'EQNP 22/26 bloco B, Ceilândia',
  'QR 418 conjunto 7 casa 21, Samambaia',
  'CSB 6 lote 4 loja 2, Taguatinga',
  'QNM 11 conjunto C casa 8, Ceilândia',
  'QNP 14 conjunto M casa 30, Ceilândia',
  'QS 7 rua 210 lote 15, Taguatinga',
];

const PERGUNTAS_SEM_FONTE = [
  'posso colocar cápsula de café no reciclável?',
  'esponja de louça usada vai em qual saco?',
  'escova de dente velha é reciclável?',
  'papel de bala e bombom pode?',
  'fralda de bebê vai no reciclável?',
  'potinho de iogurte precisa tirar a tampa de alumínio?',
];

const RESPOSTAS_COOPERATIVA = [
  'Esse item vai no lixo comum mesmo. Obrigado por perguntar antes de descartar!',
  'Pode mandar junto com os recicláveis, desde que esteja seco e sem resto de comida.',
  'Esse a gente não recebe na coleta seletiva. O ponto de entrega do supermercado aceita.',
  'Vai no rejeito. Se tiver dúvida em outro item, é só chamar aqui.',
];

const MOTIVOS = ['sem_regra_na_base', 'erro_ia', 'pedido_do_gerador', 'ia_nao_citou_fonte'];

const iso = (d: Date) => d.toISOString();
const hoje = new Date();

/** Data aleatória dentro do mês que está a `mesesAtras` do mês corrente. */
function dataNoMes(mesesAtras: number): Date {
  const base = new Date(hoje.getFullYear(), hoje.getMonth() - mesesAtras, 1);
  const ultimoDia = mesesAtras === 0 ? hoje.getDate() : new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
  return new Date(base.getFullYear(), base.getMonth(), inteiro(1, Math.max(1, ultimoDia)), inteiro(8, 18), inteiro(0, 59));
}

interface Mensagem { de: 'gerador' | 'atendente' | 'bot'; texto: string; em: string }

const contatos: Record<string, unknown> = {};
const atendimentos: unknown[] = [];
const retiradas: unknown[] = [];

// Doze geradores fictícios, cada um com um telefone falso do DF.
const jids = Array.from({ length: 12 }, (_, i) => `5561${String(90000000 + i * 1111).padStart(9, '0')}@exemplo.local`);
for (const jid of jids) {
  const criado = dataNoMes(inteiro(6, 11));
  contatos[jid] = {
    jid,
    consentiu: true,
    pediuConsentimento: true,
    estado: 'menu',
    rascunho: {},
    endereco: escolher(RUAS),
    criadoEm: iso(criado),
    atualizadoEm: iso(criado),
  };
}

// Curva de 12 meses: cresce devagar e tem um pico no meio do ano, como a referência.
const PESO_POR_MES = [5, 7, 9, 14, 17, 16, 15, 13, 11, 12, 10, 4];

let seqRetirada = 0;
let seqAtendimento = 0;
const linhas: { quando: Date; fn: () => void }[] = [];

for (let i = 0; i < 12; i++) {
  const mesesAtras = 11 - i;
  const quantas = PESO_POR_MES[i]!;

  for (let n = 0; n < quantas; n++) {
    const quando = dataNoMes(mesesAtras);
    linhas.push({
      quando,
      fn: () => {
        const tipo = escolher(MATERIAIS);
        const porIA = rnd() < 0.45;
        retiradas.push({
          protocolo: `RT-${String(++seqRetirada).padStart(5, '0')}`,
          jid: escolher(jids),
          endereco: escolher(RUAS),
          tipo,
          descricao: tipo,
          classificadoPorIA: porIA,
          confirmadoPeloGerador: true,
          volume: escolher(VOLUMES),
          janela: escolher(JANELAS),
          // Só o coordenador muda isso. Meses antigos já foram atendidos.
          status: mesesAtras === 0 ? 'aguardando_coordenador' : mesesAtras === 1 && rnd() < 0.3 ? 'aguardando_coordenador' : 'concluida',
          criadoEm: iso(quando),
        });
      },
    });
  }

  // Cerca de uma dúvida sem fonte a cada três retiradas.
  for (let n = 0; n < Math.max(1, Math.round(quantas / 3)); n++) {
    const quando = dataNoMes(mesesAtras);
    linhas.push({
      quando,
      fn: () => {
        const jid = escolher(jids);
        const pergunta = escolher(PERGUNTAS_SEM_FONTE);
        const aberto = mesesAtras === 0 && rnd() < 0.5;
        const mensagens: Mensagem[] = [{ de: 'gerador', texto: pergunta, em: iso(quando) }];
        mensagens.push({
          de: 'bot',
          texto: 'Não achei essa resposta nas regras que eu tenho, e prefiro não chutar. Passei sua pergunta para uma pessoa da cooperativa, que responde por aqui.',
          em: iso(new Date(quando.getTime() + 2000)),
        });
        if (!aberto) {
          mensagens.push({
            de: 'atendente',
            texto: escolher(RESPOSTAS_COOPERATIVA),
            em: iso(new Date(quando.getTime() + inteiro(5, 90) * 60000)),
          });
        }
        atendimentos.push({
          id: `AT-${String(++seqAtendimento).padStart(5, '0')}`,
          jid,
          motivo: escolher(MOTIVOS),
          pergunta,
          status: aberto ? 'aberto' : 'encerrado',
          mensagens,
          criadoEm: iso(quando),
        });
      },
    });
  }
}

// Ordena por data para os protocolos saírem em ordem cronológica, como na vida real.
linhas.sort((a, b) => a.quando.getTime() - b.quando.getTime());
for (const l of linhas) l.fn();

// ---------- A CADEIA: retirada -> lote -> produto ----------
// O peso vem da balança do galpão. Aqui é simulado dentro da faixa do volume informado.
const PESO_POR_VOLUME: Record<string, [number, number]> = {
  'Até 2 sacos': [3, 8],
  '3 a 5 sacos': [9, 18],
  'Mais de 5 sacos ou volume grande': [20, 60],
};

interface RetiradaSeed {
  protocolo: string;
  tipo: TipoMaterial;
  volume: string;
  status: string;
  criadoEm: string;
  concluidaEm?: string;
  pesoKg?: number;
  lote?: string;
}

/** Soma dias a uma data sem passar de hoje, para a cadeia não acontecer no futuro. */
function depois(quando: string, diasMin: number, diasMax: number): string {
  const d = new Date(quando);
  d.setDate(d.getDate() + inteiro(diasMin, diasMax));
  d.setHours(inteiro(8, 17), inteiro(0, 59), 0, 0);
  return iso(d.getTime() > hoje.getTime() ? hoje : d);
}

const rets = retiradas as RetiradaSeed[];
for (const r of rets) {
  // Só pesa o que já foi recolhido: o que aguarda coordenador nunca passou pela balança.
  if (r.status !== 'concluida') continue;
  const [min, max] = PESO_POR_VOLUME[r.volume] ?? [5, 15];
  r.pesoKg = inteiro(min, max);
  r.concluidaEm = depois(r.criadoEm, 1, 4);
}

// ---------- BAGS, PONTOS DE ENTREGA E DESTINO ----------
// Plástico de casa vai para o bag da resina dominante. Simplificação: na esteira real ele se divide.
const resinaDe = (): Resina => {
  const x = rnd();
  return x < 0.55 ? 'PET' : x < 0.8 ? 'PEAD' : 'PP';
};
const tag = () =>
  `E280-1160-${Math.floor(rnd() * 0xffff).toString(16).toUpperCase().padStart(4, '0')}-${Math.floor(rnd() * 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;

interface PontoSeed { id: string; lat: number; lng: number; raioM: number; resina: Resina; cooperativa: string }
interface EmbalagemSeed { codigo: string; item: string; resina: Resina; gramas: number }
const pontos = (JSON.parse(readFileSync(new URL('../src/data/pontos.json', import.meta.url), 'utf8')) as { pontos: PontoSeed[] }).pontos;
const embalagens = (JSON.parse(readFileSync(new URL('../src/data/embalagens.json', import.meta.url), 'utf8')) as { embalagens: EmbalagemSeed[] }).embalagens;

interface Grupo {
  mes: string;
  material: TipoMaterial;
  resina?: Resina;
  retiradas: RetiradaSeed[];
  descartes: Descarte[];
  /** Peso dos containers recolhidos, inclusive o que foi jogado sem registro. */
  containerKg: number;
  ultimaEntrada: string;
}
const grupos = new Map<string, Grupo>();
const grupo = (mes: string, material: TipoMaterial, resina: Resina | undefined, quando: string): Grupo => {
  const chave = `${mes}|${material}|${resina ?? ''}`;
  let g = grupos.get(chave);
  if (!g) {
    g = { mes, material, resina, retiradas: [], descartes: [], containerKg: 0, ultimaEntrada: quando };
    grupos.set(chave, g);
  }
  if (quando > g.ultimaEntrada) g.ultimaEntrada = quando;
  return g;
};

for (const r of rets) {
  if (r.status !== 'concluida') continue;
  grupo(r.concluidaEm!.slice(0, 7), r.tipo, r.tipo === 'Plástico' ? resinaDe() : undefined, r.concluidaEm!).retiradas.push(r);
}

// Descartes em ponto de entrega: alguns por mês, de contatos de exemplo, sempre dentro da cerca.
const descartes: Descarte[] = [];
let seqDescarte = 0;
const linhasDescarte: Omit<Descarte, 'protocolo'>[] = [];
for (let mesesAtras = 11; mesesAtras >= 0; mesesAtras--) {
  for (const ponto of pontos) {
    const itens = embalagens.filter((e) => e.resina === ponto.resina);
    const quantos = inteiro(2, 5);
    for (let n = 0; n < quantos; n++) {
      const e = escolher(itens);
      const quando = dataNoMes(mesesAtras);
      // Até 70% do raio, em direção aleatória: um GPS de celular dentro da cerca.
      const dist = Math.round(rnd() * ponto.raioM * 0.7);
      const ang = rnd() * 2 * Math.PI;
      linhasDescarte.push({
        jid: escolher(jids),
        ponto: ponto.id,
        codigoBarras: e.codigo,
        item: e.item,
        resina: e.resina,
        gramas: e.gramas,
        lat: ponto.lat + (dist * Math.sin(ang)) / 111_320,
        lng: ponto.lng + (dist * Math.cos(ang)) / (111_320 * Math.cos((ponto.lat * Math.PI) / 180)),
        distanciaM: dist,
        criadoEm: iso(quando),
      });
    }
  }
}
linhasDescarte.sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
for (const d of linhasDescarte) descartes.push({ ...d, protocolo: `DC-${String(++seqDescarte).padStart(5, '0')}` });

// Cada container é recolhido uma vez por mês, no começo do mês seguinte. O do mês corrente
// ainda está cheio no ponto: é ele que a demonstração recolhe.
const mesCorrente = iso(hoje).slice(0, 7);
for (const ponto of pontos) {
  const porMes = new Map<string, Descarte[]>();
  for (const d of descartes.filter((x) => x.ponto === ponto.id)) {
    const mes = d.criadoEm.slice(0, 7);
    if (mes === mesCorrente) continue;
    porMes.set(mes, [...(porMes.get(mes) ?? []), d]);
  }
  for (const [mes, lista] of porMes) {
    const [a, m] = mes.split('-').map(Number) as [number, number];
    const coleta = new Date(a, m, inteiro(1, 5), inteiro(8, 16), inteiro(0, 59));
    const coletadoEm = iso(coleta.getTime() > hoje.getTime() ? hoje : coleta);
    const g = grupo(coletadoEm.slice(0, 7), 'Plástico', ponto.resina, coletadoEm);
    for (const d of lista) d.coletadoEm = coletadoEm;
    g.descartes.push(...lista);
    g.containerKg += inteiro(40, 140);
  }
}

const mesAnterior = iso(new Date(hoje.getFullYear(), hoje.getMonth() - 1, 15)).slice(0, 7);
const ETAPAS = ['triagem', 'lavagem', 'trituracao', 'extrusao', 'pellet'] as const;
const lotes: Lote[] = [];
let seqLote = 0;

for (const g of [...grupos.values()].sort((a, b) => a.ultimaEntrada.localeCompare(b.ultimaEntrada))) {
  const id = `LT-${String(++seqLote).padStart(4, '0')}`;
  // Papel vai para uma cooperativa que só registra entrada e saída: o rastreio não inventa o meio.
  const entradaSaida = g.material === 'Papel e papelão';
  const recente = g.mes >= mesAnterior;
  // O bag de plástico mais recente ainda está aberto, recebendo material na esteira.
  const aberto = recente && g.material === 'Plástico' && g.mes === mesCorrente;
  const fechado = depois(g.ultimaEntrada, 2, 9);
  const entradas: Record<string, string> = {};
  for (const r of g.retiradas) entradas[r.protocolo] = r.concluidaEm!;
  for (const d of g.descartes) entradas[d.protocolo] = d.coletadoEm!;

  const lote: Lote = {
    id,
    material: g.material,
    resina: g.resina,
    pesoKg: g.retiradas.reduce((t, r) => t + (r.pesoKg ?? 0), 0) + g.containerKg,
    protocolos: g.retiradas.map((r) => r.protocolo),
    descartes: g.descartes.map((d) => d.protocolo),
    entradas,
    cooperativa: entradaSaida ? 'Cooperativa Recicla Sol Nascente' : 'Cooperativa Giro · Ceilândia',
    processo: entradaSaida ? 'entrada_saida' : 'completo',
    tag: tag(),
    status: aberto ? 'em_triagem' : 'enfardado',
    eventos: [],
    criadoEm: aberto ? g.ultimaEntrada : fechado,
  };

  if (!aberto && !entradaSaida) {
    // Bag recente para no meio do processo; bag antigo passa por todas as etapas.
    // Só plástico passa por lavagem, trituração, extrusão e pellet; o resto sai enfardado.
    const etapas = g.material === 'Plástico' ? ETAPAS : ETAPAS.slice(0, 1);
    const ate = recente ? Math.min(2, etapas.length) : etapas.length;
    let quando = fechado;
    for (const etapa of etapas.slice(0, ate)) {
      lote.eventos!.push({ etapa, em: quando, tag: etapa === 'pellet' ? tag() : undefined });
      quando = depois(quando, 1, 4);
    }
    if (g.material === 'Plástico' && ate === ETAPAS.length) {
      lote.status = 'industrializado';
      lote.industrializadoEm = lote.eventos!.at(-1)!.em;
    }
  }
  lotes.push(lote);
  for (const r of g.retiradas) r.lote = id;
  for (const d of g.descartes) d.lote = id;
}

// Os bags antigos precisam de destino. Primeiro o aterro, que é o que ninguém quer ver mas existe.
const antigos = lotes.filter((l) => l.criadoEm.slice(0, 7) < mesAnterior);
const MOTIVOS_ATERRO = [
  'rejeito da triagem: material misturado, sujo de resto de comida',
  'sem comprador para este tipo de plástico no período',
];
for (const l of antigos) {
  const aterro = l.material === 'Misturado' || (l.resina === 'PEAD' && rnd() < 0.25);
  if (!aterro) continue;
  l.eventos = l.processo === 'completo' ? l.eventos!.slice(0, 1) : l.eventos;
  l.industrializadoEm = undefined;
  l.status = 'aterro';
  l.destino = { tipo: 'aterro', motivo: l.material === 'Misturado' ? MOTIVOS_ATERRO[0]! : MOTIVOS_ATERRO[1]!, em: depois(l.criadoEm, 3, 12) };
}

// Catálogo de produtos: cada um consome bags antigos do seu material que não foram para o aterro.
interface ItemCatalogo {
  id: string;
  nome: string;
  fabricante: string;
  categoria: string;
  material: TipoMaterial;
  descricao: string;
  pesoKgPorUnidade: number;
  foto: string;
  fotoFonte: string;
  fotoAutor: string;
  fotoLicenca: string;
}

const catalogo = (
  JSON.parse(readFileSync(new URL('../src/data/produtos.json', import.meta.url), 'utf8')) as { produtos: ItemCatalogo[] }
).produtos;

const livre = (l: Lote) => !l.destino;

const pronto = (l: Lote) => l.industrializadoEm ?? l.criadoEm;
const produtos = [];
for (const item of catalogo) {
  const fila = antigos.filter((l) => livre(l) && l.material === item.material);
  if (!fila.length) continue;
  // Divide os bags do material entre os produtos daquele tipo, em vez de o primeiro levar tudo.
  // Produto local é a exceção, não a regra: um bag por produto, o mais pesado. O resto é vendido.
  const usados = [...fila].sort((a, b) => b.pesoKg - a.pesoKg).slice(0, 1);
  const pesoDisponivel = usados.reduce((t, l) => t + l.pesoKg, 0);
  const unidades = Math.floor(pesoDisponivel / item.pesoKgPorUnidade);
  if (unidades < 1) continue;
  // Arredonda: pesoKgPorUnidade fracionário acumula erro de ponto flutuante.
  const pesoKgUsado = Math.round(unidades * item.pesoKgPorUnidade * 100) / 100;
  const feitoEm = depois(usados.map(pronto).sort().at(-1)!, 5, 25);
  for (const l of usados) {
    l.destino = { tipo: 'marketplace', empresa: item.fabricante, uf: 'DF', em: feitoEm };
    l.status = 'industrializado';
    l.industrializadoEm ??= feitoEm;
  }
  produtos.push({
    id: item.id,
    nome: item.nome,
    fabricante: item.fabricante,
    categoria: item.categoria,
    material: item.material,
    descricao: item.descricao,
    foto: item.foto,
    fotoFonte: item.fotoFonte,
    fotoAutor: item.fotoAutor,
    fotoLicenca: item.fotoLicenca,
    lotes: usados.map((l) => l.id),
    pesoKgUsado,
    unidades,
    criadoEm: feitoEm,
  });
}

// O resto é vendido. Compradores descritos por tipo e cidade, sem nome de empresa real.
const COMPRADORES: Record<TipoMaterial, [string, string][]> = {
  'Plástico': [['Recicladora de PET · Anápolis', 'GO'], ['Fábrica de embalagens · Goiânia', 'GO'], ['Indústria de resinas · Campinas', 'SP']],
  'Papel e papelão': [['Fábrica de papelão ondulado · Goiânia', 'GO'], ['Indústria de papel · Mogi das Cruzes', 'SP']],
  'Vidro': [['Vidraria · São Paulo', 'SP']],
  'Metal': [['Sucataria · Ceilândia', 'DF'], ['Siderúrgica · Sete Lagoas', 'MG']],
  'Longa vida': [['Recicladora de longa vida · Piracicaba', 'SP']],
  'Misturado': [['Sucataria · Ceilândia', 'DF']],
  'Não reciclável': [['Sucataria · Ceilândia', 'DF']],
};
for (const l of antigos.filter(livre)) {
  const [empresa, uf] = escolher(COMPRADORES[l.material]);
  l.destino = { tipo: 'industria', empresa, uf, em: depois(pronto(l), 5, 20) };
  l.status = 'vendido';
}

const dados = {
  contatos,
  atendimentos,
  retiradas,
  lotes,
  produtos,
  descartes,
  sequencia: { atendimento: seqAtendimento, retirada: seqRetirada, descarte: seqDescarte },
};

mkdirSync(dirname(arquivo), { recursive: true });
writeFileSync(arquivo, JSON.stringify(dados, null, 2));

const abertos = atendimentos.filter((a) => (a as { status: string }).status === 'aberto').length;
const aguardando = retiradas.filter((r) => (r as { status: string }).status === 'aguardando_coordenador').length;
console.log(`Banco de exemplo gravado em ${arquivo}`);
console.log(`  ${Object.keys(contatos).length} contatos (todos @exemplo.local)`);
console.log(`  ${retiradas.length} retiradas · ${aguardando} aguardando coordenador`);
console.log(`  ${atendimentos.length} atendimentos · ${abertos} abertos na fila`);
const kg = lotes.reduce((t, l) => t + l.pesoKg, 0);
console.log(`  ${lotes.length} lotes · ${kg} kg pesados no galpão`);
console.log(`  ${produtos.length} produtos no marketplace, ligados aos lotes`);
const pendentes = descartes.filter((d) => !d.lote).length;
console.log(`  ${descartes.length} descartes em ponto de entrega · ${pendentes} ainda nos containers`);
const porDestino = (t: string) => lotes.filter((l) => l.destino?.tipo === t).reduce((s, l) => s + l.pesoKg, 0);
console.log(`  destino: ${porDestino('marketplace')} kg produto · ${porDestino('industria')} kg indústria · ${porDestino('aterro')} kg aterro`);
console.log('Apague o arquivo para zerar antes de atender gente de verdade.');
