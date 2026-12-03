import { createContext, useCallback, useContext, useState } from "react";
import { Button } from "./button";
import { Modal, ModalBody, ModalFooter } from "./modal";

const ConfirmContext = createContext(null);

/* Eigene Rückfrage statt window.confirm:
   const confirm = useConfirm();
   if (!(await confirm({ title, message, confirmLabel, danger }))) return; */
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }) {
  const [request, setRequest] = useState(null);

  const confirm = useCallback(
    options => new Promise(resolve => setRequest({ ...options, resolve })),
    []
  );

  const answer = value => {
    request?.resolve(value);
    setRequest(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && <ConfirmDialog {...request} onAnswer={answer} />}
    </ConfirmContext.Provider>
  );
}

function ConfirmDialog({ title, message, confirmLabel = "Bestätigen", danger, onAnswer }) {
  return (
    // Fokus liegt auf "Abbrechen", damit Enter nichts Unwiderrufliches auslöst
    <Modal title={title} onClose={() => onAnswer(false)} width={440} role="alertdialog" showClose={false}
      describedBy="confirm-message" initialFocus=".modal-buttons button" zIndex={10001}>
      <ModalBody>
        <p id="confirm-message" className="text-sm text-slate-600 dark:text-slate-300 m-0">{message}</p>
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="secondary" onClick={() => onAnswer(false)}>Abbrechen</Button>
        <Button type="button" variant={danger ? "danger" : "primary"} onClick={() => onAnswer(true)}>{confirmLabel}</Button>
      </ModalFooter>
    </Modal>
  );
}
