import { cn } from "@/lib/utils";

// Zurückhaltender Button nur mit Icon. "label" ist Pflicht: Vorlesetext und Tooltip.
export function IconButton({ icon: Icon, label, danger, className, ...props }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex items-center justify-center w-9 h-9 p-0 shrink-0 rounded-md bg-transparent transition-colors",
        "text-slate-500 dark:text-slate-400",
        danger
          ? "hover:text-red-600 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/50"
          : "hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800",
        "disabled:opacity-40",
        className
      )}
      {...props}
    >
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}
