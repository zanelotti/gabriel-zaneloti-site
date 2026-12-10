import { useCallback, useState } from 'react';
import { INITIAL_CALCULATOR_DATA } from '@/types/calculator';
import type { CalculatorData, CalculatorStepIndex, FormErrors, INSSResult } from '@/types/calculator';
import { validateAreas, validateContato, validateStep2 } from '@/utils/validation';
import { calculateINSS } from '@/services/calculateINSS';
import { leadService } from '@/services/leadService';
import { temWhatsApp } from '@/services/checarWhatsapp';
import { trackEvent } from '@/services/analytics';

interface UseCalculatorFormReturn {
  data: CalculatorData;
  step: CalculatorStepIndex;
  errors: FormErrors<CalculatorData>;
  /** true depois que os dados foram enviados (o visitante vê só a confirmação — o valor calculado NÃO é mostrado). */
  enviado: boolean;
  isSubmitting: boolean;
  /** INSS sem planejamento, mostrado na confirmação depois do envio (null = não mostrar número). */
  inssSemPlanejamento: number | null;
  updateField: <K extends keyof CalculatorData>(field: K, value: CalculatorData[K]) => void;
  goNext: () => void;
  goBack: () => void;
  submit: () => Promise<void>;
  reset: () => void;
}

/** Leva a tela até o primeiro campo com erro (no celular a mensagem de erro podia ficar fora da tela). */
function mostrarPrimeiroErro(erros: Record<string, unknown>): void {
  const campo = Object.keys(erros)[0];
  if (!campo) return;
  window.setTimeout(() => {
    const el = document.getElementById(campo) || document.querySelector(`[name="${campo}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.focus({ preventScroll: true });
    }
  }, 50);
}

/**
 * Valor que a Receita cobraria sem planejamento, mostrado DEPOIS do envio (na confirmação).
 * Não mostra número para obra terminada antes de 2021 (pode haver decadência: a conta muda muito)
 * nem quando o cálculo não fecha.
 */
function previaDoINSS(data: CalculatorData, r: INSSResult | null): number | null {
  if (data.dataFim && data.dataFim < '2021-01-01') return null;
  return r && r.inssEstimado > 0 ? Math.round(r.inssEstimado) : null;
}

/**
 * Hook central que concentra todo o estado da calculadora em um único objeto
 * (CalculatorData), evitando espalhar os dados entre múltiplos states soltos.
 */
export function useCalculatorForm(): UseCalculatorFormReturn {
  const [data, setData] = useState<CalculatorData>(INITIAL_CALCULATOR_DATA);
  const [step, setStep] = useState<CalculatorStepIndex>(1);
  const [errors, setErrors] = useState<FormErrors<CalculatorData>>({});
  const [enviado, setEnviado] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [started, setStarted] = useState(false);
  const [inssSemPlanejamento, setInssSemPlanejamento] = useState<number | null>(null);

  const updateField = useCallback(
    <K extends keyof CalculatorData>(field: K, value: CalculatorData[K]) => {
      if (!started) {
        setStarted(true);
        trackEvent('calculator_started');
      }
      setData((prev) => ({ ...prev, [field]: value }));
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    },
    [started]
  );

  const goNext = useCallback(() => {
    // Ordem: 1) dados da obra, 2) áreas, 3) contato (o contato fica por último, como nos concorrentes que mais convertem).
    if (step === 1) {
      const stepErrors = validateStep2(data);
      setErrors(stepErrors);
      if (Object.keys(stepErrors).length > 0) {
        mostrarPrimeiroErro(stepErrors);
        return;
      }
      trackEvent('calculator_step_1_completed');
      setStep(2);
      return;
    }

    if (step === 2) {
      const stepErrors = validateAreas(data);
      setErrors(stepErrors);
      if (Object.keys(stepErrors).length > 0) {
        mostrarPrimeiroErro(stepErrors);
        return;
      }
      trackEvent('calculator_step_2_completed');
      setStep(3);
    }
  }, [step, data]);

  const goBack = useCallback(() => {
    setErrors({});
    setStep((prev) => (prev > 1 ? ((prev - 1) as CalculatorStepIndex) : prev));
  }, []);

  const submit = useCallback(async () => {
    const stepErrors = validateContato(data);
    setErrors(stepErrors);
    if (Object.keys(stepErrors).length > 0) {
      mostrarPrimeiroErro(stepErrors);
      return;
    }

    setIsSubmitting(true);
    // v90: o número tem WhatsApp? Se a Lia disser que não, pede para corrigir (a Lia não conseguiria falar com a pessoa).
    // Se não der para saber (Lia fora do ar, demora), segue normal: nunca trava a simulação.
    const tem = await temWhatsApp(data.whatsapp);
    if (tem === false) {
      const erro = { whatsapp: 'Este número não tem WhatsApp. Confira o número, com DDD, para receber o resultado.' };
      setErrors(erro);
      setIsSubmitting(false);
      trackEvent('whatsapp_sem_conta');
      mostrarPrimeiroErro(erro);
      return;
    }
    // Cede o controle ao navegador por um instante antes do cálculo (síncrono e,
    // em geral, quase instantâneo) para garantir que o texto "Calculando..." do
    // botão apareça na tela antes de qualquer processamento — evita a sensação
    // de "travamento" em conexões/dispositivos mais lentos.
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      let calcResult: INSSResult | null = null;
      try {
        // O cálculo continua sendo feito (o CRM e o bot usam esses números),
        // mas o valor NÃO é mostrado ao visitante.
        calcResult = calculateINSS(data);
      } catch {
        // Datas fora da faixa suportada ou combinação de dados que o motor não sabe tratar —
        // não trava a captura do lead por isso (o lead segue sem estimativa automática).
        calcResult = null;
      }

      await leadService.createLead({
        // o envio vale como aceite (aviso da Política de Privacidade ao lado do botão)
        ...{ ...data, aceitaTermos: true },
        inssEstimado: calcResult?.inssEstimado ?? null,
        economiaEstimada: calcResult?.economiaEstimada ?? null,
        percentualReducao: calcResult?.percentualReducao ?? null,
        valorAposReducao: calcResult?.valorAposReducao ?? null,
        detalheInterno: calcResult?.detalheInterno ?? null,
      });

      setInssSemPlanejamento(previaDoINSS(data, calcResult));
      trackEvent('calculator_completed', {
        estado: data.estado,
        tipoObra: data.tipoObra,
      });
      setEnviado(true);
    } finally {
      setIsSubmitting(false);
    }
  }, [data]);

  const reset = useCallback(() => {
    setData(INITIAL_CALCULATOR_DATA);
    setStep(1);
    setErrors({});
    setEnviado(false);
    setStarted(false);
    setInssSemPlanejamento(null);
  }, []);

  return { data, step, errors, enviado, isSubmitting, inssSemPlanejamento, updateField, goNext, goBack, submit, reset };
}
