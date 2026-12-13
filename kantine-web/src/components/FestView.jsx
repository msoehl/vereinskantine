import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Minus, Plus, QrCode, Trash2, Wallet } from "lucide-react";
import QrScan from "./QrScan";
import { formatEuro } from "../lib/money";

/* Handy-Kasse für Veranstaltungen (/fest). Der Zugang kommt aus dem QR-Code. */

const TOKEN_KEY = "festToken";
const NAME_KEY = "festCashier";

// crypto.randomUUID gibt es ohne HTTPS nicht – im WLAN läuft die Seite über http
const newId = () => `${Date.now().toString(36)}-${[...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join("")}`;

function readToken() {
  const fromLink = window.location.hash.slice(1);
  if (fromLink) localStorage.setItem(TOKEN_KEY, fromLink);
  return fromLink || localStorage.getItem(TOKEN_KEY) || "";
}

const cents = (v) => Math.round(v * 100);

const BIG = "w-full min-h-14 rounded-xl text-lg font-semibold disabled:opacity-40";
const PRIMARY = `${BIG} bg-blue-600 text-white active:bg-blue-700`;

function Screen({ children }) {
  return <div className="min-h-dvh max-w-2xl mx-auto flex flex-col">{children}</div>;
}

function Message({ title, text, action }) {
  return (
    <Screen>
      <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 p-6">
        <h1 className="text-xl font-bold m-0">{title}</h1>
        <p className="text-slate-500 dark:text-slate-400 m-0 max-w-sm">{text}</p>
        {action}
      </div>
    </Screen>
  );
}

/* Anmeldung mit dem Code der Veranstaltung oder per Foto vom QR-Code. So braucht die Homescreen-App
   keinen Schlüssel in der Adresse: /fest wird einmal angemeldet, das Handy merkt sich den Zugang. */
function Login({ notice, onToken }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const join = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/fest-api/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.token) onToken(data.token);
      else setError(data.detail || "Anmeldung fehlgeschlagen");
    } catch {
      setError("Keine Verbindung. Bist du im WLAN des Vereins?");
    }
    setBusy(false);
  };

  const scanned = (text) => {
    const token = text.includes("#") ? text.slice(text.indexOf("#") + 1) : "";
    if (token) onToken(token);
    else setError("Das ist kein QR-Code der Veranstaltung.");
  };

  return (
    <Screen>
      <form onSubmit={join} className="flex-1 flex flex-col items-center justify-center text-center gap-3 p-6">
        <h1 className="text-xl font-bold m-0">Handy-Kasse</h1>
        <p className="text-slate-500 dark:text-slate-400 m-0 max-w-sm">{notice || "Gib den Code der Veranstaltung ein oder fotografiere den QR-Code."}</p>
        <input
          inputMode="numeric" autoComplete="off" maxLength={7} placeholder="Code" aria-label="Code der Veranstaltung"
          value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
          className="w-full max-w-xs min-h-14 text-center text-2xl tracking-widest rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
        />
        {error && <p role="alert" className="text-red-500 m-0 max-w-sm">{error}</p>}
        <button type="submit" disabled={busy || code.length !== 6} className={`${PRIMARY} max-w-xs`}>Anmelden</button>
        <QrScan onText={scanned} onError={setError} disabled={busy} className={`${BIG} max-w-xs border border-slate-300 dark:border-slate-700 bg-transparent text-inherit flex items-center justify-center gap-2`}>
          <QrCode size={20} aria-hidden="true" /> QR-Code scannen
        </QrScan>
      </form>
    </Screen>
  );
}

