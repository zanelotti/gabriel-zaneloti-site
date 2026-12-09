import { supabase } from './supabaseClient';
import type { Agendamento, AgendamentoStatus, GuiaLead, Lead, LeadStatus, MotivoPerda } from '@/types/lead';
import { LEAD_STATUS_LABEL } from '@/types/lead';

/** Início da marca que o CRM deixa nas anotações quando o Gabriel muda o card de coluna (o bot procura este mesmo texto). */
export const MARCA_MOVIDO_A_MAO = '[Movido à mão';

/**
 * ============================================================================
 *  CAMADA DE DADOS DO CRM (área interna /crm.html)
 * ============================================================================
 * Independente do `leadService.ts` (usado pela calculadora pública). Aqui
 * quem fala com o Supabase é sempre um usuário autenticado (Gabriel), lendo
 * e atualizando a tabela `leads` — nunca criando leads novos (isso é
 * responsabilidade só da função serverless `/api/notify-lead.js`).
 * ============================================================================
 */

/** Formato bruto de uma linha da tabela `leads` no Supabase (snake_case). */
interface LeadRow {
  id: string;
  nome: string | null;
  whatsapp: string | null;
  data_inicio: string | null;
  data_fim: string | null;
  responsavel: string | null;
  tipo_obra: string | null;
  situacao: string | null;
  categoria: string | null;
  estado: string | null;
  destinacao: string | null;
  area_principal: number | null;
  area_piscina: number | null;
  observacoes: string | null;
  inss_estimado: number | null;
  economia_estimada: number | null;
  percentual_reducao: number | null;
  valor_apos_reducao: number | null;
  created_at: string;
  status: LeadStatus;
  notas: string | null;
  valor_fechado: number | null;
  honorarios: number | null;
  motivo_perda?: string | null;
  updated_at: string;
}

function rowToLead(row: LeadRow): Lead {
  return {
    id: row.id,
    nome: row.nome ?? '',
    whatsapp: row.whatsapp ?? '',
    dataInicio: row.data_inicio ?? '',
    dataFim: row.data_fim ?? '',
    responsavel: (row.responsavel ?? '') as Lead['responsavel'],
    tipoObra: (row.tipo_obra ?? '') as Lead['tipoObra'],
    situacao: (row.situacao ?? '') as Lead['situacao'],
    categoria: (row.categoria ?? '') as Lead['categoria'],
    estado: row.estado ?? '',
    destinacao: (row.destinacao ?? '') as Lead['destinacao'],
    areaPrincipal: row.area_principal,
    areaPiscina: row.area_piscina,
    observacoes: row.observacoes ?? '',
    inssEstimado: row.inss_estimado,
    economiaEstimada: row.economia_estimada,
    percentualReducao: row.percentual_reducao,
    valorAposReducao: row.valor_apos_reducao,
    detalheInterno: null,
    createdAt: row.created_at,
    status: row.status ?? 'novo',
    notas: row.notas,
    valorFechado: row.valor_fechado,
    honorarios: row.honorarios,
    motivoPerda: (row.motivo_perda ?? null) as MotivoPerda | null,
    updatedAt: row.updated_at,
  };
}

function requireClient() {
  if (!supabase) {
    throw new Error(
      'Supabase não configurado — defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY nas variáveis de ambiente.'
    );
  }
  return supabase;
}

export const crmAuth = {
  /** Retorna a sessão atual (ou null se não estiver logado). */
  async getSession() {
    const client = requireClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return data.session;
  },

  /** Escuta mudanças de autenticação (login/logout/expiração de sessão). */
  onAuthStateChange(callback: (isLoggedIn: boolean) => void) {
    const client = requireClient();
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      callback(Boolean(session));
    });
    return () => data.subscription.unsubscribe();
  },

  async signIn(email: string, password: string) {
    const client = requireClient();
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
  },

  async signOut() {
    const client = requireClient();
    const { error } = await client.auth.signOut();
    if (error) throw error;
  },
};

