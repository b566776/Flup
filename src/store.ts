import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TipoMaterial } from './ai/classify.js';

/**
 * Armazenamento em um arquivo JSON. Suficiente para o protótipo e para o piloto
 * de uma cooperativa; troca por banco quando houver mais de um processo.
 */

export type Estado =
  | 'consentimento'
  | 'menu'
  | 'duvida'
  | 'retirada_foto'
  | 'retirada_confirma'
  | 'retirada_tipo'
  | 'retirada_volume'
  | 'retirada_endereco'
  | 'retirada_janela'
  | 'acompanhar'
  | 'descarte_local'
  | 'descarte_item'
  | 'humano';

export interface Rascunho {
  tipo?: TipoMaterial;
  descricao?: string;
  classificadoPorIA?: boolean;
  volume?: string;
  /** Ponto de entrega lido do QR do container, antes de a localização confirmar. */
  ponto?: string;
  /** Localização já conferida dentro da cerca do ponto. Vale por alguns minutos. */
  local?: { lat: number; lng: number; distanciaM: number; em: string };
}

/** Códigos de identificação de resina, de 1 a 7, na ordem do símbolo impresso na embalagem. */
export const RESINAS = ['PET', 'PEAD', 'PVC', 'PEBD', 'PP', 'PS', 'Outros'] as const;
export type Resina = (typeof RESINAS)[number];

/** Etapas de uma cooperativa com processo completo, na ordem em que acontecem. */
export const ETAPAS_PROCESSO = ['triagem', 'lavagem', 'trituracao', 'extrusao', 'pellet'] as const;
export type EtapaProcesso = (typeof ETAPAS_PROCESSO)[number];

/** Lavagem, trituração, extrusão e pellet são do plástico. Os outros materiais saem enfardados. */
export const etapasDoMaterial = (material: TipoMaterial): readonly EtapaProcesso[] =>
  material === 'Plástico' ? ETAPAS_PROCESSO : ['triagem'];

export interface EventoLote {
  etapa: EtapaProcesso;
  em: string;
  detalhe?: string;
  /** Tag RFID lida nesta etapa. O pellet vai para outro bag, com outra tag. */
  tag?: string;
}

/** Para onde o material foi no fim. Aterro também é destino, e o gerador fica sabendo. */
export interface Destino {
  tipo: 'marketplace' | 'industria' | 'aterro';
  em: string;
  empresa?: string;
  /** Unidade da federação do comprador. É o que mostra se o material ficou no DF. */
  uf?: string;
  motivo?: string;
}

export interface Contato {
  jid: string;
  consentiu: boolean;
  pediuConsentimento?: boolean;
  estado: Estado;
  rascunho: Rascunho;
  endereco?: string;
  atendimentoAberto?: string;
  criadoEm: string;
  atualizadoEm: string;
}

export interface MensagemAtendimento {
  de: 'gerador' | 'atendente' | 'bot';
  texto: string;
  em: string;
}

export interface Atendimento {
  id: string;
  jid: string;
  motivo: string;
  pergunta: string;
  status: 'aberto' | 'encerrado';
  mensagens: MensagemAtendimento[];
  criadoEm: string;
}

export interface Retirada {
  protocolo: string;
  jid: string;
  endereco: string;
  tipo: TipoMaterial;
  descricao: string;
  classificadoPorIA: boolean;
  confirmadoPeloGerador: boolean;
  volume: string;
  janela: string;
  /** O coordenador da cooperativa decide quem vai buscar. Ninguém mais muda esse status. */
  status: 'aguardando_coordenador' | 'atribuida' | 'concluida' | 'cancelada';
  criadoEm: string;
  /** Quando o catador recolheu e o galpão pesou. Só existe depois de concluída. */
  concluidaEm?: string;
  /** Pesado na balança do galpão quando o material chega. Não é estimado pela foto nem pelo volume. */
  pesoKg?: number;
  /** Lote em que este material foi enfardado, se já foi. */
  lote?: string;
}

/**
 * Descarte de um item num ponto de entrega (container com QR), sem pedido de retirada.
 * A localização prova que a pessoa estava no ponto; o código de barras dá o peso do item.
 */
