import { useEffect, useMemo, useRef, type FormEvent } from 'react';
import { Container } from '@/components/ui/Container';
import { SectionHeading } from '@/components/ui/SectionHeading';
import { useCalculatorForm } from '@/hooks/useCalculatorForm';
import { ProgressBar } from './ProgressBar';
import { LeadForm } from './LeadForm';
import { ObraDataStep } from './ObraDataStep';
import { AreasStep } from './AreasStep';
import { Confirmacao } from './Confirmacao';
import { calculateINSS } from '@/services/calculateINSS';
import { NOME_DO_TESTE, TESTE_ULTIMO_PASSO } from './testeUltimoPasso';

/** O que vem na análise (a promessa das 24h precisa dizer o que a pessoa recebe). */
const NA_ANALISE = [
  'Quanto a Receita cobraria de INSS da sua obra',
  'Quanto dá para reduzir, com base na IN RFB 2.021/2021',
  'O que falta para regularizar e tirar a CND',
];

function ListaDaAnalise() {
  return (
    <ul className="mt-3 space-y-1.5">
      {NA_ANALISE.map((item) => (
        <li key={item} className="flex items-start gap-2 text-sm text-navy-700">
          <svg viewBox="0 0 16 16" fill="none" className="mt-0.5 h-4 w-4 flex-shrink-0 text-accent-600" aria-hidden="true">
            <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

interface CalculatorProps {
  /** true = só o cartão da calculadora (dentro do topo da página), sem a seção e o título próprios. */
  embedded?: boolean;
  /** Avisa quando os dados foram enviados (ou a tela volta ao início), para o topo da página ajustar o layout. */
  onResultChange?: (enviado: boolean) => void;
}

/**
 * Calculadora em 3 etapas: 1) obra, 2) áreas, 3) contato (o contato fica por último). IMPORTANTE: o valor do cálculo NÃO aparece mais na
 * tela do visitante — ele é calculado por trás (para o CRM e para o bot) e,
 * ao final, o visitante só vê uma confirmação: "um analista vai entrar em
 * contato pelo WhatsApp". Quem apresenta o valor do serviço é a conversa.
 */
export function Calculator({ embedded = false, onResultChange }: CalculatorProps = {}) {
  const { data, step, errors, enviado, isSubmitting, inssSemPlanejamento, updateField, goNext, goBack, submit, reset } =
    useCalculatorForm();

  useEffect(() => {
    onResultChange?.(enviado);
  }, [enviado, onResultChange]);

  // Teste v62: economia da obra para o quadro "Seu resultado está pronto" (o número na tela é falso e borrado).
  const ultimoPassoAberto = TESTE_ULTIMO_PASSO && !enviado && step === 3;
  const economiaDaObra = useMemo(() => {
    if (!ultimoPassoAberto) return null;
    try {
      const r = calculateINSS(data);
      return r && r.economiaEstimada > 0 ? r.economiaEstimada : null;
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ultimoPassoAberto]);

  // No celular, o botão flutuante do WhatsApp some enquanto o último passo está aberto (CSS em index.css).
  // E a gravação do Clarity ganha a marca do teste, para comparar antes/depois.
  useEffect(() => {
    if (!ultimoPassoAberto) return;
    document.body.classList.add('ultimo-passo-aberto');
    try {
      window.clarity?.('set', 'teste_ultimo_passo', NOME_DO_TESTE);
    } catch {
      /* sem Clarity, sem problema */
    }
    // Além da regra do CSS, esconde direto no próprio botão (02/12: no Clarity ele ainda aparecia em um Android).
    // Vale para tela de até 1023 px (celular e tablet, em pé ou deitado).
    const botoes = Array.from(document.querySelectorAll<HTMLElement>("a[aria-label='Falar no WhatsApp']"));
    const telaPequena = window.matchMedia('(max-width: 1023px)').matches;
    if (telaPequena) botoes.forEach((b) => b.style.setProperty('display', 'none', 'important'));
    return () => {
      document.body.classList.remove('ultimo-passo-aberto');
      botoes.forEach((b) => b.style.removeProperty('display'));
    };
  }, [ultimoPassoAberto]);

  const cartaoRef = useRef<HTMLDivElement>(null);
  const formContatoRef = useRef<HTMLFormElement>(null);
  const botaoEnviarRef = useRef<HTMLButtonElement>(null);

  // A cada troca de etapa (Continuar ou Voltar), a tela sobe até o topo do formulário, logo abaixo do menu fixo,
  // para o cliente ver que tem uma etapa nova para preencher (antes ele ficava parado no fim da página).
  // No último passo, no PC, se o formulário inteiro não couber a partir do topo, mantém o jeito da v36: mostra do
  // título "Último passo" até o botão (ou pelo menos o botão). No celular o botão já fica grudado no rodapé.
  const etapaAnterior = useRef(step);
  useEffect(() => {
    if (enviado) return;
    if (etapaAnterior.current === step) return; // primeira abertura da página: não rola nada
    etapaAnterior.current = step;
    const id = window.setTimeout(() => {
      const cartao = cartaoRef.current;
      if (!cartao) return;
      const menu = document.querySelector('header');
      const cabecalho = (menu ? Math.max(0, menu.getBoundingClientRect().bottom) : 80) + 12; // menu fixo + folga
      const alturaTela = window.innerHeight;
      let alvo = window.scrollY + cartao.getBoundingClientRect().top - cabecalho;

      const form = formContatoRef.current;
      const botao = botaoEnviarRef.current;
      const botaoGrudado = botao?.parentElement ? getComputedStyle(botao.parentElement).position === 'sticky' : false;
      if (step === 3 && form && botao && !botaoGrudado) {
        const fimDoBotao = window.scrollY + botao.getBoundingClientRect().bottom;
        if (fimDoBotao - alvo > alturaTela - 16) {
          const f = form.getBoundingClientRect();
          alvo =
            f.height + cabecalho <= alturaTela
              ? window.scrollY + f.top - cabecalho
              : fimDoBotao - alturaTela + 16;
        }
      }
      window.scrollTo({ top: Math.max(0, alvo), behavior: 'smooth' });
    }, 60);
    return () => window.clearTimeout(id);
  }, [step, enviado]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit();
  };

  const handleStepSubmit = (event: FormEvent) => {
    event.preventDefault();
    goNext();
  };

  const cartao = (
    <div
      ref={cartaoRef}
      id={embedded ? 'calculadora' : undefined}
      className={
        embedded
          ? 'mx-auto w-full max-w-2xl scroll-mt-24 rounded-xl2 border border-navy-100 bg-white p-5 shadow-card sm:p-8'
          : 'mx-auto mt-10 max-w-2xl rounded-xl2 border border-navy-100 bg-white p-6 shadow-card sm:p-10'
      }
    >
      {embedded && !enviado && (
        <div className="mb-6">
          <span className="section-eyebrow">Análise gratuita em até 24h</span>
          <h2 className="mt-1 text-xl font-bold text-navy-900 sm:text-2xl">
            Descubra quanto dá para reduzir o INSS da sua obra
          </h2>
          {step === 1 && (
            <>
              <p className="mt-2 text-sm text-navy-500">
                Em até 24 horas você recebe no WhatsApp:
              </p>
              <ListaDaAnalise />
            </>
          )}
        </div>
      )}

      {!enviado && (
        <div className="mb-8">
          <ProgressBar currentStep={step} />
        </div>
      )}

      {!enviado && step === 1 && (
        <form onSubmit={handleStepSubmit} noValidate>
          <ObraDataStep data={data} errors={errors} onChange={updateField} />
          <div className="mt-8 flex justify-end">
            <button type="submit" className="btn-primary w-full sm:w-auto">
              Continuar
            </button>
          </div>
        </form>
      )}

      {!enviado && step === 2 && (
        <form onSubmit={handleStepSubmit} noValidate>
          <AreasStep data={data} errors={errors} onChange={updateField} />
          <div className="mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
            <button type="button" onClick={goBack} className="btn-outline">
              Voltar
            </button>
            <button type="submit" className="btn-primary">
              Continuar
            </button>
          </div>
        </form>
      )}

      {!enviado && step === 3 && (
        <form ref={formContatoRef} onSubmit={handleSubmit} noValidate>
          <LeadForm data={data} errors={errors} onChange={updateField} economia={economiaDaObra} />
          {/*
            O botão de enviar precisa estar SEMPRE na tela: o Clarity mostrou gente preenchendo nome e WhatsApp e
            indo embora sem apertar (no PC o botão ficava abaixo da dobra; no celular, escondido pelo teclado).
            No celular ele fica "grudado" no rodapé da tela enquanto o formulário estiver visível (com espaço à
            direita para não ficar embaixo do botão flutuante do WhatsApp). No PC volta ao normal.
          */}
          <div
            className={`sticky bottom-0 z-30 -mx-5 mt-6 border-t border-navy-100 bg-white py-3 pl-5 sm:static sm:mx-0 sm:mt-8 sm:border-0 sm:bg-transparent sm:p-0 ${
              TESTE_ULTIMO_PASSO ? 'pr-5' : 'pr-16'
            }`}
          >
            {TESTE_ULTIMO_PASSO && (
              <p className="mb-2 text-center text-sm font-semibold text-accent-700">
                <span aria-hidden="true">🔒 </span>Grátis e sem compromisso. Você não paga nada adiantado.
              </p>
            )}
            <button ref={botaoEnviarRef} type="submit" className="btn-primary w-full" disabled={isSubmitting}>
              {isSubmitting ? 'Conferindo...' : 'Ver o resultado da minha obra'}
            </button>
          </div>
          <div className="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:justify-between">
            <button type="button" onClick={goBack} className="btn-outline w-full sm:w-auto" disabled={isSubmitting}>
              Voltar
            </button>
            {!TESTE_ULTIMO_PASSO && <p className="text-center text-xs text-navy-400 sm:text-right">Sem custo e sem compromisso.</p>}
          </div>
        </form>
      )}

      {enviado && <Confirmacao data={data} inssSemPlanejamento={inssSemPlanejamento} onReset={reset} />}
    </div>
  );

  if (embedded) return cartao;

  return (
    <section id="calculadora" className="scroll-mt-20 bg-navy-50 py-20 sm:py-28">
      <Container>
        <SectionHeading
          eyebrow="Análise gratuita em até 24h"
          title="Descubra quanto dá para reduzir o INSS da sua obra"
          description="Responda sobre a obra em 1 minuto. Em até 24 horas você recebe a análise no WhatsApp."
        />
        {cartao}
      </Container>
    </section>
  );
}
