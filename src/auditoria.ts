import { createHash } from 'node:crypto';

/**
 * Trilha auditável local por cadeia de hashes SHA-256 e helpers de certificação
 * de origem. Pronta para ancoragem futura em rede pública (ex.: OriginTrail)
 * sem acoplar o protótipo a APIs externas pagas.
 */

export const HASH_GENESIS = 'GENESIS';
export const CERTIFICADORA_PADRAO = 'ONG Amigos da Vida';

export type TipoEventoTrilha =
  | 'retirada_criada'
  | 'retirada_pesada'
  | 'lote_criado'
  | 'lote_certificado'
  | 'produto_criado';

export interface EventoTrilha {
  indice: number;
  tipo: TipoEventoTrilha;
  referenciaId: string;
  resumo: string;
  timestamp: string;
  hashAnterior: string;
  hash: string;
}

export interface CertificacaoOrigem {
  certificadora: string;
  codigoSelo: string;
  certificadoEm: string;
  observacao?: string;
  hashEvento: string;
}

export interface ResultadoIntegridade {
  valida: boolean;
  totalEventos: number;
  ultimoHash: string;
  erroNoIndice?: number;
  motivo?: string;
}

/** Calcula o SHA-256 hexadecimal de um objeto serializado em JSON. */
export function hashObjeto(valor: unknown): string {
  return createHash('sha256').update(JSON.stringify(valor)).digest('hex');
}

/** Cria o próximo evento encadeado da trilha auditável. */
export function criarEventoTrilha(
  anterior: EventoTrilha | undefined,
  dados: {
    tipo: TipoEventoTrilha;
    referenciaId: string;
    resumo: string;
    timestamp?: string;
  },
): EventoTrilha {
  const indice = anterior ? anterior.indice + 1 : 0;
  const hashAnterior = anterior ? anterior.hash : HASH_GENESIS;
  const timestamp = dados.timestamp ?? new Date().toISOString();
  const corpo = {
    indice,
    tipo: dados.tipo,
    referenciaId: dados.referenciaId,
    resumo: dados.resumo,
    timestamp,
    hashAnterior,
  };
  return { ...corpo, hash: hashObjeto(corpo) };
}

/** Verifica sequencialidade, encadeamento e hash SHA-256 de toda a trilha. */
export function verificarIntegridade(trilha: readonly EventoTrilha[]): ResultadoIntegridade {
  if (trilha.length === 0) {
    return { valida: true, totalEventos: 0, ultimoHash: HASH_GENESIS };
  }

  for (let i = 0; i < trilha.length; i++) {
    const ev = trilha[i]!;
    const anteriorEsperado = i === 0 ? HASH_GENESIS : trilha[i - 1]!.hash;

    if (ev.indice !== i) {
      return {
        valida: false,
        totalEventos: trilha.length,
        ultimoHash: trilha[trilha.length - 1]!.hash,
        erroNoIndice: i,
        motivo: `Índice divergente no evento ${i} (encontrado ${ev.indice}).`,
      };
    }

    if (ev.hashAnterior !== anteriorEsperado) {
      return {
        valida: false,
        totalEventos: trilha.length,
        ultimoHash: trilha[trilha.length - 1]!.hash,
        erroNoIndice: i,
        motivo: `Encadeamento quebrado no evento ${i} (hashAnterior não confere).`,
      };
    }

    const hashEsperado = hashObjeto({
      indice: ev.indice,
      tipo: ev.tipo,
      referenciaId: ev.referenciaId,
      resumo: ev.resumo,
      timestamp: ev.timestamp,
      hashAnterior: ev.hashAnterior,
    });

    if (ev.hash !== hashEsperado) {
      return {
        valida: false,
        totalEventos: trilha.length,
        ultimoHash: trilha[trilha.length - 1]!.hash,
        erroNoIndice: i,
        motivo: `Hash SHA-256 inválido no evento ${i} (${ev.referenciaId}).`,
      };
    }
  }

  return {
    valida: true,
    totalEventos: trilha.length,
    ultimoHash: trilha[trilha.length - 1]!.hash,
  };
}

/** Monta o selo de certificação de origem vinculado ao hash do evento na trilha. */
export function criarCertificacao(
  loteId: string,
  hashEvento: string,
  opcoes?: { certificadora?: string; observacao?: string; certificadoEm?: string },
): CertificacaoOrigem {
  const certificadora = opcoes?.certificadora?.trim() || CERTIFICADORA_PADRAO;
  const certificadoEm = opcoes?.certificadoEm ?? new Date().toISOString();
  const observacao = opcoes?.observacao?.trim();
  return {
    certificadora,
    codigoSelo: `FLUP-CERT-${loteId}-${hashEvento.slice(0, 8).toUpperCase()}`,
    certificadoEm,
    ...(observacao ? { observacao } : {}),
    hashEvento,
  };
}
