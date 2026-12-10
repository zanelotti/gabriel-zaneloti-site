import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  botService,
  type BotComandoTipo,
  type BotConversa,
  type BotMensagem,
  type BotMensagemResumo,
} from '@/services/botService';
import { crmLeadService } from '@/services/crmService';
import type { Lead } from '@/types/lead';
import { maskWhatsApp } from '@/utils/formatters';
import { estaEmEspera } from './metricas';

interface BotConversasViewProps {
  leads: Lead[];
  conversas: BotConversa[];
  resumo: BotMensagemResumo[];
  onChange: () => Promise<void>;
}

type Filtro = 'todas' | 'voce' | 'ativas' | 'encerradas';

const FILTROS: { id: Filtro; label: string }[] = [
  { id: 'todas', label: 'Todas' },
  { id: 'voce', label: 'Precisam de você' },
  { id: 'ativas', label: 'Com o bot' },
  { id: 'encerradas', label: 'Encerradas' },
];

const FUSO = 'America/Sao_Paulo';

function formatHora(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    timeZone: FUSO,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Tira acentos e deixa minúsculo, pra "joao" achar "João". */
function normalizarTexto(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function rotuloEstado(c: BotConversa): { texto: string; classe: string } {
  if (estaEmEspera(c)) return { texto: 'Passou para você', classe: 'bg-amber-100 text-amber-800' };
  switch (c.estado) {
    case 'ativa':
      return { texto: 'Com o bot', classe: 'bg-accent-100 text-accent-800' };
    case 'humano':
      return { texto: 'Com você', classe: 'bg-navy-200 text-navy-800' };
    case 'optout':
      return { texto: 'Pediu para parar', classe: 'bg-red-100 text-red-700' };
    default:
      return { texto: 'Encerrada', classe: 'bg-slate-200 text-slate-700' };
  }
}

export function BotConversasView({ leads, conversas, resumo, onChange }: BotConversasViewProps) {
  const [filtro, setFiltro] = useState<Filtro>('todas');
  const [selecionadaId, setSelecionadaId] = useState<string | null>(null);
  const [pesquisa, setPesquisa] = useState('');
  const pesquisando = pesquisa.trim().length > 0;

  const nomePorLead = useMemo(() => new Map(leads.map((l) => [l.id, l.nome])), [leads]);

  // Última mensagem de cada conversa (o resumo vem ordenado da mais nova para a mais antiga).
  const ultimaPorConversa = useMemo(() => {
    const mapa = new Map<string, BotMensagemResumo>();
    for (const m of resumo) if (!mapa.has(m.conversaId)) mapa.set(m.conversaId, m);
    return mapa;
  }, [resumo]);

  const aguardandoVoce = (c: BotConversa): boolean =>
    (estaEmEspera(c) || c.estado === 'humano') && ultimaPorConversa.get(c.id)?.direcao === 'lead';

  const whatsappPorLead = useMemo(() => new Map(leads.map((l) => [l.id, l.whatsapp || ''])), [leads]);

  /**
   * Pesquisa pelo nome (cadastro ou nome que a pessoa disse ao bot, sem acento) ou pelo número (só os dígitos:
   * "99734", "(21) 99734" e "5521997341731" acham a mesma conversa). Pesquisando, procura em todas as conversas.
   */
  const bateComPesquisa = (c: BotConversa): boolean => {
    const termo = normalizarTexto(pesquisa);
    if (!termo) return true;
    const nomes = `${nomePorLead.get(c.leadId) || ''} ${c.nomeContato || ''}`;
    if (normalizarTexto(nomes).includes(termo)) return true;
    const digitos = pesquisa.replace(/\D/g, '');
    if (digitos.length < 3) return false;
    return [c.telefone, whatsappPorLead.get(c.leadId) || ''].some((t) => t.replace(/\D/g, '').includes(digitos));
  };

  const lista = conversas.filter((c) => {
    if (pesquisando) return bateComPesquisa(c);
    if (filtro === 'voce') return estaEmEspera(c) || c.estado === 'humano';
    if (filtro === 'ativas') return c.estado === 'ativa' && !estaEmEspera(c);
    if (filtro === 'encerradas') return c.estado === 'encerrada' || c.estado === 'optout';
    return true;
  });

  const selecionada = conversas.find((c) => c.id === selecionadaId) ?? null;
  const nomeDe = (c: BotConversa) => {
    const cadastro = nomePorLead.get(c.leadId) || maskWhatsApp(c.telefone.replace(/^55/, ''));
    // Quando o cadastro tem nome de empresa, o bot pergunta o nome da pessoa e o CRM mostra os dois.
    return c.nomeContato && c.nomeContato !== cadastro ? `${c.nomeContato} (${cadastro})` : cadastro;
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
      <aside className="rounded-xl2 border border-navy-100 bg-white shadow-soft">
        {/* Barra de pesquisa: acha a conversa pelo nome ou pelo número. */}
        <div className="border-b border-navy-100 p-3">
          <label className="relative block">
            <span className="sr-only">Pesquisar conversa</span>
            <svg
              viewBox="0 0 20 20"
              fill="none"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-navy-400"
              aria-hidden="true"
            >
              <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth={2} />
              <path d="M14 14l4 4" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
            </svg>
            <input
              type="text"
              inputMode="search"
              autoComplete="off"
              value={pesquisa}
              onChange={(e) => setPesquisa(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setPesquisa('');
              }}
              placeholder="Pesquisar por nome ou número"
              className="w-full rounded-full border border-navy-200 bg-white py-2.5 pl-10 pr-10 text-sm text-navy-900 placeholder:text-navy-400 focus:border-navy-400 focus:outline-none"
            />
            {pesquisando && (
              <button
                type="button"
                onClick={() => setPesquisa('')}
                aria-label="Limpar pesquisa"
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-navy-400 hover:bg-navy-100 hover:text-navy-700"
              >
                ×
              </button>
            )}
          </label>
          {pesquisando && (
            <p className="mt-2 px-1 text-xs text-navy-500">
              {lista.length === 1 ? '1 conversa encontrada' : `${lista.length} conversas encontradas`} (em todas as abas)
            </p>
          )}
        </div>
        <div className={`flex flex-wrap gap-1 border-b border-navy-100 p-3 ${pesquisando ? 'opacity-40' : ''}`}>
          {FILTROS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFiltro(f.id)}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                filtro === f.id ? 'bg-navy-900 text-white' : 'text-navy-500 hover:bg-navy-100'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <ul className="max-h-[70vh] overflow-y-auto">
          {lista.length === 0 && (
            <li className="p-6 text-center text-sm text-navy-400">{pesquisando ? 'Nenhuma conversa com esse nome ou número.' : 'Nenhuma conversa aqui.'}</li>
          )}
          {lista.map((c) => {
            const r = rotuloEstado(c);
            return (
              <li key={c.id}>
                <button
                  onClick={() => setSelecionadaId(c.id)}
                  className={`flex w-full flex-col gap-1 border-b border-navy-50 px-4 py-3 text-left hover:bg-navy-50 ${
                    selecionadaId === c.id ? 'bg-navy-50' : ''
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-navy-900">{nomeDe(c)}</span>
                    {aguardandoVoce(c) && <span className="shrink-0 rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-bold text-white">espera você</span>}
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${r.classe}`}>{r.texto}</span>
                    <span className="text-[11px] text-navy-400">{formatHora(c.atualizadoEm)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="rounded-xl2 border border-navy-100 bg-white shadow-soft">
        {selecionada ? (
          <ConversaChat
            key={selecionada.id}
            conversa={selecionada}
            lead={leads.find((l) => l.id === selecionada.leadId) ?? null}
            nome={nomeDe(selecionada)}
            onChange={onChange}
            onApagada={() => setSelecionadaId(null)}
          />
        ) : (
          <p className="p-10 text-center text-sm text-navy-400">Escolha uma conversa na lista para ver as mensagens.</p>
        )}
      </section>
    </div>
  );
}

interface ConversaChatProps {
  conversa: BotConversa;
  lead: Lead | null;
  nome: string;
  onChange: () => Promise<void>;
  onApagada: () => void;
}

function ConversaChat({ conversa, lead, nome, onChange, onApagada }: ConversaChatProps) {
  const [mensagens, setMensagens] = useState<BotMensagem[]>([]);
  const [confirmandoApagar, setConfirmandoApagar] = useState(false);
  const [apagarCard, setApagarCard] = useState(false);
  const [apagando, setApagando] = useState(false);
  const [texto, setTexto] = useState('');
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const fimRef = useRef<HTMLDivElement | null>(null);

  const carregar = useCallback(async () => {
    try {
      setMensagens(await botService.listMensagens(conversa.id));
    } catch {
      // mantém o que já estava na tela
    }
  }, [conversa.id]);

  useEffect(() => {
    void carregar();
    // v91 (banda do Supabase): só com a aba do CRM na tela.
    const t = setInterval(() => {
      if (!document.hidden) void carregar();
    }, 8000);
    return () => clearInterval(t);
  }, [carregar]);

  useEffect(() => {
    fimRef.current?.scrollIntoView({ block: 'end' });
  }, [mensagens.length]);

  // Manda o comando e acompanha até o bot executar (ele confere a fila a cada ~3 s).
  const executar = async (tipo: BotComandoTipo, textoMsg?: string): Promise<boolean> => {
    setAviso(null);
    setEnviando(true);
    try {
      const id = await botService.sendComando(tipo, conversa.id, textoMsg);
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const cmd = await botService.getComando(id);
        if (cmd?.status === 'feito') {
          await Promise.all([carregar(), onChange()]);
          return true;
        }
        if (cmd?.status === 'erro') {
          setAviso({ tipo: 'erro', texto: cmd.erro ?? 'O bot não conseguiu executar.' });
          return false;
        }
      }
      setAviso({
        tipo: 'erro',
        texto: 'O bot não respondeu em 18 segundos. Ele pode estar offline: veja o Painel. O comando expira em 10 minutos.',
      });
      return false;
    } catch (err) {
      setAviso({ tipo: 'erro', texto: err instanceof Error ? err.message : 'Falha ao enviar o comando.' });
      return false;
    } finally {
      setEnviando(false);
    }
  };

  const enviar = async () => {
    const t = texto.trim();
    if (!t) return;
    if (await executar('enviar', t)) {
      setTexto('');
      setAviso({ tipo: 'ok', texto: 'Mensagem enviada. A conversa agora está com você (o bot ficou em silêncio).' });
    }
  };

  const devolver = async () => {
    const esperando = mensagens.length > 0 && mensagens[mensagens.length - 1].direcao === 'lead';
    if (await executar('devolver')) {
      setAviso({
        tipo: 'ok',
        texto: esperando
          ? 'Conversa devolvida. A Lia está lendo a conversa toda (inclusive o que você escreveu) e responde o cliente em instantes.'
          : 'Conversa devolvida. A Lia continua quando o cliente responder.',
      });
    }
  };

  const apagar = async () => {
    setApagando(true);
    setAviso(null);
    try {
      await botService.deleteConversa(conversa.id);
      if (lead) {
        if (apagarCard) {
          await crmLeadService.deleteLead(lead.id);
        } else if (lead.status === 'novo') {
          // Sem isto, o bot veria um card "novo" sem conversa e voltaria a chamar a pessoa quando for reiniciado.
          await crmLeadService.updateStatus(lead.id, 'contatado');
        }
      }
      await onChange();
      onApagada();
    } catch (err) {
      setAviso({ tipo: 'erro', texto: err instanceof Error ? err.message : 'Falha ao apagar a conversa.' });
      setApagando(false);
    }
  };

  const r = rotuloEstado(conversa);
  const podeEnviar = conversa.estado !== 'optout';
  const comBot = conversa.estado === 'ativa';

  return (
    <div className="flex h-[70vh] flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-navy-100 px-5 py-3">
        <div>
          <p className="font-bold text-navy-900">{nome}</p>
          <p className="text-xs text-navy-400">
            <span className={`mr-2 rounded-full px-2 py-0.5 font-semibold ${r.classe}`}>{r.texto}</span>
            {conversa.observacao ? conversa.observacao.replace('ESPERA_GABRIEL: ', 'Motivo: ') : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {comBot ? (
            <button onClick={() => void executar('assumir')} disabled={enviando} className="rounded-full border-2 border-navy-800 px-4 py-1.5 text-xs font-semibold text-navy-800 hover:bg-navy-800 hover:text-white disabled:opacity-60">
              Assumir conversa
            </button>
          ) : (
            conversa.estado !== 'optout' && (
              <button onClick={() => void devolver()} disabled={enviando} className="rounded-full bg-accent-500 px-4 py-1.5 text-xs font-semibold text-navy-950 hover:bg-accent-400 disabled:opacity-60">
                Devolver ao bot
              </button>
            )
          )}
          <button
            onClick={() => setConfirmandoApagar((v) => !v)}
            disabled={enviando || apagando}
            className="rounded-full border-2 border-red-300 px-4 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60"
          >
            Apagar conversa
          </button>
        </div>
        {confirmandoApagar && (
          <div className="w-full rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            <p className="font-semibold">Apagar toda a conversa com {nome}?</p>
            <p className="mt-1 text-xs">
              As mensagens somem do CRM e não dá para desfazer. O WhatsApp do lead não é afetado. Depois disso o bot trata esse número como
              desconhecido: se a pessoa clicar de novo num botão do site, começa uma conversa nova.
            </p>
            {lead && (
              <label className="mt-2 flex items-center gap-2 text-xs font-medium">
                <input type="checkbox" checked={apagarCard} onChange={(e) => setApagarCard(e.target.checked)} />
                Apagar também o card do lead no CRM
              </label>
            )}
            <div className="mt-3 flex gap-2">
              <button
                onClick={() => void apagar()}
                disabled={apagando}
                className="rounded-full bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
              >
                {apagando ? 'Apagando…' : 'Sim, apagar'}
              </button>
              <button
                onClick={() => setConfirmandoApagar(false)}
                disabled={apagando}
                className="rounded-full border border-navy-300 px-4 py-1.5 text-xs font-semibold text-navy-700 hover:bg-white disabled:opacity-60"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </header>

      <div className="flex-1 space-y-2 overflow-y-auto bg-navy-50/60 px-5 py-4">
        {mensagens.length === 0 && <p className="text-center text-sm text-navy-400">Sem mensagens.</p>}
        {mensagens.map((m) => {
          const doLead = m.direcao === 'lead';
          const cor = doLead ? 'bg-white text-navy-900' : m.direcao === 'bot' ? 'bg-accent-100 text-navy-900' : 'bg-navy-800 text-white';
          return (
            <div key={m.id} className={`flex ${doLead ? 'justify-start' : 'justify-end'}`}>
              <div className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm shadow-soft ${cor}`}>
                <p className="whitespace-pre-wrap break-words">{m.texto}</p>
                <p className={`mt-1 text-[10px] ${m.direcao === 'humano' ? 'text-navy-200' : 'text-navy-400'}`}>
                  {doLead ? 'Lead' : m.direcao === 'bot' ? 'Bot' : 'Você'} · {formatHora(m.criadoEm)}
                </p>
              </div>
            </div>
          );
        })}
        <div ref={fimRef} />
      </div>

      <footer className="border-t border-navy-100 p-4">
        {aviso && (
          <p className={`mb-2 text-sm font-medium ${aviso.tipo === 'ok' ? 'text-accent-700' : 'text-red-600'}`}>{aviso.texto}</p>
        )}
        {podeEnviar ? (
          <div className="flex gap-2">
            <textarea
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              rows={2}
              placeholder="Escreva uma mensagem para o lead (sai pelo WhatsApp do bot)…"
              className="field-input flex-1 resize-none"
            />
            <button onClick={() => void enviar()} disabled={enviando || texto.trim() === ''} className="btn-primary self-end">
              {enviando ? 'Enviando…' : 'Enviar'}
            </button>
          </div>
        ) : (
          <p className="text-sm text-navy-400">Este lead pediu para não receber mais mensagens. Não é possível enviar.</p>
        )}
        {comBot && podeEnviar && (
          <p className="mt-2 text-xs text-navy-400">Ao enviar, a conversa passa para você e o bot fica em silêncio nela. Use "Devolver ao bot" para ele voltar.</p>
        )}
      </footer>
    </div>
  );
}
