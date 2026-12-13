/* Mein Konto auf dem eigenen Handy (/konto): Guthaben und Verlauf, mit Beanstanden, Aufladen und PIN-Ändern.
   Der Zugang kommt aus dem QR-Code im Vereinsheim, die eigenen Daten erst nach dem Kassen-PIN. */
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, QrCode, Wallet } from "lucide-react";
import QrScan from "./QrScan";
import { DisputeDialog, PinChangeDialog, TopupDialog } from "./KontoDialogs";
import { CARD, FIELD, LOGO, Message, PhoneHeader, PinDialog, S, T, btn, euro, useIdleReset } from "./terminal/common";

const TOKEN_KEY = "kontoToken";
const SESSION_KEY = "kontoSession";

function readToken() {
  const fromLink = window.location.hash.slice(1);
  if (fromLink) localStorage.setItem(TOKEN_KEY, fromLink);
  return fromLink || localStorage.getItem(TOKEN_KEY) || "";
}

const shiftMonth = (month, by) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const monthName = (month) => new Date(`${month}-01T12:00:00`).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
const when = (iso) => new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const thisMonth = () => shiftMonth(`${new Date().getFullYear()}-${new Date().getMonth() + 1}`, 0);

function ScanLogin({ notice, onToken }) {
  const [error, setError] = useState("");
  const scanned = (text) => {
    const token = text.includes("/konto#") ? text.slice(text.indexOf("#") + 1) : "";
    if (token) onToken(token);
    else setError("Das ist nicht der QR-Code für „Mein Konto“.");
  };
  return (
    <div style={{ ...S.page, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", gap: 14 }}>
      <div style={LOGO} aria-hidden="true"><Wallet size={38} /></div>
      <h1 style={{ margin: 0, fontSize: 26 }}>Mein Konto</h1>
      <p style={{ margin: 0, color: T.muted, fontSize: 17, maxWidth: 320, lineHeight: 1.4 }}>{notice}</p>
      {error && <p role="alert" style={{ margin: 0, color: "#f87171", maxWidth: 320 }}>{error}</p>}
      <QrScan onText={scanned} onError={setError}
        style={{ ...btn(true), width: "100%", maxWidth: 320, minHeight: 60, fontSize: 18, borderRadius: 14, display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
        <QrCode size={22} aria-hidden="true" /> QR-Code scannen
      </QrScan>
      <p style={{ margin: 0, color: T.muted, fontSize: 14 }}>Den Code findest du im Vereinsheim.</p>
    </div>
  );
}

/* Name suchen, dann PIN */
function MemberLogin({ api, onSession, onInvalid }) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState([]);
  const [member, setMember] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [club, setClub] = useState("");

  useEffect(() => {
    fetch("/settings").then((r) => (r.ok ? r.json() : null)).then((d) => setClub(d?.club_name || "")).catch(() => {});
  }, []);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      if (query.trim().length < 2) { setMatches([]); return; }
      try {
        const res = await api(`/konto-api/members?q=${encodeURIComponent(query.trim())}`);
        if (res.status === 401) return onInvalid();
        if (res.ok && !stale) setMatches(await res.json());
      } catch {
        if (!stale) setNotice("Keine Verbindung. Bist du im Vereins-WLAN?");
      }
    }, 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [api, query, onInvalid]);

  const choose = (m) => {
    setNotice("");
    setError("");
    if (m.pin_set) setMember(m);
    else setNotice("Du hast noch keinen PIN. Lege ihn zuerst an der Kasse an.");
  };

  const submit = async (pin) => {
    try {
      const res = await api("/konto-api/login", { user_id: member.id, pin });
      const body = await res.json().catch(() => ({}));
      if (res.ok) onSession(body.session);
      else setError(body.detail || "Anmeldung nicht möglich");
    } catch {
      setError("Keine Verbindung zum Server");
    }
  };

  return (
    <div style={S.page}>
      <div style={{ ...S.inner, maxWidth: 480 }}>
        <PhoneHeader icon={<Wallet size={26} />} title="Mein Konto" club={club} />
        <section style={CARD}>
          <h2 style={S.h}>Anmelden</h2>
          <input style={FIELD} aria-label="Deinen Namen suchen" placeholder="Deinen Namen eintippen …" autoComplete="off"
            value={query} onChange={(e) => { setQuery(e.target.value); setNotice(""); }} />
          {matches.length > 0 && (
            <div style={{ ...S.grid, marginTop: 8 }}>
              {matches.map((m) => <button key={m.id} type="button" style={btn(false)} onClick={() => choose(m)}>{m.username}</button>)}
            </div>
          )}
          {notice && <p role="alert" style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 14 }}>{notice}</p>}
        </section>
      </div>
      {member && <PinDialog name={member.username} error={error} onSubmit={submit} onCancel={() => setMember(null)} />}
    </div>
  );
}