export const crmLeadService = {
  /** Lista todos os leads, mais recentes primeiro. */
  async listLeads(): Promise<Lead[]> {
    const client = requireClient();
    const { data, error } = await client
      .from('leads')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    return (data as LeadRow[]).map(rowToLead);
  },

  /**
   * Muda o card de coluna pelo CRM (arrastando ou pela janela do lead). Deixa nas anotações a marca
   * "[Movido à mão dd/mm] Coluna": a partir daí a Lia nunca mais muda esse card de coluna (pedido do Gabriel, 27/11/2026).
   * `notasBase`: as anotações que a janela do lead vai salvar junto (evita uma gravação apagar a outra).
   */
  async updateStatus(id: string, status: LeadStatus, notasBase?: string): Promise<void> {
    const client = requireClient();
    let base = notasBase;
    if (base === undefined) {
      const { data, error: erroLeitura } = await client.from('leads').select('notas').eq('id', id).maybeSingle();
      if (erroLeitura) throw erroLeitura;
      base = (data?.notas as string | null) ?? '';
    }
    const dia = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(new Date());
    const marca = `${MARCA_MOVIDO_A_MAO} ${dia}] ${LEAD_STATUS_LABEL[status]}`;
    const notas = base ? `${base}\n${marca}` : marca;
    const { error } = await client.from('leads').update({ status, notas }).eq('id', id);
    if (error) throw error;
  },

  /** Atualiza as anotações livres de um lead. */
  async updateNotas(id: string, notas: string): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('leads').update({ notas }).eq('id', id);
    if (error) throw error;
  },

  /** Define o valor efetivamente fechado com o cliente (só faz sentido quando status = 'fechado'). */
  async updateValorFechado(id: string, valorFechado: number | null): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('leads').update({ valor_fechado: valorFechado }).eq('id', id);
    if (error) throw error;
  },

  /** Define os honorários efetivamente cobrados nesse lead (uso interno do Gabriel). */
  async updateHonorarios(id: string, honorarios: number | null): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('leads').update({ honorarios }).eq('id', id);
    if (error) throw error;
  },

  /** Define por que o lead foi perdido (null limpa). Precisa da coluna `motivo_perda` (supabase_bot_painel.sql). */
  async updateMotivoPerda(id: string, motivo: MotivoPerda | null): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('leads').update({ motivo_perda: motivo }).eq('id', id);
    if (error) throw error;
  },

  /** Remove um lead (ex: teste, duplicado, spam). */
  async deleteLead(id: string): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('leads').delete().eq('id', id);
    if (error) throw error;
  },
};

/** Formato bruto de uma linha da tabela `guia_leads` no Supabase (snake_case). */
interface GuiaLeadRow {
  id: string;
  nome: string | null;
  email: string | null;
  whatsapp: string | null;
  material: string | null;
  created_at: string;
}

function rowToGuiaLead(row: GuiaLeadRow): GuiaLead {
  return {
    id: row.id,
    nome: row.nome ?? '',
    email: row.email ?? '',
    whatsapp: row.whatsapp ?? '',
    material: row.material ?? '',
    createdAt: row.created_at,
  };
}

/**
 * Camada de dados dos contatos que baixaram algum guia gratuito em PDF
 * (tabela `guia_leads`) — usada só pela aba "Guia" do CRM.
 */
export const crmGuiaLeadService = {
  /** Lista todos os contatos que baixaram algum guia, mais recentes primeiro. */
  async listGuiaLeads(): Promise<GuiaLead[]> {
    const client = requireClient();
    const { data, error } = await client
      .from('guia_leads')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    return (data as GuiaLeadRow[]).map(rowToGuiaLead);
  },

  /** Remove um contato (ex: teste, duplicado, spam). */
  async deleteGuiaLead(id: string): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('guia_leads').delete().eq('id', id);
    if (error) throw error;
  },
};

/** Formato bruto de uma linha da tabela `page_views` no Supabase (snake_case). */
interface PageViewRow {
  id: number;
  path: string;
  referrer: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  visitor_id: string | null;
  created_at: string;
  utm_term?: string | null;
  utm_content?: string | null;
  click_id?: string | null;
  ref?: string | null;
  interno?: boolean | null;
  tela?: number | null;
  user_agent?: string | null;
}

/** Uma visualização de página (tráfego do site público), lida da tabela `page_views`. */
export interface PageView {
  id: number;
  path: string;
  referrer: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  visitorId: string | null;
  createdAt: string;
  utmTerm: string | null;
  utmContent: string | null;
  /** gclid / gbraid / wbraid: veio de um anúncio do Google. */
  clickId: string | null;
  ref: string | null;
  interno: boolean;
  tela: number | null;
  /** Vazio nas visitas gravadas antes da v50 (não dá para saber o aparelho nem se foi anúncio). */
  userAgent: string | null;
}

