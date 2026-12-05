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
import {
  CERTIFICADORA_PADRAO,
  criarCertificacao,
  criarEventoTrilha,
  verificarIntegridade,
  type CertificacaoOrigem,
  type EventoTrilha,
  type TipoEventoTrilha,
} from '../src/auditoria.js';
import { calcularEsg } from '../src/esg.js';
import { extrairLocalizacao } from '../src/localizacao.js';
import type { Lote, Produto, Retirada } from '../src/store.js';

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
  'QNM 34 conjunto H casa 12, Ceilândia - 72210-340',
  'QNN 18 conjunto D casa 3, Ceilândia - 72220-180',
  'EQNP 22/26 bloco B, Ceilândia - 72235-220',
  'QR 418 conjunto 7 casa 21, Samambaia - 72323-418',
  'CSB 6 lote 4 loja 2, Taguatinga - 72015-560',
  'QNM 11 conjunto C casa 8, Ceilândia - 72215-110',
  'QE 30 conjunto F casa 14, Guará - 71065-060',
  'QS 7 rua 210 lote 15, Taguatinga - 72025-150',
  'Rua 25 Norte lote 8, Águas Claras - 71917-180',
];

const codigosCatalogo = (
  JSON.parse(readFileSync(new URL('../src/data/codigos.json', import.meta.url), 'utf8')) as {
    codigos: Array<{ ean: string; tipo: TipoMaterial; resina: string; descricao: string }>;
  }
).codigos;

