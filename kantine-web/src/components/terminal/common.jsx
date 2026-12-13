/* Gemeinsames für die Terminal-Seiten /tank und /gutschein: Anmeldung per Kassen-Token,
   Ausweisen eines Mitglieds (Chip oder Name + PIN), Zurücksetzen bei Inaktivität. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Delete } from "lucide-react";

export const euro = (v) => `${Number(v || 0).toFixed(2).replace(".", ",")} €`;

export const T = {
  bg: "#0f172a", card: "#1e293b", line: "#334155", text: "#f1f5f9", muted: "#94a3b8",
  blue: "#2563eb", green: "#15803d", amber: "#b45309", red: "#b91c1c",
};

export const S = {
  page: { minHeight: "100dvh", background: T.bg, color: T.text, padding: 12, boxSizing: "border-box" },
  inner: { maxWidth: 760, margin: "0 auto" },
  card: { background: T.card, borderRadius: 12, padding: 16, marginBottom: 12 },
  h: { margin: "0 0 10px", fontSize: 13, fontWeight: 700, color: T.muted, textTransform: "uppercase", letterSpacing: 1 },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 8 },
  input: {
    width: "100%", minWidth: 0, height: 48, margin: 0, padding: "0 12px", borderRadius: 8,
    border: `1px solid ${T.line}`, background: T.bg, color: T.text, fontSize: 16, boxSizing: "border-box",
  },
  label: { display: "block", fontSize: 13, color: T.muted, marginBottom: 4 },
  hint: { margin: "0 0 10px", color: T.muted, fontSize: 14 },
  overlay: {
    position: "fixed", inset: 0, background: "rgba(2,6,23,0.85)", display: "flex",
    padding: 12, boxSizing: "border-box", overflowY: "auto", zIndex: 50,
  },
  // margin: auto zentriert und bleibt bei zu niedrigem Bildschirm scrollbar
  dialog: { background: T.card, color: T.text, borderRadius: 14, padding: 16, margin: "auto", width: "100%", boxSizing: "border-box" },
};

export const btn = (active, color = T.blue) => ({
  minHeight: 48, padding: "8px 12px", borderRadius: 10, border: `2px solid ${active ? color : T.line}`,
  background: active ? color : T.bg, color: T.text, fontSize: 16, fontWeight: 600, cursor: "pointer",
});

/* ── Handy-Seiten (/tanken, /konto) ─────────────────────────────────── */

/* Größere Felder mit sichtbarem Rand, Karten mit feiner Linie */
export const LINE2 = "#475569";
export const FIELD = { ...S.input, height: 56, borderRadius: 12, background: "#0b1220", border: `1px solid ${LINE2}`, fontSize: 18 };
export const CARD = { ...S.card, borderRadius: 16, padding: 18, marginBottom: 14, border: "1px solid #2b3a52" };
export const LOGO = { width: 72, height: 72, borderRadius: 20, background: "linear-gradient(135deg, #3b82f6, #1e40af)", display: "flex", alignItems: "center", justifyContent: "center", color: "#fff" };

