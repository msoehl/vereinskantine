/* Dialoge der Handy-Ansicht: Buchung beanstanden, Guthaben aufladen, PIN ändern.
   `api(url, body)` sendet mit Zugang und Sitzung des Mitglieds. */
import { useEffect, useState } from "react";
import { FIELD, S, T, btn, euro } from "./terminal/common";

const PRIMARY = { ...btn(true), flex: 1, borderRadius: 12 };
const SECONDARY = { ...btn(false), flex: 1, borderRadius: 12 };
const ERROR = { margin: "10px 0 0", color: "#f87171", fontSize: 14 };

function Dialog({ title, children }) {
  return (
    <div style={S.overlay}>
      <div role="dialog" aria-modal="true" aria-label={title} style={{ ...S.dialog, maxWidth: 380 }}>
        <h2 style={{ margin: "0 0 12px", fontSize: 20 }}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/* Sendet ein Formular; Fehlermeldungen des Servers erscheinen im Dialog */
function useSend(api) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (url, body) => {
    setBusy(true);
    setError("");
    try {
      const res = await api(url, body);
      const data = await res.json().catch(() => ({}));
      if (res.ok) return data;
      setError(typeof data.detail === "string" ? data.detail : "Das hat nicht geklappt.");
    } catch {
      setError("Keine Verbindung. Bist du im Vereins-WLAN?");
    } finally {
      setBusy(false);
    }
    return null;
  };
  return { send, busy, error, setError };
}

export function DisputeDialog({ api, entry, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const { send, busy, error } = useSend(api);

  const submit = async (e) => {
    e.preventDefault();
    if (await send("/konto-api/disputes", { transaction_id: entry.id, reason })) onDone("Gemeldet. Der Vorstand prüft die Buchung.");
  };

  return (
    <Dialog title="Stimmt nicht?">
      <p style={S.hint}>{entry.text} · {euro(-entry.amount)}</p>
      <form onSubmit={submit}>
        <textarea aria-label="Was stimmt nicht?" placeholder="Was stimmt nicht?" maxLength={200} rows={3} autoFocus
          style={{ ...FIELD, height: "auto", padding: 12, fontFamily: "inherit" }} value={reason} onChange={(e) => setReason(e.target.value)} />
        {error && <p role="alert" style={ERROR}>{error}</p>}
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <button type="button" style={SECONDARY} onClick={onClose}>Abbrechen</button>
          <button type="submit" style={{ ...PRIMARY, opacity: busy || !reason.trim() ? 0.45 : 1 }} disabled={busy || !reason.trim()}>Melden</button>
        </div>
      </form>
    </Dialog>
  );
}

const PIN_FIELDS = [["current", "Alter PIN"], ["next", "Neuer PIN"], ["repeat", "Neuer PIN noch einmal"]];

export function PinChangeDialog({ api, onClose, onDone }) {
  const [pins, setPins] = useState({ current: "", next: "", repeat: "" });
  const { send, busy, error, setError } = useSend(api);
  const complete = PIN_FIELDS.every(([key]) => pins[key].length === 4);

  const submit = async (e) => {
    e.preventDefault();
    if (pins.next !== pins.repeat) return setError("Die beiden neuen PINs sind verschieden.");
    if (await send("/konto-api/pin", { current_pin: pins.current, new_pin: pins.next })) onDone("Dein PIN ist geändert.");
  };

  return (
    <Dialog title="PIN ändern">
      <form onSubmit={submit}>
        {PIN_FIELDS.map(([key, label], i) => (
          <label key={key} style={{ display: "block", marginBottom: 10 }}>
            <span style={S.label}>{label}</span>
            <input type="password" inputMode="numeric" autoComplete="off" maxLength={4} autoFocus={i === 0} style={FIELD}
              value={pins[key]} onChange={(e) => setPins({ ...pins, [key]: e.target.value.replace(/\D/g, "") })} />
          </label>
        ))}
        {error && <p role="alert" style={ERROR}>{error}</p>}
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <button type="button" style={SECONDARY} onClick={onClose}>Abbrechen</button>
          <button type="submit" style={{ ...PRIMARY, opacity: busy || !complete ? 0.45 : 1 }} disabled={busy || !complete}>Ändern</button>
        </div>
      </form>
    </Dialog>
  );
}

/* Betrag wählen, dann bei SumUp bezahlen. Die Bezahlseite öffnet sich über einen echten Link,
   sonst blockiert das Handy das neue Fenster. */
export function TopupDialog({ api, onClose, onDone }) {
  const [amount, setAmount] = useState("");
  const [checkout, setCheckout] = useState(null); // { checkout_id, url }
  const [failed, setFailed] = useState(false);
  const { send, busy, error } = useSend(api);
  const value = Number(amount.replace(",", "."));

  useEffect(() => {
    if (!checkout) return;
    const check = async () => {
      try {
        const res = await api(`/konto-api/topup/${encodeURIComponent(checkout.checkout_id)}`);
        if (!res.ok) return;
        const { status } = await res.json();
        if (status === "PAID") onDone("Dein Guthaben ist aufgeladen.");
        else if (status === "FAILED" || status === "EXPIRED") setFailed(true);
      } catch { /* nächster Versuch */ }
    };
    const timer = setInterval(check, 3000);
    const onVisible = () => !document.hidden && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [api, checkout, onDone]);

  const start = async (e) => {
    e.preventDefault();
    const data = await send("/konto-api/topup", { amount: value });
    if (data) setCheckout(data);
  };

  if (checkout) {
    return (
      <Dialog title={`${euro(value)} aufladen`}>
        {failed ? (
          <p role="alert" style={ERROR}>Die Zahlung ist nicht durchgegangen.</p>
        ) : (
          <>
            <a href={checkout.url} target="_blank" rel="noreferrer"
              style={{ ...btn(true, T.green), display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 12, minHeight: 56, textDecoration: "none", color: "#fff" }}>
              Jetzt bei SumUp bezahlen
            </a>
            <p role="status" style={{ ...S.hint, margin: "12px 0 0" }}>Nach dem Bezahlen hierher zurückkehren. Die Gutschrift erscheint von selbst, spätestens nach einigen Minuten.</p>
          </>
        )}
        <div style={{ display: "flex", marginTop: 14 }}>
          <button type="button" style={SECONDARY} onClick={onClose}>Schließen</button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Guthaben aufladen">
      <form onSubmit={start}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginBottom: 10 }}>
          {[5, 10, 20, 50].map((v) => (
            <button key={v} type="button" aria-pressed={value === v} style={{ ...btn(value === v), borderRadius: 12, padding: "8px 0" }} onClick={() => setAmount(String(v))}>{v} €</button>
          ))}
        </div>
        <input style={FIELD} inputMode="decimal" aria-label="Betrag in Euro" placeholder="Anderer Betrag"
          value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,]/g, ""))} />
        {error && <p role="alert" style={ERROR}>{error}</p>}
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <button type="button" style={SECONDARY} onClick={onClose}>Abbrechen</button>
          <button type="submit" style={{ ...PRIMARY, opacity: busy || !(value >= 1) ? 0.45 : 1 }} disabled={busy || !(value >= 1)}>Weiter</button>
        </div>
      </form>
    </Dialog>
  );
}
