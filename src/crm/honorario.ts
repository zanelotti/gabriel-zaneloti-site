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
