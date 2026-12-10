import { useEffect, useState } from "react";
import { useAuth } from "../AuthContext";
import ToggleSwitch from "./ToggleSwitch";
import { Button } from "./ui/button";
import { useConfirm } from "./ui/confirm";
import { SectionCard } from "./ui/section-card";

export default function UpdateSection() {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [autoUpdate, setAutoUpdate] = useState(false);
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    authFetch("/settings")
      .then(r => (r.ok ? r.json() : null))
      .then(cfg => cfg && setAutoUpdate(!!cfg.auto_update_enabled))
      .catch(() => {});
  }, []);

  const toggleAutoUpdate = async () => {
    const enabled = !autoUpdate;
    setMessage("");
    try {
      const res = await authFetch("/settings", { method: "POST", body: JSON.stringify({ auto_update_enabled: enabled }) });
      if (res.ok) setAutoUpdate(enabled);
      else setMessage("Die Einstellung konnte nicht gespeichert werden.");
    } catch {
      setMessage("Verbindungsfehler.");
    }
  };

  const check = async () => {
    setChecking(true);
    setResult(null);
    setMessage("");
    try {
      const res = await authFetch("/admin/check-update");
      setResult(await res.json());
    } catch {
      setResult({ error: "Verbindungsfehler" });
    } finally {
      setChecking(false);
    }
  };

  const install = async () => {
    if (!(await confirm({
      title: "Update jetzt installieren?",
      message: "Der Server startet neu und ist kurz nicht erreichbar.",
      confirmLabel: "Jetzt aktualisieren",
    }))) return;
    setInstalling(true);
    setMessage("Update läuft. Die Seite lädt neu, sobald die neue Version bereit ist…");
    try {
      const res = await authFetch("/admin/trigger-update", { method: "POST" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setMessage(err.detail || "Das Update konnte nicht gestartet werden.");
        setInstalling(false);
        return;
      }
    } catch {
      setMessage("Verbindungsfehler beim Starten des Updates.");
      setInstalling(false);
      return;
    }
    // Neu laden, sobald das Backend die neue Version meldet
    const startedAt = Date.now();
    const poll = setInterval(async () => {
      try {
        const info = await (await fetch("/status/info", { cache: "no-store" })).json();
        if (info.version === result.latest) {
          clearInterval(poll);
          window.location.reload();
          return;
        }
      } catch {}
      if (Date.now() - startedAt > 10 * 60_000) {
        clearInterval(poll);
        setMessage("Das Update wurde nicht abgeschlossen. Details stehen in logs/autoupdate.log.");
        setInstalling(false);
      }
    }, 3000);
  };

  return (
    <SectionCard title="Updates" description="Neue Versionen kommen als Release von GitHub. Vor jedem Update wird die Datenbank gesichert.">
      <ToggleSwitch checked={autoUpdate} onChange={toggleAutoUpdate}>
        Updates täglich automatisch installieren
      </ToggleSwitch>
      <div className="flex items-center gap-3 flex-wrap mt-4">
        <Button type="button" variant="secondary" size="sm" onClick={check} disabled={checking || installing}>
          {checking ? "Wird geprüft…" : "Auf Updates prüfen"}
        </Button>
        {result && !result.error && (
          <span className="text-sm text-slate-500 dark:text-slate-400">
            {result.update_available ? `Update: ${result.current} → ${result.latest}` : `Aktuell (${result.current})`}
          </span>
        )}
        {result?.update_available && !installing && (
          <Button type="button" variant="primary" size="sm" onClick={install}>Jetzt aktualisieren</Button>
        )}
        {result?.error && <span role="alert" className="text-sm text-red-500">{result.error}</span>}
      </div>
      {message && <p role="status" className="text-sm text-slate-500 dark:text-slate-400 mt-2 mb-0">{message}</p>}
    </SectionCard>
  );
}
