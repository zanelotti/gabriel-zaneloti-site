import type { DragEvent } from 'react';
import type { Lead } from '@/types/lead';
import { honorarioDoLead } from './honorario';
import { formatCurrency } from '@/utils/formatters';

interface LeadCardProps {
  lead: Lead;
  onClick: () => void;
  /** Chamado quando o usuário começa a arrastar este card (drag-and-drop entre colunas). */
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  /** Chamado quando o arraste termina (com ou sem soltar num alvo válido). */
  onDragEnd: () => void;
  /** true enquanto este card específico está sendo arrastado — usado para reduzir sua opacidade. */
  isDragging: boolean;
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return 'hoje';
  if (diffDays === 1) return 'há 1 dia';
  if (diffDays < 30) return `há ${diffDays} dias`;
  const diffMonths = Math.floor(diffDays / 30);
  return diffMonths === 1 ? 'há 1 mês' : `há ${diffMonths} meses`;
}

/** v80: palavra que a pessoa pesquisou no Google (gravada nas anotações quando o lead chega pelo anúncio). */
export function palavraPesquisadaDasNotas(notas: string | null | undefined): string | null {
  const m = /Palavra pesquisada no Google:\s*(.+)/i.exec(notas ?? '');
  return m ? m[1].trim() : null;
}

export function LeadCard({ lead, onClick, onDragStart, onDragEnd, isDragging }: LeadCardProps) {
  const detalhes = [lead.estado, lead.tipoObra].filter(Boolean).join(' · ');
  const palavra = palavraPesquisadaDasNotas(lead.notas);

  return (
    <button
      onClick={onClick}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`w-full cursor-grab rounded-xl border border-navy-100 bg-white p-3 text-left shadow-soft transition-shadow hover:shadow-card active:cursor-grabbing ${
        isDragging ? 'opacity-40' : ''
      }`}
    >
      {/* Nome inteiro (quebra em quantas linhas precisar): antes ficava cortado com "..." e não dava pra achar a pessoa. */}
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 break-words text-sm font-semibold leading-snug text-navy-900">
          {lead.nome || 'Sem nome'}
        </p>
        <span className="mt-0.5 shrink-0 whitespace-nowrap text-[11px] font-medium text-navy-400">{timeAgo(lead.createdAt)}</span>
      </div>

      <p className="mt-1 whitespace-nowrap text-xs tabular-nums text-navy-500">{lead.whatsapp || 'Sem WhatsApp'}</p>
      {detalhes && <p className="mt-0.5 break-words text-[11px] capitalize text-navy-400">{detalhes}</p>}
      {palavra && (
        <p className="mt-1 break-words text-[11px] text-navy-500" title="Palavra pesquisada no Google">
          🔎 {palavra}
        </p>
      )}

      {lead.economiaEstimada !== null && (
        // Colunas agora são largas: economia e honorário cabem lado a lado.
        <dl className="mt-2 grid grid-cols-2 gap-2 border-t border-navy-50 pt-2">
          <div className="min-w-0">
            <dt className="text-[10px] uppercase tracking-wide text-navy-400">Economia</dt>
            <dd className="whitespace-nowrap text-xs font-bold tabular-nums text-accent-600">{formatCurrency(lead.economiaEstimada)}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[10px] uppercase tracking-wide text-navy-400">Honorário</dt>
            <dd className="whitespace-nowrap text-xs font-bold tabular-nums text-navy-700">{formatCurrency(honorarioDoLead(lead) ?? 0)}</dd>
          </div>
        </dl>
      )}
    </button>
  );
}
