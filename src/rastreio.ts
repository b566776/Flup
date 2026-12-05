import { ETAPAS_PROCESSO, etapasDoMaterial, type EtapaProcesso, type Lote, type Produto, type Store } from './store.js';
import type { PontoEntrega } from './pontos.js';

/**
 * Quanto do material de UM gerador entrou num produto.
 *
 * Esse número vai para o comprovante que o cidadão recebe, então ele precisa ser
 * defensável: não é marketing, é uma conta de rateio sobre peso pesado em balança.
 */
export interface ParteDoGerador {
  /** Soma do peso de TODOS os fardos que entraram no produto. */
  entradaTotalKg: number;
  /** Fração do produto que veio deste gerador, entre 0 e 1. */
  fracao: number;
  /** Quilos deste gerador que viraram produto. Nunca passa do que ele entregou. */
  suaParteKg: number;
  suaParteTexto: string;
}

/**
 * @param meuPeso quilos pesados na balança do galpão para a retirada do gerador.
 * @param produto o produto feito com os fardos.
 * @param pesoDoLote peso de um fardo pelo id; undefined para fardo desconhecido.
 */
export function parteDoGerador(
  meuPeso: number,
  produto: Pick<Produto, 'lotes' | 'pesoKgUsado'>,
  pesoDoLote: (id: string) => number | undefined,
): ParteDoGerador {
  // A fração é sobre TODO o material que entrou no produto, não sobre um fardo só:
  // dividir por um fardo daria ao gerador uma fatia muito maior do que a real.
  const entradaTotalKg = produto.lotes.reduce((t, id) => t + (pesoDoLote(id) ?? 0), 0);
  const fracao = entradaTotalKg > 0 ? Math.min(1, meuPeso / entradaTotalKg) : 0;
  // Ninguém pode ter contribuído com mais do que entregou, mesmo se o cadastro
  // do produto disser que ele consumiu mais material do que entrou nos fardos.
  const suaParteKg = Math.round(Math.min(meuPeso, produto.pesoKgUsado * fracao) * 100) / 100;

  return {
    entradaTotalKg,
    fracao,
    suaParteKg,
    suaParteTexto:
      fracao > 0 && fracao < 0.001
        ? 'menos de 0,1% do material deste produto veio de você'
        : `${String(Math.round(fracao * 1000) / 10).replace('.', ',')}% do material deste produto veio de você`,
  };
}

// ---------- TRILHA ----------

export interface Etapa {
  etapa: string;
  titulo: string;
  em: string | null;
  detalhe: string;
  feito: boolean;
  /** Destino ruim (aterro): o painel e a mensagem mostram com destaque, sem esconder. */
  alerta?: boolean;
}

export const NOMES_ETAPA: Record<EtapaProcesso, string> = {
  triagem: 'Separado na esteira e bag fechado',
  lavagem: 'Lavado',
  trituracao: 'Triturado',
  extrusao: 'Extrusado em fio contínuo',
  pellet: 'Virou pellet (matéria-prima)',
};

export interface Trilha {
  protocolo: string;
  origem: 'retirada' | 'descarte';
  jid: string;
  material: string;
  meuPesoKg: number;
  etapas: Etapa[];
  lote: Lote | null;
  /** Parte deste gerador no bag inteiro, mesmo antes de virar produto. */
  noBag: { pesoBagKg: number; fracao: number } | null;
  produtos: (Produto & ParteDoGerador)[];
}

const UF_LOCAL = 'DF';

