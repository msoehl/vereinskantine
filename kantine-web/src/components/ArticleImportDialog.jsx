/* Artikel-Import aus Vereinsflieger: auswählen, was übernommen wird. Abgewähltes kommt auf die
   Sperrliste und ist beim nächsten Mal nicht mehr vorausgewählt. */
import { useEffect, useState } from "react";
import { useAuth } from "../AuthContext";
import { formatEuro } from "../lib/money";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { Button } from "./ui/button";

const HINTS = { new: "neu", imported: "vorhanden", deleted: "gelöscht", blocked: "gesperrt" };

export default function ArticleImportDialog({ onClose, onDone }) {
  const authFetch = useAuth();
  const [articles, setArticles] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const request = async (options) => {
    const res = await authFetch("/sync/articles/vereinsflieger", options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Vereinsflieger ist nicht erreichbar.");
    return data;
  };

  useEffect(() => {
    request()
      .then(data => {
        setArticles(data.articles);
        setSelected(new Set(data.articles.filter(a => a.status === "new" || a.status === "imported").map(a => a.key)));
      })
      .catch(e => setError(e.message));
  }, []);

  const toggle = (key) => setSelected(prev => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await request({
        method: "POST",
        body: JSON.stringify({ selected: [...selected], offered: articles.map(a => a.key) }),
      });
      onDone(data.message);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title="Artikel aus Vereinsflieger laden" onClose={onClose} width={560}>
      <form onSubmit={submit} className="modal-form">
        <ModalBody>
          <div style={{ display: "grid", gap: 10 }}>
            {!articles && !error && <p className="text-sm text-slate-400 m-0">Artikel werden geladen…</p>}
            {articles?.length === 0 && <p className="text-sm text-slate-400 m-0">Keine Artikel zum Importieren gefunden.</p>}
            {articles?.length > 0 && (
              <>
                <p className="text-xs text-slate-500 dark:text-slate-400 m-0">
                  Angehakte Artikel werden importiert oder aktualisiert. Die übrigen kommen auf die Sperrliste und bleiben unverändert.
                </p>
                <div style={{ display: "flex", gap: 8 }}>
                  <Button type="button" variant="secondary" size="sm" onClick={() => setSelected(new Set(articles.map(a => a.key)))}>Alle</Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => setSelected(new Set())}>Keine</Button>
                </div>
                <div style={{ display: "grid", gap: 2 }}>
                  {articles.map(a => (
                    <label key={a.key} style={{ display: "flex", alignItems: "center", gap: 10, margin: 0, fontSize: 14, cursor: "pointer", minHeight: 38 }}>
                      <input type="checkbox" checked={selected.has(a.key)} onChange={() => toggle(a.key)} style={{ width: 18, height: 18, margin: 0, flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        {a.name}
                        <span className="text-xs text-slate-400"> {[a.category, HINTS[a.status]].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span style={{ whiteSpace: "nowrap" }}>{formatEuro(a.price)}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
            {error && <div role="alert" className="text-red-500 text-sm">{error}</div>}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Abbrechen</Button>
          <Button type="submit" disabled={busy || !articles?.length}>{busy ? "Importiert…" : `${selected.size} importieren`}</Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
