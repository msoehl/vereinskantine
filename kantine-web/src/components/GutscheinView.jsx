/* Gutschein-Terminal (/gutschein): verkaufen (Art wählen, Angaben erfassen, bezahlen, drucken) und einlösen. */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivationScreen, Flash, MemberPicker, Message, S, T, btn, euro,
  useIdleReset, useKasseToken, useSettings,
} from "./terminal/common";
import { readQrCode } from "../lib/qr";

const EMPTY_FORM = { buyer_name: "", buyer_firstname: "", buyer_lastname: "", recipient_name: "", guest_name: "", street: "", zipcode: "", town: "", phone: "", email: "", recipient_email: "" };
const FIELDS = [
  ["buyer_name", "Käufer *", "text"], ["recipient_name", "Beschenkte Person", "text"], ["guest_name", "Name des Fluggasts", "text"],
  ["street", "Straße", "text"], ["zipcode", "PLZ", "text"], ["town", "Ort", "text"], ["phone", "Telefon", "tel"], ["email", "E-Mail des Käufers", "email"],
  ["recipient_email", "E-Mail der beschenkten Person", "email"],
];
// Vereinsflieger führt Vor- und Nachname getrennt
const SPLIT_FIELDS = [["buyer_firstname", "Vorname Käufer", "text"], ["buyer_lastname", "Nachname Käufer *", "text"], ...FIELDS.slice(1)];
const LIMITS = { zipcode: 10, town: 80, buyer_firstname: 60, buyer_lastname: 60, phone: 50, email: 200, recipient_email: 200 };
const PAY_TIMEOUT_MS = 180000;
// Minutenpreis: Der Wert ist Flugminuten × Preis pro Minute (der Server rechnet nach)
const MINUTES_FIELD = "Flugminuten";
const minutesOf = (extra) => {
  const text = String(extra[MINUTES_FIELD] || "").trim();
  return /^\d+$/.test(text) && +text >= 1 && +text <= 600 ? +text : null;
};
// Höhenpreis: Grundpreis bis zur Grundhöhe, darüber je angefangene 100 m ein Zuschlag
const HEIGHT_FIELD = "Ausklinkhöhe";
const heightOf = (extra) => {
  const m = String(extra[HEIGHT_FIELD] || "").trim().match(/^(\d{1,4})\s*m?$/i);
  return m && +m[1] >= 1 && +m[1] <= 3000 ? +m[1] : null;
};
const totalOf = (type, extra) => {
  if (type.per_minute) return Math.round((minutesOf(extra) || 0) * type.price * 100) / 100;
  if (type.height_pricing) {
    const over = Math.max(0, (heightOf(extra) || 0) - type.height_base);
    return Math.round((type.price + Math.ceil(over / 100) * type.height_step) * 100) / 100;
  }
  return type.price;
};
const pricingNote = (type) => (type.height_pricing
  ? `${euro(type.price)} bis ${type.height_base} m, darüber ${euro(type.height_step)} je angefangene 100 m`
  : "");
// Foto-Knopf nur auf Handys und Tablets, die Kasse selbst hat keine Kamera
const HAS_CAMERA = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const day = (ts) => new Date(ts).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });

const detail = async (res, fallback) => {
  const body = await res.json().catch(() => ({}));
  return typeof body.detail === "string" ? body.detail : fallback;
};

