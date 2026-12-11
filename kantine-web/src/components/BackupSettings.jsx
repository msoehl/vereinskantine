import { useEffect, useRef, useState } from "react";
import { Download, RotateCcw } from "lucide-react";
import { useAuth } from "../AuthContext";
import { SectionCard } from "./ui/section-card";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { FieldLabel } from "./ui/field";
import { useConfirm } from "./ui/confirm";
import { apiError } from "./ui/list-helpers";
import ToggleSwitch from "./ToggleSwitch";

const when = (value) => new Date(value).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const size = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`);
const label = (name) => (name.startsWith("sicherung_") ? "Backup" : name.startsWith("vor-wiederherstellung_") ? "Stand vor einer Wiederherstellung" : "Stand vor einem Update");
const SHOWN = 5;

export default function BackupSettings({ showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState("");
  const [all, setAll] = useState(false);
  const upload = useRef(null);

  const apply = (d) => {
    setData(d);
    setForm({ enabled: d.enabled, usb: d.usb, mail: d.mail, email: d.email });
  };

  const load = async () => {
    const res = await authFetch("/admin/backups");
    if (res.ok) apply(await res.json());
  };

  useEffect(() => { load().catch(() => {}); }, []);

  if (!data) return null;

  const save = async (values) => {
    const res = await authFetch("/admin/backups", { method: "POST", body: JSON.stringify(values) });
    if (!res.ok) { showToast(await apiError(res, "Speichern fehlgeschlagen."), "error"); return false; }
    apply(await res.json());
    showToast("Backup-Einstellungen gespeichert.");
    return true;
  };

  const runNow = async () => {
    setBusy("run");
    const res = await authFetch("/admin/backups/run", { method: "POST" });
    if (res.ok) {
      const d = await res.json();
      apply(d);
      if (d.error) showToast(d.error, "error");
      else showToast("Backup erstellt.");
    } else showToast(await apiError(res, "Das Backup ist fehlgeschlagen."), "error");
    setBusy("");
  };

  const download = async (url, filename) => {
    const res = await authFetch(url);
    if (!res.ok) { showToast("Der Download ist fehlgeschlagen.", "error"); return; }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await res.blob());
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const restore = async (title, request) => {
    const sure = await confirm({
      title: "Backup wiederherstellen?",
      message: `${title} ersetzt alle jetzigen Daten: Mitglieder, Guthaben, Buchungen und Einstellungen. Alles, was danach passiert ist, geht verloren. Der jetzige Stand wird vorher gesichert. Danach musst du dich neu anmelden.`,
      confirmLabel: "Wiederherstellen",
      danger: true,
    });
    if (!sure) return;
    setBusy("restore");
    const res = await request();
    if (res.ok) {
      showToast("Backup wiederhergestellt. Bitte neu anmelden.");
      setTimeout(() => { sessionStorage.clear(); window.location.reload(); }, 2000);
      return;
    }
    if (res.status !== 401) showToast(await apiError(res, "Wiederherstellen fehlgeschlagen."), "error");
    setBusy("");
  };

  const restoreFile = (file) => {
    const body = new FormData();
    body.append("file", file);
    restore(`Die Datei „${file.name}“`, () => authFetch("/admin/restore", { method: "POST", body }));
  };

  const changed = form.usb !== data.usb || form.mail !== data.mail || form.email !== data.email;
  const drives = [...new Set([...data.drives, form.usb].filter(Boolean))];
  const files = all ? data.files : data.files.slice(0, SHOWN);

  return (
    <>
      <SectionCard title="Backup" description="Sichert jeden Tag Datenbank, Einstellungen und Bilder. Zugangsdaten für E-Mail und Schnittstellen sind nicht enthalten.">
        <div className="flex flex-col gap-3 max-w-md">
          {data.error && <p role="alert" className="text-sm text-red-500 m-0">Letztes Backup mit Fehler: {data.error}</p>}
          {!data.demo && (
            <>
              <ToggleSwitch checked={form.enabled} onChange={() => save({ ...form, enabled: !form.enabled })}>Täglich automatisch sichern</ToggleSwitch>
              <div>
                <FieldLabel>Zusätzlich auf USB-Stick</FieldLabel>
                <div className="flex gap-2 items-center">
                  <select aria-label="USB-Stick" style={{ margin: 0, flex: 1, minWidth: 0 }} value={form.usb} onChange={(e) => setForm({ ...form, usb: e.target.value })}>
                    <option value="">Nicht auf USB-Stick</option>
                    {drives.map((d) => <option key={d} value={d}>{d}{data.drives.includes(d) ? "" : " (nicht eingesteckt)"}</option>)}
                  </select>
                  <Button variant="secondary" size="sm" className="shrink-0" onClick={load}>Neu suchen</Button>
                </div>
                {!drives.length && <p className="text-xs text-slate-400 mt-1 mb-0">Stick in den Raspberry Pi stecken, dann „Neu suchen“.</p>}
              </div>
              <div>
                <FieldLabel>Zusätzlich per E-Mail</FieldLabel>
                <select aria-label="Backup per E-Mail" style={{ margin: 0, width: "100%" }} value={form.mail} onChange={(e) => setForm({ ...form, mail: e.target.value })}>
                  <option value="off">Nicht per E-Mail</option>
                  <option value="daily">Täglich</option>
                  <option value="weekly">Wöchentlich</option>
                </select>
              </div>
              {form.mail !== "off" && (
                <div>
                  <FieldLabel>E-Mail-Adresse für das Backup</FieldLabel>
                  <input type="email" aria-label="E-Mail-Adresse für das Backup" style={{ margin: 0, width: "100%" }} placeholder="vorstand@mein-verein.de"
                    value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                  <p className="text-xs text-slate-400 mt-1 mb-0">Das Backup enthält Mitgliederdaten. Nur an eine Adresse schicken, die nicht jeder lesen kann.</p>
                  {!data.mail_ready && <p role="status" className="text-sm mt-1 mb-0" style={{ color: "var(--warn-text)" }}>Erst unter Integrationen den E-Mail-Versand einrichten.</p>}
                </div>
              )}
              {changed && <div><Button size="sm" onClick={() => save(form)}>Speichern</Button></div>}
              <p className="text-sm m-0 text-slate-500 dark:text-slate-400">{data.last ? `Letztes Backup: ${when(data.last)}` : "Noch kein Backup erstellt."}</p>
            </>
          )}
          <div className="flex gap-2 flex-wrap">
            {!data.demo && <Button size="sm" disabled={!!busy || changed} onClick={runNow}>{busy === "run" ? "Sichere…" : "Jetzt sichern"}</Button>}
            <Button variant="secondary" size="sm" onClick={() => download("/admin/backup-zip", `vereinskantine-backup-${new Date().toISOString().slice(0, 10)}.zip`)}>Backup herunterladen</Button>
          </div>
        </div>
      </SectionCard>

      {!data.demo && (
        <SectionCard title="Wiederherstellen" description="Ersetzt alle Daten durch den Stand aus einem Backup.">
          {data.files.length > 0 && (
            <ul className="list-none p-0 m-0 mb-3 max-w-md">
              {files.map((f) => (
                <li key={f.name} className="flex items-center gap-2 py-2 border-b border-slate-200 dark:border-slate-800">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium">{when(f.date * 1000)}</div>
                    <div className="text-xs text-slate-400">{label(f.name)} · {size(f.size)}</div>
                  </div>
                  <IconButton icon={Download} label={`${f.name} herunterladen`} onClick={() => download(`/admin/backups/${f.name}`, f.name)} />
                  <IconButton icon={RotateCcw} label={`${f.name} wiederherstellen`} disabled={!!busy}
                    onClick={() => restore(`Das Backup vom ${when(f.date * 1000)}`, () => authFetch(`/admin/backups/${f.name}/restore`, { method: "POST" }))} />
                </li>
              ))}
            </ul>
          )}
          {data.files.length > SHOWN && (
            <div className="mb-3"><Button variant="secondary" size="sm" onClick={() => setAll(!all)}>{all ? "Weniger anzeigen" : `Alle ${data.files.length} anzeigen`}</Button></div>
          )}
          <input ref={upload} type="file" accept=".zip,.db" aria-label="Backup-Datei" hidden
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) restoreFile(file); }} />
          <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => upload.current.click()}>
            {busy === "restore" ? "Stelle wieder her…" : "Backup-Datei auswählen"}
          </Button>
        </SectionCard>
      )}
    </>
  );
}
