// Leere Liste, Seitenwechsel und Fehlertexte für Tabellen im Admin-Bereich
import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "./icon-button";

export function EmptyRow({ colSpan, icon: Icon, title, hint }) {
  return (
    <tr>
      <td colSpan={colSpan} style={{ border: "none", padding: 0 }}>
        <div className="empty-state">
          <Icon size={42} aria-hidden="true" className="empty-state-icon" />
          <div className="empty-state-title">{title}</div>
          {hint && <div className="empty-state-hint">{hint}</div>}
        </div>
      </td>
    </tr>
  );
}

export function Pager({ page, pages, count, onChange }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-center gap-2 px-4 py-3 border-t border-slate-200 dark:border-slate-800">
      <IconButton icon={ChevronLeft} label="Vorherige Seite" disabled={page <= 1} onClick={() => onChange(page - 1)} />
      <span className="text-sm text-slate-500">Seite {page} von {pages} · {count} Einträge</span>
      <IconButton icon={ChevronRight} label="Nächste Seite" disabled={page >= pages} onClick={() => onChange(page + 1)} />
    </div>
  );
}

export async function apiError(res, fallback) {
  const body = await res.json().catch(() => ({}));
  return typeof body.detail === "string" ? body.detail : fallback;
}
