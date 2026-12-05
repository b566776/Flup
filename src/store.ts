import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TipoMaterial } from './ai/classify.js';
import {
  CERTIFICADORA_PADRAO,
  criarCertificacao,
  criarEventoTrilha,
  type CertificacaoOrigem,
  type EventoTrilha,
  type TipoEventoTrilha,
} from './auditoria.js';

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
  | 'rastrear'
  | 'humano';

export interface Rascunho {
  tipo?: TipoMaterial;
  descricao?: string;
  classificadoPorIA?: boolean;
  codigoBarras?: string;
  volume?: string;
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
  /** Código de barras (EAN-8/13/14) informado pelo gerador, se houver. */
  codigoBarras?: string;
  /** CEP extraído do endereço da retirada, se reconhecido. */
  cep?: string;
  /** Região Administrativa do DF inferida do CEP ou endereço. */
  regiao?: string;
}

/** Fardo que a cooperativa monta juntando várias retiradas do mesmo material. */
export interface Lote {
  id: string;
  material: TipoMaterial;
  pesoKg: number;
  /** Protocolos das retiradas que entraram neste fardo. */
  protocolos: string[];
  cooperativa: string;
  status: 'em_triagem' | 'enfardado' | 'vendido' | 'industrializado';
  /** Quando o fardo fechou. Depois da última retirada que entrou nele. */
  criadoEm: string;
  /** Quando a indústria transformou o fardo. Só existe no status industrializado. */
  industrializadoEm?: string;
  /** Selo de certificação de origem emitido por entidade parceira (ex.: ONG Amigos da Vida). */
  certificacao?: CertificacaoOrigem;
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
  trilha: EventoTrilha[];
  sequencia: { atendimento: number; retirada: number };
}

const vazio = (): Dados => ({
  contatos: {},
  atendimentos: [],
  retiradas: [],
  lotes: [],
  produtos: [],
  trilha: [],
  sequencia: { atendimento: 0, retirada: 0 },
});

const agora = () => new Date().toISOString();

export class Store {
  private dados: Dados;
  private timer: NodeJS.Timeout | null = null;
  /** Só grava se este processo mudou algo. Um processo ocioso não sobrescreve o arquivo. */
  private sujo = false;

  /** arquivo = null mantém tudo só em memória (usado nos testes). */
  constructor(private arquivo: string | null) {
    const lido = arquivo && existsSync(arquivo) ? (JSON.parse(readFileSync(arquivo, 'utf8')) as Partial<Dados>) : {};
    // Banco gravado antes de lotes, produtos e trilha existirem continua abrindo.
    this.dados = {
      ...vazio(),
      ...lido,
      trilha: Array.isArray(lido.trilha) ? lido.trilha : [],
    };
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
    const criadoEm = agora();
    const retirada: Retirada = { ...r, protocolo, status: 'aguardando_coordenador', criadoEm };
    this.dados.retiradas.push(retirada);
    const detalhes = [
      retirada.tipo,
      retirada.volume,
      retirada.regiao,
      retirada.codigoBarras ? `EAN ${retirada.codigoBarras}` : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
    this.anexarEventoTrilha('retirada_criada', protocolo, detalhes, criadoEm);
    return retirada;
  }

  private anexarEventoTrilha(
    tipo: TipoEventoTrilha,
    referenciaId: string,
    resumo: string,
    timestamp = agora(),
  ): EventoTrilha {
    const evento = criarEventoTrilha(this.dados.trilha.at(-1), {
      tipo,
      referenciaId,
      resumo,
      timestamp,
    });
    this.dados.trilha.push(evento);
    this.salvar();
    return evento;
  }

  listarTrilha(referenciaId?: string): EventoTrilha[] {
    if (!referenciaId) return this.dados.trilha;
    const chave = referenciaId.trim().toUpperCase();
    return this.dados.trilha.filter((e) => e.referenciaId.toUpperCase() === chave);
  }

  certificarLote(
    id: string,
    opcoes?: { certificadora?: string; observacao?: string },
  ):
    | { ok: true; lote: Lote; evento: EventoTrilha }
    | { ok: false; codigo: 404 | 409; erro: string } {
    const chave = id.trim().toUpperCase();
    const lote = this.lote(chave);
    if (!lote) {
      return { ok: false, codigo: 404, erro: `Lote ${chave} não encontrado.` };
    }
    if (lote.status === 'em_triagem') {
      return {
        ok: false,
        codigo: 409,
        erro: `Lote ${chave} ainda está em triagem e só pode ser certificado após enfardamento.`,
      };
    }
    if (lote.certificacao) {
      return {
        ok: false,
        codigo: 409,
        erro: `Lote ${chave} já foi certificado por ${lote.certificacao.certificadora}.`,
      };
    }

    const certificadora = opcoes?.certificadora?.trim() || CERTIFICADORA_PADRAO;
    const certificadoEm = agora();
    const evento = this.anexarEventoTrilha(
      'lote_certificado',
      lote.id,
      `Origem certificada por ${certificadora} · ${lote.material} · ${lote.pesoKg} kg`,
      certificadoEm,
    );
    lote.certificacao = criarCertificacao(lote.id, evento.hash, {
      certificadora,
      observacao: opcoes?.observacao,
      certificadoEm,
    });
    this.salvar();
    return { ok: true, lote, evento };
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
}
