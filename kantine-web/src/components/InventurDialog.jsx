/* Inventur: Artikel mit dem Barcode-Scanner (Tastatur-Scanner) einlesen. Jeder Scan zählt +1,
   die Menge lässt sich auch eintippen. Das Ergebnis ist ein Bericht mit den Abweichungen zum Bestand.
   Nur wenn der Bestand nicht aus Vereinsflieger kommt, lässt sich die Zählung auch übernehmen. */
import { useEffect, useMemo, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { useAuth } from "../AuthContext";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { printInventoryReport } from "../lib/printLists";

export default function InventurDialog({ products, categories = [], onClose, onSaved }) {
  const authFetch = useAuth();
  const [counts, setCounts] = useState({});   // id → Text im Mengenfeld
  const [order, setOrder] = useState([]);     // zuletzt gezählt zuerst
  const [text, setText] = useState("");
  const [message, setMessage] = useState(null); // { ok, text }
  const [busy, setBusy] = useState(false);
  const [vfStock, setVfStock] = useState(false); // Bestand kommt stündlich aus Vereinsflieger
  const scanRef = useRef(null);
  const qtyRefs = useRef({});

  useEffect(() => {
    fetch("/settings").then(r => (r.ok ? r.json() : null))
      .then(cfg => setVfStock(!!(cfg?.vereinsflieger_enabled && cfg?.vereinsflieger_stock_enabled)))
      .catch(() => {});
  }, []);

  const byId = useMemo(() => Object.fromEntries(products.map(p => [p.id, p])), [products]);
  // Leerzeichen und führende Nullen ignorieren: UPC-A (12) und EAN-13 mit 0 davor sind derselbe Artikel
  const norm = (code) => String(code).replace(/\s+/g, "").replace(/^0+(?=\d)/, "");
  const byEan = useMemo(() => Object.fromEntries(products.filter(p => p.ean).map(p => [norm(p.ean), p])), [products]);

  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    if (q.length < 2 || byEan[norm(text)]) return [];
    return products.filter(p => !order.includes(p.id) && p.name.toLowerCase().includes(q)).slice(0, 6);
  }, [text, products, order, byEan]);

  const touch = (id) => setOrder(o => [id, ...o.filter(x => x !== id)]);

  // Der Scanner hängt meist an der Kasse: der Server sammelt die Scans, der Dialog holt sie ab.
  const handlerRef = useRef(null);
  const fetchRef = useRef(authFetch);   // authFetch ändert sich bei jedem Render, die Erfassung darf deshalb nicht neu starten
  fetchRef.current = authFetch;
  useEffect(() => {
    const authFetch = (...args) => fetchRef.current(...args);
    let stopped = false;
    authFetch("/ean/start-capture", { method: "POST", body: JSON.stringify({ multi: true }) }).catch(() => {});
    const timer = setInterval(async () => {
      const res = await authFetch("/ean/capture-poll").catch(() => null);
      if (stopped || !res || !res.ok) return;
      const data = await res.json();
      (data.codes || []).forEach(code => handlerRef.current?.(code));
      if (!data.active) authFetch("/ean/start-capture", { method: "POST", body: JSON.stringify({ multi: true }) }).catch(() => {});
    }, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
      authFetch("/ean/cancel-capture", { method: "POST" }).catch(() => {});
    };
  }, []);

  const countProduct = (product) => {
    const next = (parseInt(counts[product.id], 10) || 0) + 1;
    setCounts(c => ({ ...c, [product.id]: String(next) }));
    setMessage({ ok: true, text: `${product.name}: ${next}` });
    touch(product.id);
    setText("");
  };

  // Scanner ohne Enter am Ende (oder mit Tab): ein vollständiger, bekannter Code zählt sofort
  const onType = (value) => {
    const code = value.trim();
    if (/^\d{8,14}$/.test(code) && byEan[norm(code)]) countProduct(byEan[norm(code)]);
    else setText(value);
  };

  // Zähler und Meldung für Scans, die nicht aus dem Eingabefeld kommen
  const countRef = useRef({});
  countRef.current = counts;
  handlerRef.current = (code) => {
    const product = byEan[norm(code)];
    if (!product) { setMessage({ ok: false, text: `Kein Produkt mit dem Code „${code}“.` }); return; }
    const next = (parseInt(countRef.current[product.id], 10) || 0) + 1;
    countRef.current = { ...countRef.current, [product.id]: String(next) };
    setCounts(countRef.current);
    setMessage({ ok: true, text: `${product.name}: ${next}` });
    touch(product.id);
  };

  const scan = (e) => {
    e.preventDefault();
    const code = text.trim();
    if (!code) return;
    const product = byEan[norm(code)];
    if (product) {
      countProduct(product);
    } else if (matches.length === 1) {
      addByName(matches[0]);
    } else {
      setMessage({ ok: false, text: matches.length ? "Mehrere Produkte passen, bitte eins wählen." : `Kein Produkt mit dem Code „${code}“.` });
    }
  };

  const addByName = (product) => {
    setCounts(c => ({ ...c, [product.id]: c[product.id] ?? "" }));
    touch(product.id);
    setText("");
    setMessage(null);
    setTimeout(() => qtyRefs.current[product.id]?.focus(), 0);
  };

  const remove = (id) => {
    setOrder(o => o.filter(x => x !== id));
    setCounts(c => { const { [id]: _gone, ...rest } = c; return rest; });
    scanRef.current?.focus();
  };

  const rows = order.map(id => ({ product: byId[id], value: counts[id] ?? "" })).filter(r => r.product);
  const valid = rows.filter(r => /^\d+$/.test(String(r.value).trim()));
  const missing = rows.length - valid.length;

  const diffs = valid.filter(r => r.product.stock != null && parseInt(r.value, 10) !== r.product.stock).length;

  const report = () => {
    const result = printInventoryReport(
      categories,
      valid.map(r => ({ product: r.product, counted: parseInt(r.value, 10) })),
      vfStock ? "Bestand aus Vereinsflieger" : "Bestand in der Kantine",
    );
    if (result === "blocked") setMessage({ ok: false, text: "Das Druckfenster wurde blockiert. Bitte Pop-ups für diese Seite erlauben." });
  };

  const save = async () => {
    setBusy(true);
    try {
      const res = await authFetch("/products/stock-count", {
        method: "POST",
        body: JSON.stringify({ items: valid.map(r => ({ id: r.product.id, stock: parseInt(r.value, 10) })) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMessage({ ok: false, text: typeof data.detail === "string" ? data.detail : "Speichern hat nicht geklappt." });
        setBusy(false);
        return;
      }
      onSaved(await res.json());
    } catch {
      setMessage({ ok: false, text: "Keine Verbindung zum Server." });
      setBusy(false);
    }
  };

  return (
    <Modal title="Inventur" onClose={onClose} width={680} initialFocus="input[name=scan]">
      <ModalBody>
        <p className="text-sm text-slate-500 dark:text-slate-400" style={{ margin: "0 0 12px" }}>
          {vfStock
            ? "Die Zählung wird mit dem Bestand aus Vereinsflieger verglichen. Übernommen wird nichts, die Abweichungen trägst du in Vereinsflieger nach."
            : "Die Zählung wird mit dem Bestand in der Kantine verglichen. Auf Wunsch kannst du sie danach als neuen Bestand übernehmen."}
        </p>
        <form onSubmit={scan} style={{ marginBottom: 10 }}>
          <input
            ref={scanRef} name="scan" value={text} onChange={e => onType(e.target.value)} autoComplete="off"
            placeholder="Artikel scannen oder Name eintippen, dann Enter"
            style={{ width: "100%", margin: 0, fontSize: 16 }} aria-label="Barcode oder Produktname"
          />
        </form>
        <div role="status" aria-live="polite" className="text-sm" style={{ minHeight: 22, color: message ? (message.ok ? "#16a34a" : "#dc2626") : undefined }}>
          {message?.text}
        </div>
        {matches.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "6px 0 10px" }}>
            {matches.map(p => (
              <Button key={p.id} type="button" variant="secondary" size="sm" onClick={() => addByName(p)}>{p.name}</Button>
            ))}
          </div>
        )}

        {rows.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400" style={{ margin: "14px 0 4px" }}>
            Jeder Scan zählt einen Artikel dazu. Bei vielen gleichen Artikeln tippst du die Menge direkt ins Feld. Produkte, die du nicht zählst, tauchen im Bericht nicht auf.
          </p>
        ) : (
          <div style={{ maxHeight: "46vh", overflowY: "auto", marginTop: 6 }}>
            {rows.map(({ product, value }) => {
              const parsed = /^\d+$/.test(String(value).trim()) ? parseInt(value, 10) : null;
              const diff = parsed != null && product.stock != null ? parsed - product.stock : null;
              return (
                <div key={product.id} style={{ display: "grid", gridTemplateColumns: "1fr auto 96px auto", gap: 10, alignItems: "center", padding: "6px 0", borderBottom: "1px solid rgba(148,163,184,0.25)" }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="text-sm font-medium" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{product.name}</div>
                    <div className="text-xs text-slate-400">bisher {product.stock ?? "nicht gezählt"}</div>
                  </div>
                  <div className="text-xs" style={{ minWidth: 40, textAlign: "right", color: diff == null || diff === 0 ? "#94a3b8" : diff > 0 ? "#16a34a" : "#dc2626" }}>
                    {diff == null ? "" : diff > 0 ? `+${diff}` : diff}
                  </div>
                  <input
                    ref={el => { qtyRefs.current[product.id] = el; }}
                    type="number" min="0" step="1" inputMode="numeric" value={value}
                    onChange={e => setCounts(c => ({ ...c, [product.id]: e.target.value }))}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); scanRef.current?.focus(); } }}
                    style={{ width: "100%", margin: 0 }} aria-label={`Gezählte Menge ${product.name}`}
                  />
                  <IconButton icon={Trash2} label={`${product.name} aus der Zählung nehmen`} onClick={() => remove(product.id)} />
                </div>
              );
            })}
          </div>
        )}
        {missing > 0 && (
          <p className="text-xs" style={{ color: "#d97706", margin: "8px 0 0" }}>
            {missing} Produkt{missing === 1 ? " hat" : "e haben"} noch keine Menge und werden nicht gespeichert.
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        {valid.length > 0 && (
          <span className="text-sm" style={{ marginRight: "auto", alignSelf: "center" }}>
            {valid.length} gezählt, {diffs} Abweichung{diffs === 1 ? "" : "en"}
          </span>
        )}
        <Button type="button" variant="secondary" onClick={onClose}>Schließen</Button>
        {!vfStock && (
          <Button type="button" variant="secondary" onClick={save} disabled={busy || valid.length === 0}>
            {busy ? "Speichert…" : "Als Bestand übernehmen"}
          </Button>
        )}
        <Button type="button" onClick={report} disabled={valid.length === 0}>Bericht drucken</Button>
      </ModalFooter>
    </Modal>
  );
}
