import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { useAuth } from "../AuthContext";
import { SectionCard } from "./ui/section-card";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { useConfirm } from "./ui/confirm";
import { apiError } from "./ui/list-helpers";
import ToggleSwitch from "./ToggleSwitch";

const when = (ts) => new Date(ts).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/* Abgleich mit Vereinsflieger: wartende Kantinenverkäufe und Lagerbestand */
export default function VereinsfliegerSync() {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [queue, setQueue] = useState(null);
  const [settings, setSettings] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { ok, text }
  const isAdministrator = sessionStorage.getItem("userRole") === "Administrator";
  const [guest, setGuest] = useState(null); // Benutzer "Gästeverkauf"
  const [guestNumber, setGuestNumber] = useState("");
  const [guestMessage, setGuestMessage] = useState(null); // { ok, text }

  const load = async () => {
    const [q, s] = await Promise.all([authFetch("/vereinsflieger/queue"), fetch("/settings")]);
    if (q.ok) setQueue(await q.json());
    if (s.ok) setSettings(await s.json());
  };
  const loadGuest = async () => {
    const res = await authFetch("/users");
    if (!res.ok) return;
    const user = (await res.json()).find((u) => u.username === "Gästeverkauf");
    setGuest(user || null);
    setGuestNumber(user?.ext_memberid ? String(user.ext_memberid) : "");
  };
  useEffect(() => {
    load().catch(() => {});
    if (isAdministrator) loadGuest().catch(() => {});
  }, []);

  const saveGuestNumber = async (event) => {
    event.preventDefault();
    const res = await authFetch(`/users/${guest.id}`, {
      method: "PUT",
      body: JSON.stringify({ username: guest.username, ext_memberid: Number(guestNumber) || null }),
    });
    if (!res.ok) return setGuestMessage({ ok: false, text: await apiError(res, "Speichern fehlgeschlagen.") });
    setGuest(await res.json());
    setGuestMessage({ ok: true, text: "Gespeichert." });
  };

  const send = async () => {
    setBusy(true);
    setMessage(null);
    const res = await authFetch("/vereinsflieger/queue/send", { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      setQueue(data);
      setMessage(data.open
        ? { ok: false, text: `${data.sent} übertragen, ${data.open} ${data.open === 1 ? "wartet" : "warten"} noch.` }
        : { ok: true, text: `${data.sent} übertragen.` });
    } else setMessage({ ok: false, text: await apiError(res, "Übertragung fehlgeschlagen.") });
    setBusy(false);
  };

  const discard = async (entry) => {
    if (!(await confirm({
      title: "Eintrag verwerfen?",
      message: `${entry.amount}× ${entry.product} wird dann nicht nach Vereinsflieger gebucht. Du musst das dort selbst nachtragen.`,
      confirmLabel: "Verwerfen", danger: true,
    }))) return;
    const res = await authFetch(`/vereinsflieger/queue/${entry.id}`, { method: "DELETE" });
    if (res.ok) setQueue(await res.json());
    else setMessage({ ok: false, text: await apiError(res, "Verwerfen fehlgeschlagen.") });
  };

  const toggleStock = async () => {
    const value = !settings.vereinsflieger_stock_enabled;
    const res = await authFetch("/settings", { method: "POST", body: JSON.stringify({ vereinsflieger_stock_enabled: value }) });
    if (res.ok) setSettings({ ...settings, vereinsflieger_stock_enabled: value });
  };

  if (!queue || !settings) return null;
  return (
    <SectionCard title="Abgleich mit Vereinsflieger"
      description="Verkäufe werden sofort übertragen. Klappt das nicht, versucht die Kantine es erneut, erst nach zehn Minuten, dann höchstens stündlich.">
      <p className="text-sm m-0 mb-2" data-testid="vf-queue">
        {queue.open
          ? <strong className="text-amber-600">{queue.open === 1 ? "1 Buchung wartet" : `${queue.open} Buchungen warten`} auf die Übertragung.</strong>
          : "Alle Verkäufe sind übertragen."}
      </p>
      {queue.entries.length > 0 && (
        <ul className="list-none m-0 mb-3 p-0 max-w-xl divide-y divide-slate-200 dark:divide-slate-800">
          {queue.entries.map((e) => (
            <li key={e.id} className="flex items-start gap-2 py-2 text-sm">
              <span className="flex-1 min-w-0">
                <span className="block break-words">{when(e.time)} · {e.amount}× {e.product} · Mitglied {e.memberid}</span>
                {e.error && <span className="block text-red-500 text-xs break-words">{e.error}</span>}
              </span>
              <IconButton icon={Trash2} danger label={`${e.product} verwerfen`} onClick={() => discard(e)} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2 flex-wrap mb-4">
        {queue.open > 0 && <Button size="sm" disabled={busy} onClick={send}>{busy ? "Übertrage…" : "Jetzt übertragen"}</Button>}
        {message && <span role="status" className={`text-sm ${message.ok ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{message.text}</span>}
      </div>

      {/* Einstellen darf das nur ein Administrator */}
      {isAdministrator && <>
        {settings.guest_enabled && guest && (
          <form onSubmit={saveGuestNumber} className="mb-4 max-w-xl">
            <label htmlFor="vf-guest-number" className="block text-sm font-medium mb-1">Mitgliedsnummer für Gastverkäufe</label>
            <div className="flex items-center gap-2 flex-wrap">
              <input id="vf-guest-number" inputMode="numeric" maxLength={9} value={guestNumber} style={{ width: 130, margin: 0 }}
                onChange={(e) => { setGuestNumber(e.target.value.replace(/\D/g, "")); setGuestMessage(null); }} />
              <Button type="submit" size="sm">Speichern</Button>
              {guestMessage && <span role="status" className={`text-sm ${guestMessage.ok ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{guestMessage.text}</span>}
            </div>
            {!guest.ext_memberid && (
              <p role="alert" className="text-sm text-amber-600 mt-2 mb-0">
                Ohne Nummer werden Gastverkäufe nicht nach Vereinsflieger übertragen und später auch nicht nachgeholt.
              </p>
            )}
            <p className="text-xs text-slate-400 mt-2 mb-0">
              Die Nummer des Kontakts in Vereinsflieger, auf den Gastverkäufe gebucht werden. Nimm eine, die kein Mitglied hat.
            </p>
          </form>
        )}
        <ToggleSwitch checked={!!settings.vereinsflieger_stock_enabled} onChange={toggleStock}>
          Lagerbestand aus Vereinsflieger übernehmen
        </ToggleSwitch>
        <p className="text-xs text-slate-400 mt-2 mb-0 max-w-xl">
          Stündlich wird der Bestand aller Bestandsartikel geholt und der Bestand in der Kantine überschrieben.
          {!settings.stock_enabled && " Damit er angezeigt wird, schalte unter Funktionen den Lagerbestand ein."}
        </p>
      </>}
    </SectionCard>
  );
}
