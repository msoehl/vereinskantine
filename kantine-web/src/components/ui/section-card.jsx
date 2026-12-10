import { cn } from "@/lib/utils";
import { Card } from "./card";

// Karte mit Kopfzeile: Titel, optional Beschreibung und Aktionen rechts
export function SectionHeader({ title, description, actions }) {
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
      <div>
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50 m-0">{title}</h2>
        {description && (
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-xl">{description}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
  );
}

export function SectionCard({ title, description, actions, className, bodyClassName = "p-4 sm:p-6", children }) {
  return (
    <Card className={cn("mb-4", className)}>
      <SectionHeader title={title} description={description} actions={actions} />
      <div className={bodyClassName}>{children}</div>
    </Card>
  );
}
