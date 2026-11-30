import { useMemo, useState } from 'react';
import type { Lead } from '@/types/lead';
import { LEAD_STATUS_LABEL } from '@/types/lead';
import { crmParceiroService } from '@/services/crmService';
import type { PageView, Parceiro } from '@/services/crmService';
import { linkDoParceiro } from '@/services/parceiroService';

interface ParceirosViewProps {
  parceiros: Parceiro[];
  leads: Lead[];
  pageViews: PageView[];
  /** null = carregou; texto = a tabela não pôde ser lida (ex.: ainda não criada no Supabase). */
  erro: string | null;
  onChange: () => void;
}

/** Comissão do parceiro: 20% do honorário que o cliente pagar (programa de parceiros). */
const COMISSAO = 0.2;

/** O lead que chega pelo link `?ref=codigo` ganha esta linha nas anotações (api/notify-lead.js). */
function codigoDaIndicacao(notas: string | null | undefined): string | null {
  const m = /Indica[cç][aã]o de parceiro:\s*([^\s]+)/i.exec(String(notas ?? ''));
  return m ? m[1].toLowerCase() : null;
}

function dataBR(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
}

function reais(valor: number): string {
  return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
}

function linkWhatsApp(numero: string): string {
  const digitos = numero.replace(/\D/g, '');
  return `https://wa.me/${digitos.startsWith('55') ? digitos : `55${digitos}`}`;
}

function telefoneBonito(numero: string): string {
  const d = numero.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return numero;
}

interface Resumo {
  parceiro: Parceiro;
  visitas: number;
  indicados: Lead[];
  fechados: Lead[];
  comissao: number;
}

/**
 * Aba "Parceiros" do CRM: quem se cadastrou em /parceiros.html, quantas pessoas abriram o link de cada um,
 * quantos clientes cada um indicou (simulações feitas pelo link), quantos fecharam e a comissão a pagar.
 */