function rowToPageView(row: PageViewRow): PageView {
  return {
    id: row.id,
    path: row.path,
    referrer: row.referrer,
    utmSource: row.utm_source,
    utmMedium: row.utm_medium,
    utmCampaign: row.utm_campaign,
    visitorId: row.visitor_id,
    createdAt: row.created_at,
    utmTerm: row.utm_term ?? null,
    utmContent: row.utm_content ?? null,
    clickId: row.click_id ?? null,
    ref: row.ref ?? null,
    interno: row.interno === true,
    tela: row.tela ?? null,
    userAgent: row.user_agent ?? null,
  };
}

/**
 * Camada de dados do tráfego do site (tabela `page_views`) — usada só pela
 * aba "Tráfego" do CRM. Gravada só pela função serverless
 * `/api/track-pageview.js` (chave service_role); aqui só lemos.
 */
export const crmTrafficService = {
  /** Últimos 180 dias de visualizações, mais recentes primeiro (limite de segurança: 20.000 linhas). */
  async listPageViews(): Promise<PageView[]> {
    const client = requireClient();
    const desde = new Date();
    desde.setDate(desde.getDate() - 180);

    // O Supabase devolve no máximo 1.000 linhas por consulta: busca em páginas de 1.000 até acabar (teto de 20.000).
    const PAGINA = 1000;
    const linhas: PageViewRow[] = [];
    for (let inicio = 0; inicio < 20000; inicio += PAGINA) {
      const { data, error } = await client
        .from('page_views')
        .select('*')
        .gte('created_at', desde.toISOString())
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(inicio, inicio + PAGINA - 1);
      if (error) throw error;
      const pagina = (data ?? []) as PageViewRow[];
      linhas.push(...pagina);
      if (pagina.length < PAGINA) break;
    }
    return linhas.map(rowToPageView);
  },
};

/** Formato bruto de uma linha da tabela `agendamentos` no Supabase (snake_case). */
interface AgendamentoRow {
  id: string;
  nome: string | null;
  email: string | null;
  whatsapp: string | null;
  inicio: string;
  fim: string;
  observacoes: string | null;
  status: AgendamentoStatus;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  landing_page: string | null;
  google_event_link: string | null;
  created_at: string;
}

function rowToAgendamento(row: AgendamentoRow): Agendamento {
  return {
    id: row.id,
    nome: row.nome ?? '',
    email: row.email ?? '',
    whatsapp: row.whatsapp ?? '',
    inicio: row.inicio,
    fim: row.fim,
    observacoes: row.observacoes ?? '',
    status: row.status ?? 'agendado',
    utmSource: row.utm_source,
    utmMedium: row.utm_medium,
    utmCampaign: row.utm_campaign,
    gclid: row.gclid,
    gbraid: row.gbraid,
    wbraid: row.wbraid,
    landingPage: row.landing_page,
    googleEventLink: row.google_event_link,
    createdAt: row.created_at,
  };
}

/**
 * Camada de dados das consultorias gratuitas agendadas pelo site (tabela
 * `agendamentos`) — usada só pela aba "Agenda" do CRM. Gravada só pela função
 * serverless `/api/agendar.js`; aqui lemos, mudamos o status e removemos.
 */
