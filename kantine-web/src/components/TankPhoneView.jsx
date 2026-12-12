/* Tanken mit dem eigenen Handy (/tanken). Der Zugang kommt aus dem QR-Code an der Tanksäule.
   Das Handy merkt sich Pilot und Flugzeug; gespeichert wird erst nach Eingabe des PINs. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Fuel, QrCode } from "lucide-react";
import { readMeter } from "../lib/meterOcr";
import QrScan from "./QrScan";
import { AircraftPicker, Flash, Message, PinDialog, S, T, btn, euro } from "./terminal/common";

const TOKEN_KEY = "tankToken";
const PILOT_KEY = "tankPilot";
const AIRCRAFT_KEY = "tankAircraft";

const num = (v) => Number(String(v).replace(",", "."));
const fmt = (v) => String(Math.round(v * 100) / 100).replace(".", ",");
const digits = (v) => v.replace(/[^0-9.,]/g, "");

function readToken() {
  const fromLink = window.location.hash.slice(1);
  if (fromLink) localStorage.setItem(TOKEN_KEY, fromLink);
  return fromLink || localStorage.getItem(TOKEN_KEY) || "";
}

function stored(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

const EMPTY = { fuel: "", liters: "", counter: "", price: "" };
/* Handy-Darstellung: größere Felder mit sichtbarem Rand, Karten mit feiner Linie, Auswahlknöpfe mit klarem Unterschied */
const LINE2 = "#475569";
const FIELD = { ...S.input, height: 56, borderRadius: 12, background: "#0b1220", border: `1px solid ${LINE2}`, fontSize: 18 };
const BIG_INPUT = { ...FIELD, height: 68, fontSize: 30, fontWeight: 700, paddingRight: 44 };
const CARD = { ...S.card, borderRadius: 16, padding: 18, marginBottom: 14, border: "1px solid #2b3a52" };
const choice = (active, color = T.blue) => ({
  ...btn(active, color), minHeight: 54, borderRadius: 12, fontSize: 17,
  border: `2px solid ${active ? color : LINE2}`, background: active ? color : "#273449",
});
const LOGO = { width: 72, height: 72, borderRadius: 20, background: `linear-gradient(135deg, #3b82f6, #1e40af)`, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff" };

function Unit({ children: unit, ...rest }) {
  return <span style={{ position: "absolute", right: 14, top: 0, bottom: 0, display: "flex", alignItems: "center", color: T.muted, fontSize: 18, pointerEvents: "none" }} {...rest}>{unit}</span>;
}

/* Anmeldung per Foto vom QR-Code an der Tanksäule. So braucht die Homescreen-App keinen Schlüssel in der Adresse. */
function ScanLogin({ notice, onToken }) {
  const [error, setError] = useState("");

  const scanned = (text) => {
    const token = text.includes("#") ? text.slice(text.indexOf("#") + 1) : "";
    if (token) onToken(token);
    else setError("Das ist kein QR-Code der Tanksäule.");
  };

  return (
    <div style={{ ...S.page, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", gap: 14 }}>
      <div style={LOGO} aria-hidden="true"><Fuel size={38} /></div>
      <h1 style={{ margin: 0, fontSize: 26 }}>Tanken</h1>
      <p style={{ margin: 0, color: T.muted, fontSize: 17, maxWidth: 320, lineHeight: 1.4 }}>{notice}</p>
      {error && <p role="alert" style={{ margin: 0, color: "#f87171", maxWidth: 320 }}>{error}</p>}
      <QrScan onText={scanned} onError={setError}
        style={{ ...btn(true), width: "100%", maxWidth: 320, minHeight: 60, fontSize: 18, borderRadius: 14, display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
        <QrCode size={22} aria-hidden="true" /> QR-Code scannen
      </QrScan>
      <p style={{ margin: 0, color: T.muted, fontSize: 14 }}>Den Code findest du an der Tanksäule.</p>
    </div>
  );
}

export default function TankPhoneView() {
  const [token, setToken] = useState(readToken);
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState(""); // "invalid" | "offline"
  const [acId, setAcId] = useState(() => stored(AIRCRAFT_KEY));
  const [otherReg, setOtherReg] = useState("");
  const [other, setOther] = useState(false);
  const [otherType, setOtherType] = useState("foreign");
  const [form, setForm] = useState(EMPTY);
  const [pilot, setPilot] = useState(() => stored(PILOT_KEY));
  const [pin, setPin] = useState(null); // { error } während der PIN-Eingabe
  const [warnings, setWarnings] = useState(null); // { list, pin }
  const [saved, setSaved] = useState(null);
  const [flash, setFlash] = useState(null);
  const [scan, setScan] = useState(null); // { busy } | { found } | { error }
  const camera = useRef(null);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const api = useCallback(
    (url, body) => fetch(url, {
      method: body ? "POST" : "GET",
      headers: { "X-Fuel-Token": token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }),
    [token]
  );

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const res = await api("/tank-api/state");
      if (res.ok) { setData(await res.json()); setProblem(""); }
      else setProblem(res.status === 401 ? "invalid" : "offline");
    } catch {
      setProblem("offline");
    }
  }, [api, token]);

  // Die Seite ist immer dunkel. Ohne das bleiben Rand, Statusleiste und Bereich unter dem Inhalt hell (Body-Farbe).
  useEffect(() => {
    document.body.classList.add("dark");
    const html = document.documentElement.style;
    const before = html.background;
    html.background = T.bg;
    return () => { html.background = before; };
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const onHash = () => { setData(null); setProblem(""); setToken(readToken()); };
    const onVisible = () => !document.hidden && load();
    window.addEventListener("hashchange", onHash);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("hashchange", onHash); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  if (!token || problem === "invalid") {
    const login = (t) => { localStorage.setItem(TOKEN_KEY, t); setData(null); setProblem(""); setToken(t); };
    return <ScanLogin onToken={login} notice={token ? "Dieser QR-Code ist nicht mehr gültig. Scanne den aktuellen Code an der Tanksäule." : "Scanne den QR-Code an der Tanksäule."} />;
  }
  if (!data) {
    return problem
      ? <Message>Keine Verbindung. Bist du im Vereins-WLAN? <button type="button" style={{ ...btn(true), display: "block", marginTop: 12 }} onClick={load}>Erneut versuchen</button></Message>
      : <Message>Lade…</Message>;
  }

  const aircraft = data.aircraft.find((a) => !other && a.id === acId);
  // Ohne eigene Wahl gilt der Kraftstoff des Flugzeugs, bei nur einer Sorte diese
  const fuelName = form.fuel || data.fuel_types.find((f) => f.name === aircraft?.fuel_type)?.name
    || (data.fuel_types.length === 1 ? data.fuel_types[0].name : "");
  const fuel = data.fuel_types.find((f) => f.name === fuelName);
  const lastCounter = fuel?.counter ?? null;
  const fuelPrice = fuel ? fuel[`price_${aircraft ? aircraft.customer_type : otherType}`] : null;
  const fixedPrice = fuelPrice != null ? fuelPrice : null;
  const price = fixedPrice ?? num(form.price || 0);
  const liters = num(form.liters);
  const total = liters > 0 && price >= 0 ? Math.round(liters * price * 100) / 100 : 0;
  // Zuletzt benutztes Flugzeug zuerst
  const last = stored(AIRCRAFT_KEY);
  const list = [...data.aircraft].sort((a, b) => (b.id === last) - (a.id === last));

  const missing = !aircraft && !(other && otherReg.trim()) ? "Flugzeug wählen"
    : !fuel ? "Kraftstoff wählen"
    : !(liters > 0) ? "Liter eingeben"
    : fixedPrice === null && form.price === "" ? "Preis eingeben"
    : !pilot ? "Deinen Namen wählen"
    : "";

  /* Liter und Zählerstand hängen zusammen, sobald der letzte Zählerstand bekannt ist */
  const onLiters = (value) => {
    const l = digits(value);
    set(lastCounter == null ? { liters: l } : { liters: l, counter: num(l) > 0 ? fmt(lastCounter + num(l)) : "" });
  };
  const onCounter = (value) => {
    const counter = digits(value);
    if (lastCounter == null) set({ counter });
    else {
      const diff = num(counter) - lastCounter;
      set({ counter, liters: diff > 0 ? fmt(diff) : "" });
    }
  };

  const scanMeter = async (input) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setScan({ busy: true });
    try {
      const value = await readMeter(file, lastCounter);
      if (value == null) {
        setScan({ error: "Keine passende Zahl erkannt. Geh näher ran, sodass die Ziffern das Bild füllen, oder tippe die Zahl ein." });
      } else {
        onCounter(fmt(value));
        setScan({ found: fmt(value) });
      }
    } catch {
      setScan({ error: "Das Foto konnte nicht gelesen werden. Bitte tippe die Zahl ein." });
    }
  };

  const save = async (code, force = false) => {
    setFlash(null);
    try {
      const res = await api("/tank-api/receipts", {
        aircraft_id: aircraft?.id ?? null, registration: aircraft ? "" : otherReg, customer_type: otherType,
        fuel_type: fuel.name, liters, price_per_liter: price,
        counter: form.counter !== "" ? num(form.counter) : null,
        pilot_user_id: pilot.id, pilot_pin: code, force,
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        if (aircraft) localStorage.setItem(AIRCRAFT_KEY, JSON.stringify(aircraft.id));
        localStorage.setItem(PILOT_KEY, JSON.stringify(pilot));
        setPin(null);
        setWarnings(null);
        setSaved(body);
        window.scrollTo(0, 0);
      } else if (res.status === 409 && body.warnings) {
        setPin(null);
        setWarnings({ list: body.warnings, pin: code });
      } else if (res.status === 401 && body.detail !== "Dieser QR-Code ist nicht mehr gültig") {
        setWarnings(null);
        setPin({ error: body.detail || "Falscher PIN" });
      } else {
        setPin(null);
        setWarnings(null);
        if (res.status === 401) setProblem("invalid");
        else setFlash({ ok: false, text: typeof body.detail === "string" ? body.detail : "Speichern fehlgeschlagen" });
      }
    } catch {
      setPin(null);
      setWarnings(null);
      setFlash({ ok: false, text: "Keine Verbindung. Bitte noch einmal versuchen. Falls der Beleg schon ankam, erscheint eine Warnung." });
    }
  };

  const again = () => {
    setSaved(null);
    setScan(null);
    setForm(EMPTY);
    setOther(false);
    setOtherReg("");
    setOtherType("foreign");
    setAcId(stored(AIRCRAFT_KEY));
    load();
  };

  if (saved) {
    return (
      <div style={{ ...S.page, display: "flex" }}>
        <div role="status" style={{ ...S.dialog, maxWidth: 380, textAlign: "center" }}>
          <div style={{ fontSize: 48, color: "#4ade80", lineHeight: 1 }} aria-hidden="true">✓</div>
          <h1 style={{ fontSize: 22, margin: "8px 0" }}>Beleg gespeichert</h1>
          <p style={{ margin: "0 0 4px", fontSize: 18 }}>{saved.registration} · {fmt(saved.liters)} l {saved.fuel_type}</p>
          <p style={{ margin: "0 0 4px", fontSize: 26, fontWeight: 700 }}>{euro(saved.total)}</p>
          <p style={{ ...S.hint, margin: "0 0 16px" }}>{saved.pilot_name}{saved.receipt_no ? ` · Beleg ${saved.receipt_no}` : ""}</p>
          <button type="button" style={{ ...btn(false), width: "100%" }} onClick={again}>Noch einen Beleg</button>
        </div>
      </div>
    );
  }

  return (
    <div style={S.page}>
      <div style={{ ...S.inner, maxWidth: 480 }}>
        <Flash flash={flash} onClose={() => setFlash(null)} />
        <header style={{ position: "sticky", top: 0, zIndex: 10, display: "flex", alignItems: "center", gap: 12, margin: "0 -12px 14px", padding: "max(8px, env(safe-area-inset-top)) 16px 10px", background: T.bg, borderBottom: "1px solid #1e293b" }}>
          <div style={{ ...LOGO, width: 46, height: 46, borderRadius: 14 }} aria-hidden="true"><Fuel size={26} /></div>
          <div style={{ minWidth: 0 }}>
            <h1 style={{ margin: 0, fontSize: 22, lineHeight: 1.1 }}>Tanken</h1>
            {data.club && <div style={{ color: T.muted, fontSize: 14, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{data.club}</div>}
          </div>
        </header>

        <section style={CARD}>
          <h2 style={S.h}>Flugzeug</h2>
          <AircraftPicker aircraft={list} selectedId={aircraft?.id} minWidth={110}
            onPick={(a) => { setOther(false); setAcId(a.id); setForm(EMPTY); setScan(null); }}
            extra={<button type="button" aria-pressed={other} style={choice(other)} onClick={() => { setOther(true); setForm(EMPTY); setScan(null); }}>Anderes</button>} />
          {other && (
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <input style={{ ...S.input, flex: 1 }} aria-label="Kennzeichen" placeholder="Kennzeichen, z. B. D-EABC" maxLength={20} autoFocus
                value={otherReg} onChange={(e) => setOtherReg(e.target.value.toUpperCase())} />
              <select style={{ ...S.input, width: 110 }} aria-label="Art des Flugzeugs" value={otherType} onChange={(e) => setOtherType(e.target.value)}>
                <option value="foreign">Fremd</option>
                <option value="private">Privat</option>
              </select>
            </div>
          )}
        </section>

        {data.fuel_types.length > 1 && (
          <section style={CARD}>
            <h2 style={S.h}>Kraftstoff</h2>
            <div style={{ ...S.grid, gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))" }}>
              {data.fuel_types.map((f) => (
                <button key={f.name} type="button" aria-pressed={fuel?.name === f.name} style={choice(fuel?.name === f.name, T.amber)}
                  onClick={() => { set({ ...EMPTY, fuel: f.name }); setScan(null); }}>
                  {f.name}
                </button>
              ))}
            </div>
          </section>
        )}

        <section style={CARD}>
          <h2 style={S.h}>Menge</h2>
          <label style={{ display: "block" }}>
            <span style={S.label}>Liter</span>
            <div style={{ position: "relative" }}>
              <input style={BIG_INPUT} inputMode="decimal" placeholder="0" value={form.liters} onChange={(e) => onLiters(e.target.value)} />
              <Unit>l</Unit>
            </div>
          </label>
          <label style={{ display: "block", marginTop: 10 }}>
            <span style={S.label}>oder Zählerstand nach dem Tanken{lastCounter != null ? ` (vorher ${fmt(lastCounter)})` : " (freiwillig)"}</span>
            <input style={FIELD} inputMode="decimal" value={form.counter} onChange={(e) => { onCounter(e.target.value); setScan(null); }} />
          </label>
          <button type="button" disabled={!fuel || scan?.busy} onClick={() => camera.current.click()}
            style={{ ...btn(false), width: "100%", marginTop: 8, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, opacity: !fuel || scan?.busy ? 0.45 : 1 }}>
            <Camera size={20} aria-hidden="true" /> {scan?.busy ? "Lese Zahl …" : "Zählwerk fotografieren"}
          </button>
          <input ref={camera} type="file" accept="image/*" capture="environment" aria-label="Foto vom Zählwerk" style={{ display: "none" }} onChange={(e) => scanMeter(e.target)} />
          {scan?.found && <p role="status" style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 15 }}>Erkannt: <strong>{scan.found}</strong>. Bitte mit dem Zählwerk vergleichen.</p>}
          {scan?.error && <p role="alert" style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 14 }}>{scan.error}</p>}
          {fuel && fixedPrice === null && (
            <label style={{ display: "block", marginTop: 10 }}>
              <span style={S.label}>€ pro Liter</span>
              <input style={FIELD} inputMode="decimal" value={form.price} onChange={(e) => set({ price: digits(e.target.value) })} />
            </label>
          )}
          {fixedPrice !== null && <p style={{ margin: "12px 0 0", color: T.muted, fontSize: 14 }}>{fuel.name} · {fmt(fixedPrice)} €/l</p>}
        </section>

        <section style={CARD}>
          <h2 style={S.h}>Pilot</h2>
          {pilot ? (
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0, fontSize: 20, fontWeight: 700, overflowWrap: "anywhere" }} data-testid="pilot">{pilot.username}</div>
              <button type="button" style={btn(false)} onClick={() => { localStorage.removeItem(PILOT_KEY); setPilot(null); }}>Ändern</button>
            </div>
          ) : (
            <PilotSearch api={api} onPick={setPilot} />
          )}
        </section>

        <div style={{ height: 96 }} aria-hidden="true" />
      </div>

      <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 20, background: `linear-gradient(to top, ${T.bg} 70%, transparent)`, padding: "18px 12px max(12px, env(safe-area-inset-bottom))", boxSizing: "border-box" }}>
        <div style={{ maxWidth: 480, margin: "0 auto" }}>
          <button type="button" disabled={!!missing} onClick={() => setPin({ error: "" })}
            style={{ width: "100%", minHeight: 64, borderRadius: 16, border: 0, fontSize: 19, fontWeight: 700, color: missing ? T.muted : "#fff",
              background: missing ? "#273449" : T.green, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 20px", boxShadow: missing ? "none" : "0 6px 20px rgba(21,128,61,.35)" }}>
            <span style={{ flex: 1, minWidth: 0, textAlign: "left", fontSize: missing ? 16 : 19 }}>{missing ? `Noch offen: ${missing}` : "Speichern"}</span>
            <strong style={{ fontSize: 22, whiteSpace: "nowrap", marginLeft: 12, color: missing ? "#e2e8f0" : "#fff" }} data-testid="total">{euro(total)}</strong>
          </button>
        </div>
      </div>

      {pin && <PinDialog name={pilot.username} error={pin.error} onSubmit={(code) => save(code)} onCancel={() => setPin(null)} />}

      {warnings && (
        <div style={S.overlay}>
          <div role="alertdialog" aria-modal="true" aria-label="Bitte prüfen" style={{ ...S.dialog, maxWidth: 420 }}>
            <h3 style={{ margin: "0 0 10px", color: "#fbbf24" }}>Bitte prüfen</h3>
            {warnings.list.map((w, i) => <p key={i} style={{ margin: "0 0 8px" }}>{w}</p>)}
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button type="button" style={{ ...btn(false), flex: 1 }} onClick={() => setWarnings(null)}>Zurück</button>
              <button type="button" style={{ ...btn(true, T.amber), flex: 1 }} onClick={() => save(warnings.pin, true)}>Trotzdem speichern</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PilotSearch({ api, onPick }) {
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setMatches(null);
    if (search.trim().length < 2) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const res = await api(`/tank-api/members?q=${encodeURIComponent(search.trim())}`);
        if (res.ok && current) setMatches(await res.json());
      } catch { /* Verbindungsfehler zeigt sich beim Speichern */ }
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [search, api]);

  const pick = (u) => {
    if (u.pin_set) onPick({ id: u.id, username: u.username });
    else setNotice(`${u.username} hat noch keinen PIN. Bitte zuerst an der Kasse einen anlegen.`);
  };

  return (
    <>
      <input style={S.input} aria-label="Deinen Namen suchen" placeholder="Deinen Namen eintippen …" autoComplete="off"
        value={search} onChange={(e) => { setSearch(e.target.value); setNotice(""); }} />
      {matches?.length > 0 && (
        <div style={{ ...S.grid, marginTop: 8 }}>
          {matches.map((u) => <button key={u.id} type="button" style={btn(false)} onClick={() => pick(u)}>{u.username}</button>)}
        </div>
      )}
      {matches?.length === 0 && <p style={{ ...S.hint, margin: "8px 0 0" }}>Kein Mitglied gefunden.</p>}
      {notice && <p role="alert" style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 14 }}>{notice}</p>}
    </>
  );
}