export function PhoneHeader({ icon, title, club, children }) {
  return (
    <header style={{ position: "sticky", top: 0, zIndex: 10, display: "flex", alignItems: "center", gap: 12, margin: "0 -12px 14px", padding: "max(8px, env(safe-area-inset-top)) 16px 10px", background: T.bg, borderBottom: "1px solid #1e293b" }}>
      <div style={{ ...LOGO, width: 46, height: 46, borderRadius: 14, flexShrink: 0 }} aria-hidden="true">{icon}</div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <h1 style={{ margin: 0, fontSize: 22, lineHeight: 1.1 }}>{title}</h1>
        {club && <div style={{ color: T.muted, fontSize: 14, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{club}</div>}
      </div>
      {children}
    </header>
  );
}

/* ── Kassen-Token ───────────────────────────────────────────────────── */

export function useKasseToken() {
  const tokenRef = useRef(localStorage.getItem("kasse_token") || "");
  const [missing, setMissing] = useState(!tokenRef.current);
  const [error, setError] = useState("");

  // run-kiosk.sh übergibt das lokale Kiosk-Geheimnis im URL-Fragment (#ks=…)
  const secretRef = useRef(null);
  if (secretRef.current === null) {
    const m = window.location.hash.match(/(?:^#|&)ks=([^&]+)/);
    secretRef.current = m ? decodeURIComponent(m[1]) : sessionStorage.getItem("kiosk_secret") || "";
    if (m) {
      sessionStorage.setItem("kiosk_secret", secretRef.current);
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  const activate = useCallback((token) => {
    tokenRef.current = token;
    localStorage.setItem("kasse_token", token);
    setError("");
    setMissing(false);
  }, []);

  const fetchLocal = useCallback(async () => {
    if (!secretRef.current) return "";
    try {
      const res = await fetch("/kasse-token-local", { headers: { "X-Kiosk-Secret": secretRef.current } });
      return res.ok ? (await res.json()).kasse_token || "" : "";
    } catch {
      return "";
    }
  }, []);

  useEffect(() => {
    if (!tokenRef.current) fetchLocal().then((t) => t && activate(t));
  }, [fetchLocal, activate]);

  const api = useCallback(async (url, opts = {}) => {
    const sent = tokenRef.current;
    const res = await fetch(url, {
      ...opts,
      headers: { "Content-Type": "application/json", "X-Kasse-Token": sent, ...(opts.headers || {}) },
    });
    // 401 heißt auch „falscher PIN“ – nur ein abgelehnter Token führt zurück zur Aktivierung
    if (res.status === 401) {
      const body = await res.clone().json().catch(() => ({}));
      if (body.detail === "Nicht autorisiert" && tokenRef.current === sent) {
        localStorage.removeItem("kasse_token");
        tokenRef.current = "";
        const fresh = await fetchLocal();
        if (fresh && fresh !== sent) activate(fresh);
        else {
          setError("Der gespeicherte Kassen-Token ist ungültig. Bitte neu eingeben.");
          setMissing(true);
        }
      }
    }
    return res;
  }, [fetchLocal, activate]);

  return { api, missing, activate, error };
}

export function ActivationScreen({ title, error, onActivate }) {
  const [value, setValue] = useState("");
  return (
    <div style={{ ...S.page, display: "flex" }}>
      <form style={{ ...S.dialog, maxWidth: 380 }} onSubmit={(e) => { e.preventDefault(); if (value.trim()) onActivate(value.trim()); }}>
        <h1 style={{ margin: "0 0 8px", fontSize: 22 }}>{title}</h1>
        <p style={S.hint}>Kassen-Token aus dem Admin-Panel eingeben (Einstellungen → Kassen-Geräte).</p>
        {error && <p role="alert" style={{ color: "#f87171", fontSize: 14 }}>{error}</p>}
        <input type="password" aria-label="Kassen-Token" placeholder="Kassen-Token" style={S.input}
          value={value} onChange={(e) => setValue(e.target.value)} />
        <button type="submit" style={{ ...btn(true), width: "100%", marginTop: 12 }}>Aktivieren</button>
      </form>
    </div>
  );
}

/* Einstellungen laden und regelmäßig auffrischen (Preise, Gutscheinarten) */
export function useSettings(enabled) {
  const [settings, setSettings] = useState(null);
  const reload = useCallback(() => {
    fetch("/settings").then((r) => (r.ok ? r.json() : null)).then((d) => d && setSettings(d)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!enabled) return;
    reload();
    const timer = setInterval(reload, 60000);
    return () => clearInterval(timer);
  }, [enabled, reload]);
  return [settings, reload];
}

/* Angefangene Eingaben verschwinden nach einer Weile – am Terminal sollen keine Daten stehen bleiben */
export function useIdleReset(active, onIdle, ms = 180000) {
  const callback = useRef(onIdle);
  callback.current = onIdle;
  useEffect(() => {
    if (!active) return;
    let timer = setTimeout(() => callback.current(), ms);
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => callback.current(), ms);
    };
    const events = ["pointerdown", "keydown", "input", "wheel", "touchmove"];
    events.forEach((e) => window.addEventListener(e, restart, true));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, restart, true));
    };
  }, [active, ms]);
}

/* ── PIN-Eingabe ────────────────────────────────────────────────────── */

const key = {
  height: "clamp(36px, 10dvh, 60px)", padding: 0, lineHeight: 1, display: "flex", alignItems: "center",
  justifyContent: "center", borderRadius: 10, border: `1px solid ${T.line}`, background: T.bg,
  color: T.text, fontSize: 22, fontWeight: 700, cursor: "pointer",
};

export function PinDialog({ name, error, onSubmit, onCancel }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const pinRef = useRef("");
  const busyRef = useRef(false);

  const set = (value) => { pinRef.current = value; setPin(value); };

  const press = async (digit) => {
    if (busyRef.current || pinRef.current.length >= 4) return;
    const next = pinRef.current + digit;
    set(next);
    if (next.length < 4) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await onSubmit(next);
    } finally {
      busyRef.current = false;
      setBusy(false);
      set("");
    }
  };
  const remove = () => !busyRef.current && set(pinRef.current.slice(0, -1));

  const handlers = useRef({});
  handlers.current = { press, remove, onCancel };
  useEffect(() => {
    const onKey = (e) => {
      if (/^[0-9]$/.test(e.key)) { e.preventDefault(); handlers.current.press(e.key); }
      else if (e.key === "Backspace") { e.preventDefault(); handlers.current.remove(); }
      else if (e.key === "Escape") handlers.current.onCancel();
      else if (e.key === "Enter") e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div style={{ ...S.overlay, zIndex: 60 }}>
      <div role="dialog" aria-modal="true" aria-label="PIN eingeben" data-testid="pin-dialog"
        style={{ ...S.dialog, maxWidth: 280, textAlign: "center" }}>
        <div style={{ fontSize: 18, fontWeight: 700 }}>{name}</div>
        <div role="status" style={{ fontSize: 14, minHeight: 20, color: error ? "#f87171" : T.muted }}>
          {busy ? "Prüfe…" : error || "PIN eingeben"}
        </div>
        <div style={{ display: "flex", justifyContent: "center", gap: 14, margin: "8px 0 10px" }}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} style={{
              width: 16, height: 16, borderRadius: "50%",
              background: i < pin.length ? "#3b82f6" : "transparent",
              border: `2px solid ${i < pin.length ? "#3b82f6" : "#475569"}`,
            }} />
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button key={d} type="button" data-digit={d} style={key} onClick={() => press(d)}>{d}</button>
          ))}
          <button type="button" style={{ ...key, fontSize: 13 }} onClick={onCancel}>Abbruch</button>
          <button type="button" data-digit="0" style={key} onClick={() => press("0")}>0</button>
          <button type="button" aria-label="Löschen" style={key} onClick={remove}><Delete size={22} aria-hidden="true" /></button>
        </div>
      </div>
    </div>
  );
}

