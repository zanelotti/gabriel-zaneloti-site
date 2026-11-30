import { useEffect, useState } from 'react';
import { crmAgendamentoService, crmAuth, crmGuiaLeadService, crmLeadService, crmParceiroService, crmTrafficService } from '@/services/crmService';
import type { PageView, Parceiro } from '@/services/crmService';
import type { Agendamento, GuiaLead, Lead } from '@/types/lead';
import { AgendamentosView } from './AgendamentosView';
import { BoardView } from './BoardView';
import { BotView } from './BotView';
import { DashboardView } from './DashboardView';
import { GuiaLeadsView } from './GuiaLeadsView';
import { ParceirosView } from './ParceirosView';
import { TrafficView } from './TrafficView';

type Tab = 'quadro' | 'dashboard' | 'agenda' | 'guia' | 'trafego' | 'bot' | 'parceiros';

export function MainShell() {
  const [tab, setTab] = useState<Tab>('quadro');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [guiaLeads, setGuiaLeads] = useState<GuiaLead[]>([]);
  const [agendamentos, setAgendamentos] = useState<Agendamento[]>([]);
  const [pageViews, setPageViews] = useState<PageView[]>([]);
  const [parceiros, setParceiros] = useState<Parceiro[]>([]);
  const [erroParceiros, setErroParceiros] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    setError(null);
    try {
      const [leadsData, guiaLeadsData] = await Promise.all([
        crmLeadService.listLeads(),
        crmGuiaLeadService.listGuiaLeads(),
      ]);
      setLeads(leadsData);
      setGuiaLeads(guiaLeadsData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar os leads.');
    } finally {
      setLoading(false);
    }

    // Agenda também é carregada à parte: se a tabela `agendamentos` ainda não
    // existir no Supabase, o resto do CRM continua funcionando.
    try {
      setAgendamentos(await crmAgendamentoService.listAgendamentos());
    } catch {
      setAgendamentos([]);
    }

    // Tráfego é carregado à parte: se a tabela `page_views` ainda não existir
    // no Supabase (supabase_setup.sql não rodado ainda), isso não deve travar
    // o resto do CRM (quadro, dashboard, guia).
    try {
      const pageViewsData = await crmTrafficService.listPageViews();
      setPageViews(pageViewsData);
    } catch {
      setPageViews([]);
    }

    // Parceiros também à parte: sem a tabela `parceiros`, só a aba Parceiros avisa.
    try {
      setParceiros(await crmParceiroService.listParceiros());
      setErroParceiros(null);
    } catch (err) {
      setParceiros([]);
      setErroParceiros(err instanceof Error ? err.message : 'erro ao ler a tabela parceiros');
    }
  };

  useEffect(() => {
    reload();
  }, []);

  return (
    <div className="min-h-screen bg-navy-50">
      <header className="sticky top-0 z-10 border-b border-navy-100 bg-white">
        <div className="container-page flex flex-wrap items-center justify-between gap-4 py-4">
          <div>
            <h1 className="text-lg font-bold text-navy-900">CRM — Gabriel Zaneloti</h1>
            <p className="text-xs font-medium text-navy-400">{leads.length} leads no total</p>
          </div>

          <nav className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setTab('quadro')}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                tab === 'quadro' ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              Quadro
            </button>
            <button
              onClick={() => setTab('dashboard')}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                tab === 'dashboard' ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              Dashboard
            </button>
            <button
              onClick={() => setTab('agenda')}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                tab === 'agenda' ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              Agenda
            </button>
            <button
              onClick={() => setTab('guia')}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                tab === 'guia' ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              Guia
            </button>
            <button
              onClick={() => setTab('bot')}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                tab === 'bot' ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              Bot
            </button>
            <button
              onClick={() => setTab('trafego')}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                tab === 'trafego' ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              Tráfego
            </button>
            <button
              onClick={() => setTab('parceiros')}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                tab === 'parceiros' ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              Parceiros
            </button>
            <button
              onClick={() => crmAuth.signOut()}
              className="ml-2 rounded-full px-4 py-2 text-sm font-semibold text-navy-400 hover:bg-navy-100"
            >
              Sair
            </button>
          </nav>
        </div>
      </header>

      {/* O quadro usa a largura toda da tela (colunas largas, nome inteiro); as outras abas seguem centralizadas. */}
      <main className={tab === 'quadro' ? 'w-full px-4 py-6 sm:px-6' : 'container-page py-8'}>
        {loading && <p className="text-sm font-medium text-navy-400">Carregando leads…</p>}

        {error && (
          <div className="rounded-xl2 border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>
        )}

        {!loading && !error && tab === 'quadro' && <BoardView leads={leads} onChange={reload} />}
        {!loading && !error && tab === 'dashboard' && <DashboardView leads={leads} />}
        {!loading && !error && tab === 'agenda' && (
          <AgendamentosView agendamentos={agendamentos} onChange={reload} />
        )}
        {!loading && !error && tab === 'guia' && <GuiaLeadsView guiaLeads={guiaLeads} onChange={reload} />}
        {!loading && !error && tab === 'trafego' && <TrafficView pageViews={pageViews} />}
        {!loading && !error && tab === 'bot' && <BotView leads={leads} />}
        {!loading && !error && tab === 'parceiros' && (
          <ParceirosView parceiros={parceiros} leads={leads} pageViews={pageViews} erro={erroParceiros} onChange={reload} />
        )}
      </main>
    </div>
  );
}
