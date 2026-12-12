/* Tank-Terminal (/tank): Flugzeug, Kraftstoff, Menge und Pilot erfassen → Tankbeleg. */
import { useCallback, useEffect, useState } from "react";
import {
  ActivationScreen, Flash, MemberPicker, Message, S, T, btn, euro,
  useIdleReset, useKasseToken, useSettings,
} from "./terminal/common";

const CUSTOMER = { club: "Verein", private: "Privat", foreign: "Fremd" };
const num = (v) => Number(String(v).replace(",", "."));
const fmt = (v) => String(Math.round(v * 100) / 100).replace(".", ",");
const digits = (v) => v.replace(/[^0-9.,]/g, "");

const EMPTY = {
  acId: null, otherReg: "", otherType: "foreign", fuel: "", liters: "", counter: "", price: "",
  pilot: null, pilotName: "", guest: false,
};

export default function TankView() {
  const { api, missing, activate, error } = useKasseToken();
  const [settings, reloadSettings] = useSettings(!missing);
  const [aircraft, setAircraft] = useState([]);
  const [users, setUsers] = useState([]);
  const [recent, setRecent] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [lastCounter, setLastCounter] = useState(null);
  const [receiptNo, setReceiptNo] = useState("");
  const [warnings, setWarnings] = useState(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const load = useCallback(async () => {
    try {
      const [a, u, r, n] = await Promise.all([
        api("/aircraft"), api("/users"), api("/fuel-receipts/recent"), api("/fuel-receipts/next-number"),
      ]);  // ohne Sorte kommt keine Nummer; sie folgt mit der Wahl des Kraftstoffs
      if (a.ok) setAircraft((await a.json()).filter((x) => x.active));
      if (u.ok) setUsers(await u.json());
      if (r.ok) setRecent(await r.json());
      if (n.ok) setReceiptNo((await n.json()).next || "");
    } catch {
      setFlash({ ok: false, text: "Keine Verbindung zum Server" });
    }
  }, [api]);

  const enabled = settings?.fuel_enabled === true;
  useEffect(() => { if (!missing && enabled) load(); }, [missing, enabled, load]);

  const reset = () => {
    setForm(EMPTY);
    setLastCounter(null);
    setWarnings(null);
    reloadSettings();
    load();
  };

  const dirty = form !== EMPTY;
  useIdleReset(dirty, reset);

  const fuelTypes = settings?.fuel_types || [];
  const fuelType = fuelTypes.find((f) => f.name === form.fuel);
  const selected = aircraft.find((a) => a.id === form.acId);
  const ctype = selected ? selected.customer_type : form.otherType;
  // Kein fester Preis (null): der Pilot gibt ihn ein. 0 heißt kostenlos.
  const priceFor = (f) => {
    const own = f?.[`price_${ctype}`];
    if (own != null && own !== "") return Number(own);
    return Number(f?.price) > 0 ? Number(f.price) : null;
  };
  const fixedPrice = priceFor(fuelType);
  const price = fixedPrice ?? num(form.price || 0);
  const total = num(form.liters) > 0 && price >= 0 ? Math.round(num(form.liters) * price * 100) / 100 : 0;

  const missingInput = !form.acId && !form.otherReg.trim() ? "Flugzeug wählen"
    : !form.fuel ? "Kraftstoff wählen"
    : !(num(form.liters) > 0) ? "Liter eingeben"
    : fixedPrice === null && form.price === "" ? "Preis eingeben"
    : !form.pilot && !(form.guest && form.pilotName.trim()) ? "Pilot angeben"
    : "";

  const pickFuel = (name) => {
    set({ fuel: name, counter: "", liters: name === form.fuel ? form.liters : "", price: "" });
    setLastCounter(null);
    api(`/fuel-receipts/next-number?fuel_type=${encodeURIComponent(name)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setReceiptNo(d.next || ""))
      .catch(() => {});
    api(`/fuel-counter?fuel_type=${encodeURIComponent(name)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setLastCounter(d?.counter ?? null))
      .catch(() => {});
  };

  const pickAircraft = (a) => {
    set({ acId: a.id, otherReg: "" });
    if (a.fuel_type && a.fuel_type !== form.fuel && fuelTypes.some((f) => f.name === a.fuel_type)) pickFuel(a.fuel_type);
  };

  /* Liter und Zählerstand hängen zusammen, sobald der letzte Zählerstand bekannt ist */
  const onLiters = (value) => {
    const liters = digits(value);
    if (lastCounter == null) set({ liters });
    else set({ liters, counter: num(liters) > 0 ? fmt(lastCounter + num(liters)) : "" });
  };
  const onCounter = (value) => {
    const counter = digits(value);
    if (lastCounter == null) set({ counter });
    else {
      const diff = num(counter) - lastCounter;
      set({ counter, liters: diff > 0 ? fmt(diff) : "" });
    }
  };

  const save = async (force = false) => {
    setBusy(true);
    setFlash(null);
    const p = form.pilot;
    try {
      const res = await api("/fuel-receipts", {
        method: "POST",
        body: JSON.stringify({
          aircraft_id: form.acId, registration: form.otherReg, customer_type: form.otherType, fuel_type: form.fuel,
          liters: num(form.liters), price_per_liter: price, counter: form.counter !== "" ? num(form.counter) : null,
          pilot_user_id: p && !p.rfid ? p.id : null, pilot_pin: p?.pin, pilot_rfid: p?.rfid,
          pilot_name: p ? "" : form.pilotName, receipt_no: receiptNo, force,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFlash({ ok: true, text: `Beleg ${data.receipt_no || data.id} gespeichert: ${data.registration}, ${fmt(data.liters)} l, ${euro(data.total)}` });
        reset();
        window.scrollTo(0, 0);
      } else if (res.status === 409 && data.warnings) {
        setWarnings(data.warnings);
      } else {
        setWarnings(null);
        setFlash({ ok: false, text: typeof data.detail === "string" ? data.detail : "Speichern fehlgeschlagen" });
      }
    } catch {
      setFlash({ ok: false, text: "Keine Verbindung zum Server" });
    } finally {
      setBusy(false);
    }
  };

  if (missing) return <ActivationScreen title="Tankstelle aktivieren" error={error} onActivate={activate} />;
  if (!settings) return <Message>Lade…</Message>;
  if (!enabled) return <Message>Die Tankstelle ist nicht aktiviert (Admin-Panel → Einstellungen → Funktionen).</Message>;

  return (
    <div style={S.page}>
      <div style={S.inner}>
        <Flash flash={flash} onClose={() => setFlash(null)} />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12 }}>
          <h1 style={{ margin: 0, fontSize: 20 }}>Tankstelle · {settings.club_name}</h1>
          {dirty && <button type="button" style={{ ...btn(false), minHeight: 40, fontSize: 14 }} onClick={() => { setFlash(null); reset(); }}>Neu beginnen</button>}
        </div>

        <section style={S.card}>
          <h2 style={S.h}>Flugzeug</h2>
          <div style={S.grid}>
            {aircraft.map((a) => (
              <button key={a.id} type="button" aria-pressed={form.acId === a.id} style={btn(form.acId === a.id)} onClick={() => pickAircraft(a)}>
                {a.registration}
                <div style={{ fontSize: 12, fontWeight: 400, opacity: 0.85 }}>{[a.type, CUSTOMER[a.customer_type]].filter(Boolean).join(" · ")}</div>
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: aircraft.length ? 10 : 0 }}>
            <input style={{ ...S.input, flex: 1 }} aria-label="Anderes Flugzeug" placeholder="Anderes Kennzeichen" maxLength={20}
              value={form.otherReg} onChange={(e) => set({ otherReg: e.target.value.toUpperCase(), acId: null })} />
            <select style={{ ...S.input, width: 110 }} aria-label="Art des anderen Flugzeugs" value={form.otherType}
              onChange={(e) => set({ otherType: e.target.value })}>
              <option value="foreign">Fremd</option>
              <option value="private">Privat</option>
            </select>
          </div>
        </section>

        <section style={S.card}>
          <h2 style={S.h}>Kraftstoff</h2>
          <div style={S.grid}>
            {fuelTypes.map((f) => (
              <button key={f.name} type="button" aria-pressed={form.fuel === f.name} style={btn(form.fuel === f.name, T.amber)} onClick={() => pickFuel(f.name)}>
                {f.name}
                {priceFor(f) !== null && <div style={{ fontSize: 12, fontWeight: 400, opacity: 0.85 }}>{fmt(priceFor(f))} €/l</div>}
              </button>
            ))}
          </div>
          {fuelTypes.length === 0 && <p style={S.hint}>Noch keine Kraftstoffsorten. Bitte im Admin-Panel anlegen.</p>}
        </section>

        <section style={S.card}>
          <h2 style={S.h}>Menge</h2>
          {lastCounter != null && (
            <p style={S.hint}>Zählerstand bisher: <strong style={{ color: T.text }}>{fmt(lastCounter)}</strong></p>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
            <label>
              <span style={S.label}>Zählerstand nach dem Tanken</span>
              <input style={S.input} inputMode="decimal" placeholder="optional" value={form.counter} onChange={(e) => onCounter(e.target.value)} />
            </label>
            <label>
              <span style={S.label}>Liter</span>
              <input style={S.input} inputMode="decimal" value={form.liters} onChange={(e) => onLiters(e.target.value)} />
            </label>
            <label>
              <span style={S.label}>€ pro Liter</span>
              <input style={{ ...S.input, ...(fixedPrice !== null && { opacity: 0.6 }) }} inputMode="decimal" readOnly={fixedPrice !== null}
                value={fixedPrice !== null ? fmt(fixedPrice) : form.price} onChange={(e) => set({ price: digits(e.target.value) })} />
            </label>
            <label>
              <span style={S.label}>Belegnummer</span>
              <input style={S.input} inputMode="numeric" placeholder="optional" maxLength={30} value={receiptNo} onChange={(e) => setReceiptNo(e.target.value)} />
            </label>
          </div>
          <div style={{ fontSize: 28, fontWeight: 700, marginTop: 10 }} data-testid="total">{euro(total)}</div>
        </section>

        <section style={S.card}>
          <h2 style={S.h}>Pilot</h2>
          {form.pilot ? (
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ flex: 1, fontSize: 20, fontWeight: 700 }} data-testid="pilot">✓ {form.pilot.username}</div>
              <button type="button" style={btn(false)} onClick={() => set({ pilot: null })}>Ändern</button>
            </div>
          ) : form.guest ? (
            <>
              <input style={S.input} aria-label="Name des Gastpiloten" placeholder="Name (Gast / extern)" maxLength={100}
                value={form.pilotName} onChange={(e) => set({ pilotName: e.target.value })} />
              <button type="button" style={{ ...btn(false), marginTop: 8 }} onClick={() => set({ guest: false, pilotName: "" })}>Doch Mitglied</button>
            </>
          ) : (
            <>
              <MemberPicker api={api} users={users} rfidEnabled={!!settings.rfid_enabled} onMember={(pilot) => set({ pilot })} />
              <button type="button" style={{ ...btn(false), marginTop: 8 }} onClick={() => set({ guest: true })}>Kein Mitglied (Gast)</button>
            </>
          )}
        </section>

        <button type="button" disabled={!!missingInput || busy} onClick={() => save(false)}
          style={{ ...btn(true, T.green), width: "100%", minHeight: 60, fontSize: 20, opacity: missingInput || busy ? 0.45 : 1 }}>
          {busy ? "Speichere…" : `Beleg speichern${selected ? ` – ${selected.registration}` : ""}`}
        </button>
        {missingInput && dirty && <p style={{ ...S.hint, textAlign: "center", margin: "6px 0 0" }}>Noch offen: {missingInput}</p>}

        <section style={{ ...S.card, marginTop: 16 }}>
          <h2 style={S.h}>Letzte Belege</h2>
          {recent.map((r) => (
            <div key={r.id} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0", fontSize: 14 }}>
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{r.receipt_no || r.id} · {r.registration} · {r.fuel_type}</span>
              <span style={{ whiteSpace: "nowrap" }}>{fmt(r.liters)} l · {euro(r.total)}</span>
            </div>
          ))}
          {recent.length === 0 && <span style={{ color: T.muted, fontSize: 14 }}>Noch keine Belege.</span>}
        </section>
      </div>

      {warnings && (
        <div style={S.overlay}>
          <div role="alertdialog" aria-modal="true" aria-label="Bitte prüfen" style={{ ...S.dialog, maxWidth: 420 }}>
            <h3 style={{ margin: "0 0 10px", color: "#fbbf24" }}>Bitte prüfen</h3>
            {warnings.map((w, i) => <p key={i} style={{ margin: "0 0 8px" }}>{w}</p>)}
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button type="button" style={{ ...btn(false), flex: 1 }} onClick={() => setWarnings(null)}>Zurück</button>
              <button type="button" style={{ ...btn(true, T.amber), flex: 1 }} disabled={busy} onClick={() => save(true)}>Trotzdem speichern</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