export interface Descarte {
  protocolo: string;
  jid: string;
  ponto: string;
  codigoBarras?: string;
  item?: string;
  resina?: Resina;
  /** Peso da embalagem pelo cadastro do código de barras. Sem código conhecido, fica sem peso. */
  gramas?: number;
  lat: number;
  lng: number;
  distanciaM: number;
  criadoEm: string;
  /** Quando a cooperativa recolheu o container. */
  coletadoEm?: string;
  lote?: string;
}

/** Fardo que a cooperativa monta juntando várias retiradas do mesmo material. */
export interface Lote {
  id: string;
  material: TipoMaterial;
  pesoKg: number;
  /** Protocolos das retiradas que entraram neste fardo. */
  protocolos: string[];
  /** Protocolos de descartes em ponto de entrega que entraram neste bag. */
  descartes?: string[];
  /** Quando cada protocolo entrou no bag. */
  entradas?: Record<string, string>;
  cooperativa: string;
  /**
   * em_triagem: bag aberto, recebendo material. enfardado: fechado, em processamento.
   * industrializado: virou matéria-prima. vendido: saiu para uma indústria. aterro: foi descartado.
   */
  status: 'em_triagem' | 'enfardado' | 'vendido' | 'industrializado' | 'aterro';
  /** Quando o fardo fechou. Depois da última retirada que entrou nele. */
  criadoEm: string;
  /** Quando a indústria transformou o fardo. Só existe no status industrializado. */
  industrializadoEm?: string;
  /** Tag RFID presa no bag. */
  tag?: string;
  /** Tipo de plástico, quando o material é plástico. */
  resina?: Resina;
  /**
   * completo: a cooperativa registra cada etapa. entrada_saida: só registra o que entrou e
   * para onde saiu, e o rastreio não inventa as etapas do meio.
   */
  processo?: 'completo' | 'entrada_saida';
  eventos?: EventoLote[];
  destino?: Destino;
}

/** Produto feito com material rastreado, exibido no marketplace. */
export interface Produto {
  id: string;
  nome: string;
  fabricante: string;
  categoria: string;
  material: TipoMaterial;
  descricao: string;
  foto: string;
  fotoFonte: string;
  fotoAutor: string;
  fotoLicenca: string;
  /** Lotes que viraram este produto. É daqui que sai a rastreabilidade até o gerador. */
  lotes: string[];
  pesoKgUsado: number;
  unidades: number;
  criadoEm: string;
}

interface Dados {
  contatos: Record<string, Contato>;
  atendimentos: Atendimento[];
  retiradas: Retirada[];
  lotes: Lote[];
  produtos: Produto[];
  descartes: Descarte[];
  sequencia: { atendimento: number; retirada: number; descarte?: number };
}

const vazio = (): Dados => ({
  contatos: {},
  atendimentos: [],
  retiradas: [],
  lotes: [],
  produtos: [],
  descartes: [],
  sequencia: { atendimento: 0, retirada: 0, descarte: 0 },
});

/** Erro de regra de negócio: o painel devolve como 4xx em vez de 500. */
export class ErroDeRegra extends Error {}

/** Próximo número a partir do maior id existente, para bancos gravados sem a sequência. */
function proximo(ids: string[]): number {
  return ids.reduce((max, id) => Math.max(max, Number(id.replace(/\D/g, '')) || 0), 0) + 1;
}

const agora = () => new Date().toISOString();

export class Store {
  private dados: Dados;
  private timer: NodeJS.Timeout | null = null;
  /** Só grava se este processo mudou algo. Um processo ocioso não sobrescreve o arquivo. */
  private sujo = false;

  /** arquivo = null mantém tudo só em memória (usado nos testes). */
  constructor(private arquivo: string | null) {
    const lido = arquivo && existsSync(arquivo) ? (JSON.parse(readFileSync(arquivo, 'utf8')) as Partial<Dados>) : {};
    // Banco gravado antes de lotes e produtos existirem continua abrindo.
    this.dados = { ...vazio(), ...lido };
  }

  private salvar(): void {
    this.sujo = true;
    if (!this.arquivo || this.timer) return;
    this.timer = setTimeout(() => this.gravarAgora(), 200);
  }