export const crmAgendamentoService = {
  /** Lista todos os agendamentos, do horário mais recente para o mais antigo. */
  async listAgendamentos(): Promise<Agendamento[]> {
    const client = requireClient();
    const { data, error } = await client
      .from('agendamentos')
      .select('*')
      .order('inicio', { ascending: false })
      .limit(5000);

    if (error) throw error;
    return (data as AgendamentoRow[]).map(rowToAgendamento);
  },

  /** Marca a consultoria como realizada, não compareceu ou cancelada (libera o horário). */
  async updateStatus(id: string, status: AgendamentoStatus): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('agendamentos').update({ status }).eq('id', id);
    if (error) throw error;
  },

  /**
   * Call online marcada à mão pelo Gabriel no card do lead (v86). Vai pela função /api/agendar-manual, que grava na
   * agenda, cria o evento no Google Agenda e manda os e-mails. A Lia confirma no WhatsApp e lembra 24h e 1h antes.
   */
  async agendarCallManual(dados: {
    nome: string;
    whatsapp: string;
    inicio: string;
    duracao: number;
    link?: string;
    email?: string;
    avisarCliente: boolean;
  }): Promise<{ inicio: string; calendarOk: boolean; emailCliente: string | null }> {
    const session = await crmAuth.getSession();
    if (!session) throw new Error('Sua sessão expirou. Entre de novo no CRM.');
    const resposta = await fetch('/api/agendar-manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(dados),
    });
    const json = (await resposta.json().catch(() => ({}))) as {
      ok?: boolean;
      reason?: string;
      inicio?: string;
      calendar?: { ok?: boolean };
      email?: { cliente?: string };
    };
    if (!resposta.ok || !json.ok) {
      const motivos: Record<string, string> = {
        nao_logado: 'Sua sessão expirou. Entre de novo no CRM.',
        slot_taken: 'Já existe outro agendamento exatamente neste horário.',
        invalid_whatsapp: 'O WhatsApp do lead está incompleto (precisa de DDD + número).',
        invalid_email: 'O e-mail está incorreto.',
        invalid_link: 'O link da reunião precisa começar com https://',
        invalid_inicio: 'Escolha uma data e hora a partir de agora.',
        invalid_nome: 'O lead precisa ter nome.',
      };
      throw new Error(motivos[json.reason ?? ''] ?? 'Não consegui marcar a call. Tente de novo em instantes.');
    }
    return { inicio: json.inicio ?? dados.inicio, calendarOk: Boolean(json.calendar?.ok), emailCliente: json.email?.cliente ?? null };
  },

  /** Remove um agendamento (ex: teste, duplicado, spam). */
  async deleteAgendamento(id: string): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('agendamentos').delete().eq('id', id);
    if (error) throw error;
  },
};

/** Linha da tabela `parceiros` (cadastros de /parceiros.html, gravados por /api/notify-parceiro.js). */
interface ParceiroRow {
  codigo: string;
  nome: string;
  profissao: string | null;
  cidade: string | null;
  whatsapp: string;
  email: string;
  contrato_enviado: boolean | null;
  observacoes: string | null;
  created_at: string;
}

export interface Parceiro {
  codigo: string;
  nome: string;
  profissao: string;
  cidade: string;
  whatsapp: string;
  email: string;
  contratoEnviado: boolean;
  observacoes: string;
  createdAt: string;
}

export const crmParceiroService = {
  /** Todos os parceiros, mais recentes primeiro. */
  async listParceiros(): Promise<Parceiro[]> {
    const client = requireClient();
    const { data, error } = await client.from('parceiros').select('*').order('created_at', { ascending: false }).limit(2000);
    if (error) throw error;
    return (data as ParceiroRow[]).map((row) => ({
      codigo: row.codigo,
      nome: row.nome,
      profissao: row.profissao ?? '',
      cidade: row.cidade ?? '',
      whatsapp: row.whatsapp,
      email: row.email,
      contratoEnviado: Boolean(row.contrato_enviado),
      observacoes: row.observacoes ?? '',
      createdAt: row.created_at,
    }));
  },

  /** Edita os dados do parceiro (o código não muda: é o link que ele já divulgou). */
  async updateParceiro(codigo: string, dados: Pick<Parceiro, 'nome' | 'profissao' | 'cidade' | 'whatsapp' | 'email' | 'observacoes'>): Promise<void> {
    const client = requireClient();
    const { data, error } = await client
      .from('parceiros')
      .update({
        nome: dados.nome.trim(),
        profissao: dados.profissao.trim() || null,
        cidade: dados.cidade.trim() || null,
        whatsapp: dados.whatsapp.replace(/\D/g, ''),
        email: dados.email.trim(),
        observacoes: dados.observacoes.trim() || null,
      })
      .eq('codigo', codigo)
      .select('codigo');
    if (error) throw error;
    if (!data?.length) throw new Error('sem_permissao');
  },

  /** Apaga o parceiro. Precisa da regra de apagar no Supabase (supabase_parceiros.sql); sem ela o banco não apaga nada. */
  async deleteParceiro(codigo: string): Promise<void> {
    const client = requireClient();
    const { data, error } = await client.from('parceiros').delete().eq('codigo', codigo).select('codigo');
    if (error) throw error;
    if (!data?.length) throw new Error('sem_permissao');
  },

  /** Marca/desmarca "contrato de parceria enviado". */
  async updateContratoEnviado(codigo: string, contratoEnviado: boolean): Promise<void> {
    const client = requireClient();
    const { error } = await client.from('parceiros').update({ contrato_enviado: contratoEnviado }).eq('codigo', codigo);
    if (error) throw error;
  },
};
