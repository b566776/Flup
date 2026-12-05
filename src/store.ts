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
  | 'humano';

export interface Rascunho {
  tipo?: TipoMaterial;
  descricao?: string;
  classificadoPorIA?: boolean;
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
}

interface Dados {
  contatos: Record<string, Contato>;
  atendimentos: Atendimento[];
  retiradas: Retirada[];
  sequencia: { atendimento: number; retirada: number };
}

const vazio = (): Dados => ({
  contatos: {},
  atendimentos: [],
  retiradas: [],
  sequencia: { atendimento: 0, retirada: 0 },
});

const agora = () => new Date().toISOString();

export class Store {
  private dados: Dados;
  private timer: NodeJS.Timeout | null = null;

  /** arquivo = null mantém tudo só em memória (usado nos testes). */
  constructor(private arquivo: string | null) {
    this.dados = arquivo && existsSync(arquivo) ? (JSON.parse(readFileSync(arquivo, 'utf8')) as Dados) : vazio();
  }

  private salvar(): void {
    if (!this.arquivo || this.timer) return;
    this.timer = setTimeout(() => this.gravarAgora(), 200);
  }

  gravarAgora(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.arquivo) return;
    mkdirSync(dirname(this.arquivo), { recursive: true });
    const tmp = `${this.arquivo}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.dados, null, 2));
    renameSync(tmp, this.arquivo);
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
}