function TopBar({ title, subtitle, onBack, right }) {
  return (
    <header className="sticky top-0 z-10 flex items-center gap-2 px-3 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
      {onBack && (
        <button type="button" aria-label="Zurück" onClick={onBack} className="w-11 h-11 p-0 flex items-center justify-center bg-transparent text-inherit">
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
      )}
      <div className="flex-1 min-w-0">
        <h1 className="text-lg font-bold m-0 truncate">{title}</h1>
        {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 m-0 truncate">{subtitle}</p>}
      </div>
      {right}
    </header>
  );
}

export default function FestView() {
  const [token, setToken] = useState(readToken);
  const [cashier, setCashier] = useState(() => localStorage.getItem(NAME_KEY) || "");
  const [event, setEvent] = useState(null);
  const [gone, setGone] = useState("");
  const [offline, setOffline] = useState(false);
  const [cart, setCart] = useState({}); // item_id → Anzahl
  const [screen, setScreen] = useState("sell"); // sell | pay | mine | name
  const [done, setDone] = useState(null); // letzter gespeicherter Verkauf
  const saleId = useRef(null); // bleibt gleich, solange derselbe Warenkorb erneut gesendet wird

  useEffect(() => {
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => document.body.classList.toggle("dark", dark.matches);
    apply();
    dark.addEventListener?.("change", apply);
    // Neuer QR-Code im selben Tab ändert nur den Teil hinter dem #
    const onHash = () => { setGone(""); setEvent(null); setCart({}); setToken(readToken()); };
    window.addEventListener("hashchange", onHash);
    return () => { dark.removeEventListener?.("change", apply); window.removeEventListener("hashchange", onHash); };
  }, []);

  const api = useCallback(async (path, body) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10000);
    try {
      const res = await fetch(path, {
        method: body ? "POST" : "GET",
        headers: { "X-Event-Token": token, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: abort.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 404 && path === "/fest-api/state") setGone(data.detail || "Der Link ist nicht mehr gültig");
      return { ok: res.ok, status: res.status, data };
    } catch {
      return { ok: false, status: 0, data: {} };
    } finally {
      clearTimeout(timer);
    }
  }, [token]);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await api("/fest-api/state");
    setOffline(res.status === 0);
    if (!res.ok) return;
    setEvent(res.data);
    // Gelöschte Artikel aus dem Warenkorb nehmen
    setCart((c) => Object.fromEntries(Object.entries(c).filter(([id]) => res.data.items.some((i) => String(i.id) === id))));
  }, [api, token]);

  // Preisliste aktuell halten, auch wenn das Handy lange in der Tasche war
  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    const onVisible = () => !document.hidden && load();
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 5000);
    return () => clearTimeout(timer);
  }, [done]);

  const change = (id, delta) => {
    saleId.current = null;
    setDone(null);
    setCart((c) => {
      const amount = Math.min(999, (c[id] || 0) + delta);
      const next = { ...c, [id]: amount };
      if (amount <= 0) delete next[id];
      return next;
    });
  };

  if (!token || gone) {
    const login = (t) => { localStorage.setItem(TOKEN_KEY, t); setGone(""); setEvent(null); setCart({}); setToken(t); };
    return <Login notice={gone ? `${gone}. Melde dich mit dem aktuellen Code an.` : ""} onToken={login} />;
  }
  if (!event) {
    return offline
      ? <Message title="Keine Verbindung" text="Bist du im WLAN des Vereins?" action={<button type="button" className={`${PRIMARY} max-w-xs`} onClick={load}>Erneut versuchen</button>} />
      : <Message title="Lade…" text="" />;
  }

  const saveName = (name) => {
    localStorage.setItem(NAME_KEY, name);
    setCashier(name);
    setScreen("sell");
  };
  if (!cashier || screen === "name") {
    return <NameForm event={event} initial={cashier} onSave={saveName} onBack={cashier ? () => setScreen("mine") : null} />;
  }

  const lines = event.items.filter((i) => cart[i.id]).map((i) => ({ ...i, amount: cart[i.id] }));
  const total = lines.reduce((s, l) => s + cents(l.price) * l.amount, 0) / 100;

  if (screen === "mine") {
    return <MyTill api={api} cashier={cashier} onBack={() => setScreen("sell")} onRename={() => setScreen("name")} onChanged={load} />;
  }

  if (screen === "pay" && lines.length) {
    return (
      <Pay lines={lines} total={total} onChange={change} onBack={() => setScreen("sell")} cardTypes={event.card || []}
        startCard={async (type) => {
          const res = await api("/fest-api/checkout", {
            type, total, cashier, lines: lines.map((l) => ({ item_id: l.id, amount: l.amount })),
          });
          if (res.status === 409) await load();
          return res.ok ? res.data : { error: res.status === 0 ? "Keine Verbindung." : res.data.detail || "SumUp-Fehler" };
        }}
        cardStatus={async (id) => {
          const res = await api(`/fest-api/checkout/${encodeURIComponent(id)}/status`);
          return res.ok ? res.data.status : null;
        }}
        cancelCard={(id) => api(`/fest-api/checkout/${encodeURIComponent(id)}/cancel`, {})}
        ageLimit={Math.max(0, ...event.items.filter((i) => cart[i.id]).map((i) => i.min_age || 0))}
        onPay={async (payment, checkoutId) => {
          saleId.current ||= newId();
          const res = await api("/fest-api/sales", {
            client_id: saleId.current, cashier, payment, total, checkout_id: checkoutId,
            lines: lines.map((l) => ({ item_id: l.id, amount: l.amount })),
          });
          if (res.ok) {
            saleId.current = null;
            setCart({});
            setDone(res.data);
            setScreen("sell");
            load(); // Restbestand auffrischen
            return "";
          }
          if (res.status === 409) { saleId.current = null; await load(); }
          return res.status === 0
            ? "Keine Verbindung. Der Verkauf ist noch nicht bestätigt – bitte noch einmal tippen. Er wird nicht doppelt gebucht."
            : res.data.detail || "Das hat nicht geklappt. Bitte noch einmal versuchen.";
        }} />
    );
  }

  return (
    <Screen>
      <TopBar title={event.name} subtitle={`${cashier} kassiert`}
        right={
          <button type="button" onClick={() => setScreen("mine")} className="min-h-11 px-3 flex items-center gap-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-inherit">
            <Wallet size={18} aria-hidden="true" /> Meine Kasse
          </button>
        } />
      {offline && <p role="alert" className="m-0 px-4 py-2 text-sm bg-amber-100 text-amber-900">Keine Verbindung zur Kantine.</p>}
      {done && (
        <p role="status" className="m-0 px-4 py-2 flex items-center gap-2 text-sm font-medium bg-emerald-100 text-emerald-900">
          <Check size={18} aria-hidden="true" /> Gespeichert: {formatEuro(done.total)} {done.payment === "bar" ? "bar" : "mit Karte"}
        </p>
      )}
      <main className="flex-1 p-3 grid grid-cols-2 sm:grid-cols-3 gap-2 content-start">
        {event.items.map((item) => (
          <div key={item.id} className="relative">
            <button type="button" onClick={() => change(item.id, 1)}
              className={`w-full h-full min-h-28 px-2 pt-11 pb-3 flex flex-col items-center justify-center gap-1 rounded-xl border-2 text-center text-inherit ${cart[item.id]
                ? "border-blue-600 bg-blue-50 dark:bg-blue-950"
                : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"}`}>
              <span className="text-base font-semibold leading-tight break-words max-w-full">{item.name}</span>
              <span className="text-sm text-slate-500 dark:text-slate-400">{formatEuro(item.price)}</span>
              {item.min_age > 0 && <span className="text-xs font-bold text-amber-600">ab {item.min_age}</span>}
              {item.remaining != null && (
                <span className={`text-xs font-medium ${item.remaining <= 0 ? "text-red-600" : "text-slate-500 dark:text-slate-400"}`}>
                  {item.remaining > 0 ? `noch ${item.remaining}` : "ausverkauft"}
                </span>
              )}
            </button>
            {cart[item.id] > 0 && (
              <>
                <span aria-label={`${cart[item.id]} im Warenkorb`} className="absolute top-1.5 right-1.5 min-w-7 h-7 px-1.5 flex items-center justify-center rounded-full bg-blue-600 text-white text-sm font-bold pointer-events-none">{cart[item.id]}</span>
                <button type="button" aria-label={`${item.name} einmal weniger`} onClick={() => change(item.id, -1)}
                  className="absolute top-1 left-1 w-9 h-9 p-0 flex items-center justify-center rounded-full bg-slate-200 dark:bg-slate-700 text-inherit">
                  <Minus size={18} aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        ))}
        {!event.items.length && <p className="col-span-full text-center text-slate-500 py-10">Die Preisliste ist noch leer.</p>}
      </main>
      <footer className="sticky bottom-0 flex gap-2 p-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800">
        <button type="button" aria-label="Warenkorb leeren" disabled={!lines.length} onClick={() => { saleId.current = null; setCart({}); }}
          className="w-14 min-h-14 p-0 flex items-center justify-center shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 text-inherit disabled:opacity-40">
          <Trash2 size={20} aria-hidden="true" />
        </button>
        <button type="button" className={PRIMARY} disabled={!lines.length} onClick={() => setScreen("pay")}>
          Kassieren · {formatEuro(total)}
        </button>
      </footer>
    </Screen>
  );
}

function NameForm({ event, initial, onSave, onBack }) {
  const [name, setName] = useState(initial);
  return (
    <Screen>
      <TopBar title={event.name} subtitle={event.club} onBack={onBack} />
      <form className="p-4 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
        <label htmlFor="fest-name" className="font-medium">Wie heißt du?</label>
        <input id="fest-name" autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" style={{ margin: 0, fontSize: 18, minHeight: 52 }} />
        <p className="text-sm text-slate-500 dark:text-slate-400 m-0">Unter diesem Namen werden deine Einnahmen abgerechnet.</p>
        <button type="submit" className={PRIMARY} disabled={!name.trim()}>Weiter</button>
      </form>
    </Screen>
  );
}

const AgeHint = ({ age }) => (age > 0
  ? <p role="alert" className="m-3 mb-0 p-3 rounded-xl bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200 font-semibold text-center">Ab {age} Jahren: bitte Alter prüfen</p>
  : null);

function Pay({ lines, total, ageLimit, onChange, onBack, onPay, cardTypes, startCard, cardStatus, cancelCard }) {
  const [given, setGiven] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  // Übliche Scheine, die für den Betrag reichen
  const notes = [5, 10, 20, 50, 100].filter((n) => n > total).slice(0, 4);

  const [choose, setChoose] = useState(false); // Terminal oder QR-Code
  const [card, setCard] = useState(null); // laufende SumUp-Zahlung: { type, id, qr, paid }

  const pay = async (payment, checkoutId) => {
    setBusy(payment);
    setError("");
    const message = await onPay(payment, checkoutId);
    if (message) { setError(message); setBusy(""); }
    return message;
  };

  const startKarte = async (type) => {
    setChoose(false);
    setBusy("karte");
    setError("");
    const data = await startCard(type);
    if (data.error) { setError(data.error); setBusy(""); return; }
    setCard({ type, id: data.checkout_id, qr: data.qr_image || null, paid: false });
  };

  const onKarte = () => {
    if (!cardTypes.length) pay("karte");
    else if (cardTypes.length === 1) startKarte(cardTypes[0]);
    else setChoose((c) => !c);
  };

  // Zahlung abbrechen. Hat der Gast schon bezahlt, wird stattdessen gebucht.
  const abortCard = async (note = "") => {
    if (!card) return;
    const res = await cancelCard(card.id);
    if (res.data?.paid) { setCard((c) => c && { ...c, paid: true }); return; }
    setCard(null);
    setBusy("");
    setError(!res.ok || res.data?.open
      ? "Die Zahlung ließ sich nicht sperren. Falls der Gast noch bezahlt, wird der Verkauf von selbst gebucht – bitte vor dem Kassieren nachsehen."
      : note);
  };
  const abortRef = useRef(abortCard);
  abortRef.current = abortCard;

  // Zahlstatus abfragen. Verbucht wird erst, wenn SumUp „bezahlt“ meldet.
  const cardId = card?.id;
  const cardPaid = card?.paid;
  const fns = useRef({});
  fns.current = { cardStatus }; // die Funktionen ändern sich bei jedem Rendern, der Timer soll nicht neu starten
  useEffect(() => {
    if (!cardId || cardPaid) return;
    const started = Date.now();
    let stop = false, running = false;
    const timer = setInterval(async () => {
      if (stop || running) return;
      if (Date.now() - started > 5 * 60 * 1000) {
        stop = true;
        abortRef.current("Zeit abgelaufen, die Zahlung wurde abgebrochen.");
        return;
      }
      running = true;
      try {
        const status = await fns.current.cardStatus(cardId);
        if (stop) return;
        if (status === "PAID") {
          stop = true;
          setCard((c) => c && { ...c, paid: true });
        } else if (status === "FAILED" || status === "EXPIRED") {
          stop = true;
          setCard(null); setBusy("");
          setError(status === "EXPIRED" ? "Die Zahlung ist abgelaufen." : "Die Zahlung hat nicht geklappt.");
        }
      } finally {
        running = false;
      }
    }, 2500);
    return () => { stop = true; clearInterval(timer); };
  }, [cardId, cardPaid]);

  // Bezahlt: Verkauf buchen. Klappt das nicht (WLAN), bleibt die Zahlung stehen und kann erneut gebucht werden.
  const [booking, setBooking] = useState(false);
  const book = async () => {
    setBooking(true);
    const message = await pay("karte", card.id);
    setBooking(false);
    if (message) setError(message);
  };
  useEffect(() => { if (cardPaid) book(); }, [cardPaid]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Screen>
      <TopBar title="Kassieren" onBack={busy ? null : onBack} />
      <AgeHint age={ageLimit} />
      {card ? (
        <main className="flex-1 p-4 flex flex-col items-center justify-center gap-4 text-center">
          <strong className="text-4xl tabular-nums">{formatEuro(total)}</strong>
          {card.paid ? (
            <>
              <p role="status" className="m-0 text-lg font-semibold text-emerald-600">Bezahlt</p>
              {error
                ? <p role="alert" className="m-0 p-3 rounded-lg bg-red-100 text-red-800 text-sm">{error}</p>
                : <p className="m-0 text-slate-500 dark:text-slate-400">Verkauf wird gespeichert…</p>}
              {error && <button type="button" className={`${PRIMARY} max-w-xs`} disabled={booking} onClick={book}>Erneut speichern</button>}
            </>
          ) : (
            <>
              {card.qr
                ? (<>
                    <img src={card.qr} alt="QR-Code zum Bezahlen" className="w-64 h-64 max-w-full bg-white p-2 rounded-xl" />
                    <p className="m-0 text-slate-500 dark:text-slate-400">Der Gast scannt den Code mit dem Handy und bezahlt.</p>
                  </>)
                : <p className="m-0 text-lg">Bitte Karte am Kartenlesegerät vorhalten.</p>}
              <p className="m-0 text-sm text-slate-500 dark:text-slate-400">Warte auf Zahlung…</p>
              <button type="button" onClick={() => abortCard()} className={`${BIG} max-w-xs bg-slate-200 dark:bg-slate-700 text-inherit`}>Abbrechen</button>
            </>
          )}
        </main>
      ) : (
      <main className="flex-1 p-4 flex flex-col gap-4">
        <ul className="list-none m-0 p-0 divide-y divide-slate-200 dark:divide-slate-800">
          {lines.map((l) => (
            <li key={l.id} className="flex items-center gap-2 py-2">
              <span className="flex-1 min-w-0">
                <span className="block break-words">{l.name}</span>
                <span className="block text-sm text-slate-500 dark:text-slate-400 tabular-nums">{formatEuro(l.price * l.amount)}</span>
              </span>
              <button type="button" aria-label={`${l.name} einmal weniger`} disabled={!!busy} onClick={() => onChange(l.id, -1)} className="w-11 h-11 p-0 flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-inherit"><Minus size={18} aria-hidden="true" /></button>
              <span className="w-8 text-center font-semibold">{l.amount}</span>
              <button type="button" aria-label={`${l.name} einmal mehr`} disabled={!!busy} onClick={() => onChange(l.id, 1)} className="w-11 h-11 p-0 flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-inherit"><Plus size={18} aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
        <div className="flex items-baseline justify-between">
          <span className="text-lg">Zu zahlen</span>
          <strong className="text-3xl tabular-nums">{formatEuro(total)}</strong>
        </div>
        {notes.length > 0 && (
          <div>
            <p className="text-sm text-slate-500 dark:text-slate-400 m-0 mb-2">Wechselgeld berechnen – gegeben:</p>
            <div className="flex gap-2">
              {notes.map((n) => (
                <button key={n} type="button" aria-pressed={given === n} onClick={() => setGiven(given === n ? null : n)}
                  className={`flex-1 min-h-11 px-1 rounded-lg border-2 text-inherit ${given === n ? "border-blue-600 bg-blue-50 dark:bg-blue-950" : "border-slate-200 dark:border-slate-700 bg-transparent"}`}>
                  {n} €
                </button>
              ))}
            </div>
            {given > total && (
              <p role="status" className="m-0 mt-3 flex items-baseline justify-between">
                <span className="text-lg">Zurück</span>
                <strong className="text-3xl tabular-nums text-emerald-600">{formatEuro((cents(given) - cents(total)) / 100)}</strong>
              </p>
            )}
          </div>
        )}
        {choose && (
          <div className="grid grid-cols-2 gap-2">
            {cardTypes.map((t) => (
              <button key={t} type="button" onClick={() => startKarte(t)} className="min-h-14 rounded-xl border-2 border-blue-600 bg-blue-50 dark:bg-blue-950 text-inherit font-semibold">
                {t === "terminal" ? "Am Kartenleser" : "QR-Code"}
              </button>
            ))}
          </div>
        )}
        {error && <p role="alert" className="m-0 p-3 rounded-lg bg-red-100 text-red-800 text-sm">{error}</p>}
      </main>
      )}
      {!card && <footer className="sticky bottom-0 grid grid-cols-2 gap-2 p-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800">
        <button type="button" disabled={!!busy} onClick={onKarte} className={`${BIG} bg-slate-200 dark:bg-slate-700 text-inherit`}>
          {busy === "karte" ? (cardTypes.length ? "Starte…" : "Speichere…") : "Karte"}
        </button>
        <button type="button" disabled={!!busy} onClick={() => pay("bar")} className={`${BIG} bg-emerald-600 text-white`}>
          {busy === "bar" ? "Speichere…" : "Bar"}
        </button>
      </footer>}
    </Screen>
  );
}

function MyTill({ api, cashier, onBack, onRename, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(null); // Verkauf, dessen Storno noch bestätigt werden muss

  const load = useCallback(async () => {
    const res = await api(`/fest-api/sales?cashier=${encodeURIComponent(cashier)}`);
    if (res.ok) { setData(res.data); setError(""); }
    else setError("Keine Verbindung.");
  }, [api, cashier]);
  useEffect(() => { load(); }, [load]);

  const voidSale = async (sale) => {
    const res = await api(`/fest-api/sales/${sale.id}/void`, { cashier });
    setAsking(null);
    if (res.ok) { load(); onChanged(); }
    else setError(res.data.detail || "Stornieren hat nicht geklappt.");
  };

  return (
    <Screen>
      <TopBar title="Meine Kasse" subtitle={cashier} onBack={onBack}
        right={<button type="button" onClick={onRename} className="min-h-11 px-3 rounded-lg bg-transparent text-blue-600 dark:text-blue-400">Name ändern</button>} />
      <main className="p-4 flex flex-col gap-4">
        {error && <p role="alert" className="m-0 p-3 rounded-lg bg-red-100 text-red-800 text-sm">{error}</p>}
        {data && (
          <>
            <div className="grid grid-cols-2 gap-2">
              {[["Bar eingenommen", data.bar], ["Mit Karte", data.karte]].map(([label, value]) => (
                <div key={label} className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800">
                  <div className="text-xs text-slate-500 dark:text-slate-400">{label}</div>
                  <div className="text-2xl font-bold tabular-nums">{formatEuro(value)}</div>
                </div>
              ))}
            </div>
            <ul className="list-none m-0 p-0 divide-y divide-slate-200 dark:divide-slate-800">
              {data.sales.map((s) => (
                <li key={s.id} className="py-3">
                  <div className={`flex gap-2 ${s.voided ? "line-through opacity-50" : ""}`}>
                    <span className="text-sm text-slate-500 tabular-nums">{new Date(s.time).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}</span>
                    <span className="flex-1 min-w-0 text-sm break-words">{s.lines.map((l) => `${l.amount}× ${l.name}`).join(", ")}</span>
                    <span className="font-semibold tabular-nums whitespace-nowrap">{formatEuro(s.total)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-1">
                    <span className="text-xs text-slate-500">{s.voided ? "Storniert" : s.payment === "bar" ? "Bar" : "Karte"}</span>
                    {!s.voided && (asking === s.id ? (
                      <span className="flex gap-2">
                        <button type="button" onClick={() => setAsking(null)} className="min-h-11 px-3 rounded-lg bg-slate-100 dark:bg-slate-800 text-inherit text-sm">Behalten</button>
                        <button type="button" onClick={() => voidSale(s)} className="min-h-11 px-3 rounded-lg bg-red-600 text-white text-sm">Wirklich stornieren</button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => setAsking(s.id)} className="min-h-11 px-3 rounded-lg bg-transparent text-red-600 text-sm">Stornieren</button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
            {!data.sales.length && <p className="text-center text-slate-500">Noch keine Verkäufe.</p>}
          </>
        )}
      </main>
    </Screen>
  );
}
