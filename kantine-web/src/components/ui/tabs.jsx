// Reiterleiste innerhalb einer Seite
export function Tabs({ label, tabs, value, onChange, idPrefix }) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-x-1 mb-4 border-b border-slate-200 dark:border-slate-800">
      {tabs.map(([id, text]) => (
        <button key={id} type="button" role="tab" aria-selected={value === id}
          id={idPrefix ? `${idPrefix}-tab-${id}` : `tab-${id}`}
          aria-controls={idPrefix ? undefined : `panel-${id}`}
          onClick={() => onChange(id)}
          className={`shrink-0 px-2 text-[13px] sm:px-4 sm:text-sm pt-2.5 pb-2 rounded-none bg-transparent whitespace-nowrap border-0 border-b-2 ${value === id
            ? "border-blue-600 text-slate-900 dark:text-slate-50 font-semibold"
            : "border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"}`}>
          {text}
        </button>
      ))}
    </div>
  );
}
