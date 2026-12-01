import type { CalculatorData, FormErrors } from '@/types/calculator';
import { maskWhatsApp } from '@/utils/formatters';
import { CalculatorStep } from './CalculatorStep';
import { TESTE_ULTIMO_PASSO, valorDisfarcado } from './testeUltimoPasso';

interface LeadFormProps {
  data: Pick<CalculatorData, 'nome' | 'whatsapp'>;
  errors: FormErrors<CalculatorData>;
  onChange: <K extends keyof CalculatorData>(field: K, value: CalculatorData[K]) => void;
  /** Economia calculada para a obra (só o tamanho do número é usado: o valor mostrado é falso e borrado). null = sem valor. */
  economia?: number | null;
}

/** Teste v62: o resultado está pronto, mas o valor só é liberado com nome e WhatsApp. */
function ResultadoPronto({ economia }: { economia: number | null }) {
  return (
    <div className="rounded-xl border border-accent-300 bg-accent-50 p-4">
      <p className="flex items-center gap-2 text-base font-bold text-accent-800">
        <svg viewBox="0 0 20 20" className="h-5 w-5 flex-shrink-0" aria-hidden="true">
          <circle cx="10" cy="10" r="10" fill="currentColor" />
          <path d="M5.5 10.5l3 3 6-6.5" stroke="#fff" strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Seu resultado está pronto
      </p>
      {economia ? (
        <>
          <p className="mt-2 text-sm text-navy-600">Quanto você pode economizar no INSS da sua obra:</p>
          <p className="mt-1 select-none text-3xl font-extrabold text-navy-900 blur-[7px]" aria-hidden="true">
            {valorDisfarcado(economia)}
          </p>
          <p className="mt-2 text-sm text-navy-600">Informe seu nome e WhatsApp abaixo para liberar o valor.</p>
        </>
      ) : (
        <p className="mt-2 text-sm text-navy-600">Informe seu nome e WhatsApp abaixo para ver o resultado da sua obra.</p>
      )}
    </div>
  );
}

/** Última etapa da calculadora — para onde enviar a análise (contato + aceite da Política de Privacidade). */
export function LeadForm({ data, errors, onChange, economia = null }: LeadFormProps) {
  return (
    <CalculatorStep
      title="Último passo"
      description="Informe seu contato para ver o resultado da sua obra."
    >
      {TESTE_ULTIMO_PASSO && <ResultadoPronto economia={economia} />}
      <div>
        <label htmlFor="nome" className="field-label">
          Nome
        </label>
        <input
          id="nome"
          name="nome"
          type="text"
          autoComplete="name"
          className={`field-input ${errors.nome ? 'field-input-error' : ''}`}
          placeholder="Seu nome completo"
          value={data.nome}
          onChange={(event) => onChange('nome', event.target.value)}
          aria-invalid={Boolean(errors.nome)}
          aria-describedby={errors.nome ? 'nome-error' : undefined}
        />
        {errors.nome && (
          <p id="nome-error" className="field-error">
            {errors.nome}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="whatsapp" className="field-label">
          WhatsApp com DDD
        </label>
        <input
          id="whatsapp"
          name="whatsapp"
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          className={`field-input ${errors.whatsapp ? 'field-input-error' : ''}`}
          placeholder="(21) 98521-3949"
          value={data.whatsapp}
          onChange={(event) => onChange('whatsapp', maskWhatsApp(event.target.value))}
          aria-invalid={Boolean(errors.whatsapp)}
          aria-describedby={errors.whatsapp ? 'whatsapp-error' : undefined}
        />
        {errors.whatsapp && (
          <p id="whatsapp-error" className="field-error">
            {errors.whatsapp}
          </p>
        )}
      </div>
      <p className="text-xs leading-relaxed text-navy-400">
        Seus dados são usados só para enviar a sua análise e falar sobre a sua obra. Ao enviar, você concorda com a{' '}
        <a href="/privacidade.html" target="_blank" rel="noopener noreferrer" className="font-semibold text-navy-600 underline">
          Política de Privacidade
        </a>
        .
      </p>
    </CalculatorStep>
  );
}
