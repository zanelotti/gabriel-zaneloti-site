/**
 * ============================================================================
 *  FUNÇÃO SERVERLESS (Vercel) — CALL ONLINE MARCADA À MÃO PELO CRM (v86)
 * ============================================================================
 * POST /api/agendar-manual   (só para quem está logado no CRM)
 *
 * O Gabriel combina uma call com o cliente (no WhatsApp, por telefone...) e
 * marca no card do lead: dia, hora, duração e o link da reunião (Meet/Zoom).
 *   1. confere que quem chamou está logado no CRM (token do Supabase);
 *   2. grava na tabela `agendamentos` (aparece na aba Agenda e bloqueia o
 *      horário no agendamento do site), com as marcas que a Lia lê:
 *      "[Call online marcada no CRM]", "[Avisar o cliente]" e "Link da call: …";
 *   3. cria o evento no Google Agenda do Gabriel (com o link);
 *   4. manda e-mail para o Gabriel e, se tiver e-mail do cliente e
 *      AGENDA_EMAIL_FROM configurado, para o cliente.
 * A Lia (bot do WhatsApp) faz o resto: move o card para "Agendamento", manda
 * a confirmação com o link na hora (se "avisar o cliente") e os lembretes
 * 24h e 1h antes.
 * ============================================================================
 */

import { randomUUID } from 'node:crypto';
import { insertBooking, patchBooking } from '../server/agenda-core.js';
import { createEvent, isConfigured as googleConfigured } from '../server/google-calendar.js';

const DEFAULT_NOTIFICATION_EMAIL = 'comercial.mfzeng@gmail.com';
const TIME_ZONE = 'America/Sao_Paulo';
export const MARCA_CALL_MANUAL = '[Call online marcada no CRM]';
export const MARCA_AVISAR_CLIENTE = '[Avisar o cliente]';
const DURACOES = [15, 20, 30, 45, 60, 90];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

const onlyDigits = (v) => String(v ?? '').replace(/\D/g, '');
function clip(value, max) {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, max) : null;
}

function formatDateTime(ms) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIME_ZONE, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(ms));
}

function formatShort(ms) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIME_ZONE, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(new Date(ms));
}

/** Link de reunião aceito: só http(s), sem espaço. */
export function linkValido(link) {
  if (!link) return true;
  try {
    const u = new URL(link);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !/\s/.test(link);
  } catch {
    return false;
  }
}

/** Observações gravadas no agendamento (a Lia lê as marcas e o link). */
export function montarObservacoes({ avisarCliente, link, observacoes }) {
  const linhas = [`${MARCA_CALL_MANUAL}${avisarCliente ? ` ${MARCA_AVISAR_CLIENTE}` : ''}`];
  if (link) linhas.push(`Link da call: ${link}`);
  if (observacoes) linhas.push(observacoes);
  return linhas.join('\n').slice(0, 900);
}

/** Quem chamou está logado no CRM? Confere o token no Supabase Auth. */
async function usuarioLogado(req) {
  const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!token || !url || !key) return null;
  try {
    const r = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const user = await r.json();
    return user?.id ? user : null;
  } catch {
    return null;
  }
}