const codigosPorMaterial = new Map<TipoMaterial, string[]>();
for (const c of codigosCatalogo) {
  const atual = codigosPorMaterial.get(c.tipo) ?? [];
  atual.push(c.ean);
  codigosPorMaterial.set(c.tipo, atual);
}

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
        const endereco = escolher(RUAS);
        const loc = extrairLocalizacao(endereco);
        const eansMaterial = codigosPorMaterial.get(tipo) ?? [];
        const codigoBarras = !porIA && eansMaterial.length > 0 && rnd() < 0.35 ? escolher(eansMaterial) : undefined;
        retiradas.push({
          protocolo: `RT-${String(++seqRetirada).padStart(5, '0')}`,
          jid: escolher(jids),
          endereco,
          tipo,
          descricao: tipo,
          classificadoPorIA: porIA,
          confirmadoPeloGerador: true,
          volume: escolher(VOLUMES),
          janela: escolher(JANELAS),
          // Só o coordenador muda isso. Meses antigos já foram atendidos.
          status: mesesAtras === 0 ? 'aguardando_coordenador' : mesesAtras === 1 && rnd() < 0.3 ? 'aguardando_coordenador' : 'concluida',
          criadoEm: iso(quando),
          ...(codigoBarras ? { codigoBarras } : {}),
          ...(loc.cep ? { cep: loc.cep } : {}),
          ...(loc.regiao ? { regiao: loc.regiao } : {}),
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
  jid: string;
  endereco: string;
  tipo: TipoMaterial;
  descricao: string;
  classificadoPorIA: boolean;
  confirmadoPeloGerador: boolean;
  volume: string;
  janela: string;
  status: 'aguardando_coordenador' | 'atribuida' | 'concluida' | 'cancelada';
  criadoEm: string;
  concluidaEm?: string;
  pesoKg?: number;
  lote?: string;
  codigoBarras?: string;
  cep?: string;
  regiao?: string;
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

// Só material já recolhido vira fardo. O que está aguardando coordenador ainda não entrou.
const lotes: {
  id: string;
  material: TipoMaterial;
  pesoKg: number;
  protocolos: string[];
  cooperativa: string;
  status: 'em_triagem' | 'enfardado' | 'vendido' | 'industrializado';
  criadoEm: string;
  industrializadoEm?: string;
  certificacao?: CertificacaoOrigem;
}[] = [];

const grupos = new Map<string, RetiradaSeed[]>();
for (const r of rets) {
  if (r.status !== 'concluida') continue;
  const chave = `${r.criadoEm.slice(0, 7)}|${r.tipo}`;
  const lista = grupos.get(chave) ?? [];
  lista.push(r);
  grupos.set(chave, lista);
}

const mesCorrente = new Date().toISOString().slice(0, 7);
let seqLote = 0;
for (const chave of [...grupos.keys()].sort()) {
  const doGrupo = grupos.get(chave)!;
  const [mes, material] = chave.split('|') as [string, TipoMaterial];
  const id = `LT-${String(++seqLote).padStart(4, '0')}`;
  // O fardo só fecha depois que a última retirada dele chegou ao galpão.
  const ultima = doGrupo[doGrupo.length - 1]!;
  const fechado = depois(ultima.concluidaEm ?? ultima.criadoEm, 2, 9);
  // O mês corrente e o anterior ainda não foram industrializados: dão o estado intermediário da cadeia.
  const mesAnterior = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).toISOString().slice(0, 7);
  const antigo = mes < mesAnterior;
  lotes.push({
    id,
    material,
    pesoKg: doGrupo.reduce((t, r) => t + (r.pesoKg ?? 0), 0),
    protocolos: doGrupo.map((r) => r.protocolo),
    cooperativa: 'Cooperativa FLUP · Ceilândia',
    status: antigo ? 'industrializado' : 'enfardado',
    criadoEm: fechado,
    // A indústria leva semanas para transformar o fardo. Fardo recente ainda não passou por isso.
    industrializadoEm: antigo ? depois(fechado, 15, 45) : undefined,
  });
  for (const r of doGrupo) r.lote = id;
}

// Catálogo de produtos: cada um consome lotes já industrializados do seu material.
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

// Peso ainda não consumido de cada lote. Nenhum produto pode usar mais do que sobrou.
const restante = new Map<string, number>();
for (const l of lotes) if (l.status === 'industrializado') restante.set(l.id, l.pesoKg);

const porMaterial = new Map<TipoMaterial, typeof lotes>();
for (const l of lotes) {
  if (l.status !== 'industrializado') continue;
  const lista = porMaterial.get(l.material) ?? [];
  lista.push(l);
  porMaterial.set(l.material, lista);
}

// Divide o material disponível entre os produtos daquele tipo, em vez de o primeiro levar tudo.
const quantosUsam = new Map<TipoMaterial, number>();
for (const item of catalogo) quantosUsam.set(item.material, (quantosUsam.get(item.material) ?? 0) + 1);

const produtos = [];
for (const item of catalogo) {
  const fila = (porMaterial.get(item.material) ?? []).filter((l) => (restante.get(l.id) ?? 0) > 0);
  if (!fila.length) continue;

  const cota = Math.max(1, Math.floor(fila.length / (quantosUsam.get(item.material) ?? 1)));
  const usados = fila.slice(0, Math.max(2, Math.min(cota, fila.length)));
  const pesoDisponivel = usados.reduce((t, l) => t + (restante.get(l.id) ?? 0), 0);
  const unidades = Math.max(1, Math.floor(pesoDisponivel / item.pesoKgPorUnidade));
  // Arredonda: pesoKgPorUnidade fracionário acumula erro de ponto flutuante.
  const pesoKgUsado = Math.round(Math.min(pesoDisponivel, unidades * item.pesoKgPorUnidade) * 100) / 100;

  // Baixa o peso usado dos lotes, na ordem.
  let aBaixar = pesoKgUsado;
  for (const l of usados) {
    const disponivel = restante.get(l.id) ?? 0;
    const tira = Math.min(disponivel, aBaixar);
    restante.set(l.id, disponivel - tira);
    aBaixar -= tira;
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
    // O produto sai da fábrica depois que o último fardo dele foi industrializado.
    criadoEm: depois(
      usados.map((l) => l.industrializadoEm ?? l.criadoEm).sort().at(-1)!,
      5,
      25,
    ),
  });
}

// ---------- TRILHA AUDITÁVEL SHA-256 & CERTIFICAÇÃO DE ORIGEM ----------
interface PendenciaTrilha {
  timestamp: string;
  tipo: TipoEventoTrilha;
  referenciaId: string;
  resumo: string;
  loteParaCertificar?: (typeof lotes)[number];
}

const eventosPendentes: PendenciaTrilha[] = [];

