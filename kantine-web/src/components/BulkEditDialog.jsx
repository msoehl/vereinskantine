/* Mehrere Produkte auf einmal ändern: Kategorie, Mehrwertsteuer, Gastpreis, Mindestbestand
   oder alle Preise um einen Prozentsatz. Nur die angehakten Felder werden geändert. */
import { useState } from "react";
import { useAuth } from "../AuthContext";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { Button } from "./ui/button";

function Row({ label, enabled, onToggle, children, hint }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 190px) 1fr", gap: 10, alignItems: "start", opacity: enabled ? 1 : 0.7 }}>
      <label style={{ display: "flex", alignItems: "center", gap: 8, margin: 0, fontSize: 14, cursor: "pointer", minHeight: 38 }}>
        <input type="checkbox" checked={enabled} onChange={e => onToggle(e.target.checked)} style={{ width: 18, height: 18, margin: 0 }} />
        {label}
      </label>
      <div>
        <div style={{ opacity: enabled ? 1 : 0.5, pointerEvents: enabled ? "auto" : "none" }}>{children}</div>
        {hint && enabled && <div className="text-xs text-slate-400 mt-1">{hint}</div>}
      </div>
    </div>
  );
}

export default function BulkEditDialog({ products, categories, useGuest, stockEnabled, onClose, onDone }) {
  const authFetch = useAuth();
  const [on, setOn] = useState({});
  const [category, setCategory] = useState(categories[0]?.name || "");
  const [salestax, setSalestax] = useState("7");
  const [guestMode, setGuestMode] = useState("set"); // set | clear
  const [guestPrice, setGuestPrice] = useState("");
  const [percent, setPercent] = useState("");
  const [minStock, setMinStock] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const flip = (key) => (value) => setOn(o => ({ ...o, [key]: value }));
  const num = (text) => (text === "" ? NaN : Number(String(text).replace(",", ".")));

  const buildBody = () => {
    const body = { ids: products.map(p => p.id) };
    if (on.category) body.category = category;
    if (on.salestax) {
      const v = num(salestax);
      if (!Number.isFinite(v) || v < 0 || v > 100) return "Die Mehrwertsteuer muss zwischen 0 und 100 liegen.";
      body.salestax = v;
    }
    if (on.guest) {
      if (guestMode === "clear") body.clear_guest_price = true;
      else {
        const v = num(guestPrice);
        if (!Number.isFinite(v) || v < 0) return "Bitte einen Gastpreis eintragen.";
        body.guest_price = v;
      }
    }
    if (on.percent) {
      const v = num(percent);
      if (!Number.isFinite(v) || v === 0 || v < -90 || v > 500) return "Der Prozentsatz muss zwischen -90 und 500 liegen und darf nicht 0 sein.";
      body.price_percent = v;
    }
    if (on.minStock) {
      const v = num(minStock);
      if (!Number.isInteger(v) || v < 0) return "Der Mindestbestand muss eine ganze Zahl ab 0 sein.";
      body.min_stock = v;
    }
    return Object.keys(body).length > 1 ? body : "Bitte mindestens eine Änderung ankreuzen.";
  };

  const submit = async (e) => {
    e.preventDefault();
    const body = buildBody();
    if (typeof body === "string") { setError(body); return; }
    setBusy(true);
    setError("");
    try {
      const res = await authFetch("/products/bulk", { method: "POST", body: JSON.stringify(body) });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.detail === "string" ? data.detail : "Das hat nicht geklappt.");
        setBusy(false);
        return;
      }
      const data = await res.json();
      onDone(data.changed);
    } catch {
      setError("Keine Verbindung zum Server.");
      setBusy(false);
    }
  };

  const field = { width: "100%", margin: 0 };
  return (
    <Modal title={`${products.length} Produkt${products.length === 1 ? "" : "e"} gemeinsam ändern`} onClose={onClose} width={560}>
      <form onSubmit={submit} className="modal-form">
        <ModalBody>
          <div style={{ display: "grid", gap: 12 }}>
            <p className="text-xs text-slate-500 dark:text-slate-400 m-0">Nur angekreuzte Zeilen werden geändert, alles andere bleibt.</p>
            <Row label="Kategorie" enabled={!!on.category} onToggle={flip("category")}>
              <select value={category} onChange={e => setCategory(e.target.value)} style={field} aria-label="Kategorie">
                {categories.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            </Row>
            <Row label="Mehrwertsteuer %" enabled={!!on.salestax} onToggle={flip("salestax")}>
              <input type="number" step="0.1" min="0" max="100" value={salestax} onChange={e => setSalestax(e.target.value)} style={field} aria-label="Mehrwertsteuer in Prozent" />
            </Row>
            {useGuest && (
              <Row label="Gastpreis" enabled={!!on.guest} onToggle={flip("guest")}>
                <div style={{ display: "grid", gap: 6 }}>
                  <select value={guestMode} onChange={e => setGuestMode(e.target.value)} style={field} aria-label="Gastpreis setzen oder entfernen">
                    <option value="set">Festen Gastpreis setzen</option>
                    <option value="clear">Gastpreis entfernen (Gäste können nicht kaufen)</option>
                  </select>
                  {guestMode === "set" && (
                    <input type="number" step="0.01" min="0" placeholder="€" value={guestPrice} onChange={e => setGuestPrice(e.target.value)} style={field} aria-label="Gastpreis in Euro" />
                  )}
                </div>
              </Row>
            )}
            <Row label="Preise ändern um %" enabled={!!on.percent} onToggle={flip("percent")}
              hint="Gilt für Preis und Gastpreis, auf Cent gerundet. Mit Minus wird es günstiger, zum Beispiel -10.">
              <input type="number" step="0.1" min="-90" max="500" placeholder="zum Beispiel 5" value={percent} onChange={e => setPercent(e.target.value)} style={field} aria-label="Prozentsatz" />
            </Row>
            {stockEnabled && (
              <Row label="Mindestbestand" enabled={!!on.minStock} onToggle={flip("minStock")}
                hint="Darunter erscheint das Produkt in der Warnung und in der Einkaufsliste.">
                <input type="number" step="1" min="0" value={minStock} onChange={e => setMinStock(e.target.value)} style={field} aria-label="Mindestbestand" />
              </Row>
            )}
            {error && <div role="alert" className="text-red-500 text-sm">{error}</div>}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Abbrechen</Button>
          <Button type="submit" disabled={busy}>{busy ? "Speichert…" : "Änderungen übernehmen"}</Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