async function enviarEmails({ booking, startMs, duracao, link, eventLink, calendarOk }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { ok: false, reason: 'email_not_configured' };
  const toEmail = process.env.LEAD_NOTIFICATION_EMAIL || DEFAULT_NOTIFICATION_EMAIL;
  const quando = formatDateTime(startMs);
  const primeiroNome = booking.nome.split(' ')[0];

  const gabrielHtml = `
    <div style="font-family:sans-serif;font-size:14px;color:#0f1638;max-width:600px;margin:0 auto;">
      <p style="font-size:16px;margin:0 0 12px;">Call online marcada no CRM com <strong>${escapeHtml(booking.nome)}</strong>.</p>
      <p style="margin:0 0 4px;font-size:18px;"><strong>📅 ${escapeHtml(quando)}</strong> <span style="color:#7c8ab0;font-size:12px;">(horário de Brasília, ${duracao} min)</span></p>
      <p style="margin:12px 0 0;">WhatsApp: ${escapeHtml(booking.whatsapp)}${booking.email ? `<br/>E-mail: ${escapeHtml(booking.email)}` : ''}</p>
      ${link ? `<p style="margin:12px 0 0;">Link da call: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>` : '<p style="margin:12px 0 0;">Sem link: chamar o cliente pelo WhatsApp no horário.</p>'}
      <p style="margin:12px 0 0;font-size:13px;color:${calendarOk ? '#166534' : '#b45309'};">${
        calendarOk
          ? `✅ Evento criado no seu Google Agenda${eventLink ? ` — <a href="${escapeHtml(eventLink)}">abrir evento</a>` : ''}.`
          : '⚠️ O evento NÃO foi criado no Google Agenda. Adicione este horário à mão.'
      }</p>
    </div>`;

  const jobs = [
    fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Simulador INSS de Obras <onboarding@resend.dev>',
        to: [toEmail],
        subject: `Call online marcada: ${booking.nome} — ${formatShort(startMs)}`,
        html: gabrielHtml,
      }),
    }),
  ];

  let cliente = 'sem_email';
  const fromLead = process.env.AGENDA_EMAIL_FROM;
  if (booking.email && fromLead && booking.avisarCliente) {
    cliente = 'enviado';
    jobs.push(
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: `Gabriel Zaneloti <${fromLead}>`,
          to: [booking.email],
          reply_to: toEmail,
          subject: `Call online marcada — ${formatShort(startMs)}`,
          html: `
            <div style="font-family:sans-serif;font-size:15px;color:#0f1638;max-width:560px;margin:0 auto;">
              <p>Olá, ${escapeHtml(primeiroNome)}! A nossa call online está marcada.</p>
              <p style="font-size:18px;margin:12px 0;"><strong>📅 ${escapeHtml(quando)}</strong><br/><span style="font-size:12px;color:#7c8ab0;">horário de Brasília</span></p>
              <p>${link ? `Link para entrar: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a>` : 'No horário, eu te chamo pelo WhatsApp.'}</p>
              <p style="margin-top:20px;">Precisa remarcar? É só responder este e-mail ou me chamar no WhatsApp.</p>
              <p>Gabriel<br/><span style="color:#7c8ab0;font-size:13px;">Planejamento Tributário | INSS de Obras</span></p>
            </div>`,
        }),
      })
    );
  } else if (booking.email && booking.avisarCliente && !fromLead) {
    cliente = 'sem_remetente';
  }

  try {
    const results = await Promise.all(jobs);
    const falhas = results.filter((r) => !r.ok).length;
    if (falhas) console.error('[agendar-manual] Falha ao enviar e-mail via Resend:', falhas);
    return { ok: falhas < results.length, cliente: falhas ? 'falhou' : cliente };
  } catch (error) {
    console.error('[agendar-manual] Erro ao enviar e-mail:', error);
    return { ok: false, reason: 'exception' };
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, reason: 'method_not_allowed' });
    return;
  }
  if (!(await usuarioLogado(req))) {
    res.status(401).json({ ok: false, reason: 'nao_logado' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, reason: 'invalid_body' });
    return;
  }

  const nome = clip(body.nome, 120);
  const whatsapp = onlyDigits(body.whatsapp).replace(/^55(?=\d{10,11}$)/, '');
  const email = (clip(body.email, 160) || '').toLowerCase();
  const link = clip(body.link, 400) || '';
  const startMs = Date.parse(body.inicio);
  const duracao = DURACOES.includes(Number(body.duracao)) ? Number(body.duracao) : 30;
  const avisarCliente = body.avisarCliente !== false;

  if (!nome || nome.length < 2) return void res.status(400).json({ ok: false, reason: 'invalid_nome' });
  if (whatsapp.length < 10 || whatsapp.length > 11) return void res.status(400).json({ ok: false, reason: 'invalid_whatsapp' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return void res.status(400).json({ ok: false, reason: 'invalid_email' });
  if (!linkValido(link)) return void res.status(400).json({ ok: false, reason: 'invalid_link' });
  if (!Number.isFinite(startMs) || startMs < Date.now() - 5 * 60_000 || startMs > Date.now() + 366 * 86_400_000) {
    return void res.status(400).json({ ok: false, reason: 'invalid_inicio' });
  }
  const endMs = startMs + duracao * 60_000;

  const id = randomUUID();
  const observacoes = montarObservacoes({ avisarCliente, link, observacoes: clip(body.observacoes, 400) });
  const db = await insertBooking({
    id,
    nome,
    email,
    whatsapp,
    observacoes,
    inicio: new Date(startMs).toISOString(),
    fim: new Date(endMs).toISOString(),
    status: 'agendado',
    created_at: new Date().toISOString(),
  });
  if (!db.ok) {
    res.status(db.reason === 'slot_taken' ? 409 : 502).json({ ok: false, reason: db.reason });
    return;
  }

  let calendar = { ok: false, reason: 'calendar_not_configured' };
  let eventLink = null;
  if (googleConfigured()) {
    try {
      const event = await createEvent({
        summary: `Call online — ${nome}`,
        description: [
          `Contato: ${nome}`,
          `WhatsApp: ${whatsapp}  →  https://wa.me/55${whatsapp}`,
          email ? `E-mail: ${email}` : null,
          link ? `Link da call: ${link}` : 'Sem link: chamar pelo WhatsApp no horário.',
          'Marcada à mão no CRM.',
        ].filter(Boolean).join('\n'),
        startMs,
        endMs,
        agendamentoId: id,
      });
      eventLink = event.htmlLink || null;
      calendar = { ok: true };
      await patchBooking(id, { google_event_id: event.id, google_event_link: eventLink });
    } catch (error) {
      console.error('[agendar-manual] Falha ao criar evento no Google Agenda:', error.message);
      calendar = { ok: false, reason: 'calendar_failed' };
    }
  }

  let email_ = { ok: false };
  try {
    email_ = await enviarEmails({ booking: { nome, whatsapp, email, avisarCliente }, startMs, duracao, link, eventLink, calendarOk: calendar.ok });
  } catch (error) {
    console.error('[agendar-manual] e-mail:', error);
  }

  res.status(200).json({ ok: true, id, inicio: new Date(startMs).toISOString(), fim: new Date(endMs).toISOString(), calendar, email: email_ });
}

