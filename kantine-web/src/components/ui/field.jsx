// Beschriftung über Eingabefeldern, für alle Admin-Ansichten gleich
export function FieldLabel({ children }) {
  return (
    <label className="block text-sm font-medium text-slate-600 dark:text-slate-400 mb-1">
      {children}
    </label>
  );
}