export default function GutscheinView() {
  const { api, missing, activate, error } = useKasseToken();
  const [settings, reloadSettings] = useSettings(!missing);
  const [users, setUsers] = useState([]);
  const [type, setType] = useState(null);       // gewählte Gutscheinart
  const [form, setForm] = useState(EMPTY_FORM);
  const [extra, setExtra] = useState({});
  const [cash, setCash] = useState(false);      // Barzahlung wird bestätigt
  const [pay, setPay] = useState(null);         // SumUp: { type, checkoutId, qrImage, error }
  const [issued, setIssued] = useState(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null);
  const [code, setCode] = useState("");          // eingegebener oder gescannter Gutscheincode
  const [found, setFound] = useState(null);      // Gutschein, der gerade eingelöst werden soll

  const enabled = settings?.voucher_enabled === true;
  const splitName = !!(settings?.vereinsflieger_enabled && settings?.voucher_export_enabled);

  useEffect(() => {
    if (missing || !enabled || (!cash && !found)) return;
    api("/users").then((r) => (r.ok ? r.json() : null)).then((d) => d && setUsers(d)).catch(() => {});
  }, [missing, enabled, cash, found, api]);

  const reset = useCallback(() => {
    setType(null);
    setForm(EMPTY_FORM);
    setExtra({});
    setCash(false);
    setPay(null);
    setIssued(null);
    setBusy(false);
    setFlash(null);
    setCode("");
    setFound(null);
    reloadSettings();
  }, [reloadSettings]);

  // Während eine Zahlung läuft, nicht zurücksetzen
  useIdleReset(!!(type || issued || code || found) && !pay?.checkoutId, reset);

  const payload = () => ({ voucher_type: type.name, extra, ...form });

  const formError = () => {
    const missingField = (type.fields || []).find((f) => !String(extra[f] || "").trim());
    if (missingField) return `Bitte angeben: ${missingField}`;
    if (type.per_minute && !minutesOf(extra)) return `${MINUTES_FIELD}: bitte eine ganze Zahl von 1 bis 600 eingeben.`;
    if (type.height_pricing && !heightOf(extra)) return `${HEIGHT_FIELD}: bitte die Höhe in Metern eingeben (1 bis 3000).`;
    if (splitName && !form.buyer_lastname.trim()) return "Bitte den Nachnamen des Käufers eingeben.";
    if (!splitName && !form.buyer_name.trim()) return "Bitte den Namen des Käufers eingeben.";
    const bad = ["email", "recipient_email"].find((k) => form[k].trim() && !/^[^@\s,;<>"]+@[^@\s,;<>"]+\.[^@\s,;<>"]+$/.test(form[k].trim()));
    return bad ? "Bitte die E-Mail-Adresse prüfen." : "";
  };

  const guard = (next) => {
    const problem = formError();
    setFlash(problem ? { ok: false, text: problem } : null);
    if (!problem) next();
  };

  const sellCash = async (member) => {
    setBusy(true);
    try {
      const res = await api("/vouchers", {
        method: "POST",
        body: JSON.stringify({
          ...payload(),
          seller_user_id: member.rfid ? null : member.id, seller_pin: member.pin, seller_rfid: member.rfid,
        }),
      });
      if (res.ok) {
        setIssued(await res.json());
        setCash(false);
        setType(null);
        setForm(EMPTY_FORM);
        setExtra({});
      } else {
        setFlash({ ok: false, text: await detail(res, "Verkauf fehlgeschlagen") });
      }
    } catch {
      setFlash({ ok: false, text: "Keine Verbindung zum Server" });
    } finally {
      setBusy(false);
    }
  };

  const check = async (value) => {
    if (!value.trim()) { setFlash({ ok: false, text: "Bitte den Gutscheincode eingeben." }); return; }
    setBusy(true);
    setFlash(null);
    try {
      const res = await api("/vouchers/lookup", { method: "POST", body: JSON.stringify({ code: value }) });
      if (!res.ok) { setFlash({ ok: false, text: await detail(res, "Gutschein konnte nicht geprüft werden") }); return; }
      const v = await res.json();
      if (v.redeemed_at) setFlash({ ok: false, text: `${v.code} wurde schon am ${day(v.redeemed_at)} eingelöst.` });
      else setFound(v);
    } catch {
      setFlash({ ok: false, text: "Keine Verbindung zum Server" });
    } finally {
      setBusy(false);
    }
  };

  const photo = async (input) => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    const text = (await readQrCode(file).catch(() => "")).trim();
    if (!text) { setFlash({ ok: false, text: "Kein QR-Code erkannt. Bitte näher herangehen und erneut fotografieren." }); return; }
    setCode(text);
    check(text);
  };

  const redeem = async (member) => {
    setBusy(true);
    try {
      const res = await api("/vouchers/redeem", {
        method: "POST",
        body: JSON.stringify({
          code: found.code,
          seller_user_id: member.rfid ? null : member.id, seller_pin: member.pin, seller_rfid: member.rfid,
        }),
      });
      if (res.ok) {
        setFlash({ ok: true, text: `Gutschein ${found.code} eingelöst.` });
        setFound(null);
        setCode("");
      } else {
        setFlash({ ok: false, text: await detail(res, "Einlösen fehlgeschlagen") });
        setFound(null);
      }
    } catch {
      setFlash({ ok: false, text: "Keine Verbindung zum Server" });
    } finally {
      setBusy(false);
    }
  };

  const startCard = async (ptype) => {
    setBusy(true);
    setPay({ type: ptype, checkoutId: null, qrImage: null, error: "" });
    try {
      const res = await api("/vouchers/checkout", { method: "POST", body: JSON.stringify({ ...payload(), type: ptype }) });
      if (!res.ok) {
        const text = await detail(res, "SumUp-Fehler");
        setPay({ type: ptype, checkoutId: null, qrImage: null, error: text });
        return;
      }
      const data = await res.json();
      setPay({ type: ptype, checkoutId: data.checkout_id, qrImage: data.qr_image || null, error: "" });
    } catch {
      setPay({ type: ptype, checkoutId: null, qrImage: null, error: "Keine Verbindung zum Server" });
    } finally {
      setBusy(false);
    }
  };

  const terminate = useCallback(() => {
    api("/sumup/terminal/terminate", { method: "POST" }).catch(() => {});
  }, [api]);

  // QR-Code bei SumUp sperren. `paid`: schon bezahlt, die Abfrage holt gleich den Gutschein.
  const lockQr = useCallback(async (id) => {
    try {
      const res = await api(`/vouchers/checkout/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      return res.ok ? await res.json() : { open: true };
    } catch {
      return { open: true };
    }
  }, [api]);

  const STILL_OPEN = "Der QR-Code ließ sich nicht sperren. Bezahlt der Gast noch, entsteht der Gutschein trotzdem – bitte vor einem neuen Verkauf im Admin-Panel nachsehen.";

  const cancelCard = async () => {
    if (pay?.type === "terminal" && pay.checkoutId) terminate();
    if (pay?.type !== "web" || !pay.checkoutId) { setPay(null); return; }
    setBusy(true);
    const result = await lockQr(pay.checkoutId);
    setBusy(false);
    if (result.paid) return;
    setPay(result.open ? { type: "web", checkoutId: null, qrImage: null, error: STILL_OPEN } : null);
  };

  /* Zahlstatus abfragen. Den Gutschein legt der Server an, sobald SumUp „bezahlt“ meldet. */
  const checkoutId = pay?.checkoutId;
  const payType = pay?.type;
  useEffect(() => {
    if (!checkoutId) return;
    const started = Date.now();
    let done = false, running = false;
    let since = started;
    const fail = (text) => setPay({ type: payType, checkoutId: null, qrImage: null, error: text });
    const timer = setInterval(async () => {
      if (done || running) return;
      if (Date.now() - since > PAY_TIMEOUT_MS) {
        if (payType === "terminal") {
          done = true;
          terminate();
          fail("Zeit abgelaufen. Falls schon bezahlt wurde, erscheint der Gutschein im Admin-Panel.");
          return;
        }
        running = true;
        const result = await lockQr(checkoutId);
        running = false;
        if (done) return;
        if (result.paid) { since = Date.now(); return; } // weiter abfragen, der Gutschein ist da
        done = true;
        fail(result.open ? STILL_OPEN : "Zeit abgelaufen, der QR-Code wurde gesperrt.");
        return;
      }
      running = true;
      try {
        const res = await api(`/vouchers/checkout/${encodeURIComponent(checkoutId)}/status`);
        if (done || !res.ok) return;
        const data = await res.json();
        if (done) return;
        if (data.status === "PAID" && data.voucher) {
          done = true;
          setIssued(data.voucher);
          setPay(null);
          setType(null);
          setForm(EMPTY_FORM);
          setExtra({});
        } else if (data.status === "FAILED" || data.status === "EXPIRED") {
          done = true;
          fail(data.status === "EXPIRED" ? "Zahlung abgelaufen." : "Zahlung fehlgeschlagen.");
        }
      } catch {
        /* nächster Versuch */
      } finally {
        running = false;
      }
    }, 2500);
    return () => { done = true; clearInterval(timer); };
  }, [checkoutId, payType, api, terminate, lockQr]);

  if (missing) return <ActivationScreen title="Gutscheinverkauf aktivieren" error={error} onActivate={activate} />;
  if (!settings) return <Message>Lade…</Message>;
  if (!enabled && !issued) return <Message>Gutscheine sind nicht aktiviert (Admin-Panel → Einstellungen → Funktionen).</Message>;

  const types = settings.voucher_types || [];
  const sumup = settings.sumup_enabled;

  return (
    <div style={S.page}>
      <div style={S.inner}>
        <Flash flash={flash} onClose={() => setFlash(null)} />
        <h1 style={{ margin: "0 0 12px", fontSize: 20 }}>Gutscheine · {settings.club_name}</h1>

        {issued ? (
          <Issued voucher={issued} api={api} onDone={reset} />
        ) : !type ? (
          <>
          <section style={S.card}>
            <h2 style={S.h}>Gutschein verkaufen</h2>
            <div style={{ ...S.grid, gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
              {types.map((t) => (
                <button key={t.name} type="button" style={{ ...btn(false), minHeight: 84 }}
                  onClick={() => { setForm(EMPTY_FORM); setExtra({}); setType(t); }}>
                  {t.name}
                  <div style={{ fontSize: 20, marginTop: 4 }}>{t.height_pricing ? "ab " : ""}{euro(t.price)}{t.per_minute ? " / Min." : ""}</div>
                </button>
              ))}
            </div>
            {types.length === 0 && <p style={S.hint}>Noch keine Gutscheinarten. Bitte im Admin-Panel unter „Gutscheine“ anlegen.</p>}
          </section>
          <form style={{ ...S.card, marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); check(code); }} noValidate>
            <h2 style={S.h}>Gutschein einlösen</h2>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "stretch" }}>
              <input style={{ ...S.input, flex: "3 1 200px", width: "auto", margin: 0 }} aria-label="Gutscheincode" placeholder="Code, z. B. GS-ABCD2345"
                maxLength={40} autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} />
              <button type="submit" style={{ ...btn(true), flex: "1 1 120px" }} disabled={busy}>Prüfen</button>
              {HAS_CAMERA && (
                <label style={{ ...btn(false), flex: "1 1 160px", display: "flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box" }}>
                  QR-Code scannen
                  <input type="file" accept="image/*" capture="environment" aria-label="QR-Code fotografieren" className="sr-only" onChange={(e) => photo(e.target)} />
                </label>
              )}
            </div>
          </form>
          </>
        ) : (
          <form style={S.card} onSubmit={(e) => e.preventDefault()} noValidate>
            <h2 style={S.h}>{type.name} · {type.per_minute ? `${euro(type.price)} pro Minute` : euro(type.price)}</h2>
            {(type.per_minute || type.height_pricing) && (
              <p style={{ ...S.hint, margin: "0 0 8px", fontSize: 18 }}>
                {(type.per_minute ? minutesOf(extra) : heightOf(extra))
                  ? <>Gesamtpreis: <strong>{euro(totalOf(type, extra))}</strong></>
                  : `Gesamtpreis: bitte ${type.per_minute ? "die Flugminuten" : "die Ausklinkhöhe"} eingeben`}
                {type.height_pricing && <span style={{ display: "block", fontSize: 14 }}>{pricingNote(type)}</span>}
              </p>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
              {(type.fields || []).map((f) => (
                <label key={f}>
                  <span style={S.label}>{f} *</span>
                  <input style={S.input} maxLength={60} value={extra[f] || ""} onChange={(e) => setExtra((v) => ({ ...v, [f]: e.target.value }))} />
                </label>
              ))}
              {(splitName ? SPLIT_FIELDS : FIELDS).map(([name, label, inputType]) => (
                <label key={name}>
                  <span style={S.label}>{label}</span>
                  <input style={S.input} type={inputType} maxLength={LIMITS[name] || 120} autoComplete="off"
                    value={form[name]} onChange={(e) => setForm((v) => ({ ...v, [name]: e.target.value }))} />
                </label>
              ))}
            </div>
            <p style={{ ...S.hint, margin: "10px 0" }}>E-Mail-Adressen werden nur für den Versand des Gutscheins verwendet.</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" style={{ ...btn(false), flex: "1 1 120px" }} onClick={reset}>Abbrechen</button>
              <button type="button" style={{ ...btn(true, T.green), flex: "2 1 160px" }} disabled={busy} onClick={() => guard(() => setCash(true))}>Bar bezahlen</button>
              {sumup && settings.sumup_terminal_enabled && (
                <button type="button" style={{ ...btn(true), flex: "2 1 160px" }} disabled={busy} onClick={() => guard(() => startCard("terminal"))}>Karte (SumUp-Terminal)</button>
              )}
              {sumup && settings.sumup_checkout_enabled && (
                <button type="button" style={{ ...btn(true), flex: "2 1 160px" }} disabled={busy} onClick={() => guard(() => startCard("web"))}>QR-Code (SumUp)</button>
              )}
            </div>
          </form>
        )}
      </div>

      {cash && type && (
        <div style={S.overlay}>
          <div role="dialog" aria-modal="true" aria-label="Barzahlung bestätigen" style={{ ...S.dialog, maxWidth: 440 }}>
            <h3 style={{ margin: "0 0 4px" }}>{euro(totalOf(type, extra))} bar erhalten?</h3>
            <p style={S.hint}>Ein Mitglied bestätigt den Empfang des Geldes. Der Name wird beim Gutschein gespeichert.</p>
            {busy ? <p style={S.hint}>Gutschein wird angelegt…</p>
              : <MemberPicker api={api} users={users} rfidEnabled={!!settings.rfid_enabled} onMember={sellCash} />}
            <button type="button" style={{ ...btn(false), width: "100%", marginTop: 12 }} disabled={busy} onClick={() => setCash(false)}>Zurück</button>
          </div>
        </div>
      )}

      {found && (
        <div style={S.overlay}>
          <div role="dialog" aria-modal="true" aria-label="Gutschein einlösen" style={{ ...S.dialog, maxWidth: 440, maxHeight: "calc(100dvh - 24px)", overflowY: "auto" }}>
            <h3 style={{ margin: "0 0 4px" }}>{found.product_name} · {euro(found.value)}</h3>
            <p style={{ ...S.hint, margin: "0 0 4px" }}>
              {[found.code, `Käufer: ${found.buyer_name}`, found.recipient_name && `für ${found.recipient_name}`, found.guest_name && `Fluggast: ${found.guest_name}`,
                ...found.extra.map((e) => `${e.label}: ${e.value}`)].filter(Boolean).join(" · ")}
            </p>
            {found.valid_until && new Date(`${found.valid_until}T23:59:59`) < new Date()
              ? <p role="alert" style={{ color: "#f87171", fontWeight: 700 }}>Abgelaufen seit {day(found.valid_until)}</p>
              : <p style={{ ...S.hint, margin: "0 0 4px" }}>{found.valid_until ? `Gültig bis ${day(found.valid_until)}` : "Ohne Ablaufdatum"}</p>}
            <p style={S.hint}>Zum Einlösen bestätigt ein Mitglied. Das lässt sich nicht rückgängig machen.</p>
            {busy ? <p style={S.hint}>Wird eingelöst…</p>
              : <MemberPicker api={api} users={users} rfidEnabled={!!settings.rfid_enabled} onMember={redeem} />}
            <button type="button" style={{ ...btn(false), width: "100%", marginTop: 12 }} disabled={busy} onClick={() => setFound(null)}>Zurück</button>
          </div>
        </div>
      )}

      {pay && (
        <div style={S.overlay}>
          <div role="dialog" aria-modal="true" aria-label="Kartenzahlung" style={{ ...S.dialog, maxWidth: 360, textAlign: "center" }}>
            <h3 style={{ margin: "0 0 8px" }}>{type ? euro(totalOf(type, extra)) : ""}</h3>
            {pay.error ? (
              <p role="alert" style={{ color: "#f87171" }}>{pay.error}</p>
            ) : pay.type === "web" && pay.qrImage ? (
              <>
                <p style={S.hint}>QR-Code mit dem Handy scannen und bezahlen</p>
                <img src={pay.qrImage} alt="QR-Code für die Zahlung" style={{ display: "block", margin: "0 auto", width: "min(220px, 45dvh)", height: "auto", background: "#fff", borderRadius: 8 }} />
              </>
            ) : (
              <p style={S.hint}>{pay.checkoutId ? "Bitte am SumUp-Terminal bezahlen …" : "Zahlung wird vorbereitet …"}</p>
            )}
            <button type="button" style={{ ...btn(false), width: "100%", marginTop: 8 }} disabled={busy} onClick={cancelCard}>
              {pay.error ? "Zurück" : "Zahlung abbrechen"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* Fertiger Gutschein: Vorschau, Drucken, PDF speichern */
function Issued({ voucher, api, onDone }) {
  const [image, setImage] = useState("");
  const [pdf, setPdf] = useState("");
  const [failed, setFailed] = useState(false);
  const urls = useRef([]);

  useEffect(() => {
    let active = true;
    const load = async (format, apply) => {
      try {
        const res = await api(`/vouchers/${voucher.id}/render?format=${format}&key=${encodeURIComponent(voucher.render_key)}`);
        if (!res.ok) throw new Error();
        const url = URL.createObjectURL(await res.blob());
        if (!active) { URL.revokeObjectURL(url); return; }
        urls.current.push(url);
        apply(url);
      } catch {
        if (active) setFailed(true);
      }
    };
    load("png", setImage);
    load("pdf", setPdf);
    return () => {
      active = false;
      urls.current.forEach((u) => URL.revokeObjectURL(u));
      urls.current = [];
    };
  }, [voucher.id, voucher.render_key, api]);

  const mails = [voucher.email, voucher.recipient_email].filter(Boolean);

  return (
    <section style={{ ...S.card, textAlign: "center" }}>
      <style>{`@media print {
        body * { visibility: hidden; }
        #voucher-print { visibility: visible; position: fixed; left: 0; top: 0; width: 100%; max-height: 100%; object-fit: contain; }
        @page { margin: 8mm; }
      }`}</style>
      <h2 style={S.h}>Gutschein angelegt</h2>
      <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: 2 }} data-testid="voucher-code">{voucher.code}</div>
      <p style={S.hint}>{voucher.product_name} · {euro(voucher.value)} · {voucher.buyer_name}</p>
      {image && <img id="voucher-print" src={image} alt={`Gutschein ${voucher.code}`}
        style={{ display: "block", margin: "0 auto", maxWidth: "100%", maxHeight: "45dvh", borderRadius: 8, background: "#fff" }} />}
      {!image && !failed && <p style={S.hint}>Vorschau wird erstellt…</p>}
      {failed && <p role="alert" style={{ color: "#f87171" }}>Die Vorschau konnte nicht geladen werden. Der Gutschein ist im Admin-Panel gespeichert.</p>}
      {mails.length > 0 && <p style={{ ...S.hint, marginTop: 8 }}>Bei eingerichtetem Mailversand geht er an {mails.join(" und ")}.</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
        <button type="button" style={{ ...btn(true, T.green), flex: "1 1 140px", opacity: image ? 1 : 0.45 }} disabled={!image} onClick={() => window.print()}>Drucken</button>
        {pdf && (
          <a href={pdf} download={`Gutschein-${voucher.code}.pdf`}
            style={{ ...btn(true), flex: "1 1 140px", display: "flex", alignItems: "center", justifyContent: "center", textDecoration: "none", boxSizing: "border-box" }}>
            PDF speichern
          </a>
        )}
        <button type="button" style={{ ...btn(false), flex: "1 1 140px" }} onClick={onDone}>Fertig</button>
      </div>
    </section>
  );
}
