/**
 * v90 (Gabriel, 10/12/2026): a calculadora do site confere se o número digitado tem WhatsApp antes de mostrar o resultado
 * (muita gente digitava número sem WhatsApp e a Lia não conseguia falar, inclusive leads grandes).
 *
 * Caminho: o site chama /api/checar-whatsapp (Vercel), que grava um pedido em bot_estado ("whatsapp_checar:<id>").
 * A Lia lê os pedidos a cada 1,5 s, pergunta ao WhatsApp com o próprio número dela (onWhatsApp, o mesmo que o
 * celular faz ao salvar um contato) e grava a resposta em "whatsapp_resposta:<id>". Sem custo.
 *
 * Cuidados para não chamar atenção do WhatsApp sobre o número da Lia:
 *  - guarda a resposta de cada número por 7 dias (não pergunta de novo);
 *  - no máximo 12 consultas por minuto no total e 6 por hora do mesmo visitante (IP);
 *  - passou do limite: responde "não sei" e o site deixa seguir (nunca trava a simulação).
 */
export const PREFIXO_PEDIDO = 'whatsapp_checar:';
export const PREFIXO_RESPOSTA = 'whatsapp_resposta:';
const CACHE_MS = 7 * 24 * 3600 * 1000;
const POR_MINUTO = 12;
const POR_IP_HORA = 6;
const PEDIDO_VELHO_MS = 60 * 1000;

/** Número só com dígitos, com 55 na frente; null se não for número brasileiro com DDD. */
export function numeroParaChecar(valor) {
  let d = String(valor ?? '').replace(/\D/g, '');
  if (d.length === 12 || d.length === 13) d = d.startsWith('55') ? d.slice(2) : d;
  if (d.length !== 10 && d.length !== 11) return null;
  const ddd = Number(d.slice(0, 2));
  if (ddd < 11 || ddd > 99) return null;
  if (d.length === 11 && d[2] !== '9') return null;
  return `55${d}`;
}

export function criarChecador({ store, wa, log = console, agora = () => Date.now() }) {
  const cache = new Map(); // numero55 -> { tem, em }
  const ultimas = []; // horários das consultas ao WhatsApp (último minuto)
  const porIp = new Map(); // ip -> [horários]
  let rodando = false;

  function dentroDoLimite(ip) {
    const t = agora();
    while (ultimas.length && t - ultimas[0] > 60000) ultimas.shift();
    if (ultimas.length >= POR_MINUTO) return false;
    if (ip) {
      const lista = (porIp.get(ip) || []).filter((h) => t - h < 3600000);
      if (lista.length >= POR_IP_HORA) {
        porIp.set(ip, lista);
        return false;
      }
      lista.push(t);
      porIp.set(ip, lista);
      if (porIp.size > 5000) porIp.delete(porIp.keys().next().value);
    }
    ultimas.push(t);
    return true;
  }

  /** true = tem WhatsApp, false = não tem, null = não deu para saber (limite, desconectado ou erro). */
  async function checar(numero55, ip = '') {
    const guardado = cache.get(numero55);
    if (guardado && agora() - guardado.em < CACHE_MS) return guardado.tem;
    if (!wa.conectado()) return null;
    if (!dentroDoLimite(ip)) {
      log.warn(`[checagem] limite de consultas atingido: ${numero55.slice(0, 6)}... fica sem resposta.`);
      return null;
    }
    try {
      const jid = await wa.resolverJid(numero55);
      const tem = Boolean(jid);
      cache.set(numero55, { tem, em: agora() });
      if (cache.size > 20000) cache.delete(cache.keys().next().value);
      return tem;
    } catch (e) {
      log.warn(`[checagem] não consegui conferir o número: ${e.message}`);
      return null;
    }
  }

  /** Lê os pedidos do site e grava as respostas. */
  async function processar() {
    if (rodando || typeof store.estadosComPrefixo !== 'function') return 0;
    rodando = true;
    let feitos = 0;
    try {
      const pedidos = await store.estadosComPrefixo(PREFIXO_PEDIDO);
      for (const { chave, valor } of pedidos) {
        const id = chave.slice(PREFIXO_PEDIDO.length);
        let pedido = {};
        try {
          pedido = JSON.parse(valor || '{}');
        } catch {
          /* pedido estragado: apaga */
        }
        const velho = !pedido.em || agora() - Date.parse(pedido.em) > PEDIDO_VELHO_MS;
        const numero = numeroParaChecar(pedido.numero);
        if (!velho && numero) {
          const tem = await checar(numero, String(pedido.ip || ''));
          await store.gravarEstado(`${PREFIXO_RESPOSTA}${id}`, JSON.stringify({ tem, em: new Date(agora()).toISOString() }));
          feitos += 1;
          if (tem === false) log.info(`[checagem] número digitado no site sem WhatsApp (${numero.slice(0, 6)}...): o site pede para corrigir.`);
        }
        await store.apagarEstado(chave);
      }
      // respostas que o site não buscou (passou o tempo): limpa
      const respostas = await store.estadosComPrefixo(PREFIXO_RESPOSTA);
      for (const { chave, valor } of respostas) {
        let em = 0;
        try {
          em = Date.parse(JSON.parse(valor || '{}').em) || 0;
        } catch {
          /* apaga */
        }
        if (agora() - em > PEDIDO_VELHO_MS * 5) await store.apagarEstado(chave);
      }
    } catch (e) {
      log.warn(`[checagem] ${e.message}`);
    } finally {
      rodando = false;
    }
    return feitos;
  }

  return { processar, checar };
}
