/**
 * v75 (pedido do Gabriel, 04/12/2026): cliente que bloqueou a Lia.
 * Quando a pessoa bloqueia, as mensagens ficam com UM tique só (nunca chegam ao celular dela).
 * Se por 2 dias seguidos nenhuma mensagem nossa chegou (pelo menos 2 mensagens, nenhuma com dois tiques)
 * e ela não respondeu, a Lia move o card para "Perdido", deixa uma nota e para o acompanhamento,
 * para não gastar crédito com quem já bloqueou. Se a pessoa voltar a escrever, a conversa reabre sozinha.
 */
const HORA = 3600 * 1000;
export const ESPERA_BLOQUEIO_MS = 48 * HORA;
export const ESPERA_UMA_VIGIADA_MS = 12 * HORA;
const LIMITE_IDS = 4000;

/**
 * As mensagens nossas (Lia ou Gabriel) depois da última do cliente ficaram todas com um tique só há 2 dias?
 * `mensagens`: histórico em ordem (com wa_id, direcao, criado_em). `entregues`: Set dos wa_id que chegaram (dois tiques).
 * `monitorDesde`: desde quando a Lia acompanha os tiques (mensagens anteriores não contam: não sabemos se chegaram).
 */
export function pareceBloqueado({ mensagens, entregues, monitorDesde, agora = Date.now() }) {
  let ultimaDoCliente = -1;
  mensagens.forEach((m, i) => {
    if (m.direcao === 'lead') ultimaDoCliente = i;
  });
  const nossas = mensagens
    .slice(ultimaDoCliente + 1)
    .filter((m) => (m.direcao === 'bot' || m.direcao === 'humano') && m.wa_id && !String(m.wa_id).startsWith('teste-'));
  if (nossas.some((m) => entregues.has(m.wa_id))) return false; // alguma chegou: não bloqueou
  // v79 (caso Ailton, 08/12): mensagens de antes da vigia contam como "sem dois tiques" (se tivessem chegado depois
  // que a vigia começou, o WhatsApp teria avisado). Antes elas impediam a detecção para sempre.
  if (nossas.length < 2) return false;
  const vigiadas = nossas.filter((m) => Date.parse(m.criado_em) >= monitorDesde);
  if (vigiadas.length < 1) return false; // nenhuma mensagem vigiada: não dá para saber
  const primeira = Date.parse(nossas[0].criado_em);
  if (agora - primeira < ESPERA_BLOQUEIO_MS) return false;
  if (vigiadas.length >= 2) return true;
  // Só uma vigiada: espera ela ficar 12h com um tique só.
  return agora - Date.parse(vigiadas[0].criado_em) >= ESPERA_UMA_VIGIADA_MS;
}

/**
 * v84 (kit do curso, "nem visualizou"): as mensagens depois da última do cliente estão com um tique só há 24h ou mais
 * (e ainda não é o caso de Perdido)? Aí a Lia pergunta, uma vez, se aquele é o melhor número.
 */
export function precisaChecarNumero({ mensagens, entregues, monitorDesde, agora = Date.now() }) {
  let ultimaDoCliente = -1;
  mensagens.forEach((m, i) => {
    if (m.direcao === 'lead') ultimaDoCliente = i;
  });
  const nossas = mensagens
    .slice(ultimaDoCliente + 1)
    .filter((m) => (m.direcao === 'bot' || m.direcao === 'humano') && m.wa_id && !String(m.wa_id).startsWith('teste-'));
  if (!nossas.length || nossas.some((m) => entregues.has(m.wa_id))) return false;
  const vigiadas = nossas.filter((m) => Date.parse(m.criado_em) >= monitorDesde);
  if (!vigiadas.length) return false;
  if (agora - Date.parse(vigiadas[0].criado_em) < 24 * HORA) return false;
  return !pareceBloqueado({ mensagens, entregues, monitorDesde, agora });
}

