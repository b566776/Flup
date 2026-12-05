import type { TipoMaterial } from './ai/classify.js';
import { verificarIntegridade, type EventoTrilha } from './auditoria.js';
import { extrairLocalizacao, REGIAO_NAO_INFORMADA } from './localizacao.js';
import type { Lote, Produto, Retirada } from './store.js';

/**
 * Cálculo puro de métricas ESG (Ambiental, Social e Governança) da FLUP.
 * Regra invariável: peso reciclado e CO₂ evitado consideram EXCLUSIVAMENTE
 * retiradas concluídas com peso real pesado em balança (`retirada.pesoKg`).
 */

export const FATORES_CO2_KG: Readonly<Record<TipoMaterial, number>> = {
  Plástico: 1.5,
  'Papel e papelão': 0.9,
  Vidro: 0.3,
  Metal: 4.0,
  'Longa vida': 0.8,
  Misturado: 1.0,
  'Não reciclável': 0,
};

export const METODOLOGIA_CO2 =
  'Fatores conservadores de referência (kg CO₂e evitado por kg reciclado) aplicados exclusivamente sobre peso real pesado na balança do galpão (retiradas concluídas com pesoKg > 0). Estimativas por foto ou faixa de sacos nunca entram no cálculo.';

export interface EsgPorMaterial {
  material: TipoMaterial;
  retiradas: number;
  pesoKg: number;
  fatorCo2: number;
  co2EvitadoKg: number;
}

export interface EsgPorRegiao {
  regiao: string;
  retiradasPesadas: number;
  pesoKg: number;
  co2EvitadoKg: number;
  geradores: number;
}

export interface RelatorioEsg {
  totalPesadoKg: number;
  co2EvitadoKg: number;
  porMaterial: EsgPorMaterial[];
  porRegiao: EsgPorRegiao[];
  ambiental: {
    totalPesadoKg: number;
    co2EvitadoKg: number;
    lotesIndustrializados: number;
    produtosGerados: number;
    fatoresCo2: Readonly<Record<TipoMaterial, number>>;
    metodologia: string;
  };
  social: {
    geradoresUnicos: number;
    geradoresComMaterialPesado: number;
    retiradasTotal: number;
    retiradasConcluidas: number;
    retiradasAguardandoCoordenador: number;
    regioesAtendidas: number;
  };
  governanca: {
    totalLotes: number;
    lotesCertificados: number;
    percentualLotesCertificados: number;
    pesoCertificadoKg: number;
    trilhaIntegra: boolean;
    totalEventosTrilha: number;
    ultimoHash: string;
  };
  metodologia: string;
  geradoEm: string;
}

export interface EntradaEsg {
  retiradas: readonly Retirada[];
  lotes: readonly Lote[];
  produtos: readonly Produto[];
  trilha: readonly EventoTrilha[];
}

const arredondar2 = (n: number): number => Math.round(n * 100) / 100;
const arredondar1 = (n: number): number => Math.round(n * 10) / 10;

function ehRetiradaPesada(r: Retirada): r is Retirada & { pesoKg: number } {
  return r.status === 'concluida' && typeof r.pesoKg === 'number' && Number.isFinite(r.pesoKg) && r.pesoKg > 0;
}

export function calcularEsg(entrada: EntradaEsg): RelatorioEsg {
  const { retiradas, lotes, produtos, trilha } = entrada;
  const pesadas = retiradas.filter(ehRetiradaPesada);

  let somaPeso = 0;
  let somaCo2 = 0;

  const mapaMaterial = new Map<TipoMaterial, { retiradas: number; pesoKg: number; co2EvitadoKg: number }>();
  const mapaRegiao = new Map<string, { retiradasPesadas: number; pesoKg: number; co2EvitadoKg: number; jids: Set<string> }>();

  for (const r of pesadas) {
    const fator = FATORES_CO2_KG[r.tipo] ?? 0;
    const co2 = r.pesoKg * fator;
    somaPeso += r.pesoKg;
    somaCo2 += co2;

    const atualMat = mapaMaterial.get(r.tipo) ?? { retiradas: 0, pesoKg: 0, co2EvitadoKg: 0 };
    atualMat.retiradas += 1;
    atualMat.pesoKg += r.pesoKg;
    atualMat.co2EvitadoKg += co2;
    mapaMaterial.set(r.tipo, atualMat);

    const nomeRegiao = r.regiao?.trim() || extrairLocalizacao(r.endereco).regiao || REGIAO_NAO_INFORMADA;
    const atualReg = mapaRegiao.get(nomeRegiao) ?? {
      retiradasPesadas: 0,
      pesoKg: 0,
      co2EvitadoKg: 0,
      jids: new Set<string>(),
    };
    atualReg.retiradasPesadas += 1;
    atualReg.pesoKg += r.pesoKg;
    atualReg.co2EvitadoKg += co2;
    atualReg.jids.add(r.jid);
    mapaRegiao.set(nomeRegiao, atualReg);
  }

  const porMaterial: EsgPorMaterial[] = [...mapaMaterial.entries()]
    .map(([material, m]) => ({
      material,
      retiradas: m.retiradas,
      pesoKg: arredondar2(m.pesoKg),
      fatorCo2: FATORES_CO2_KG[material] ?? 0,
      co2EvitadoKg: arredondar2(m.co2EvitadoKg),
    }))
    .sort((a, b) => b.pesoKg - a.pesoKg || a.material.localeCompare(b.material));

  const porRegiao: EsgPorRegiao[] = [...mapaRegiao.entries()]
    .map(([regiao, g]) => ({
      regiao,
      retiradasPesadas: g.retiradasPesadas,
      pesoKg: arredondar2(g.pesoKg),
      co2EvitadoKg: arredondar2(g.co2EvitadoKg),
      geradores: g.jids.size,
    }))
    .sort((a, b) => b.pesoKg - a.pesoKg || a.regiao.localeCompare(b.regiao));

  const totalPesadoKg = arredondar2(somaPeso);
  const co2EvitadoKg = arredondar2(somaCo2);

  const lotesIndustrializados = lotes.filter((l) => l.status === 'industrializado').length;
  const lotesCertificados = lotes.filter((l) => Boolean(l.certificacao));
  const percentualLotesCertificados =
    lotes.length > 0 ? arredondar1((lotesCertificados.length / lotes.length) * 100) : 0;
  const pesoCertificadoKg = arredondar2(lotesCertificados.reduce((acc, l) => acc + l.pesoKg, 0));

  const integridade = verificarIntegridade(trilha);
  const regioesAtendidas = porRegiao.filter((g) => g.regiao !== REGIAO_NAO_INFORMADA).length;

  return {
    totalPesadoKg,
    co2EvitadoKg,
    porMaterial,
    porRegiao,
    ambiental: {
      totalPesadoKg,
      co2EvitadoKg,
      lotesIndustrializados,
      produtosGerados: produtos.length,
      fatoresCo2: FATORES_CO2_KG,
      metodologia: METODOLOGIA_CO2,
    },
    social: {
      geradoresUnicos: new Set(retiradas.filter((r) => r.status !== 'cancelada').map((r) => r.jid)).size,
      geradoresComMaterialPesado: new Set(pesadas.map((r) => r.jid)).size,
      retiradasTotal: retiradas.length,
      retiradasConcluidas: pesadas.length,
      retiradasAguardandoCoordenador: retiradas.filter((r) => r.status === 'aguardando_coordenador').length,
      regioesAtendidas,
    },
    governanca: {
      totalLotes: lotes.length,
      lotesCertificados: lotesCertificados.length,
      percentualLotesCertificados,
      pesoCertificadoKg,
      trilhaIntegra: integridade.valida,
      totalEventosTrilha: integridade.totalEventos,
      ultimoHash: integridade.ultimoHash,
    },
    metodologia: METODOLOGIA_CO2,
    geradoEm: new Date().toISOString(),
  };
}