/* ── Mitglied ausweisen ─────────────────────────────────────────────── */

/* onMember bekommt { id, username, rfid } (Chip) oder { id, username, pin }.
   Der Server prüft Chip bzw. PIN beim Speichern erneut. */
export function MemberPicker({ api, users, rfidEnabled, onMember }) {
  const [search, setSearch] = useState("");
  const [pinUser, setPinUser] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const members = users.filter((u) => u.username !== "Gästeverkauf" && u.pos_enabled !== false);

  const choose = (user) => {
    setNotice("");
    if (!user.kassen_pin_set) {
      setNotice(`${user.username} hat noch keinen PIN. Bitte zuerst an der Kasse einen anlegen.`);
      return;
    }
    setError("");
    setPinUser(user);
  };

  const verify = async (pin) => {
    try {
      const res = await api("/kasse/verify-pin", { method: "POST", body: JSON.stringify({ user_id: pinUser.id, pin }) });
      if (res.ok) {
        const user = pinUser;
        setPinUser(null);
        setSearch("");
        onMember({ id: user.id, username: user.username, pin });
      } else {
        setError((await res.json().catch(() => ({}))).detail || "Falscher PIN");
      }
    } catch {
      setError("Keine Verbindung zum Server");
    }
  };

  /* Der Kartenleser tippt die Nummer wie eine Tastatur und schließt mit Enter ab */
  const state = useRef({});
  state.current = { members, rfidEnabled, pinOpen: !!pinUser, onMember };
  useEffect(() => {
    if (!rfidEnabled) return;
    let buffer = "", timer = null;
    const onKey = (e) => {
      const st = state.current;
      if (st.pinOpen) return;
      if (e.key === "Enter") {
        clearTimeout(timer);
        const code = buffer.trim();
        buffer = "";
        if (code.length < 4) return;
        // Sonst löst das Enter des Lesers den gerade fokussierten Knopf aus
        e.preventDefault();
        const user = st.members.find((u) => u.rfid && String(u.rfid) === code);
        if (user) {
          setSearch("");
          setNotice("");
          st.onMember({ id: user.id, username: user.username, rfid: code });
        } else if (code.length >= 6) setNotice("Unbekannte Karte");
      } else if (e.key.length === 1) {
        buffer += e.key;
        clearTimeout(timer);
        timer = setTimeout(() => { buffer = ""; }, 200);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => { clearTimeout(timer); window.removeEventListener("keydown", onKey, true); };
  }, [rfidEnabled]);

  const query = search.trim().toLowerCase();
  const matches = query ? members.filter((u) => u.username.toLowerCase().includes(query)).slice(0, 8) : [];

  return (
    <>
      <p style={S.hint}>{rfidEnabled ? "Chip an den Leser halten oder Namen suchen." : "Namen suchen und PIN eingeben."}</p>
      <input style={S.input} aria-label="Mitglied suchen" placeholder="Name suchen …" autoComplete="off"
        value={search} onChange={(e) => { setSearch(e.target.value); setNotice(""); }} />
      {matches.length > 0 && (
        <div style={{ ...S.grid, marginTop: 8 }}>
          {matches.map((u) => <button key={u.id} type="button" style={btn(false)} onClick={() => choose(u)}>{u.username}</button>)}
        </div>
      )}
      {query && matches.length === 0 && <p style={{ ...S.hint, margin: "8px 0 0" }}>Kein Mitglied gefunden.</p>}
      {notice && <p role="alert" style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 14 }}>{notice}</p>}
      {pinUser && <PinDialog name={pinUser.username} error={error} onSubmit={verify} onCancel={() => setPinUser(null)} />}
    </>
  );
}

