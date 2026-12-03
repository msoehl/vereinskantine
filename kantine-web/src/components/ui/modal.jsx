import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { backdropClose } from "@/lib/utils";
import { IconButton } from "./icon-button";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';

/* Gemeinsames Popup für den Admin-Bereich:
   Kopfzeile mit Schließen, Escape, Klick auf den Hintergrund, Fokus bleibt im Dialog und
   kehrt danach zurück. Inhalt: <ModalBody> und optional <ModalFooter>, bei Formularen
   beides in einem <form>. */
export function Modal({ title, onClose, children, width = 500, role = "dialog", showClose = true, describedBy, initialFocus, zIndex }) {
  const ref = useRef(null);
  const titleId = useId();

  useEffect(() => {
    const previous = document.activeElement;
    // Standardmäßig den Dialog selbst fokussieren: auf dem Tablet geht so nicht sofort die Tastatur auf
    const target = initialFocus ? ref.current?.querySelector(initialFocus) : ref.current;
    target?.focus();
    return () => previous?.focus?.();
  }, []);

  const onKeyDown = e => {
    // Bei gestapelten Popups reagiert nur das oberste
    e.stopPropagation();
    if (e.key === "Escape") { onClose(); return; }
    if (e.key !== "Tab") return;
    const items = [...ref.current.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus();
    }
  };

  return (
    <div className="modal-overlay" style={zIndex ? { zIndex } : undefined} onKeyDown={onKeyDown} {...backdropClose(onClose)}>
      <div ref={ref} tabIndex={-1} role={role} aria-modal="true" aria-labelledby={titleId} aria-describedby={describedBy}
        className="modal-content" style={{ maxWidth: width }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id={titleId} className="modal-title">{title}</h2>
          {showClose && <IconButton icon={X} label="Schließen" onClick={onClose} className="-mr-2" />}
        </div>
        {children}
      </div>
    </div>
  );
}

export function ModalBody({ className = "", ...props }) {
  return <div className={`modal-body ${className}`} {...props} />;
}

export function ModalFooter(props) {
  return <div className="modal-buttons" {...props} />;
}
