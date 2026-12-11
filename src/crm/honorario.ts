import type { Lead } from '@/types/lead';

/**
 * Regra do honorário do Gabriel (a mesma da Lia, bot-whatsapp/src/util.js calcularHonorario, e da calculadora):
 *  - Pessoa física: 12% da economia; se der menos de R$ 800, fica R$ 800 (honorário mínimo).
 *  - Pessoa jurídica: R$ 1.000 + 12% da economia.
 * v89 (Gabriel, 10/12): o CRM mostrava sempre 12%, mesmo abaixo de R$ 800.
 */
export const HONORARIO_PERCENTUAL = 0.12;
export const HONORARIO_MINIMO_PF = 800;
export const HONORARIO_BASE_PJ = 1000;

export function honorarioDaEconomia(economia: number, responsavel?: string | null): number {
  const doze = Math.max(0, economia) * HONORARIO_PERCENTUAL;
  const valor = responsavel === 'PJ' ? HONORARIO_BASE_PJ + doze : Math.max(HONORARIO_MINIMO_PF, doze);
  return Math.round(valor * 100) / 100;
}

/** Honorário estimado do lead (null quando não há economia calculada). */
export function honorarioDoLead(lead: Pick<Lead, 'economiaEstimada' | 'responsavel'>): number | null {
  if (lead.economiaEstimada === null || lead.economiaEstimada === undefined) return null;
  return honorarioDaEconomia(lead.economiaEstimada, lead.responsavel);
}

/**
 * v94 (Gabriel, 11/12): obra em andamento (pessoa física). Total igual (12%, mínimo R$ 800), pago por mês nos meses que
 * faltam depois da assinatura, com parcela mínima de R$ 200; quando as parcelas acabam e ainda há guia (meses que faltam
 * ou atraso), R$ 100 por mês de guia. Ex.: R$ 800 em 10 meses = 4x R$ 200 + 6x R$ 100. Mesma conta da Lia (util.js planoAndamento).
 */
export const PARCELA_MINIMA_ANDAMENTO = 200;
export const GUIA_MENSAL = 100;

export interface PlanoAndamento {
  total: number;
  meses: number;
  parcelas: number;
  valorParcela: number;
  mesesSoGuia: number;
}

function obraEmAndamento(lead: Pick<Lead, 'situacao' | 'dataFim'>, hoje: string): boolean {
  const s = String(lead.situacao || '');
  if (/^(em_construcao|iniciar_em_breve)$/.test(s)) return true;
  if (/^(concluida|construida)/.test(s)) return false;
  const fim = String(lead.dataFim || '').slice(0, 7);
  return Boolean(fim && fim >= hoje.slice(0, 7));
}

export function planoAndamento(
  lead: Pick<Lead, 'economiaEstimada' | 'responsavel' | 'situacao' | 'dataFim'>,
  hoje = new Date().toISOString().slice(0, 10)
): PlanoAndamento | null {
  if (lead.responsavel === 'PJ' || !obraEmAndamento(lead, hoje)) return null;
  const total = honorarioDoLead(lead);
  const m = String(lead.dataFim || '').match(/^(\d{4})-(\d{2})/);
  if (total === null || !m) return null;
  const h = hoje.match(/^(\d{4})-(\d{2})/)!;
  const meses = Math.max(1, Number(m[1]) * 12 + Number(m[2]) - (Number(h[1]) * 12 + Number(h[2])));
  const parcelas = Math.max(1, Math.min(meses, Math.floor(total / PARCELA_MINIMA_ANDAMENTO)));
  return { total, meses, parcelas, valorParcela: Math.round(total / parcelas), mesesSoGuia: meses - parcelas };
}
