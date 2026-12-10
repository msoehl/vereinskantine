import { useEffect, useRef, useState } from "react";
import { formatEuro } from "../lib/money";
import { Card } from "./ui/card";
import { PageHeader } from "./ui/page-header";
import { SectionHeader } from "./ui/section-card";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { useAuth } from "../AuthContext";
import { useConfirm } from "./ui/confirm";
import { IconButton } from "./ui/icon-button";
import { Check, ExternalLink, Pencil, RefreshCw, RotateCcw, X } from "lucide-react";

const ONLINE_THRESHOLD_MS = 90_000;

function uptime(isoStart) {
  const diff = Math.floor((Date.now() - new Date(isoStart).getTime()) / 1000);
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  return `${h} h ${m} min ${s} s`;
}

function logLineColor(line) {
  if (line.includes("[ERROR]"))   return "#ef4444";
  if (line.includes("[WARNING]")) return "#f59e0b";
  if (line.includes("[INFO]"))    return "#6b7280";
  return "#94a3b8";
}

export default function StatusView() {
  const authFetch = useAuth();
  const [info, setInfo]                 = useState(null);
  const [heartbeats, setHeartbeats]     = useState([]);
  const [logs, setLogs]                 = useState([]);
  const [autoRefresh, setAutoRefresh]   = useState(true);
  const [, tick] = useState(0);
  const logContainerRef                 = useRef(null);
  const [editingTerminal, setEditingTerminal] = useState(null);
  const [editValue, setEditValue]             = useState("");
  const [backendOnline, setBackendOnline]     = useState(null);
  const confirm = useConfirm();
  const [adminMessage, setAdminMessage]       = useState("");
  const [kioskRestartMsg, setKioskRestartMsg] = useState("");

  const restartKiosk = async () => {
    setKioskRestartMsg("Kiosk wird neu gestartet…");
    try {
      const res = await authFetch("/admin/restart-kiosk", {
        method: "POST",
      });
      setKioskRestartMsg(res.ok ? "Kiosk neu gestartet." : "Fehler beim Neustart.");
    } catch {
      setKioskRestartMsg("Verbindungsfehler.");
    }
    setTimeout(() => setKioskRestartMsg(""), 5000);
  };

  const refresh = async () => {
    try {
      const [infoRes, hbRes, logsRes] = await Promise.all([
        authFetch("/status/info"),
        authFetch("/heartbeat"),
        authFetch("/logs/backend?lines=150"),
      ]);
      if (infoRes.ok)  { setInfo(await infoRes.json()); setBackendOnline(true); }
      else             { setBackendOnline(false); }
      if (hbRes.ok)    setHeartbeats(await hbRes.json());
      if (logsRes.ok)  { const d = await logsRes.json(); setLogs(d.lines || []); }
    } catch {
      setBackendOnline(false);
    }
  };

  useEffect(() => {
    refresh();
    const refInterval = autoRefresh ? setInterval(refresh, 10_000) : null;
    const uptInterval = setInterval(() => tick(t => t + 1), 1_000);
    return () => { clearInterval(refInterval); clearInterval(uptInterval); };
  }, [autoRefresh]);

  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  const isOnline = (lastSeen) =>
    lastSeen && (Date.now() - new Date(lastSeen).getTime()) < ONLINE_THRESHOLD_MS;

  const saveTerminalName = async (originalName) => {
    await authFetch(`/heartbeat/${encodeURIComponent(originalName)}`, {
      method: "PATCH",
      body: JSON.stringify({ display_name: editValue }),
    });
    setEditingTerminal(null);
    refresh();
  };

  const restartServer = async () => {
    if (!(await confirm({
      title: "Server neu starten?",
      message: "Admin-Bereich und Kasse sind dabei kurz nicht erreichbar.",
      confirmLabel: "Neu starten",
      danger: true,
    }))) return;
    setAdminMessage("Server wird neu gestartet…");
    await authFetch("/admin/restart", { method: "POST" }).catch(() => {});
    window.dispatchEvent(new Event("kantine:backend-restart"));
    setBackendOnline(false);
    const poll = setInterval(async () => {
      try {
        const r = await fetch("/status");
        if (r.ok) {
          clearInterval(poll);
          setAdminMessage("Server neu gestartet.");
          setBackendOnline(true);
          refresh();
          setTimeout(() => setAdminMessage(""), 4000);
        }
      } catch {}
    }, 2000);
  };

  const executeStart = () => {
    setAdminMessage("Warte auf den Server…");
    const poll = setInterval(async () => {
      try {
        const r = await fetch("/status");
        if (r.ok) {
          clearInterval(poll);
          setBackendOnline(true);
          setAdminMessage("Der Server ist wieder erreichbar.");
          refresh();
          setTimeout(() => setAdminMessage(""), 3000);
        }
      } catch {}
    }, 2000);
  };

  const timeSince = (isoStr) => {
    const sec = Math.floor((Date.now() - new Date(isoStr).getTime()) / 1000);
    if (sec < 60)   return `vor ${sec} s`;
    if (sec < 3600) return `vor ${Math.floor(sec / 60)} min`;
    return `vor ${Math.floor(sec / 3600)} Std.`;
  };

  const statCards = [
    { label: "Server",              value: backendOnline === null ? "…" : backendOnline ? "Online" : "Offline", color: backendOnline ? "#22c55e" : backendOnline === false ? "#ef4444" : undefined },
    { label: "Version",             value: info?.version ?? "–" },
    { label: "Laufzeit",            value: info ? uptime(info.uptime_start) : "–" },
    { label: "Produkte",            value: info?.products_count ?? "–" },
    { label: "Benutzer",            value: info?.users_count ?? "–" },
    { label: "Transaktionen heute", value: info?.transactions_today ?? "–" },
    { label: "Umsatz heute",        value: info ? formatEuro(info.revenue_today) : "–" },
  ];

  return (
    <div className="space-y-4">

      {/* ── Info-Karten ── */}
      <PageHeader title="Status" actions={<>
            <Button variant="secondary" size="sm" onClick={refresh}>Aktualisieren</Button>
            <button
              onClick={() => setAutoRefresh(a => !a)}
              aria-pressed={autoRefresh}
              style={{ display: "flex", alignItems: "center", gap: 8, background: autoRefresh ? "var(--surface-active)" : "var(--surface-soft)", padding: "6px 12px", borderRadius: 8, cursor: "pointer", border: "none", transform: "none", boxShadow: "none", fontSize: 13, fontWeight: 600 }}
            >
              <span style={{ width: 10, height: 10, borderRadius: "50%", background: autoRefresh ? "#22c55e" : "#9ca3af", boxShadow: autoRefresh ? "0 0 6px #22c55e" : "none", display: "inline-block", flexShrink: 0 }} />
              {autoRefresh ? "Automatisch: an" : "Automatisch: aus"}
            </button>
          </>} />

      <Card>

        <div className="p-4 sm:p-6 grid gap-3 grid-cols-2 md:grid-cols-4 xl:grid-cols-7">
          {statCards.map(card => (
            <div key={card.label} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-1" style={{ minHeight: "2.4em" }}>
                {card.label}
              </div>
              <div className="text-xl font-bold text-slate-900 dark:text-slate-50" style={card.color ? { color: card.color } : {}}>
                {card.value}
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* ── Verwaltung ── */}
      <Card>
        <SectionHeader title="Verwaltung" />
        <div className="p-4 sm:p-6">
          {backendOnline === false ? (
            <div className="space-y-3">
              <p className="m-0 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-200">
                Der Server ist nicht erreichbar. Prüfe das Gerät oder starte es neu.
              </p>
              <Button variant="secondary" size="sm" onClick={executeStart}>Auf Verbindung warten</Button>
            </div>
          ) : (
            <div>
              <p className="text-sm text-slate-500 dark:text-slate-400 mb-3">
                Bei Problemen hilft oft ein Neustart des Servers.
              </p>
              <Button variant="secondary" size="sm" onClick={restartServer}><RotateCcw size={14} aria-hidden="true" /> Server neu starten</Button>
            </div>
          )}
          {adminMessage && (
            <p className="text-sm mt-3 font-medium" style={{ color: backendOnline === false ? "#ef4444" : "#16a34a" }}>
              {adminMessage}
            </p>
          )}
        </div>
      </Card>

      {/* ── Kassen-Terminal ── */}
      <Card>
        <SectionHeader title="Kassen-Terminal" />
        <div className="p-4 sm:p-6">
          {kioskRestartMsg && (
            <p className="text-sm mb-3 font-medium" style={{ color: kioskRestartMsg.startsWith("Fehler") || kioskRestartMsg.startsWith("Verbindung") ? "#ef4444" : "#2563eb" }}>
              {kioskRestartMsg}
            </p>
          )}
          {heartbeats.length === 0 ? (
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-sm text-slate-500">
                Noch keine Kasse verbunden. Eine laufende Kasse meldet sich automatisch.
              </span>
              <Button variant="secondary" size="sm" onClick={() => window.open("/kasse", "kasse", "width=1280,height=800,resizable=yes")}>
                <ExternalLink size={14} aria-hidden="true" /> Öffnen
              </Button>
              <Button variant="secondary" size="sm" onClick={restartKiosk}>Kiosk neu starten</Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="table-cards w-full" style={{ margin: 0 }}>
                <thead>
                  <tr>
                    <th className="th-modern">Name</th>
                    <th className="th-modern">IP / Zuletzt</th>
                    <th className="th-modern">Status</th>
                    <th className="th-modern">Aktionen</th>
                  </tr>
                </thead>
                <tbody>
                  {heartbeats.map(hb => {
                    const online = isOnline(hb.last_seen);
                    return (
                      <tr key={hb.name}>
                        <td data-label="Name" className="font-semibold text-sm">
                          {editingTerminal === hb.name ? (
                            <div className="flex items-center gap-1">
                              <input
                                value={editValue}
                                onChange={e => setEditValue(e.target.value)}
                                onKeyDown={e => { if (e.key === "Enter") saveTerminalName(hb.name); if (e.key === "Escape") setEditingTerminal(null); }}
                                style={{ margin: 0, padding: "3px 7px", fontSize: 13, width: 140 }}
                                autoFocus
                              />
                              <IconButton icon={Check} label="Name speichern" onClick={() => saveTerminalName(hb.name)} />
                              <IconButton icon={X} label="Abbrechen" onClick={() => setEditingTerminal(null)} />
                            </div>
                          ) : (
                            <span className="flex items-center gap-2">
                              {hb.display_name}
                              <IconButton icon={Pencil} label={`${hb.display_name} umbenennen`} onClick={() => { setEditingTerminal(hb.name); setEditValue(hb.display_name); }} />
                            </span>
                          )}
                        </td>
                        <td data-label="IP / Zuletzt">
                          <div className="text-sm text-slate-500">{hb.ip}</div>
                          <div className="text-xs text-slate-400">{hb.last_seen ? timeSince(hb.last_seen) : "–"}</div>
                        </td>
                        <td data-label="Status">
                          <Badge variant={online ? "success" : "destructive"}>
                            <span style={{ width: 7, height: 7, borderRadius: "50%", background: online ? "#22c55e" : "#ef4444", display: "inline-block", marginRight: 4, boxShadow: online ? "0 0 4px #22c55e" : "none" }} />
                            {online ? "Online" : "Offline"}
                          </Badge>
                        </td>
                        <td>
                          <div className="flex gap-2 flex-wrap">
                            <Button variant="secondary" size="xs"
                              onClick={() => {
                                authFetch("/kasse/reload", { method: "POST" });
                                const bc = new BroadcastChannel("kantine");
                                bc.postMessage("reload-kasse");
                                bc.close();
                                setAdminMessage(`„${hb.display_name}“ wird neu geladen.`);
                                setTimeout(() => setAdminMessage(""), 3000);
                              }}
                            >
                              <RefreshCw size={14} aria-hidden="true" /> Neu laden
                            </Button>
                            <Button variant="secondary" size="xs" onClick={restartKiosk}>Kiosk neu starten</Button>
                            <Button variant="secondary" size="xs" onClick={() => window.open("/kasse", "kasse", "width=1280,height=800,resizable=yes")}>
                              <ExternalLink size={14} aria-hidden="true" /> Öffnen
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {/* ── Backend-Log ── */}
      <Card>
        <SectionHeader title="Server-Protokoll" />
        <div className="p-4">
          <div ref={logContainerRef} className="on-dark" style={{
            background: "#0f172a", borderRadius: 8, padding: "12px 16px",
            maxHeight: 400, overflowY: "auto", fontFamily: "monospace", fontSize: 12,
          }}>
            {logs.length === 0 ? (
              <span style={{ color: "#64748b" }}>Keine Einträge.</span>
            ) : logs.map((line, i) => (
              <div key={i} style={{ color: logLineColor(line), lineHeight: 1.6, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                {line}
              </div>
            ))}
          </div>
        </div>
      </Card>

    </div>
  );
}