export function ParceirosView({ parceiros, leads, pageViews, erro, onChange }: ParceirosViewProps) {
  const [aberto, setAberto] = useState<string | null>(null);
  const [salvando, setSalvando] = useState<string | null>(null);
  const [copiado, setCopiado] = useState<string | null>(null);
  const [editando, setEditando] = useState<Parceiro | null>(null);
  const [erroForm, setErroForm] = useState<string | null>(null);

  const salvarEdicao = async () => {
    if (!editando) return;
    const digitos = editando.whatsapp.replace(/\D/g, '');
    if (editando.nome.trim().length < 2) return setErroForm('Preencha o nome.');
    if (digitos.length < 10 || digitos.length > 13) return setErroForm('WhatsApp com DDD, só números.');
    if (!/.+@.+\..+/.test(editando.email.trim())) return setErroForm('E-mail inválido.');
    setErroForm(null);
    setSalvando(editando.codigo);
    try {
      await crmParceiroService.updateParceiro(editando.codigo, editando);
      setEditando(null);
      onChange();
    } catch {
      setErroForm('Não consegui salvar. Tente de novo.');
    } finally {
      setSalvando(null);
    }
  };

  const apagar = async (p: Parceiro, indicados: number) => {
    const aviso = indicados > 0 ? `\n\nEle tem ${indicados} ${indicados === 1 ? 'cliente indicado' : 'clientes indicados'}. Os cards dos clientes continuam no quadro.` : '';
    if (!confirm(`Apagar o parceiro ${p.nome}?${aviso}\n\nO link dele para de aparecer aqui. Isso não pode ser desfeito.`)) return;
    setSalvando(p.codigo);
    try {
      await crmParceiroService.deleteParceiro(p.codigo);
      onChange();
    } catch (e) {
      alert(
        e instanceof Error && e.message === 'sem_permissao'
          ? 'O banco ainda não deixa apagar parceiros. Falta rodar no Supabase o comando que o Claude mandou (regra de apagar).'
          : 'Não consegui apagar. Tente de novo.'
      );
    } finally {
      setSalvando(null);
    }
  };

  const resumos = useMemo<Resumo[]>(() => {
    const porCodigo = new Map<string, Lead[]>();
    for (const lead of leads) {
      const codigo = codigoDaIndicacao(lead.notas);
      if (!codigo) continue;
      porCodigo.set(codigo, [...(porCodigo.get(codigo) ?? []), lead]);
    }
    const visitantes = new Map<string, Set<string>>();
    for (const pv of pageViews) {
      if (!pv.ref || pv.interno) continue;
      const codigo = pv.ref.toLowerCase();
      if (!visitantes.has(codigo)) visitantes.set(codigo, new Set());
      visitantes.get(codigo)!.add(pv.visitorId || `pv-${pv.id}`);
    }
    return parceiros
      .map((parceiro) => {
        const codigo = parceiro.codigo.toLowerCase();
        const indicados = (porCodigo.get(codigo) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const fechados = indicados.filter((l) => l.status === 'fechado');
        const comissao = fechados.reduce((soma, l) => soma + (l.honorarios ?? 0) * COMISSAO, 0);
        return { parceiro, visitas: visitantes.get(codigo)?.size ?? 0, indicados, fechados, comissao };
      })
      .sort((a, b) => b.indicados.length - a.indicados.length || b.parceiro.createdAt.localeCompare(a.parceiro.createdAt));
  }, [parceiros, leads, pageViews]);

  const totalIndicados = resumos.reduce((s, r) => s + r.indicados.length, 0);
  const totalFechados = resumos.reduce((s, r) => s + r.fechados.length, 0);

  const marcarContrato = async (p: Parceiro) => {
    setSalvando(p.codigo);
    try {
      await crmParceiroService.updateContratoEnviado(p.codigo, !p.contratoEnviado);
      onChange();
    } catch {
      alert('Não foi possível salvar. Tente de novo.');
    } finally {
      setSalvando(null);
    }
  };

  const copiarLink = async (codigo: string) => {
    try {
      await navigator.clipboard.writeText(linkDoParceiro(codigo));
      setCopiado(codigo);
      setTimeout(() => setCopiado((c) => (c === codigo ? null : c)), 2000);
    } catch {
      prompt('Copie o link:', linkDoParceiro(codigo));
    }
  };

  return (
    <div>
      <div>
        <h2 className="text-lg font-bold text-navy-900">Parceiros</h2>
        <p className="text-xs font-medium text-navy-400">
          {parceiros.length} {parceiros.length === 1 ? 'parceiro cadastrado' : 'parceiros cadastrados'} · {totalIndicados}{' '}
          {totalIndicados === 1 ? 'cliente indicado' : 'clientes indicados'} · {totalFechados}{' '}
          {totalFechados === 1 ? 'fechado' : 'fechados'}
        </p>
      </div>

      {erro && (
        <div className="mt-6 rounded-xl2 border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Não consegui ler a lista de parceiros ({erro}).
        </div>
      )}

      {!erro && parceiros.length === 0 && (
        <p className="mt-6 rounded-xl2 border border-navy-100 bg-white p-6 text-center text-sm text-navy-400">
          Ninguém se cadastrou ainda. Quando alguém preencher a página de parceiros, aparece aqui.
        </p>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {resumos.map(({ parceiro: p, visitas, indicados, fechados, comissao }) => (
          <div key={p.codigo} className="rounded-xl2 border border-navy-100 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-base font-bold text-navy-900">{p.nome}</p>
                <p className="text-sm text-navy-500">
                  {[p.profissao, p.cidade].filter(Boolean).join(' · ') || '—'}
                </p>
                <p className="text-xs text-navy-400">Cadastro em {dataBR(p.createdAt)}</p>
              </div>
              <label className="flex cursor-pointer items-center gap-2 rounded-full bg-navy-50 px-3 py-1.5 text-xs font-semibold text-navy-700">
                <input
                  type="checkbox"
                  checked={p.contratoEnviado}
                  disabled={salvando === p.codigo}
                  onChange={() => marcarContrato(p)}
                  className="h-4 w-4"
                />
                Contrato enviado
              </label>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Numero rotulo="Visitas pelo link" valor={String(visitas)} />
              <Numero rotulo="Clientes indicados" valor={String(indicados.length)} destaque={indicados.length > 0} />
              <Numero rotulo="Fechados" valor={String(fechados.length)} destaque={fechados.length > 0} />
              <Numero rotulo="Comissão (20%)" valor={reais(comissao)} />
            </div>

            <div className="mt-4 flex flex-wrap gap-2 text-sm">
              <a href={linkWhatsApp(p.whatsapp)} target="_blank" rel="noreferrer" className="rounded-full bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700">
                WhatsApp {telefoneBonito(p.whatsapp)}
              </a>
              <a href={`mailto:${p.email}`} className="rounded-full border border-navy-200 px-4 py-2 font-semibold text-navy-700 hover:bg-navy-50">
                E-mail
              </a>
              <button onClick={() => copiarLink(p.codigo)} className="rounded-full border border-navy-200 px-4 py-2 font-semibold text-navy-700 hover:bg-navy-50">
                {copiado === p.codigo ? 'Link copiado!' : 'Copiar link dele'}
              </button>
            </div>
            <p className="mt-2 break-all text-xs text-navy-400">
              {p.email} · código {p.codigo}
            </p>
            {p.observacoes && <p className="mt-2 whitespace-pre-line text-sm text-navy-600">{p.observacoes}</p>}

            {editando?.codigo === p.codigo ? (
              <div className="mt-4 space-y-3 rounded-lg border border-navy-100 bg-navy-50 p-3">
                <Campo rotulo="Nome" valor={editando.nome} onChange={(v) => setEditando({ ...editando, nome: v })} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Campo rotulo="Profissão" valor={editando.profissao} onChange={(v) => setEditando({ ...editando, profissao: v })} />
                  <Campo rotulo="Cidade" valor={editando.cidade} onChange={(v) => setEditando({ ...editando, cidade: v })} />
                  <Campo rotulo="WhatsApp com DDD" valor={editando.whatsapp} onChange={(v) => setEditando({ ...editando, whatsapp: v })} tipo="tel" />
                  <Campo rotulo="E-mail" valor={editando.email} onChange={(v) => setEditando({ ...editando, email: v })} tipo="email" />
                </div>
                <label className="block text-xs font-semibold text-navy-600">
                  Observações
                  <textarea
                    value={editando.observacoes}
                    onChange={(e) => setEditando({ ...editando, observacoes: e.target.value })}
                    rows={2}
                    className="mt-1 w-full rounded-lg border border-navy-200 bg-white px-3 py-2 text-sm text-navy-900"
                  />
                </label>
                {erroForm && <p className="text-sm text-red-600">{erroForm}</p>}
                <div className="flex flex-wrap gap-2">
                  <button onClick={salvarEdicao} disabled={salvando === p.codigo} className="rounded-full bg-navy-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    {salvando === p.codigo ? 'Salvando…' : 'Salvar'}
                  </button>
                  <button onClick={() => { setEditando(null); setErroForm(null); }} className="rounded-full px-4 py-2 text-sm font-semibold text-navy-500 hover:bg-navy-100">
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex gap-4 text-sm">
                <button onClick={() => { setEditando({ ...p }); setErroForm(null); }} className="font-semibold text-navy-700 hover:underline">
                  Editar
                </button>
                <button onClick={() => apagar(p, indicados.length)} disabled={salvando === p.codigo} className="font-semibold text-red-600 hover:underline disabled:opacity-50">
                  Apagar
                </button>
              </div>
            )}

            {indicados.length > 0 && (
              <div className="mt-4 border-t border-navy-100 pt-3">
                <button onClick={() => setAberto(aberto === p.codigo ? null : p.codigo)} className="text-sm font-semibold text-navy-700 hover:underline">
                  {aberto === p.codigo ? 'Esconder os clientes indicados' : `Ver os ${indicados.length === 1 ? 'cliente indicado' : `${indicados.length} clientes indicados`}`}
                </button>
                {aberto === p.codigo && (
                  <ul className="mt-2 divide-y divide-navy-100 text-sm">
                    {indicados.map((l) => (
                      <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="font-medium text-navy-900">{l.nome || 'Sem nome'}</span>
                        <span className="text-xs text-navy-500">
                          {LEAD_STATUS_LABEL[l.status ?? 'novo']} · {dataBR(l.createdAt)}
                          {l.status === 'fechado' && l.honorarios ? ` · honorário ${reais(l.honorarios)}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Campo({ rotulo, valor, onChange, tipo = 'text' }: { rotulo: string; valor: string; onChange: (v: string) => void; tipo?: string }) {
  return (
    <label className="block text-xs font-semibold text-navy-600">
      {rotulo}
      <input type={tipo} value={valor} onChange={(e) => onChange(e.target.value)} className="mt-1 w-full rounded-lg border border-navy-200 bg-white px-3 py-2 text-sm text-navy-900" />
    </label>
  );
}

function Numero({ rotulo, valor, destaque = false }: { rotulo: string; valor: string; destaque?: boolean }) {
  return (
    <div className={`rounded-lg px-3 py-2 ${destaque ? 'bg-emerald-50' : 'bg-navy-50'}`}>
      <p className={`text-lg font-bold ${destaque ? 'text-emerald-700' : 'text-navy-900'}`}>{valor}</p>
      <p className="text-[11px] font-medium leading-tight text-navy-500">{rotulo}</p>
    </div>
  );
}