for (const r of rets) {
  eventosPendentes.push({
    timestamp: r.criadoEm,
    tipo: 'retirada_criada',
    referenciaId: r.protocolo,
    resumo: [r.tipo, r.volume, r.regiao, r.codigoBarras ? `EAN ${r.codigoBarras}` : undefined].filter(Boolean).join(' · '),
  });
  if (r.status === 'concluida' && r.pesoKg && r.concluidaEm) {
    eventosPendentes.push({
      timestamp: r.concluidaEm,
      tipo: 'retirada_pesada',
      referenciaId: r.protocolo,
      resumo: `${r.pesoKg} kg pesados na balança do galpão · ${r.tipo}`,
    });
  }
}

for (const l of lotes) {
  eventosPendentes.push({
    timestamp: l.criadoEm,
    tipo: 'lote_criado',
    referenciaId: l.id,
    resumo: `Fardo ${l.material} · ${l.pesoKg} kg · ${l.protocolos.length} retirada(s)`,
  });
  // Lotes industrializados nascem certificados; lotes enfardados recentes ficam pendentes para demonstração no painel.
  if (l.status === 'industrializado') {
    const certificadoEm = depois(l.criadoEm, 1, 5);
    eventosPendentes.push({
      timestamp: certificadoEm,
      tipo: 'lote_certificado',
      referenciaId: l.id,
      resumo: `Origem certificada por ${CERTIFICADORA_PADRAO} · ${l.material} · ${l.pesoKg} kg`,
      loteParaCertificar: l,
    });
  }
}

for (const p of produtos) {
  eventosPendentes.push({
    timestamp: p.criadoEm,
    tipo: 'produto_criado',
    referenciaId: p.id,
    resumo: `${p.nome} (${p.fabricante}) · ${p.pesoKgUsado} kg de ${p.material}`,
  });
}

eventosPendentes.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.referenciaId.localeCompare(b.referenciaId));

const trilha: EventoTrilha[] = [];
for (const item of eventosPendentes) {
  const ev = criarEventoTrilha(trilha.at(-1), {
    tipo: item.tipo,
    referenciaId: item.referenciaId,
    resumo: item.resumo,
    timestamp: item.timestamp,
  });
  trilha.push(ev);
  if (item.loteParaCertificar) {
    item.loteParaCertificar.certificacao = criarCertificacao(item.loteParaCertificar.id, ev.hash, {
      certificadora: CERTIFICADORA_PADRAO,
      certificadoEm: item.timestamp,
    });
  }
}

const integridade = verificarIntegridade(trilha);
if (!integridade.valida) {
  throw new Error(`Falha ao gerar trilha SHA-256 íntegra: ${integridade.motivo}`);
}

const dados = {
  contatos,
  atendimentos,
  retiradas,
  lotes,
  produtos,
  trilha,
  sequencia: { atendimento: seqAtendimento, retirada: seqRetirada },
};

mkdirSync(dirname(arquivo), { recursive: true });
writeFileSync(arquivo, JSON.stringify(dados, null, 2));

const abertos = atendimentos.filter((a) => (a as { status: string }).status === 'aberto').length;
const aguardando = retiradas.filter((r) => (r as { status: string }).status === 'aguardando_coordenador').length;
const esg = calcularEsg({
  retiradas: rets as Retirada[],
  lotes: lotes as Lote[],
  produtos: produtos as Produto[],
  trilha,
});
console.log(`Banco de exemplo FLUP gravado em ${arquivo}`);
console.log(`  ${Object.keys(contatos).length} contatos (todos @exemplo.local)`);
console.log(`  ${retiradas.length} retiradas · ${aguardando} aguardando coordenador`);
console.log(`  ${atendimentos.length} atendimentos · ${abertos} abertos na fila`);
const kg = lotes.reduce((t, l) => t + l.pesoKg, 0);
console.log(`  ${lotes.length} lotes (${esg.governanca.lotesCertificados} certificados) · ${kg} kg pesados no galpão`);
console.log(`  ${produtos.length} produtos no marketplace, ligados aos lotes`);
console.log(`  ESG: ${esg.totalPesadoKg} kg reciclados · ${esg.co2EvitadoKg} kg CO₂e evitado · ${esg.porRegiao.length} RAs`);
console.log(`  Auditoria SHA-256: ${trilha.length} eventos · íntegra=${integridade.valida} · último=${integridade.ultimoHash.slice(0, 12)}...`);
console.log('Apague o arquivo para zerar antes de atender gente de verdade.');