/** Etapas do bag em diante, iguais para retirada e para descarte em ponto. */
function etapasDoLote(lote: Lote | undefined, store: Store, entradaEm: string | undefined): Etapa[] {
  const etapas: Etapa[] = [
    {
      etapa: 'bag',
      titulo: lote ? `Entrou no bag ${lote.id}` : 'Entrar num bag',
      em: lote ? (entradaEm ?? lote.criadoEm) : null,
      detalhe: lote
        ? [lote.resina ?? lote.material, lote.tag ? `tag ${lote.tag}` : '', `${lote.pesoKg} kg no bag`].filter(Boolean).join(' · ')
        : 'aguardando a triagem',
      feito: Boolean(lote),
    },
  ];

  if (lote?.processo === 'entrada_saida') {
    etapas.push({
      etapa: 'processamento',
      titulo: 'Processamento',
      em: null,
      detalhe: `${lote.cooperativa} registra só a entrada e a saída do material`,
      feito: Boolean(lote.destino),
    });
  } else {
    for (const e of lote ? etapasDoMaterial(lote.material) : ETAPAS_PROCESSO) {
      const ev = lote?.eventos?.find((x) => x.etapa === e);
      etapas.push({
        etapa: e,
        titulo: NOMES_ETAPA[e],
        em: ev?.em ?? null,
        detalhe: ev ? [ev.detalhe, ev.tag ? `tag ${ev.tag}` : ''].filter(Boolean).join(' · ') || 'registrado pela cooperativa' : 'ainda não',
        feito: Boolean(ev),
      });
    }
  }

  const d = lote?.destino;
  if (!d) {
    etapas.push({ etapa: 'destino', titulo: 'Destino final', em: null, detalhe: 'ainda em processamento', feito: false });
  } else if (d.tipo === 'marketplace') {
    const nomes = store.produtosDoLote(lote!.id).map((p) => p.nome);
    etapas.push({ etapa: 'destino', titulo: 'Virou produto novo', em: d.em, detalhe: nomes.join(', ') || 'produto local', feito: true });
  } else if (d.tipo === 'industria') {
    etapas.push({
      etapa: 'destino',
      titulo: 'Vendido para a indústria',
      em: d.em,
      detalhe: `${d.empresa} (${d.uf})${d.uf !== UF_LOCAL ? ' · saiu do DF para ser transformado' : ' · ficou no DF'}`,
      feito: true,
    });
  } else {
    etapas.push({ etapa: 'destino', titulo: 'Foi para o aterro', em: d.em, detalhe: d.motivo ?? 'sem motivo informado', feito: true, alerta: true });
  }
  return etapas;
}

/** A cadeia inteira de um protocolo (RT- ou DC-). null se o protocolo não existe. */
export function trilha(store: Store, protocoloBruto: string, pontos: PontoEntrega[] = []): Trilha | null {
  const protocolo = protocoloBruto.trim().toUpperCase();
  const retirada = store.retirada(protocolo);
  const descarte = retirada ? undefined : store.descarte(protocolo);
  if (!retirada && !descarte) return null;

  const loteId = retirada?.lote ?? descarte?.lote;
  const lote = loteId ? store.lote(loteId) : undefined;
  const meuPesoKg = retirada ? (retirada.pesoKg ?? 0) : (descarte!.gramas ?? 0) / 1000;

  let inicio: Etapa[];
  if (retirada) {
    inicio = [
      { etapa: 'pedido', titulo: 'Você pediu a retirada', em: retirada.criadoEm, detalhe: `${retirada.tipo} · ${retirada.volume}`, feito: true },
      {
        etapa: 'coleta',
        titulo: 'A cooperativa recolheu e pesou',
        em: retirada.concluidaEm ?? null,
        detalhe: retirada.pesoKg ? `${retirada.pesoKg} kg na balança do galpão` : 'aguardando a coleta',
        feito: retirada.status === 'concluida',
      },
    ];
  } else {
    const d = descarte!;
    const ponto = pontos.find((p) => p.id === d.ponto);
    inicio = [
      {
        etapa: 'descarte',
        titulo: `Você descartou em ${ponto?.nome ?? d.ponto}`,
        em: d.criadoEm,
        detalhe: [d.item ?? 'item sem código', d.gramas ? `${d.gramas} g de ${d.resina}` : 'sem peso conhecido', `a ${d.distanciaM} m do container`].join(' · '),
        feito: true,
      },
      {
        etapa: 'coleta',
        titulo: 'A cooperativa recolheu o container',
        em: d.coletadoEm ?? null,
        detalhe: d.coletadoEm ? `tag ${ponto?.tag ?? 'do container'} lida na coleta` : 'aguardando a coleta do container',
        feito: Boolean(d.coletadoEm),
      },
    ];
  }

  const produtos = lote ? store.produtosDoLote(lote.id) : [];
  return {
    protocolo,
    origem: retirada ? 'retirada' : 'descarte',
    jid: (retirada ?? descarte)!.jid,
    material: retirada ? retirada.tipo : `${descarte!.resina ?? 'Plástico'}`,
    meuPesoKg,
    etapas: [...inicio, ...etapasDoLote(lote, store, lote?.entradas?.[protocolo])],
    lote: lote ?? null,
    noBag: lote && lote.pesoKg > 0 ? { pesoBagKg: lote.pesoKg, fracao: Math.min(1, meuPesoKg / lote.pesoKg) } : null,
    produtos: produtos.map((p) => ({ ...p, ...parteDoGerador(meuPesoKg, p, (id) => store.lote(id)?.pesoKg) })),
  };
}