/* Kurze Rückmeldung oben, immer sichtbar */
export function Flash({ flash, onClose }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => close.current(), flash.ok ? 6000 : 8000);
    return () => clearTimeout(timer);
  }, [flash]);
  if (!flash) return null;
  return (
    <div role="alert" onClick={() => close.current()} style={{
      position: "fixed", top: 8, left: 12, right: 12, maxWidth: 736, margin: "0 auto", zIndex: 70,
      background: flash.ok ? T.green : T.red, color: "#fff", borderRadius: 10, padding: "12px 16px", fontWeight: 600,
      boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
    }}>
      {flash.text}
    </div>
  );
}

export function Message({ children }) {
  return <div style={S.page}><div style={{ ...S.inner, ...S.card }}>{children}</div></div>;
}


/* ── Flugzeugauswahl: Suchfeld und Gruppen nach Kundenart ───────────── */

const AIRCRAFT_GROUPS = [["club", "Verein"], ["private", "Privat"]];
const OFTEN = 3; // so viele Tankbelege in den letzten 12 Monaten, damit ein Privatflugzeug in der Auswahl steht

/* Vereinsflugzeuge immer, Privatflugzeuge nur wenn sie oft tanken. Alle anderen gibt man als „Anderes Kennzeichen" ein. */
export function AircraftPicker({ aircraft: all, selectedId, onPick, minWidth = 130, extra = null }) {
  const aircraft = all.filter((a) => a.customer_type === "club" || (a.customer_type === "private" && (a.fuel_count || 0) >= OFTEN));
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q
    ? aircraft.filter((a) => a.registration.toLowerCase().includes(q) || (a.type || "").toLowerCase().includes(q))
    : aircraft;
  const groups = AIRCRAFT_GROUPS.map(([kind, label]) => [label, shown.filter((a) => a.customer_type === kind)]);
  const grid = { ...S.grid, gridTemplateColumns: `repeat(auto-fill, minmax(${minWidth}px, 1fr))` };

  return (
    <>
      {aircraft.length > 6 && (
        <input style={{ ...S.input, marginBottom: 12 }} type="search" aria-label="Flugzeug suchen" placeholder="Flugzeug suchen"
          autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {groups.filter(([, list]) => list.length > 0).map(([label, list]) => (
        <div key={label} style={{ marginBottom: 12 }}>
          <div style={{ ...S.label, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, fontSize: 12 }}>{label} · {list.length}</div>
          <div style={grid}>
            {list.map((a) => (
              <button key={a.id} type="button" aria-pressed={selectedId === a.id} style={btn(selectedId === a.id)} onClick={() => onPick(a)}>
                {a.registration}
                {a.type && <div style={{ fontSize: 12, fontWeight: 400, opacity: 0.85 }}>{a.type}</div>}
              </button>
            ))}
          </div>
        </div>
      ))}
      {q && shown.length === 0 && <p style={S.hint}>Kein Flugzeug gefunden.</p>}
      {extra && <div style={grid}>{extra}</div>}
    </>
  );
}
