import { useEffect, useState } from "react";
import { formatEuro } from "../lib/money";
import {
  ShoppingCart, Users, TrendingUp, Package,
  Wifi, WifiOff, AlertTriangle, CheckCircle,
  RotateCcw, Monitor, Zap, ListChecks, ChevronDown,
} from "lucide-react";
import { useAuth } from "../AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { useConfirm } from "./ui/confirm";
import { PageHeader } from "./ui/page-header";
import SalesOverview, { salesMonths } from "./SalesOverview";
import DisputesCard from "./DisputesCard";
import { cn } from "@/lib/utils";
import { useLive } from "../lib/live";

const ONLINE_THRESHOLD_MS = 90_000;
const isOnline   = (t) => t && Date.now() - new Date(t).getTime() < ONLINE_THRESHOLD_MS;
const timeSince  = (s) => {
  const sec = Math.floor((Date.now() - new Date(s).getTime()) / 1000);
  if (sec < 60)   return `vor ${sec} s`;
  if (sec < 3600) return `vor ${Math.floor(sec / 60)} min`;
  return `vor ${Math.floor(sec / 3600)} Std.`;
};

function StatCard({ label, value, icon: Icon, color }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle>{label}</CardTitle>
        <div className={cn("rounded-lg p-2", color.bg)}>
          <Icon className={cn("h-4 w-4", color.icon)} />
        </div>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold text-slate-900 dark:text-slate-50">{value}</div>
      </CardContent>
    </Card>
  );
}