const dia = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }) : '';

/** Peso legível: gramas abaixo de 1 kg, para "45 g" não virar "0,045 kg". */
export function peso(kg: number): string {
  if (kg > 0 && kg < 1) return `${Math.round(kg * 1000)} g`;
  return `${Math.round(kg * 100) / 100} kg`.replace('.', ',');
}

/** A mesma trilha em texto curto para o WhatsApp. */
export function trilhaEmTexto(t: Trilha): string {
  const linhas = [`*${t.protocolo}* · ${t.material}`, ''];
  for (const e of t.etapas) {
    const marca = e.alerta ? '!' : e.feito ? '✓' : '○';
    // "Registrado pela cooperativa" não acrescenta nada no celular: só a data basta.
    const detalhe = e.feito && e.detalhe !== 'registrado pela cooperativa' ? ` — ${e.detalhe}` : '';
    linhas.push(`${marca} ${e.titulo}${e.feito && e.em ? ` (${dia(e.em)})` : ''}${detalhe}`);
  }
  if (t.noBag && t.meuPesoKg > 0) {
    linhas.push('', `Sua parte: ${peso(t.meuPesoKg)} dos ${peso(t.noBag.pesoBagKg)} do bag ${t.lote!.id}.`);
  }
  for (const p of t.produtos) linhas.push(`Em *${p.nome}*: ${peso(p.suaParteKg)} seus, ${p.suaParteTexto}.`);
  return linhas.join('\n');
}

/** Quem tem material num bag, com os próprios protocolos. É a lista de quem recebe aviso. */
export function geradoresDoLote(store: Store, lote: Lote): Map<string, string[]> {
  const porJid = new Map<string, string[]>();
  const add = (jid: string | undefined, protocolo: string) => {
    if (jid) porJid.set(jid, [...(porJid.get(jid) ?? []), protocolo]);
  };
  for (const pr of lote.protocolos) add(store.retirada(pr)?.jid, pr);
  for (const pr of lote.descartes ?? []) add(store.descarte(pr)?.jid, pr);
  return porJid;
}

/**
 * Mensagem de aviso de uma mudança no bag. Só avisa os marcos que interessam a quem descartou:
 * bag fechado, pellet e destino. Lavagem, trituração e extrusão aparecem em "acompanhar", sem
 * mandar uma mensagem por etapa.
 */
export function avisoDoLote(lote: Lote, marco: 'triagem' | 'pellet' | 'destino', seus: string[], produtos: Produto[] = []): string | null {
  const ref = `(${seus.join(', ')})`;
  if (marco === 'triagem') {
    return `Seu material ${ref} foi separado na esteira e está no bag *${lote.id}* de ${lote.resina ?? lote.material}, com ${peso(lote.pesoKg)}${lote.tag ? `, tag ${lote.tag}` : ''}.`;
  }
  if (marco === 'pellet') {
    return `O bag *${lote.id}*, com o seu material ${ref}, virou pellet: matéria-prima pronta para a indústria.`;
  }
  const d = lote.destino;
  if (!d) return null;
  if (d.tipo === 'marketplace') {
    const nomes = produtos.map((p) => `*${p.nome}*`).join(', ') || 'um produto novo';
    return `Boa notícia! O material que você separou ${ref} virou ${nomes}. Veja no marketplace da cooperativa.`;
  }
  if (d.tipo === 'industria') {
    return (
      `O bag *${lote.id}*, com o seu material ${ref}, foi vendido para ${d.empresa} (${d.uf}).` +
      (d.uf !== UF_LOCAL ? ' Ele saiu do DF para ser transformado.' : ' Ele vai ser transformado aqui no DF.')
    );
  }
  return (
    `O bag *${lote.id}*, com o seu material ${ref}, foi para o aterro. Motivo informado pela cooperativa: ${d.motivo}. ` +
    'Contamos isso no painel público de destino do material: esconder não ajuda ninguém a cobrar melhoria.'
  );
}
