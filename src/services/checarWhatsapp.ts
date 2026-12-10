/**
 * v90: pergunta à Lia (via /api/checar-whatsapp) se o número digitado tem WhatsApp.
 * true = tem, false = não tem, null = não deu para saber (nesse caso o formulário segue normal).
 * Guarda a resposta de cada número durante a visita (não pergunta duas vezes).
 */
const respostas = new Map<string, boolean | null>();

export async function temWhatsApp(whatsapp: string, limiteMs = 8000): Promise<boolean | null> {
  const digitos = whatsapp.replace(/\D/g, '');
  if (respostas.has(digitos)) return respostas.get(digitos) ?? null;
  const controle = new AbortController();
  const timer = window.setTimeout(() => controle.abort(), limiteMs);
  try {
    const r = await fetch('/api/checar-whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ whatsapp: digitos }),
      signal: controle.signal,
    });
    if (!r.ok) return null;
    const json = (await r.json()) as { tem?: boolean | null };
    const tem = typeof json.tem === 'boolean' ? json.tem : null;
    if (tem !== null) respostas.set(digitos, tem);
    return tem;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