  gravarAgora(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.arquivo || !this.sujo) return;
    mkdirSync(dirname(this.arquivo), { recursive: true });
    const tmp = `${this.arquivo}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.dados, null, 2));
    renameSync(tmp, this.arquivo);
    this.sujo = false;
  }

  contato(jid: string): Contato {
    let c = this.dados.contatos[jid];
    if (!c) {
      c = { jid, consentiu: false, estado: 'consentimento', rascunho: {}, criadoEm: agora(), atualizadoEm: agora() };
      this.dados.contatos[jid] = c;
      this.salvar();
    }
    return c;
  }

  atualizarContato(jid: string, mudanca: Partial<Contato>): Contato {
    const c = Object.assign(this.contato(jid), mudanca, { atualizadoEm: agora() });
    this.salvar();
    return c;
  }

  abrirAtendimento(jid: string, motivo: string, pergunta: string): Atendimento {
    const id = `AT-${String(++this.dados.sequencia.atendimento).padStart(5, '0')}`;
    const at: Atendimento = {
      id,
      jid,
      motivo,
      pergunta,
      status: 'aberto',
      mensagens: [{ de: 'gerador', texto: pergunta, em: agora() }],
      criadoEm: agora(),
    };
    this.dados.atendimentos.push(at);
    this.salvar();
    return at;
  }

  atendimento(id: string): Atendimento | undefined {
    return this.dados.atendimentos.find((a) => a.id === id);
  }

  registrarNoAtendimento(id: string, de: MensagemAtendimento['de'], texto: string): void {
    const at = this.atendimento(id);
    if (!at) return;
    at.mensagens.push({ de, texto, em: agora() });
    this.salvar();
  }

  encerrarAtendimento(id: string): void {
    const at = this.atendimento(id);
    if (!at) return;
    at.status = 'encerrado';
    this.salvar();
  }

  listarAtendimentos(status?: Atendimento['status']): Atendimento[] {
    return this.dados.atendimentos.filter((a) => !status || a.status === status);
  }

  criarRetirada(r: Omit<Retirada, 'protocolo' | 'status' | 'criadoEm'>): Retirada {
    const protocolo = `RT-${String(++this.dados.sequencia.retirada).padStart(5, '0')}`;
    const retirada: Retirada = { ...r, protocolo, status: 'aguardando_coordenador', criadoEm: agora() };
    this.dados.retiradas.push(retirada);
    this.salvar();
    return retirada;
  }

  listarRetiradas(status?: Retirada['status']): Retirada[] {
    return this.dados.retiradas.filter((r) => !status || r.status === status);
  }

  retirada(protocolo: string): Retirada | undefined {
    return this.dados.retiradas.find((r) => r.protocolo === protocolo);
  }

  listarLotes(): Lote[] {
    return this.dados.lotes;
  }

  lote(id: string): Lote | undefined {
    return this.dados.lotes.find((l) => l.id === id);
  }

  listarProdutos(): Produto[] {
    return this.dados.produtos;
  }

  produto(id: string): Produto | undefined {
    return this.dados.produtos.find((p) => p.id === id);
  }

  /** Produtos que usaram um lote. É o elo que fecha o ciclo para o gerador. */
  produtosDoLote(loteId: string): Produto[] {
    return this.dados.produtos.filter((p) => p.lotes.includes(loteId));
  }

  retiradasDoContato(jid: string): Retirada[] {
    return this.dados.retiradas.filter((r) => r.jid === jid);
  }

  // ---------- COLETA E CADEIA ----------

  /** O coordenador registra que o material foi recolhido e quanto pesou no galpão. */
  registrarColeta(protocolo: string, pesoKg: number): Retirada {
    const r = this.retirada(protocolo);
    if (!r) throw new ErroDeRegra(`Protocolo ${protocolo} não encontrado.`);
    if (r.status === 'concluida') throw new ErroDeRegra(`${protocolo} já foi recolhido.`);
    if (r.status === 'cancelada') throw new ErroDeRegra(`${protocolo} foi cancelado.`);
    if (!Number.isFinite(pesoKg) || pesoKg <= 0 || pesoKg > 5000) {
      throw new ErroDeRegra('Informe o peso da balança em kg, maior que zero.');
    }
    r.status = 'concluida';
    r.pesoKg = Math.round(pesoKg * 100) / 100;
    r.concluidaEm = agora();
    this.salvar();
    return r;
  }

  /** Bag aberto, ainda recebendo material daquele tipo. Só existe um por material e resina. */
  loteAberto(material: TipoMaterial, resina?: Resina): Lote | undefined {
    return this.dados.lotes.find((l) => l.status === 'em_triagem' && l.material === material && l.resina === resina);
  }

  abrirLote(dados: { material: TipoMaterial; resina?: Resina; cooperativa: string; processo: Lote['processo']; tag: string }): Lote {
    const lote: Lote = {
      id: `LT-${String(proximo(this.dados.lotes.map((l) => l.id))).padStart(4, '0')}`,
      material: dados.material,
      resina: dados.resina,
      pesoKg: 0,
      protocolos: [],
      descartes: [],
      entradas: {},
      cooperativa: dados.cooperativa,
      processo: dados.processo,
      tag: dados.tag,
      status: 'em_triagem',
      eventos: [],
      criadoEm: agora(),
    };
    this.dados.lotes.push(lote);
    this.salvar();
    return lote;
  }

  /** Põe uma retirada já pesada dentro de um bag aberto. */
  colocarRetiradaNoLote(protocolo: string, loteId: string): Lote {
    const r = this.retirada(protocolo);
    const lote = this.lote(loteId);
    if (!r) throw new ErroDeRegra(`Protocolo ${protocolo} não encontrado.`);
    if (!lote) throw new ErroDeRegra(`Bag ${loteId} não encontrado.`);
    if (r.status !== 'concluida' || !r.pesoKg) throw new ErroDeRegra(`${protocolo} ainda não foi recolhido e pesado.`);
    if (r.lote) throw new ErroDeRegra(`${protocolo} já está no bag ${r.lote}.`);
    if (lote.status !== 'em_triagem') throw new ErroDeRegra(`O bag ${loteId} já foi fechado.`);
    lote.protocolos.push(protocolo);
    lote.entradas = { ...lote.entradas, [protocolo]: agora() };
    lote.pesoKg = Math.round((lote.pesoKg + r.pesoKg) * 100) / 100;
    r.lote = lote.id;
    this.salvar();
    return lote;
  }

  /**
   * Registra uma etapa do processamento. A ordem é obrigatória: não dá para virar pellet
   * sem ter passado pela extrusão. Uma cooperativa de entrada e saída não registra etapas.
   */
  registrarEvento(loteId: string, etapa: EtapaProcesso, extra: { detalhe?: string; tag?: string } = {}): Lote {
    const lote = this.lote(loteId);
    if (!lote) throw new ErroDeRegra(`Bag ${loteId} não encontrado.`);
    if (lote.processo === 'entrada_saida') {
      throw new ErroDeRegra(`${lote.cooperativa} registra só entrada e saída. Informe o destino do bag.`);
    }
    if (lote.destino) throw new ErroDeRegra(`O bag ${loteId} já tem destino final.`);
    const feitas = (lote.eventos ?? []).map((e) => e.etapa);
    const esperada = etapasDoMaterial(lote.material)[feitas.length];
    if (!esperada) throw new ErroDeRegra(`O bag ${loteId} já passou por todas as etapas. Informe o destino.`);
    if (etapa !== esperada) throw new ErroDeRegra(`A próxima etapa do bag ${loteId} é ${esperada}, não ${etapa}.`);
    if (etapa === 'triagem' && lote.pesoKg <= 0) throw new ErroDeRegra(`O bag ${loteId} está vazio.`);

    const em = agora();
    lote.eventos = [...(lote.eventos ?? []), { etapa, em, ...extra }];
    if (etapa === 'triagem') lote.status = 'enfardado';
    if (etapa === 'pellet') {
      lote.status = 'industrializado';
      lote.industrializadoEm = em;
    }
    this.salvar();
    return lote;
  }

  /** Fecha um bag de cooperativa que só registra entrada e saída. */
  fecharLote(loteId: string): Lote {
    const lote = this.lote(loteId);
    if (!lote) throw new ErroDeRegra(`Bag ${loteId} não encontrado.`);
    if (lote.processo !== 'entrada_saida') return this.registrarEvento(loteId, 'triagem');
    if (lote.status !== 'em_triagem') throw new ErroDeRegra(`O bag ${loteId} já foi fechado.`);
    if (lote.pesoKg <= 0) throw new ErroDeRegra(`O bag ${loteId} está vazio.`);
    lote.status = 'enfardado';
    this.salvar();
    return lote;
  }

  definirDestino(loteId: string, destino: Omit<Destino, 'em'>): Lote {
    const lote = this.lote(loteId);
    if (!lote) throw new ErroDeRegra(`Bag ${loteId} não encontrado.`);
    if (lote.destino) throw new ErroDeRegra(`O bag ${loteId} já tem destino final.`);
    if (lote.status === 'em_triagem') throw new ErroDeRegra(`Feche o bag ${loteId} antes de dar destino.`);
    if (destino.tipo === 'industria' && (!destino.empresa || !destino.uf)) {
      throw new ErroDeRegra('Venda para indústria precisa de empresa e UF.');
    }
    if (destino.tipo === 'aterro' && !destino.motivo) throw new ErroDeRegra('Diga o motivo de ir para o aterro.');

    const em = agora();
    lote.destino = { ...destino, uf: destino.uf?.toUpperCase(), em };
    if (destino.tipo === 'industria') lote.status = 'vendido';
    if (destino.tipo === 'aterro') lote.status = 'aterro';
    if (destino.tipo === 'marketplace') {
      lote.status = 'industrializado';
      lote.industrializadoEm ??= em;
    }
    this.salvar();
    return lote;
  }

  criarProduto(p: Omit<Produto, 'id' | 'criadoEm'>): Produto {
    const produto: Produto = {
      ...p,
      id: `PR-${String(proximo(this.dados.produtos.map((x) => x.id))).padStart(2, '0')}`,
      criadoEm: agora(),
    };
    this.dados.produtos.push(produto);
    this.salvar();
    return produto;
  }

  // ---------- PONTOS DE ENTREGA ----------

  criarDescarte(d: Omit<Descarte, 'protocolo' | 'criadoEm'>): Descarte {
    const seq = (this.dados.sequencia.descarte ?? proximo(this.dados.descartes.map((x) => x.protocolo)) - 1) + 1;
    this.dados.sequencia.descarte = seq;
    const descarte: Descarte = { ...d, protocolo: `DC-${String(seq).padStart(5, '0')}`, criadoEm: agora() };
    this.dados.descartes.push(descarte);
    this.salvar();
    return descarte;
  }

  descarte(protocolo: string): Descarte | undefined {
    return this.dados.descartes.find((d) => d.protocolo === protocolo);
  }

  listarDescartes(ponto?: string): Descarte[] {
    return this.dados.descartes.filter((d) => !ponto || d.ponto === ponto);
  }

  descartesDoContato(jid: string): Descarte[] {
    return this.dados.descartes.filter((d) => d.jid === jid);
  }

  /**
   * A cooperativa lê a tag do container e recolhe. O peso é o do container inteiro na balança:
   * inclui o que foi descartado sem registro. Os descartes registrados entram no mesmo bag.
   */
  coletarPonto(ponto: string, pesoKg: number, loteId: string): Descarte[] {
    const lote = this.lote(loteId);
    if (!lote) throw new ErroDeRegra(`Bag ${loteId} não encontrado.`);
    if (lote.status !== 'em_triagem') throw new ErroDeRegra(`O bag ${loteId} já foi fechado.`);
    if (!Number.isFinite(pesoKg) || pesoKg <= 0 || pesoKg > 5000) {
      throw new ErroDeRegra('Informe o peso do container em kg, maior que zero.');
    }
    const em = agora();
    const pendentes = this.dados.descartes.filter((d) => d.ponto === ponto && !d.lote);
    for (const d of pendentes) {
      d.lote = lote.id;
      d.coletadoEm = em;
      lote.entradas = { ...lote.entradas, [d.protocolo]: em };
    }
    lote.descartes = [...(lote.descartes ?? []), ...pendentes.map((d) => d.protocolo)];
    lote.pesoKg = Math.round((lote.pesoKg + pesoKg) * 100) / 100;
    this.salvar();
    return pendentes;
  }
}
