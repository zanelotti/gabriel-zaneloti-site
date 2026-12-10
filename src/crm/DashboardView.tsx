import type { Lead } from '@/types/lead';
import { LEAD_STATUS_LABEL, LEAD_STATUS_ORDER, MOTIVO_PERDA_LABEL, MOTIVO_PERDA_ORDER } from '@/types/lead';
import { BRAZILIAN_STATES } from '@/data/states';
import { formatCurrency, formatPercent } from '@/utils/formatters';
import { StatTile } from './charts/StatTile';
import { HorizontalBarChart, type HorizontalBarDatum } from './charts/HorizontalBarChart';
import { MonthlyColumnChart, type MonthlyDatum } from './charts/MonthlyColumnChart';
import { honorarioDoLead } from './honorario';
import { STATUS_STYLES } from './statusStyles';

interface DashboardViewProps {
  leads: Lead[];
}

const ESTADO_NOME = new Map(BRAZILIAN_STATES.map((s) => [s.uf, s.nome]));

function topEntries(counts: Map<string, number>, limit: number): [string, number][] {
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

export function DashboardView({ leads }: DashboardViewProps) {
  const total = leads.length;
  const fechados = leads.filter((l) => (l.status ?? 'novo') === 'fechado');
  const perdidos = leads.filter((l) => (l.status ?? 'novo') === 'perdido');
  const semResposta = leads.filter((l) => (l.status ?? 'novo') === 'sem_resposta');
  const emAndamento = total - fechados.length - perdidos.length - semResposta.length;

  const taxaConversao = total > 0 ? (fechados.length / total) * 100 : 0;
  const valorTotalFechado = fechados.reduce((sum, l) => sum + (l.valorFechado ?? 0), 0);
  const honorariosTotais = fechados.reduce((sum, l) => sum + (l.honorarios ?? 0), 0);

  // Honorários estimados (12% da economia, mínimo R$ 800 PF; PJ R$ 1.000 + 12%) dos leads ainda em aberto — dá uma
  // ideia do potencial do funil, diferente de "Meus honorários" (valor real,
  // só preenchido quando o lead já está fechado). Não conta leads "sem
  // resposta" nem "perdido".
  const honorariosPotenciais = leads
    .filter((l) => {
      const status = l.status ?? 'novo';
      return status !== 'fechado' && status !== 'perdido' && status !== 'sem_resposta' && l.economiaEstimada !== null;
    })
    .reduce((sum, l) => sum + (honorarioDoLead(l) ?? 0), 0);

  const agora = new Date();
  const inicioDoMes = new Date(agora.getFullYear(), agora.getMonth(), 1);
  const leadsEsteMes = leads.filter((l) => new Date(l.createdAt) >= inicioDoMes).length;

  // Funil: contagem por etapa, na ordem definida.
  const funilData: HorizontalBarDatum[] = LEAD_STATUS_ORDER.map((status) => {
    const count = leads.filter((l) => (l.status ?? 'novo') === status).length;
    return {
      label: LEAD_STATUS_LABEL[status],
      value: count,
      colorClass: STATUS_STYLES[status].dot,
    };
  });

  // Motivos de perda: dos leads perdidos, por que foram perdidos (o bot preenche sozinho quando sabe).
  const motivoCounts = new Map<string, number>();
  perdidos.forEach((l) => {
    const motivo = l.motivoPerda ?? 'nao_informado';
    motivoCounts.set(motivo, (motivoCounts.get(motivo) ?? 0) + 1);
  });
  const motivoData: HorizontalBarDatum[] = [...MOTIVO_PERDA_ORDER, 'nao_informado' as const]
    .filter((m) => (motivoCounts.get(m) ?? 0) > 0)
    .map((m) => ({
      label: m === 'nao_informado' ? 'Não informado' : MOTIVO_PERDA_LABEL[m],
      value: motivoCounts.get(m) ?? 0,
      colorClass: 'bg-red-400',
    }));

  // Leads por estado (top 8).
  const estadoCounts = new Map<string, number>();
  leads.forEach((l) => {
    if (!l.estado) return;
    estadoCounts.set(l.estado, (estadoCounts.get(l.estado) ?? 0) + 1);
  });
  const estadoData: HorizontalBarDatum[] = topEntries(estadoCounts, 8).map(([uf, count]) => ({
    label: ESTADO_NOME.get(uf) ?? uf,
    value: count,
    colorClass: 'bg-navy-400',
  }));

  // Leads por tipo de obra.
  const tipoCounts = new Map<string, number>();
  leads.forEach((l) => {
    if (!l.tipoObra) return;
    tipoCounts.set(l.tipoObra, (tipoCounts.get(l.tipoObra) ?? 0) + 1);
  });
  const tipoLabels: Record<string, string> = { alvenaria: 'Alvenaria', madeira: 'Madeira', mista: 'Mista' };
  const tipoData: HorizontalBarDatum[] = topEntries(tipoCounts, 5).map(([tipo, count]) => ({
    label: tipoLabels[tipo] ?? tipo,
    value: count,
    colorClass: 'bg-accent-500',
  }));

  // Leads por mês (últimos 6 meses, incluindo o atual).
  const monthFormatter = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit' });
  const months: { key: string; label: string }[] = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(agora.getFullYear(), agora.getMonth() - i, 1);
    months.push({ key: `${d.getFullYear()}-${d.getMonth()}`, label: monthFormatter.format(d).replace('.', '') });
  }
  const monthCounts = new Map(months.map((m) => [m.key, 0]));
  leads.forEach((l) => {
    const d = new Date(l.createdAt);
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    if (monthCounts.has(key)) monthCounts.set(key, (monthCounts.get(key) ?? 0) + 1);
  });
  const monthlyData: MonthlyDatum[] = months.map((m) => ({ label: m.label, value: monthCounts.get(m.key) ?? 0 }));

  if (total === 0) {
    return (
      <div className="rounded-xl2 border border-dashed border-navy-200 p-10 text-center text-navy-400">
        Ainda não há leads suficientes para mostrar o dashboard.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Total de leads" value={String(total)} hint={`${leadsEsteMes} este mês`} />
        <StatTile label="Em andamento" value={String(emAndamento)} />
        <StatTile label="Sem resposta" value={String(semResposta.length)} />
        <StatTile
          label="Taxa de conversão"
          value={formatPercent(taxaConversao)}
          hint={`${fechados.length} fechados de ${total}`}
          accent="accent"
        />
        <StatTile label="Valor fechado" value={formatCurrency(valorTotalFechado)} accent="accent" />
        <StatTile label="Meus honorários" value={formatCurrency(honorariosTotais)} accent="accent" />
        <StatTile
          label="Honorários em aberto (est.)"
          value={formatCurrency(honorariosPotenciais)}
          hint="Leads ainda não fechados"
        />
      </div>

      <div className="card">
        <h2 className="text-sm font-bold uppercase tracking-wide text-navy-500">Funil de conversão</h2>
        <div className="mt-4">
          <HorizontalBarChart data={funilData} />
        </div>
      </div>

      <div className="card">
        <h2 className="text-sm font-bold uppercase tracking-wide text-navy-500">Por que os leads são perdidos</h2>
        <div className="mt-4">
          {motivoData.length > 0 ? (
            <HorizontalBarChart data={motivoData} />
          ) : (
            <p className="text-sm text-navy-400">Ainda não há leads perdidos. Quando houver, o motivo aparece aqui.</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card">
          <h2 className="text-sm font-bold uppercase tracking-wide text-navy-500">Leads por estado</h2>
          <div className="mt-4">
            <HorizontalBarChart data={estadoData} />
          </div>
        </div>

        <div className="card">
          <h2 className="text-sm font-bold uppercase tracking-wide text-navy-500">Leads por tipo de obra</h2>
          <div className="mt-4">
            <HorizontalBarChart data={tipoData} />
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="text-sm font-bold uppercase tracking-wide text-navy-500">Leads por mês</h2>
        <div className="mt-4">
          <MonthlyColumnChart data={monthlyData} />
        </div>
      </div>
    </div>
  );
}
