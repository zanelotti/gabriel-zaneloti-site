/**
 * Acesso ao Supabase: leads do site (tabela `leads`) e conversas do bot
 * (tabelas `bot_conversas`, `bot_mensagens`, `bot_estado` — ver supabase_bot.sql).
 */
import { createClient } from '@supabase/supabase-js';

import { MOTIVOS_PERDA, podeMudarCard } from './funil.js';

function carimbo() {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date());
}

function checar({ data, error }, contexto) {
  if (error) throw new Error(`Supabase (${contexto}): ${error.message}`);
  return data;
}

export function criarStore({ url, key }) {
  const db = createClient(url, key, { auth: { persistSession: false } });

  return {
    /** Momento em que o bot foi ligado pela primeira vez. Leads anteriores a ele nunca são contatados. */
    async inicioDoBot() {
      const atual = checar(await db.from('bot_estado').select('valor').eq('chave', 'inicio_do_bot').maybeSingle(), 'ler início');
      if (atual?.valor) return atual.valor;
      const agora = new Date().toISOString();
      checar(await db.from('bot_estado').upsert({ chave: 'inicio_do_bot', valor: agora }), 'gravar início');
      return agora;
    },

    async leadsNovos(desdeIso) {
      return (
        checar(
          await db
            .from('leads')
            .select('*')
            .eq('status', 'novo')
            .gte('created_at', desdeIso)
            .order('created_at', { ascending: true })
            .limit(25),
          'leads novos'
        ) || []
      );
    },

    async leadPorId(id) {
      return checar(await db.from('leads').select('*').eq('id', id).maybeSingle(), 'lead por id');
    },

    /**
     * Contato que não veio da calculadora (botão de WhatsApp do site ou e-book): cria o "lead" no CRM para o card aparecer no quadro.
     * Retorna null se o id já existia (idempotente: nunca cria dois cards para o mesmo contato).
     */
    async criarLeadExterno({ id, nome, whatsapp, observacoes = null, status = 'novo', created_at = null }) {
      const linha = { id, nome: nome || null, whatsapp, observacoes, status };
      if (created_at) linha.created_at = created_at;
      const { data, error } = await db.from('leads').insert(linha).select().single();
      if (error) {
        if (error.code === '23505') return null;
        throw new Error(`Supabase (criar lead externo): ${error.message}`);
      }
      return data;
    },

    /** Downloads novos do e-book (tabela guia_leads), criados depois que o bot foi ligado. */
    async ebooksNovos(desdeIso) {
      return (
        checar(
          await db
            .from('guia_leads')
            .select('*')
            .eq('material', 'ebook-reduzir-inss-obra')
            .gte('created_at', desdeIso)
            .order('created_at', { ascending: true })
            .limit(25),
          'downloads do e-book'
        ) || []
      );
    },

    /** Parceiros cadastrados desde `desdeIso` (tabela parceiros). Sem a tabela, devolve lista vazia. */
    async parceirosNovos(desdeIso) {
      const r = await db.from('parceiros').select('codigo,nome,whatsapp,created_at').gte('created_at', desdeIso).order('created_at', { ascending: true }).limit(25);
      if (r.error) return [];
      return r.data || [];
    },

    /** A conversa passa a pertencer a outro lead (quando quem veio pelo WhatsApp depois preenche a simulação). */
    /** Leads criados desde `desdeIso` (mais novos primeiro). Usado para achar a simulação de quem mandou a mensagem da tela final do site. */
    async leadsRecentes(desdeIso) {
      return checar(await db.from('leads').select('*').gte('created_at', desdeIso).order('created_at', { ascending: false }).limit(60), 'leads recentes') || [];
    },

    /** A pessoa digitou outro número na calculadora: grava no card o número de onde ela realmente chamou. */
    async trocarWhatsappDoLead(leadId, whatsapp) {
      checar(await db.from('leads').update({ whatsapp }).eq('id', leadId), 'trocar whatsapp do lead');
    },

    /** Conversa que ficou presa a outro número (ou encerrada): passa a valer o número de onde a pessoa chamou (encerrada volta a ficar ativa). */
    async reabrirConversaNoTelefone(conversaId, telefone, jid, estado = 'ativa') {
      const patch = { telefone, jid, estado, atualizado_em: new Date().toISOString() };
      if (estado === 'ativa') patch.observacao = null;
      checar(
        await db.from('bot_conversas').update(patch).eq('id', conversaId),
        'reabrir conversa no telefone'
      );
    },

    async religarConversa(conversaId, leadId) {
      checar(await db.from('bot_conversas').update({ lead_id: leadId, atualizado_em: new Date().toISOString() }).eq('id', conversaId), 'religar conversa');
    },

    /** Grava no card (tabela leads) os dados da obra que a pessoa passou na conversa e o resultado da simulação. */
    async salvarDadosObra(leadId, campos) {
      const permitidas = ['responsavel', 'estado', 'destinacao', 'tipo_obra', 'categoria', 'situacao', 'area_principal', 'area_piscina', 'data_inicio', 'data_fim', 'inss_estimado', 'economia_estimada', 'percentual_reducao', 'valor_apos_reducao'];
      const patch = Object.fromEntries(Object.entries(campos || {}).filter(([k]) => permitidas.includes(k)));
      if (Object.keys(patch).length === 0) return;
      checar(await db.from('leads').update(patch).eq('id', leadId), 'salvar dados da obra');
    },

    async apagarLead(id) {
      checar(await db.from('leads').delete().eq('id', id), 'apagar lead');
    },

    async conversaPorLead(leadId) {
      return checar(await db.from('bot_conversas').select('*').eq('lead_id', leadId).maybeSingle(), 'conversa por lead');
    },

    /** Cria a conversa ANTES de enviar qualquer coisa. Retorna null se já existia (evita envio duplicado). */
    async criarConversa({ lead_id, telefone, jid, estado = 'ativa', observacao = null }) {
      const { data, error } = await db
        .from('bot_conversas')
        .insert({ lead_id, telefone, jid, estado, observacao })
        .select()
        .single();
      if (error) {
        if (error.code === '23505') return null;
        throw new Error(`Supabase (criar conversa): ${error.message}`);
      }
      return data;
    },

    async conversaPorTelefone(digitos) {
      const exata = checar(
        await db.from('bot_conversas').select('*').eq('telefone', digitos).order('criado_em', { ascending: false }).limit(1),
        'conversa por telefone'
      );
      if (exata && exata.length) return exata[0];
      // O WhatsApp às vezes entrega números antigos sem o 9º dígito: compara DDD + últimos 8 dígitos.
      if (digitos.length >= 12) {
        const padrao = `${digitos.slice(0, 4)}%${digitos.slice(-8)}`;
        const aprox = checar(
          await db.from('bot_conversas').select('*').like('telefone', padrao).order('criado_em', { ascending: false }).limit(1),
          'conversa por telefone (aprox.)'
        );
        if (aprox && aprox.length) return aprox[0];
      }
      return null;
    },

    async conversaPorId(id) {
      return checar(await db.from('bot_conversas').select('*').eq('id', id).maybeSingle(), 'conversa por id');
    },

    async setEstado(id, estado, observacao) {
      const patch = { estado, atualizado_em: new Date().toISOString() };
      if (observacao !== undefined) patch.observacao = observacao;
      checar(await db.from('bot_conversas').update(patch).eq('id', id), 'estado da conversa');
    },

    async addMensagem({ conversa_id, direcao, texto, wa_id = null }) {
      checar(await db.from('bot_mensagens').insert({ conversa_id, direcao, texto, wa_id }), 'gravar mensagem');
    },

    async historico(conversaId, limite = 40) {
      const linhas = checar(
        await db
          .from('bot_mensagens')
          .select('id,direcao,texto,criado_em')
          .eq('conversa_id', conversaId)
          .order('criado_em', { ascending: false })
          .limit(limite),
        'histórico'
      );
      return (linhas || []).reverse();
    },

    /** Histórico com o id do WhatsApp de cada mensagem (para saber se chegou: v75, bloqueio). */
    async mensagensComId(conversaId, limite = 30) {
      const linhas = checar(
        await db.from('bot_mensagens').select('id,direcao,criado_em,wa_id').eq('conversa_id', conversaId).order('criado_em', { ascending: false }).limit(limite),
        'histórico com id'
      );
      return (linhas || []).reverse();
    },

    async contarMensagensBot(desdeIso) {
      const { count, error } = await db
        .from('bot_mensagens')
        .select('id', { count: 'exact', head: true })
        .eq('direcao', 'bot')
        .gte('criado_em', desdeIso);
      if (error) throw new Error(`Supabase (contar): ${error.message}`);
      return count || 0;
    },

    // ----------------------------------------------------------------------- painel do CRM
    async lerConfigRemota() {
      return checar(await db.from('bot_config').select('*').eq('id', 1).maybeSingle(), 'ler configurações do painel');
    },

    async criarConfigRemota(linha) {
      checar(await db.from('bot_config').upsert(linha, { onConflict: 'id', ignoreDuplicates: true }), 'criar configurações do painel');
    },

    async lerEstado(chave) {
      const r = checar(await db.from('bot_estado').select('valor').eq('chave', chave).maybeSingle(), `ler ${chave}`);
      return r?.valor ?? null;
    },

    async gravarEstado(chave, valor) {
      checar(await db.from('bot_estado').upsert({ chave, valor }), `gravar ${chave}`);
    },

    /** v90: linhas de bot_estado cuja chave começa com o prefixo (pedidos de checagem de WhatsApp do site). */
    async estadosComPrefixo(prefixo) {
      return checar(await db.from('bot_estado').select('chave,valor').like('chave', `${prefixo}%`).limit(50), `estados ${prefixo}`) || [];
    },

    async apagarEstado(chave) {
      checar(await db.from('bot_estado').delete().eq('chave', chave), `apagar ${chave}`);
    },

    async gravarHeartbeat(obj) {
      checar(await db.from('bot_estado').upsert({ chave: 'heartbeat', valor: JSON.stringify(obj) }), 'sinal de vida');
    },

    async comandosPendentes() {
      return (
        checar(
          await db.from('bot_comandos').select('*').eq('status', 'pendente').order('criado_em', { ascending: true }).limit(20),
          'comandos pendentes'
        ) || []
      );
    },

    async marcarComando(id, { status, erro = null }) {
      checar(
        await db.from('bot_comandos').update({ status, erro, processado_em: new Date().toISOString() }).eq('id', id),
        'marcar comando'
      );
    },

    async listarConhecimento() {
      return checar(await db.from('bot_conhecimento').select('*').order('ordem', { ascending: true }).order('id', { ascending: true }), 'conhecimento');
    },

    /** Copia para o banco os arquivos da pasta conhecimento que ainda não estão lá (não sobrescreve edições do CRM). */
    async semearConhecimento(itens) {
      checar(await db.from('bot_conhecimento').upsert(itens, { onConflict: 'chave', ignoreDuplicates: true }), 'semear conhecimento');
    },

    async atualizarConhecimento(id, conteudo) {
      checar(await db.from('bot_conhecimento').update({ conteudo, atualizado_em: new Date().toISOString() }).eq('id', id), 'atualizar conhecimento');
    },

    async registrarUso({ conversa_id, entrada, saida }) {
      checar(await db.from('bot_uso').insert({ conversa_id, entrada, saida }), 'registrar uso');
    },

    async salvarNomeContato(conversaId, nome) {
      checar(await db.from('bot_conversas').update({ nome_contato: nome }).eq('id', conversaId), 'salvar nome do contato');
    },

    async marcarAgendou(conversaId) {
      checar(await db.from('bot_conversas').update({ agendou_em: new Date().toISOString() }).eq('id', conversaId), 'marcar agendamento');
    },

    /** Conversas ainda ativas (para retomar quem escreveu enquanto o bot estava pausado). */
    async conversasAtivas() {
      return (
        checar(await db.from('bot_conversas').select('*').eq('estado', 'ativa').order('atualizado_em', { ascending: false }).limit(100), 'conversas ativas') || []
      );
    },

    // ----------------------------------------------------------------------- aprendizado automático
    /**
     * Conversas em que o Gabriel respondeu e que ainda têm mensagens por aprender,
     * paradas há pelo menos `ociosoMs`. Devolve { conversa, historico } (histórico com ids).
     */
    async conversasParaAprender(ociosoMs, limite = 5) {
      const humanas =
        checar(
          await db.from('bot_mensagens').select('id,conversa_id').eq('direcao', 'humano').order('id', { ascending: false }).limit(300),
          'mensagens do Gabriel'
        ) || [];
      const maxPorConversa = new Map();
      for (const m of humanas) if (!maxPorConversa.has(m.conversa_id)) maxPorConversa.set(m.conversa_id, m.id);
      if (maxPorConversa.size === 0) return [];
      const conversas =
        checar(await db.from('bot_conversas').select('*').in('id', [...maxPorConversa.keys()]), 'conversas para aprender') || [];
      const saida = [];
      for (const c of conversas) {
        if ((c.aprendido_ate ?? 0) >= maxPorConversa.get(c.id)) continue;
        const historico = await this.historico(c.id, 80);
        const ultima = historico[historico.length - 1];
        if (!ultima || Date.now() - Date.parse(ultima.criado_em) < ociosoMs) continue;
        saida.push({ conversa: c, historico });
        if (saida.length >= limite) break;
      }
      return saida;
    },

    async marcarAprendido(conversaId, ateId) {
      checar(await db.from('bot_conversas').update({ aprendido_ate: ateId }).eq('id', conversaId), 'marcar aprendido');
    },

    async salvarAprendizados(conversaId, itens) {
      if (!itens.length) return;
      checar(
        await db.from('bot_aprendizado').insert(itens.map((i) => ({ conversa_id: conversaId, topico: i.topico || null, pergunta: i.pergunta, resposta: i.resposta }))),
        'salvar aprendizado'
      );
    },

    /** v91: "impressão digital" barata da tabela (quantas linhas + última alteração), para só baixar tudo quando mudou. */
    async assinatura(tabela, filtro = {}) {
      let q = db.from(tabela).select('atualizado_em', { count: 'exact' });
      for (const [k, v] of Object.entries(filtro)) q = q.eq(k, v);
      const r = await q.order('atualizado_em', { ascending: false }).limit(1);
      if (r.error) return null;
      return `${r.count ?? '?'}|${r.data?.[0]?.atualizado_em ?? ''}`;
    },

    async listarAprendizado() {
      return checar(await db.from('bot_aprendizado').select('*').eq('ativo', true).order('id', { ascending: true }).limit(2000), 'aprendizado');
    },

    // ----------------------------------------------------------------------- acompanhamento e lembretes
    /** Conversas ativas dos últimos 75 dias que ainda podem receber acompanhamento (a regra fina fica no bot). */
    /** v84: cards em Perdido criados há mais de `dias` dias (candidatos à mensagem de reativação). */
    async leadsPerdidosAntigos(dias = 180) {
      const ate = new Date(Date.now() - dias * 86400000).toISOString();
      return (
        checar(
          await db.from('leads').select('id,nome,status,motivo_perda,notas,responsavel,created_at').eq('status', 'perdido').lt('created_at', ate).order('created_at', { ascending: false }).limit(500),
          'leads perdidos antigos'
        ) || []
      );
    },

    /** v81: clientes com o card em Fechado (para o pedido de indicação). */
    async leadsFechados() {
      return checar(await db.from('leads').select('id,nome,status,responsavel,whatsapp,notas').eq('status', 'fechado').limit(2000), 'leads fechados') || [];
    },

    async conversasParaFollowup() {
      const desde = new Date(Date.now() - 75 * 86400000).toISOString();
      return (
        checar(
          await db.from('bot_conversas').select('*').eq('estado', 'ativa').gt('criado_em', desde).order('criado_em', { ascending: false }).limit(1000),
          'conversas para acompanhamento'
        ) || []
      );
      // v61: as que já tiveram todos os lembretes também vêm: se o Gabriel falou depois do último, a contagem recomeça (bot.js).
    },

    async registrarFollowup(conversaId, nivel) {
      checar(
        await db.from('bot_conversas').update({ followup_nivel: nivel, ultimo_followup_em: new Date().toISOString() }).eq('id', conversaId),
        'registrar acompanhamento'
      );
    },

    /** O lead respondeu: o próximo silêncio recomeça a contagem dos acompanhamentos. */
    async zerarFollowup(conversaId) {
      checar(await db.from('bot_conversas').update({ followup_nivel: 0 }).eq('id', conversaId), 'zerar acompanhamento');
    },

    /** Consultorias (tabela agendamentos, do site/CRM) de ontem em diante, para lembretes e pós-consultoria. */
    async agendamentosRecentes() {
      const desde = new Date(Date.now() - 3 * 86400000).toISOString();
      const ate = new Date(Date.now() + 2 * 86400000).toISOString();
      const campos = 'id,nome,whatsapp,inicio,fim,status,created_at,observacoes';
      const perto = checar(await db.from('agendamentos').select(campos).gte('inicio', desde).lte('inicio', ate).limit(200), 'agendamentos') || [];
      // Marcados nas últimas 24h (ex.: call online marcada à mão no CRM para daqui a uma semana): a confirmação sai na hora.
      const criadoDesde = new Date(Date.now() - 86400000).toISOString();
      const novos = checar(await db.from('agendamentos').select(campos).gte('created_at', criadoDesde).limit(200), 'agendamentos') || [];
      const vistos = new Set(perto.map(a => a.id));
      return [...perto, ...novos.filter(a => !vistos.has(a.id))];
    },

    /**
     * Conversas ativas em que o bot abordou o lead há mais de `horas` e o lead nunca respondeu
     * (e o card ainda está em "Contatado"). Servem para mover o card para "Sem resposta".
     */
    async leadsSemResposta(horas) {
      const limite = new Date(Date.now() - horas * 3600000).toISOString();
      const desde = new Date(Date.now() - 21 * 86400000).toISOString();
      const conversas =
        checar(
          await db.from('bot_conversas').select('id,lead_id').eq('estado', 'ativa').lt('criado_em', limite).gt('criado_em', desde).limit(200),
          'conversas sem resposta'
        ) || [];
      if (!conversas.length) return [];
      const ids = conversas.map((c) => c.id);
      const responderam = new Set(
        (checar(await db.from('bot_mensagens').select('conversa_id').eq('direcao', 'lead').in('conversa_id', ids).limit(5000), 'mensagens do lead') || []).map(
          (m) => m.conversa_id
        )
      );
      const candidatos = conversas.filter((c) => !responderam.has(c.id));
      if (!candidatos.length) return [];
      const contatados = new Set(
        (checar(await db.from('leads').select('id').eq('status', 'contatado').in('id', candidatos.map((c) => c.lead_id)), 'leads contatados') || []).map((l) => l.id)
      );
      return candidatos.filter((c) => contatados.has(c.lead_id)).map((c) => c.lead_id);
    },

    /** Atualiza o funil do CRM (só avança; nunca mexe em leads fechados, perdidos ou movidos à mão pelo Gabriel — ver funil.js). */
    async atualizarLead(leadId, { status, nota, motivoPerda, regredirDe, recusa }) {
      const atual = checar(await db.from('leads').select('*').eq('id', leadId).maybeSingle(), 'ler lead');
      if (!atual) return;
      const patch = {};
      // Card que o Gabriel mudou de coluna à mão: a Lia só deixa a nota, nunca muda a coluna (ver podeMudarCard em funil.js).
      if (status && podeMudarCard(atual, status, regredirDe, { recusa })) {
        patch.status = status;
        // Só preenche o motivo da perda se o card realmente foi para "perdido", o Gabriel ainda não escolheu um
        // e a coluna já existe no banco (se ainda não rodou o SQL, o card vai para "perdido" do mesmo jeito).
        if (status === 'perdido' && motivoPerda && MOTIVOS_PERDA.includes(motivoPerda) && 'motivo_perda' in atual && !atual.motivo_perda) patch.motivo_perda = motivoPerda;
      }
      if (nota) patch.notas = `${atual.notas ? `${atual.notas}\n` : ''}[Bot WhatsApp ${carimbo()}] ${nota}`;
      if (Object.keys(patch).length === 0) return;
      checar(await db.from('leads').update(patch).eq('id', leadId), 'atualizar lead');
    },
  };
}
