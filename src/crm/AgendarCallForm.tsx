import { useState } from 'react';
import type { Lead } from '@/types/lead';
import { crmAgendamentoService } from '@/services/crmService';

/** Converte "2026-12-10" + "14:30" (horário de Brasília) em ISO. Brasília não tem horário de verão desde 2019: sempre -03:00. */
function paraISO(data: string, hora: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !/^\d{2}:\d{2}$/.test(hora)) return null;
  const ms = Date.parse(`${data}T${hora}:00-03:00`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function hojeEmBrasilia(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

function descrever(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/**
 * Botão "Agendar call online" no card do lead (pedido do Gabriel, 09/12): dia, hora, duração e link da reunião.
 * O agendamento aparece na aba Agenda, vira evento no Google Agenda e a Lia avisa o cliente no WhatsApp.
 */
export function AgendarCallForm({ lead, onAgendado }: { lead: Lead; onAgendado?: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [data, setData] = useState('');
  const [hora, setHora] = useState('');
  const [duracao, setDuracao] = useState(30);
  const [link, setLink] = useState('');
  const [email, setEmail] = useState('');
  const [avisar, setAvisar] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [feito, setFeito] = useState<string | null>(null);

  const agendar = async () => {
    setErro(null);
    const inicio = paraISO(data, hora);
    if (!inicio) {
      setErro('Escolha o dia e a hora.');
      return;
    }
    if (Date.parse(inicio) < Date.now()) {
      setErro('Esse horário já passou.');
      return;
    }
    const linkLimpo = link.trim();
    if (linkLimpo && !/^https?:\/\/\S+$/i.test(linkLimpo)) {
      setErro('O link da reunião precisa começar com https://');
      return;
    }
    setEnviando(true);
    try {
      const r = await crmAgendamentoService.agendarCallManual({
        nome: lead.nome || 'Cliente',
        whatsapp: lead.whatsapp || '',
        inicio,
        duracao,
        link: linkLimpo || undefined,
        email: email.trim() || undefined,
        avisarCliente: avisar,
      });
      const partes = [`Call marcada para ${descrever(r.inicio)}.`];
      partes.push(r.calendarOk ? 'Está no seu Google Agenda.' : 'Não entrou no Google Agenda: anote na sua agenda.');
      if (avisar) partes.push('A Lia manda a confirmação no WhatsApp do cliente e lembra 24h e 1h antes.');
      if (r.emailCliente === 'enviado') partes.push('O cliente também recebeu por e-mail.');
      setFeito(partes.join(' '));
      onAgendado?.();
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não consegui marcar a call.');
    } finally {
      setEnviando(false);
    }
  };

  if (feito) {
    return <p className="mt-3 rounded-xl bg-accent-50 p-3 text-sm font-medium text-accent-800">✅ {feito}</p>;
  }

  if (!aberto) {
    return (
      <button type="button" onClick={() => setAberto(true)} className="btn-outline mt-3 w-full" disabled={!lead.whatsapp}>
        📅 Agendar call online
      </button>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-navy-100 p-4">
      <p className="text-sm font-bold text-navy-900">📅 Agendar call online</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <label className="field-label">Dia</label>
          <input type="date" className="field-input" min={hojeEmBrasilia()} value={data} onChange={(e) => setData(e.target.value)} />
        </div>
        <div>
          <label className="field-label">Hora (Brasília)</label>
          <input type="time" className="field-input" step={300} value={hora} onChange={(e) => setHora(e.target.value)} />
        </div>
        <div>
          <label className="field-label">Duração</label>
          <select className="field-input" value={duracao} onChange={(e) => setDuracao(Number(e.target.value))}>
            {[15, 20, 30, 45, 60, 90].map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label">E-mail do cliente (opcional)</label>
          <input type="email" className="field-input" placeholder="cliente@email.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      </div>
      <div className="mt-3">
        <label className="field-label">Link da reunião (Meet, Zoom… opcional)</label>
        <input
          type="url"
          className="field-input"
          placeholder="https://meet.google.com/..."
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <p className="mt-1 text-xs text-navy-400">Sem link, a Lia diz ao cliente que você chama pelo WhatsApp no horário.</p>
      </div>
      <label className="mt-3 flex items-start gap-2 text-sm text-navy-700">
        <input type="checkbox" className="mt-1" checked={avisar} onChange={(e) => setAvisar(e.target.checked)} />
        <span>A Lia avisa o cliente agora no WhatsApp (com o link)</span>
      </label>
      {erro && <p className="field-error">{erro}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="btn-outline" onClick={() => setAberto(false)} disabled={enviando}>
          Cancelar
        </button>
        <button type="button" className="btn-primary" onClick={agendar} disabled={enviando}>
          {enviando ? 'Marcando…' : 'Marcar a call'}
        </button>
      </div>
    </div>
  );
}