function AlertCard({ alert }) {
  const [expanded, setExpanded] = useState(false);
  const isError = alert.severity === "error";
  return (
    <div className={cn("rounded-lg border px-4 py-3 text-sm",
      isError
        ? "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300"
        : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300"
    )}>
      <div className="flex items-center justify-between gap-3"
        onClick={() => alert.items?.length && setExpanded(e => !e)}
        style={{ cursor: alert.items?.length ? "pointer" : "default" }}>
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <div>
            <span className="font-semibold">{alert.title}</span>
            <span className="ml-2 opacity-75 text-xs">{alert.message}</span>
          </div>
        </div>
        {alert.items?.length > 0 && <span className="text-xs opacity-50">{expanded ? "▲" : "▼"}</span>}
      </div>
      {expanded && alert.items?.length > 0 && (
        <ul className="mt-2 space-y-0.5 border-t border-current/10 pt-2">
          {alert.items.map((item, i) => (
            <li key={i} className="text-xs opacity-80 before:content-['·_']">{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* "Was fehlt noch?": Produkte, bei denen etwas für den Alltag fehlt, mit Sprung zum Produkt */
const CHECK_PREVIEW = 6;

function ChecklistCard({ products, guestEnabled, onOpenProduct }) {
  const [open, setOpen] = useState({});
  const [expanded, setExpanded] = useState(false);   // standardmäßig eingeklappt
  if (!products) return null;
  const sections = [
    { key: "image", title: "Ohne Bild", hint: "An der Kasse erscheint nur der Name.", list: products.filter(p => !p.image_url) },
    { key: "ean", title: "Ohne Strichcode (EAN)", hint: "Ohne Code lässt sich das Produkt nicht scannen.", list: products.filter(p => !p.ean) },
    ...(guestEnabled
      ? [{ key: "guest", title: "Ohne Gastpreis", hint: "Gäste können das Produkt nicht kaufen.", list: products.filter(p => p.guest_price == null) }]
      : []),
  ].filter(sec => sec.list.length > 0);
  if (products.length === 0) {
    sections.unshift({ key: "none", title: "Noch keine Produkte angelegt", hint: "Lege unter Produkte das erste Produkt an.", list: [] });
  }
  if (sections.length === 0) return null;

  return (
    <Card>
      <CardHeader className={expanded ? "pb-3" : "py-3"}>
        <CardTitle className="text-sm font-semibold">
          <button
            type="button" onClick={() => setExpanded(v => !v)} aria-expanded={expanded}
            className="flex items-center gap-2 text-left text-slate-700 dark:text-slate-300"
            style={{ background: "transparent", border: "none", boxShadow: "none", transform: "none", minHeight: 0, padding: "6px 10px", margin: "-6px -10px", width: "calc(100% + 20px)", borderRadius: 8, font: "inherit" }}
          >
            <ListChecks className="h-4 w-4" /> Was fehlt noch?
            <Badge variant="default">{sections.length}</Badge>
            <ChevronDown className="h-4 w-4 ml-auto transition-transform" style={{ transform: expanded ? "rotate(180deg)" : "none" }} />
          </button>
        </CardTitle>
      </CardHeader>
      {expanded && <CardContent className="pt-0 space-y-3">
        {sections.map(sec => {
          const shown = open[sec.key] ? sec.list : sec.list.slice(0, CHECK_PREVIEW);
          return (
            <div key={sec.key}>
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{sec.title}</span>
                {sec.list.length > 0 && <Badge variant="default">{sec.list.length}</Badge>}
              </div>
              <div className="text-xs text-slate-400 mb-1.5">{sec.hint}</div>
              {sec.list.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {shown.map(p => (
                    <button
                      key={p.id} type="button" onClick={() => onOpenProduct(p)}
                      className="rounded-full border border-slate-300 dark:border-slate-700 px-3 py-1 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                      style={{ background: "transparent", boxShadow: "none", transform: "none", minHeight: 0 }}
                      title="Produkt öffnen"
                    >
                      {p.name}
                    </button>
                  ))}
                  {sec.list.length > CHECK_PREVIEW && (
                    <button
                      type="button" onClick={() => setOpen(o => ({ ...o, [sec.key]: !o[sec.key] }))}
                      className="text-xs text-blue-600 dark:text-blue-400 px-2"
                      style={{ background: "transparent", border: "none", boxShadow: "none", transform: "none", minHeight: 0 }}
                    >
                      {open[sec.key] ? "weniger" : `+${sec.list.length - CHECK_PREVIEW} weitere`}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </CardContent>}
    </Card>
  );
}

export default function DashboardView({ onOpenProduct = () => {} }) {
  const authFetch = useAuth();
  const [info, setInfo]               = useState(null);
  const [settings, setSettings]       = useState({});
  const [heartbeats, setHeartbeats]   = useState([]);
  const [now, setNow]                 = useState(new Date());
  const [backendOnline, setBackendOnline] = useState(null);
  const [freedrinkPool, setFreedrinkPool] = useState([]); // [{key, name, count}]
  const [alerts, setAlerts]           = useState([]);
  const [sales, setSales]             = useState(null); // Buchungen für Diagramm und Rangliste
  const [products, setProducts]       = useState(null);

  const confirm = useConfirm();

  const resetPool = async (key, name) => {
    if (!(await confirm({
      title: `Freigetränke „${name}“ zurücksetzen?`,
      message: "Alle verfügbaren Freigetränke in diesem Pool verfallen.",
      confirmLabel: "Zurücksetzen",
      danger: true,
    }))) return;
    await authFetch(`/freigetraenke/${encodeURIComponent(key)}/reset`, {
      method: "POST",
    });
    const res = await fetch("/freigetraenke");
    if (res.ok) setFreedrinkPool(await res.json());
  };

  const refresh = async () => {
    try {
      const [infoRes, settingsRes, hbRes, poolRes, alertsRes, productsRes] = await Promise.all([
        authFetch("/status/info"),
        fetch("/settings"),
        authFetch("/heartbeat"),
        fetch("/freigetraenke"),
        authFetch("/status/alerts"),
        fetch("/products"),
      ]);
      if (productsRes.ok) setProducts(await productsRes.json());
      if (infoRes.ok)     { setInfo(await infoRes.json()); setBackendOnline(true); }
      else                { setBackendOnline(false); }
      if (settingsRes.ok) setSettings(await settingsRes.json());
      if (hbRes.ok)       setHeartbeats(await hbRes.json());
      if (poolRes.ok)     setFreedrinkPool(await poolRes.json());
      if (alertsRes.ok)   setAlerts(await alertsRes.json());
    } catch { setBackendOnline(false); }

    // Getrennt geladen: schlägt das fehl, bleibt der Rest des Dashboards nutzbar
    try {
      const responses = await Promise.all(salesMonths().map(m => authFetch(`/transactions?month=${m}`)));
      if (responses.every(r => r.ok)) setSales((await Promise.all(responses.map(r => r.json()))).flat());
    } catch {}
  };

  useLive(() => refresh());
  useEffect(() => {
    refresh();
    const dataInt  = setInterval(refresh, 30_000);
    const clockInt = setInterval(() => setNow(new Date()), 1_000);
    return () => { clearInterval(dataInt); clearInterval(clockInt); };
  }, []);

  const terminalAlerts = heartbeats
    .filter(hb => !isOnline(hb.last_seen))
    .map(hb => ({
      type: "terminal_offline", severity: "error",
      title: "Kassen-Terminal offline",
      message: `${hb.display_name} antwortet nicht mehr`,
      items: [`IP: ${hb.ip}`, hb.last_seen ? `Zuletzt: ${timeSince(hb.last_seen)}` : "Noch nie gesehen"],
    }));
  const allAlerts = [...terminalAlerts, ...alerts];

  const dateStr = now.toLocaleDateString("de-DE", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const timeStr = now.toLocaleTimeString("de-DE");

  const stats = [
    { label: "Umsatz heute",        value: info ? formatEuro(info.revenue_today) : "–", icon: TrendingUp, color: { bg: "bg-amber-100 dark:bg-amber-900/40", icon: "text-amber-600 dark:text-amber-400" } },
    { label: "Transaktionen heute", value: info?.transactions_today ?? "–", icon: ShoppingCart, color: { bg: "bg-emerald-100 dark:bg-emerald-900/40", icon: "text-emerald-600 dark:text-emerald-400" } },
    { label: "Benutzer",            value: info?.users_count        ?? "–", icon: Users,        color: { bg: "bg-violet-100 dark:bg-violet-900/40",  icon: "text-violet-600 dark:text-violet-400" } },
    { label: "Produkte",            value: info?.products_count     ?? "–", icon: Package,     color: { bg: "bg-blue-100 dark:bg-blue-900/40",     icon: "text-blue-600 dark:text-blue-400" } },
  ];

  const features = [
    { label: "Gästeverkauf",              active: !!settings.guest_enabled },
    { label: "Mitgliedsguthaben",         active: !!settings.balance_enabled },
    { label: "RFID-Scanner",              active: !!settings.rfid_enabled },
    { label: "Türschloss",                active: !!settings.lock_enabled },
    { label: "Lagerbestand",              active: !!settings.stock_enabled },
    { label: "Bestenliste",               active: !!settings.leaderboard_enabled },
    { label: "SumUp",                     active: !!settings.sumup_enabled },
    { label: "Veranstaltungen",           active: !!settings.event_enabled },
    { label: "Gutscheine",                active: !!settings.voucher_enabled },
    { label: "Tankstelle",                active: !!settings.fuel_enabled },
    ...(settings.vereinsflieger_enabled !== undefined
      ? [{ label: "Vereinsflieger",       active: !!settings.vereinsflieger_enabled }]
      : []),
  ];

  return (
    <div className="space-y-5">

      <PageHeader title="Dashboard" description={`${dateStr}, ${timeStr} Uhr`} actions={backendOnline !== null && (
        <Badge variant={backendOnline ? "success" : "destructive"} className="gap-1.5 px-3 py-1">
          {backendOnline
            ? <><CheckCircle className="h-3 w-3" /> Online</>
            : <><WifiOff className="h-3 w-3" /> Offline</>}
        </Badge>
      )} />

      {/* ── Alerts ── */}
      {allAlerts.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            Warnungen
            <span className="inline-flex items-center justify-center rounded-full bg-red-500 text-white text-xs font-bold w-5 h-5">
              {allAlerts.length}
            </span>
          </h2>
          {allAlerts.map((a, i) => <AlertCard key={i} alert={a} />)}
        </div>
      )}

      <DisputesCard />

      <ChecklistCard products={products} guestEnabled={!!settings.guest_enabled} onOpenProduct={onOpenProduct} />

      {/* ── Stat Cards ── */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {stats.map(s => <StatCard key={s.label} {...s} />)}
      </div>

      <SalesOverview transactions={sales} />

      {/* ── Freigetränke-Pool ── */}
      {info?.has_freedrink_products && freedrinkPool.some(p => p.count > 0) && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-slate-700 dark:text-slate-300 text-sm font-semibold">
              🍺 Freigetränke-Pool
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 space-y-1">
            {freedrinkPool.map(({ key, name, count }) => (
              <div key={key} className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/50 px-3 py-2.5">
                <div>
                  <div className="text-sm font-medium text-slate-700 dark:text-slate-300">{name}</div>
                  <div className="text-xs text-slate-400">{count} verfügbar</div>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => resetPool(key, name)}
                >
                  <RotateCcw className="h-3 w-3" /> Zurücksetzen
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2 items-start">
      {/* ── Kassen-Terminals ── */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-slate-700 dark:text-slate-300 text-sm font-semibold">
            <Monitor className="h-4 w-4" /> Kassen-Terminals
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          {heartbeats.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 m-0">
              <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" /> Keine Kasse verbunden
            </p>
          ) : (
            <div className="space-y-1">
              {heartbeats.map(hb => {
                const online = isOnline(hb.last_seen);
                return (
                  <div key={hb.name} className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/50 px-3 py-2.5">
                    <div className="flex items-center gap-2.5">
                      {online ? <Wifi className="h-4 w-4 text-emerald-500" /> : <WifiOff className="h-4 w-4 text-red-400" />}
                      <div>
                        <div className="text-sm font-medium text-slate-700 dark:text-slate-300">{hb.display_name}</div>
                        <div className="text-xs text-slate-400">{hb.ip}{hb.last_seen ? ` · ${timeSince(hb.last_seen)}` : ""}</div>
                      </div>
                    </div>
                    <Badge variant={online ? "success" : "destructive"}>{online ? "Online" : "Offline"}</Badge>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Funktionen: kompakt, geändert werden sie in den Einstellungen ── */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-slate-700 dark:text-slate-300 text-sm font-semibold">
            <Zap className="h-4 w-4" /> Aktive Funktionen
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0 flex flex-wrap gap-2">
          {features.filter(f => f.active).map(f => (
            <Badge key={f.label} variant="success">{f.label}</Badge>
          ))}
          {!features.some(f => f.active) && <span className="text-sm text-slate-400">Keine Zusatzfunktionen eingeschaltet</span>}
        </CardContent>
      </Card>
      </div>

    </div>
  );
}