/** Guarda quais mensagens chegaram (dois tiques), no bot_estado, para sobreviver a religamentos. */
export function criarEntregas({ store, log = console }) {
  let ids = new Set();
  let monitorDesde = 0;
  let ultimaEntrega = 0;
  let sujo = false;

  async function carregar() {
    try {
      const salvo = JSON.parse((await store.lerEstado('entregas_whatsapp')) || '{}');
      ids = new Set(Array.isArray(salvo.ids) ? salvo.ids : []);
      monitorDesde = Number(salvo.desde) || 0;
      ultimaEntrega = Number(salvo.ultima) || 0;
    } catch {
      /* começa vazio */
    }
    if (!monitorDesde) {
      monitorDesde = Date.now();
      sujo = true;
      await salvar();
    }
  }

  function marcar(waId) {
    if (!waId || ids.has(waId)) return;
    ids.add(waId);
    if (ids.size > LIMITE_IDS) ids = new Set([...ids].slice(-LIMITE_IDS));
    ultimaEntrega = Date.now();
    sujo = true;
  }

  async function salvar() {
    if (!sujo) return;
    sujo = false;
    try {
      await store.gravarEstado('entregas_whatsapp', JSON.stringify({ desde: monitorDesde, ultima: ultimaEntrega, ids: [...ids] }));
    } catch (e) {
      sujo = true;
      log.warn(`[bloqueio] não consegui guardar os tiques: ${e.message}`);
    }
  }

  return { carregar, marcar, salvar, ids: () => ids, monitorDesde: () => monitorDesde, ultimaEntrega: () => ultimaEntrega };
}

/** Roda de hora em hora: procura quem bloqueou e move o card para Perdido. */
export async function verificarBloqueios({ store, entregas, log = console, agora = Date.now(), checarNumero = null }) {
  // Trava de segurança: se nenhuma mensagem chegou a ninguém nas últimas 24h, a contagem de tiques pode estar falhando. Não mexe em nada.
  if (agora - entregas.ultimaEntrega() > 24 * HORA) return [];
  const bloqueados = [];
  for (const c of await store.conversasAtivas()) {
    try {
      if (!c.lead_id) continue;
      const lead = await store.leadPorId(c.lead_id);
      if (!lead || ['fechado', 'perdido'].includes(lead.status)) continue;
      const mensagens = await store.mensagensComId(c.id, 30);
      if (!pareceBloqueado({ mensagens, entregues: entregas.ids(), monitorDesde: entregas.monitorDesde(), agora })) {
        if (checarNumero && precisaChecarNumero({ mensagens, entregues: entregas.ids(), monitorDesde: entregas.monitorDesde(), agora })) await checarNumero(c, lead);
        continue;
      }
      const nossas = mensagens.filter((m) => m.direcao !== 'lead' && m.wa_id);
      const desde = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(
        new Date(nossas.length ? nossas[nossas.length - 1].criado_em : agora)
      );
      await store.atualizarLead(lead.id, {
        status: 'perdido',
        motivoPerda: 'sem_resposta',
        recusa: true, // bloquear é um "não" claro: vale mesmo para card movido à mão (Fechado nunca sai)
        nota: `Parece que o cliente bloqueou a Lia: as mensagens enviadas há mais de 2 dias ficaram com um tique só (não chegaram). Card movido para Perdido e acompanhamento parado. Se ele escrever de novo, a conversa reabre.`,
      });
      await store.setEstado(c.id, 'encerrada', 'bloqueou: mensagens com um tique só há 2 dias');
      bloqueados.push(lead.nome || c.telefone);
      log.info(`[bloqueio] ${lead.nome || c.telefone} parece ter bloqueado a Lia (sem entrega desde ${desde}): card em Perdido.`);
    } catch (e) {
      log.warn(`[bloqueio] erro ao verificar ${c.telefone}: ${e.message}`);
    }
  }
  return bloqueados;
}