/** Gera relatório ESG completo em Markdown pronto para download e prestação de contas. */
export function gerarRelatorioEsgMarkdown(rel: RelatorioEsg): string {
  const linhas: string[] = [
    '# Relatório ESG & Rastreabilidade — FLUP',
    '',
    `Gerado em: ${rel.geradoEm}`,
    '',
    '## Resumo Executivo',
    '',
    '### E — Ambiental',
    `- **Peso real reciclado (balança):** ${rel.ambiental.totalPesadoKg} kg`,
    `- **CO₂ evitado estimado:** ${rel.ambiental.co2EvitadoKg} kg CO₂e`,
    `- **Lotes industrializados:** ${rel.ambiental.lotesIndustrializados}`,
    `- **Produtos circulares rastreados:** ${rel.ambiental.produtosGerados}`,
    '',
    '### S — Social',
    `- **Geradores únicos atendidos:** ${rel.social.geradoresUnicos}`,
    `- **Geradores com material pesado:** ${rel.social.geradoresComMaterialPesado}`,
    `- **Retiradas concluídas e pesadas:** ${rel.social.retiradasConcluidas} de ${rel.social.retiradasTotal}`,
    `- **Retiradas aguardando coordenador:** ${rel.social.retiradasAguardandoCoordenador}`,
    `- **Regiões Administrativas do DF atendidas:** ${rel.social.regioesAtendidas}`,
    '',
    '### G — Governança e Auditoria',
    `- **Lotes certificados na origem:** ${rel.governanca.lotesCertificados} de ${rel.governanca.totalLotes} (${rel.governanca.percentualLotesCertificados}%)`,
    `- **Volume certificado:** ${rel.governanca.pesoCertificadoKg} kg`,
    `- **Integridade da trilha SHA-256:** ${rel.governanca.trilhaIntegra ? 'Íntegra (válida)' : 'Atenção: divergência detectada'}`,
    `- **Eventos encadeados:** ${rel.governanca.totalEventosTrilha}`,
    `- **Último hash SHA-256:** \`${rel.governanca.ultimoHash}\``,
    '',
    '## Quebra por Material (peso real de balança)',
    '',
  ];

  if (rel.porMaterial.length === 0) {
    linhas.push('_Nenhuma retirada concluída e pesada registrada até o momento._', '');
  } else {
    linhas.push('| Material | Retiradas | Peso (kg) | Fator (kg CO₂e/kg) | CO₂ evitado (kg) |');
    linhas.push('| --- | ---: | ---: | ---: | ---: |');
    for (const m of rel.porMaterial) {
      linhas.push(`| ${m.material} | ${m.retiradas} | ${m.pesoKg} | ${m.fatorCo2} | ${m.co2EvitadoKg} |`);
    }
    linhas.push('');
  }

  linhas.push('## Quebra por Região Administrativa (DF)', '');
  if (rel.porRegiao.length === 0) {
    linhas.push('_Nenhuma retirada concluída e pesada registrada até o momento._', '');
  } else {
    linhas.push('| Região Administrativa | Retiradas pesadas | Peso (kg) | CO₂ evitado (kg) | Geradores |');
    linhas.push('| --- | ---: | ---: | ---: | ---: |');
    for (const r of rel.porRegiao) {
      linhas.push(`| ${r.regiao} | ${r.retiradasPesadas} | ${r.pesoKg} | ${r.co2EvitadoKg} | ${r.geradores} |`);
    }
    linhas.push('');
  }

  linhas.push('## Metodologia e Salvaguardas', '', rel.metodologia, '');
  return linhas.join('\n');
}
