// Seitenüberschrift, auf jeder Admin-Seite gleich
export function PageHeader({ title, description, actions }) {
  return (
    <div className="flex items-start justify-between gap-3 flex-wrap mb-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50 m-0">{title}</h1>
        {description && (
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-xl">{description}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
  );
}