export default function KontoView() {
  const [token, setToken] = useState(readToken);
  const [invalid, setInvalid] = useState(false);
  const [session, setSession] = useState(() => sessionStorage.getItem(SESSION_KEY) || "");
  const [month, setMonth] = useState(thisMonth);
  const [data, setData] = useState(null);
  const [offline, setOffline] = useState(false);
  const [dialog, setDialog] = useState(null); // { type: "dispute", entry } | { type: "pin" } | { type: "topup" }
  const [notice, setNotice] = useState("");

  const api = useCallback(
    (url, body) => fetch(url, {
      method: body ? "POST" : "GET",
      headers: { "X-Konto-Token": token, "X-Konto-Session": session, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }),
    [token, session]
  );

  const start = (value) => {
    sessionStorage.setItem(SESSION_KEY, value);
    setSession(value);
    setMonth(thisMonth());
  };
  const end = useCallback(() => {
    sessionStorage.removeItem(SESSION_KEY);
    setSession("");
    setData(null);
    setDialog(null);
    setNotice("");
  }, []);
  const logout = () => { api("/konto-api/logout", {}).catch(() => {}); end(); };
  const onInvalid = useCallback(() => { end(); setInvalid(true); }, [end]);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const res = await api(`/konto-api/statement?month=${month}`);
      setOffline(false);
      if (res.ok) setData(await res.json());
      else if (res.status === 401) onInvalid();
      else if (res.status === 403) end();
    } catch {
      setOffline(true);
    }
  }, [api, session, month, end, onInvalid]);

  useEffect(() => {
    document.body.classList.add("dark");
    const html = document.documentElement.style;
    const before = html.background;
    html.background = T.bg;
    return () => { html.background = before; };
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const onHash = () => { end(); setInvalid(false); setToken(readToken()); };
    const onVisible = () => !document.hidden && load();
    window.addEventListener("hashchange", onHash);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("hashchange", onHash); document.removeEventListener("visibilitychange", onVisible); };
  }, [load, end]);

  // Liegt das Handy herum, ist nach fünf Minuten wieder abgemeldet – nicht mitten im Bezahlen
  useIdleReset(!!session && dialog?.type !== "topup", logout, 5 * 60 * 1000);

  const close = () => setDialog(null);
  const done = useCallback((text) => { setDialog(null); setNotice(text); load(); }, [load]);

  if (!token || invalid) {
    const login = (t) => { localStorage.setItem(TOKEN_KEY, t); setInvalid(false); setToken(t); };
    return <ScanLogin onToken={login} notice={invalid ? "Dieser QR-Code ist nicht mehr gültig. Scanne den aktuellen Aushang." : "Scanne den QR-Code im Vereinsheim."} />;
  }
  if (!session) return <MemberLogin api={api} onSession={start} onInvalid={onInvalid} />;
  if (!data) {
    return offline
      ? <Message>Keine Verbindung. Bist du im Vereins-WLAN? <button type="button" style={{ ...btn(true), display: "block", marginTop: 12 }} onClick={load}>Erneut versuchen</button></Message>
      : <Message>Lade…</Message>;
  }

  const arrow = (label, disabled, onClick, Icon) => (
    <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
      style={{ ...btn(false), background: "#273449", border: "2px solid #475569", borderRadius: 12, width: 54, minHeight: 54, display: "flex", alignItems: "center", justifyContent: "center", opacity: disabled ? 0.3 : 1 }}>
      <Icon size={22} aria-hidden="true" />
    </button>
  );

  return (
    <div style={S.page}>
      <div style={{ ...S.inner, maxWidth: 480 }}>
        <PhoneHeader icon={<Wallet size={26} />} title="Mein Konto" club={data.club}>
          <button type="button" style={{ ...btn(false), borderRadius: 12 }} onClick={logout}>Abmelden</button>
        </PhoneHeader>

        {offline && <p role="alert" style={{ color: "#fbbf24" }}>Keine Verbindung. Der Stand ist nicht aktuell.</p>}

        {notice && <p role="status" style={{ margin: "0 0 14px", padding: "12px 16px", borderRadius: 10, background: T.green, color: "#fff", fontWeight: 600 }}>{notice}</p>}

        <section style={CARD}>
          <h2 style={S.h}>Mitglied</h2>
          <div style={{ fontSize: 20, fontWeight: 700, overflowWrap: "anywhere" }}>{data.username}</div>
          {data.balance !== null && (
            <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid #2b3a52", display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
              <span style={{ color: T.muted }}>Guthaben</span>
              <strong style={{ fontSize: 34, whiteSpace: "nowrap", color: data.balance < 0 ? "#f87171" : "#4ade80" }}>{euro(data.balance)}</strong>
            </div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            {data.topup && <button type="button" style={{ ...btn(true), flex: 1, borderRadius: 12 }} onClick={() => { setNotice(""); setDialog({ type: "topup" }); }}>Aufladen</button>}
            <button type="button" style={{ ...btn(false), flex: 1, borderRadius: 12 }} onClick={() => { setNotice(""); setDialog({ type: "pin" }); }}>PIN ändern</button>
          </div>
        </section>

        <section style={CARD}>
          <h2 style={S.h}>Verlauf</h2>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            {arrow("Voriger Monat", false, () => setMonth(shiftMonth(month, -1)), ChevronLeft)}
            <div style={{ textAlign: "center" }}>
              <div style={{ fontWeight: 700, fontSize: 17 }}>{monthName(month)}</div>
              <div style={{ color: T.muted, fontSize: 14 }}>Einkäufe: {euro(data.spent)}</div>
            </div>
            {arrow("Nächster Monat", month >= thisMonth(), () => setMonth(shiftMonth(month, 1)), ChevronRight)}
          </div>

          {data.entries.length === 0 && <p style={{ ...S.hint, margin: "14px 0 0", textAlign: "center" }}>Keine Buchungen in diesem Monat.</p>}
          {data.entries.map((e, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 12, paddingTop: 12, borderTop: "1px solid #2b3a52" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ overflowWrap: "anywhere" }}>{e.text || "Buchung"}</div>
                <div style={{ color: T.muted, fontSize: 13 }}>{when(e.timestamp)}</div>
                {e.dispute && <div style={{ color: "#fbbf24", fontSize: 13 }}>{e.dispute === "open" ? "Beanstandet, wird geprüft" : "Beanstandung abgelehnt"}</div>}
                {e.id && !e.dispute && (
                  <button type="button" onClick={() => { setNotice(""); setDialog({ type: "dispute", entry: e }); }}
                    style={{ background: "none", border: 0, padding: "6px 0", color: "#60a5fa", fontSize: 14, cursor: "pointer" }}>
                    Stimmt nicht?
                  </button>
                )}
              </div>
              <div style={{ fontWeight: 700, whiteSpace: "nowrap", color: e.amount > 0 ? "#4ade80" : T.text }}>
                {e.amount > 0 ? "+" : ""}{euro(e.amount)}
              </div>
            </div>
          ))}
        </section>
      </div>
      {dialog?.type === "dispute" && <DisputeDialog api={api} entry={dialog.entry} onClose={close} onDone={done} />}
      {dialog?.type === "pin" && <PinChangeDialog api={api} onClose={close} onDone={done} />}
      {dialog?.type === "topup" && <TopupDialog api={api} onClose={() => { close(); load(); }} onDone={done} />}
    </div>
  );
}
