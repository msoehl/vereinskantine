import { useEffect, useState } from "react";
import { useAuth } from "../AuthContext";
import { SectionCard } from "./ui/section-card";
import { Button } from "./ui/button";
import { FieldLabel } from "./ui/field";
import { apiError } from "./ui/list-helpers";
import ToggleSwitch from "./ToggleSwitch";

/* ── E-Mail-Versand ─────────────────────────────────────────────────── */

const SMTP_EMPTY = { SMTP_HOST: "", SMTP_PORT: "", SMTP_SECURITY: "starttls", SMTP_USER: "", SMTP_PASSWORD: "", SMTP_FROM: "" };

export function MailSettings({ showToast, onSaved }) {
  const authFetch = useAuth();
  const [smtp, setSmtp] = useState(null); // erst nach dem Laden bearbeitbar, sonst überschreibt die Antwort Getipptes
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    authFetch("/env").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d) setSmtp(Object.fromEntries(Object.keys(SMTP_EMPTY).map((k) => [k, d[k] || SMTP_EMPTY[k]])));
      else showToast("Mail-Einstellungen konnten nicht geladen werden.", "error");
    }).catch(() => showToast("Keine Verbindung zum Server.", "error"));
  }, []);

  if (!smtp) return null;

  const field = (key, label, props = {}) => (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <input aria-label={label} style={{ width: "100%", margin: 0 }} value={smtp[key]} onChange={(e) => setSmtp({ ...smtp, [key]: e.target.value })} {...props} />
    </div>
  );

  const save = async (e) => {
    e.preventDefault();
    const res = await authFetch("/env", { method: "POST", body: JSON.stringify(smtp) });
    if (res.ok) { showToast("Mail-Einstellungen gespeichert."); onSaved?.(); }
    else showToast(await apiError(res, "Speichern fehlgeschlagen."), "error");
  };

  const test = async () => {
    setBusy(true);
    const res = await authFetch("/admin/smtp/test", { method: "POST", body: JSON.stringify({ to: testTo.trim() }) });
    setBusy(false);
    if (res.ok) showToast("Testmail gesendet.");
    else showToast(await apiError(res, "Testmail fehlgeschlagen."), "error");
  };

  return (
    <>
      <SectionCard title="E-Mail-Versand" description="E-Mail-Konto des Vereins für Gutscheine, Benachrichtigungen, Backup und Monatsbericht.">
        <form onSubmit={save} noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
            {field("SMTP_HOST", "SMTP-Server", { placeholder: "smtp.mein-verein.de" })}
            <div>
              <FieldLabel>Verschlüsselung</FieldLabel>
              <select aria-label="Verschlüsselung" style={{ width: "100%", margin: 0 }} value={smtp.SMTP_SECURITY} onChange={(e) => setSmtp({ ...smtp, SMTP_SECURITY: e.target.value })}>
                <option value="starttls">STARTTLS (Port 587)</option>
                <option value="ssl">SSL/TLS (Port 465)</option>
                <option value="none">Keine (Port 25)</option>
              </select>
            </div>
            {field("SMTP_PORT", "Port", { inputMode: "numeric", placeholder: "leer = Standard" })}
            {field("SMTP_FROM", "Absenderadresse", { type: "email", placeholder: "kasse@mein-verein.de" })}
            {field("SMTP_USER", "Benutzername", { autoComplete: "off" })}
            {field("SMTP_PASSWORD", "Passwort", { type: "password", autoComplete: "new-password", onFocus: (e) => e.target.select() })}
          </div>
          <div className="mt-4"><Button type="submit">Speichern</Button></div>
        </form>
      </SectionCard>
      <SectionCard title="Testmail" description="Erst speichern, dann testen.">
        <div className="flex gap-2 flex-wrap items-center">
          <input type="email" aria-label="Empfänger der Testmail" placeholder="deine@adresse.de" style={{ margin: 0 }} value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          <Button variant="secondary" disabled={busy || !testTo.includes("@")} onClick={test}>{busy ? "Sende…" : "Testmail senden"}</Button>
        </div>
      </SectionCard>
    </>
  );
}

/* ── E-Mails an Mitglieder ──────────────────────────────────────────── */

