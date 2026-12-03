import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

// Props für Modal-Hintergrund: schließt nur, wenn Maus auf dem Hintergrund
// gedrückt UND losgelassen wurde. Verhindert Schließen beim Markieren von Text,
// wenn die Maus außerhalb des Modals losgelassen wird.
export function backdropClose(onClose) {
  return {
    onMouseDown: (e) => { e.currentTarget._downOnBackdrop = e.target === e.currentTarget; },
    onClick: (e) => {
      if (e.target === e.currentTarget && e.currentTarget._downOnBackdrop) onClose();
    },
  };
}
