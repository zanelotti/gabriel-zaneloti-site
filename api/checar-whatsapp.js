/**
 * ============================================================================
 *  FUNÇÃO SERVERLESS (Vercel) — O NÚMERO TEM WHATSAPP? (v90)
 * ============================================================================
 * POST /api/checar-whatsapp  { whatsapp: "(11) 94519-1383" }
 * Resposta: { tem: true | false | null }   (null = não deu para saber: o site deixa seguir)
 *
 * Grava um pedido em bot_estado ("whatsapp_checar:<id>"); a Lia (bot do WhatsApp) confere com o número dela
 * e grava "whatsapp_resposta:<id>" (ver bot-whatsapp/src/checagem-whatsapp.js). Espera até 6 s.
 * Limites (para não chamar atenção do WhatsApp): aqui, 10 pedidos por hora por IP; na Lia, memória de 7 dias por
 * número, 12 consultas por minuto no total e 6 por hora por IP.
 * ============================================================================
 */
import { randomUUID, createHash } from 'node:crypto';

const ESPERA_MS = 6000;
const porIp = new Map(); // limite simples por instância (a Lia tem o limite principal)

function numeroValido(valor) {
  const d = String(valor ?? '').replace(/\D/g, '');
  if (d.length !== 10 && d.length !== 11) return null;
  const ddd = Number(d.slice(0, 2));
  if (ddd < 11 || ddd > 99) return null;
  if (d.length === 11 && d[2] !== '9') return null;
  return d;
}

function ipDe(req) {
  const bruto = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  return bruto ? createHash('sha256').update(bruto).digest('hex').slice(0, 16) : '';
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  if (req.method !== 'POST') return void res.status(405).json({ tem: null });
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const numero = numeroValido(body?.whatsapp);
  if (!numero) return void res.status(400).json({ tem: null, reason: 'invalid_whatsapp' });

  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return void res.status(200).json({ tem: null });

  const ip = ipDe(req);
  const agora = Date.now();
  const lista = (porIp.get(ip) || []).filter((t) => agora - t < 3600000);
  if (lista.length >= 10) return void res.status(200).json({ tem: null, reason: 'limite' });
  lista.push(agora);
  porIp.set(ip, lista);

  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const id = randomUUID();
  const pedido = `whatsapp_checar:${id}`;
  const resposta = `whatsapp_resposta:${id}`;
  try {
    const r = await fetch(`${url}/rest/v1/bot_estado`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({ chave: pedido, valor: JSON.stringify({ numero, ip, em: new Date().toISOString() }) }),
    });
    if (!r.ok) return void res.status(200).json({ tem: null });

    const ate = Date.now() + ESPERA_MS;
    while (Date.now() < ate) {
      await dormir(500);
      const q = await fetch(`${url}/rest/v1/bot_estado?select=valor&chave=eq.${encodeURIComponent(resposta)}`, { headers });
      const linhas = q.ok ? await q.json() : [];
      if (linhas[0]?.valor) {
        let tem = null;
        try { tem = JSON.parse(linhas[0].valor).tem; } catch { /* não sabe */ }
        fetch(`${url}/rest/v1/bot_estado?chave=eq.${encodeURIComponent(resposta)}`, { method: 'DELETE', headers }).catch(() => {});
        return void res.status(200).json({ tem: typeof tem === 'boolean' ? tem : null });
      }
    }
    // A Lia não respondeu a tempo (fora do ar?): apaga o pedido e deixa seguir.
    fetch(`${url}/rest/v1/bot_estado?chave=eq.${encodeURIComponent(pedido)}`, { method: 'DELETE', headers }).catch(() => {});
    return void res.status(200).json({ tem: null, reason: 'sem_resposta' });
  } catch (error) {
    console.error('[checar-whatsapp]', error);
    return void res.status(200).json({ tem: null });
  }
}