export function MemberMailSettings({ showToast, refresh }) {
  const authFetch = useAuth();
  const [data, setData] = useState(null);
  const [threshold, setThreshold] = useState("");

  useEffect(() => {
    authFetch("/admin/notifications").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d) return;
      setData(d);
      setThreshold((typed) => typed || String(d.threshold));
    }).catch(() => {});
  }, [refresh]);

  if (!data) return null;

  const save = async (change) => {
    const body = { lowbalance: data.lowbalance, statement: data.statement, dispute: data.dispute, ...change, threshold: Number(String(threshold).replace(",", ".") || NaN) };
    const res = await authFetch("/admin/notifications", { method: "POST", body: JSON.stringify(body) });
    if (!res.ok) { showToast(await apiError(res, "Speichern fehlgeschlagen."), "error"); return; }
    const d = await res.json();
    setData(d);
    setThreshold(String(d.threshold));
    showToast("Benachrichtigungen gespeichert.");
  };

  return (
    <>
    <SectionCard title="E-Mails an Mitglieder" description="Jede Benachrichtigung lässt sich einzeln einschalten. Je Mitglied abwählbar unter Benutzer.">
      <div className="flex flex-col gap-3 max-w-md">
        {!data.mail_ready && <p role="status" className="text-sm m-0" style={{ color: "var(--warn-text)" }}>Erst den E-Mail-Versand einrichten und speichern.</p>}
        <p className="text-sm m-0 text-slate-500 dark:text-slate-400">
          {data.with_email} von {data.members} Mitgliedern {data.with_email === 1 ? "hat" : "haben"} eine E-Mail-Adresse. Eintragen unter Benutzer oder per CSV-Import mit einer Spalte „E-Mail“.
        </p>
        {data.balance_enabled && (
          <>
            <ToggleSwitch checked={data.lowbalance} onChange={() => save({ lowbalance: !data.lowbalance })}>Warnung bei knappem Guthaben</ToggleSwitch>
            <div>
              <FieldLabel>Warnen, sobald das Guthaben unter diesem Betrag liegt (€)</FieldLabel>
              <div className="flex gap-2 items-center">
                <input type="number" step="0.5" aria-label="Warngrenze in Euro" style={{ margin: 0, width: 120 }} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
                <Button size="sm" className="shrink-0" onClick={() => save({})}>Speichern</Button>
              </div>
              {data.below > 0 && <p className="text-xs text-slate-400 mt-1 mb-0">{data.below === 1 ? "1 Mitglied mit E-Mail liegt" : `${data.below} Mitglieder mit E-Mail liegen`} gerade darunter.</p>}
            </div>
          </>
        )}
        <ToggleSwitch checked={data.statement} onChange={() => save({ statement: !data.statement })}>Monatlicher Kontoauszug</ToggleSwitch>
        <p className="text-xs text-slate-400 m-0 -mt-2">Anfang des Monats an alle, die im Vormonat gekauft oder aufgeladen haben.</p>
        {data.error && <p role="alert" className="text-sm text-red-500 m-0">Letzter Versand fehlgeschlagen: {data.error}</p>}
      </div>
    </SectionCard>
    <SectionCard title="Beanstandungen" description="E-Mail, sobald ein Mitglied unter „Mein Konto“ eine Buchung beanstandet.">
      <div className="flex flex-col gap-3 max-w-md">
        <ToggleSwitch checked={data.dispute} onChange={() => save({ dispute: !data.dispute })}>Bei Beanstandung benachrichtigen</ToggleSwitch>
        <p className="text-xs text-slate-400 m-0 -mt-2">
          {data.dispute_recipients.length
            ? `Geht an ${data.dispute_recipients.join(", ")}.`
            : "Noch kein Empfänger: Trage unter Benutzer bei einem Verwalter eine E-Mail-Adresse ein."}
        </p>
      </div>
    </SectionCard>
    </>
  );
}

/* ── Monatsbericht ──────────────────────────────────────────────────── */

export function ReportSettings({ showToast, refresh, sendOnly = false }) {
  const authFetch = useAuth();
  const [report, setReport] = useState(null);
  const [email, setEmail] = useState("");
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    authFetch("/report").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d) return;
      setReport(d);
      // beim erneuten Laden (nach dem Speichern der Mail-Daten) Getipptes behalten
      setEmail((typed) => typed || d.email);
      setMonth((chosen) => chosen || d.default_month);
    }).catch(() => {});
  }, [refresh]);

  if (!report) return null;

  const save = async (enabled) => {
    const res = await authFetch("/report", { method: "POST", body: JSON.stringify({ enabled, email }) });
    if (!res.ok) { showToast(await apiError(res, "Speichern fehlgeschlagen."), "error"); return false; }
    const d = await res.json();
    setReport(d);
    setEmail(d.email);
    showToast("Monatsbericht gespeichert.");
    return true;
  };

  const send = async () => {
    setBusy(true);
    // Zuerst speichern, damit an die gerade eingetippte Adresse gesendet wird
    if (email.trim() === report.email || (await save(report.enabled))) {
      const res = await authFetch("/report/send", { method: "POST", body: JSON.stringify({ month }) });
      if (res.ok) showToast(`Bericht gesendet an ${(await res.json()).sent_to.join(", ")}.`);
      else showToast(await apiError(res, "Versand fehlgeschlagen."), "error");
    }
    setBusy(false);
  };

  return (
    <SectionCard title="Monatsbericht" description="Umsatz, Tankbelege und Gutscheine des Vormonats, automatisch Anfang jedes Monats per E-Mail.">
      <div className="flex flex-col gap-3 max-w-md">
        {!report.mail_ready && <p role="status" className="text-sm m-0" style={{ color: "var(--warn-text)" }}>Erst den E-Mail-Versand einrichten und speichern.</p>}
        {sendOnly && <p className="text-sm m-0 text-slate-500 dark:text-slate-400">{report.email ? `Empfänger: ${report.email}` : "Ein Administrator muss erst die Empfänger eintragen."}</p>}
        {!sendOnly && <ToggleSwitch checked={report.enabled} onChange={() => save(!report.enabled)}>Monatlich automatisch senden</ToggleSwitch>}
        {!sendOnly && <div>
          <FieldLabel>Empfänger (mehrere mit Komma trennen)</FieldLabel>
          <div className="flex gap-2 items-center">
            <input aria-label="Empfänger des Monatsberichts" placeholder="vorstand@mein-verein.de" style={{ margin: 0, flex: 1, minWidth: 0 }}
              value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button size="sm" className="shrink-0" onClick={() => save(report.enabled)}>Speichern</Button>
          </div>
        </div>}
        <div>
          <FieldLabel>Bericht jetzt senden</FieldLabel>
          <div className="flex gap-2 items-center flex-wrap">
            <input type="month" aria-label="Monat des Berichts" style={{ margin: 0 }} value={month} onChange={(e) => setMonth(e.target.value)} />
            <Button variant="secondary" size="sm" disabled={busy || !report.mail_ready || !email.trim() || !month} onClick={send}>{busy ? "Sende…" : "Jetzt senden"}</Button>
          </div>
        </div>
      </div>
    </SectionCard>
  );
}
