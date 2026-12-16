import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Eye, EyeOff, FileText, Fuel, Mail, Pencil, Plane, Trash2, Upload } from "lucide-react";
import { useAuth } from "../AuthContext";
import { PageHeader } from "./ui/page-header";
import { SectionCard } from "./ui/section-card";
import { Tabs } from "./ui/tabs";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { IconButton } from "./ui/icon-button";
import { FieldLabel } from "./ui/field";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { useConfirm } from "./ui/confirm";
import ToggleSwitch from "./ToggleSwitch";
import VoucherTemplateEditor from "./VoucherTemplateEditor";
import { EmptyRow, Pager, apiError } from "./ui/list-helpers";
import { useLive } from "../lib/live";

const CUSTOMER = { club: "Verein", private: "Privat", foreign: "Fremd" };
const CUSTOMER_BADGE = { club: "blue", private: "warning", foreign: "default" };
const PAGE_SIZE = 15;
const EMPTY_AIRCRAFT = { registration: "", type: "", customer_type: "club", fuel_type: "", tank_capacity: "" };

const euro = (v) => `${Number(v || 0).toFixed(2).replace(".", ",")} €`;
const comma = (v) => String(v).replace(".", ",");
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const monthLabel = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1).toLocaleString("de-DE", { month: "long", year: "numeric" });
};
const timeLabel = (ts) =>
  new Date(ts).toLocaleString("de-DE", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

export default function TankstelleView({ isAdministrator, vereinsflieger, showToast }) {
  const [tab, setTab] = useState("receipts");
  const [config, setConfig] = useState(null);

  const loadConfig = async () => {
    const authorization = `Bearer ${sessionStorage.getItem("sessionToken")}`;
    const res = await fetch("/settings", { headers: { Authorization: authorization } });
    if (res.ok) setConfig(await res.json());
  };
  useEffect(() => { loadConfig(); }, []);

  const tabs = [["receipts", "Tankbelege"], ["aircraft", "Flugzeuge"]];
  if (isAdministrator) tabs.push(["phone", "Handy"], ["config", "Einstellungen"]);

  return (
    <>
      <PageHeader title="Tankstelle" description="Tankbelege werden am Terminal oder mit dem Handy erfasst."
        actions={<a href="/tank" target="_blank" rel="noreferrer" className="text-sm text-blue-600 dark:text-blue-400 underline">Tank-Terminal öffnen</a>} />
      <Tabs label="Bereiche der Tankstelle" tabs={tabs} value={tab} onChange={setTab} idPrefix="fuel" />
      {tab === "receipts" && <Receipts config={config} vereinsflieger={vereinsflieger} showToast={showToast} />}
      {tab === "aircraft" && <Aircraft fuelTypes={config?.fuel_types || []} showToast={showToast} />}
      {tab === "phone" && <PhoneAccess showToast={showToast} />}
      {tab === "config" && config && <Config config={config} reload={loadConfig} vereinsflieger={vereinsflieger} showToast={showToast} />}
    </>
  );
}

/* ── Tanken mit dem Handy ───────────────────────────────────────────── */

function PhoneAccess({ showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [link, setLink] = useState(null);

  const load = async () => {
    const res = await authFetch(`/fuel-phone?origin=${encodeURIComponent(window.location.origin)}`);
    if (res.ok) setLink(await res.json());
    else showToast(await apiError(res, "Handy-Zugang konnte nicht geladen werden."), "error");
  };
  useEffect(() => { load(); }, []);

  const change = async (method) => {
    const res = await authFetch("/fuel-phone", { method });
    if (!res.ok) showToast(await apiError(res, "Das hat nicht geklappt."), "error");
    load();
  };

  const renew = async () => {
    if (await confirm({ title: "Neuen QR-Code erzeugen?", message: "Der ausgehängte QR-Code wird ungültig. Du musst den neuen ausdrucken.", confirmLabel: "Neu erzeugen" })) change("POST");
  };
  const remove = async () => {
    if (await confirm({ title: "Handy-Zugang abschalten?", message: "Der ausgehängte QR-Code wird ungültig.", confirmLabel: "Abschalten", danger: true })) change("DELETE");
  };

  if (!link) return null;
  return (
    <SectionCard title="Tanken mit dem eigenen Handy" description="Häng den QR-Code an die Tanksäule. Piloten scannen ihn, tragen die Menge ein und bestätigen mit ihrem Kassen-PIN. Gäste ohne Mitgliedskonto tragen sich am Terminal ein. Das Handy muss ins Vereins-WLAN.">
      {!link.active ? (
        <Button onClick={() => change("POST")}>QR-Code erzeugen</Button>
      ) : (
        <div className="flex flex-col items-start gap-3">
          {!link.reachable && <p role="alert" className="text-sm text-red-500 m-0">Der Rechner ist in keinem Netzwerk. Handys können ihn so nicht erreichen.</p>}
          <img src={link.qr_image} alt="QR-Code für die Tanksäule" className="w-56 max-w-full rounded-lg bg-white" />
          <a href={link.url} target="_blank" rel="noreferrer" className="text-sm text-blue-600 dark:text-blue-400 underline break-all">{link.url}</a>
          <p className="text-xs text-slate-400 m-0 max-w-md">Die Adresse darf sich nicht ändern. Gib dem Raspberry Pi im Router eine feste IP-Adresse.</p>
          <div className="flex gap-2 flex-wrap">
            <Button size="sm" onClick={() => printQr(link.qr_image)}>Aushang drucken</Button>
            <Button variant="secondary" size="sm" onClick={renew}>Neuen QR-Code erzeugen</Button>
            <Button variant="ghost" size="sm" onClick={remove}>Abschalten</Button>
          </div>
        </div>
      )}
    </SectionCard>
  );
}

/* Druckt ein Blatt mit großem QR-Code und kurzer Anleitung */
function printQr(image) {
  const win = window.open("", "_blank");
  if (!win) return;
  const doc = win.document;
  doc.title = "Aushang Tankstelle";
  doc.body.style.cssText = "font-family: sans-serif; text-align: center; padding: 30px";
  const add = (tag, text) => doc.body.appendChild(Object.assign(doc.createElement(tag), { textContent: text }));
  add("h1", "Getankt? Hier eintragen.");
  const img = add("img", "");
  img.style.cssText = "width: 11cm; max-width: 100%";
  add("p", "1. Ins Vereins-WLAN einwählen");
  add("p", "2. QR-Code mit der Handy-Kamera scannen");
  add("p", "3. Flugzeug und Menge eintragen, mit PIN bestätigen");
  add("p", "Kein Mitglied? Bitte am Terminal eintragen.");
  img.onload = () => win.print();
  img.src = image;
}

/* ── Tankbelege ─────────────────────────────────────────────────────── */

function Receipts({ config, vereinsflieger, showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [receipts, setReceipts] = useState(null);
  const [month, setMonth] = useState(() => localDate(new Date()).slice(0, 7));
  const [fuel, setFuel] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [from, setFrom] = useState(`${new Date().getFullYear() - 1}-01-01`);
  const [to, setTo] = useState(() => localDate(new Date()));
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await authFetch(`/fuel-receipts?month=${month}`);
    if (res.ok) setReceipts(await res.json());
    else showToast(await apiError(res, "Belege konnten nicht geladen werden."), "error");
  };
  useEffect(() => { setReceipts(null); setPage(1); load(); }, [month]);
  useLive(load);

  const all = receipts || [];
  const fuelNames = [...new Set([...(config?.fuel_types || []).map((t) => t.name), ...all.map((r) => r.fuel_type)])].filter(Boolean);
  const needle = search.trim().toLowerCase();
  const rows = all.filter((r) => (!fuel || r.fuel_type === fuel)
    && (!needle || `${r.registration} ${r.pilot_name}`.toLowerCase().includes(needle)));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);

  const shift = (delta) => {
    const [y, m] = month.split("-").map(Number);
    setMonth(localDate(new Date(y, m - 1 + delta, 1)).slice(0, 7));
  };

  const download = async () => {
    const res = await authFetch(`/fuel-receipts/export?month=${month}${fuel ? `&fuel_type=${encodeURIComponent(fuel)}` : ""}`);
    if (!res.ok) { showToast(await apiError(res, "Export fehlgeschlagen."), "error"); return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = `tankbelege_${month}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const remove = async (r) => {
    if (!(await confirm({
      title: `Beleg ${r.receipt_no || r.id} löschen?`,
      message: `${r.registration}, ${comma(r.liters)} l, ${euro(r.total)}. ${r.exported ? "Die Buchung in Vereinsflieger bleibt bestehen." : "Das lässt sich nicht rückgängig machen."}${r.invoice ? ` Die Rechnung ${r.invoice.number} wird nicht storniert.` : ""}`,
      confirmLabel: "Beleg löschen", danger: true,
    }))) return;
    const res = await authFetch(`/fuel-receipts/${r.id}`, { method: "DELETE" });
    if (!res.ok) showToast(await apiError(res, "Löschen fehlgeschlagen."), "error");
    load();
  };

  const invoicePdf = async (r) => {
    const res = await authFetch(`/fuel-receipts/${r.id}/invoice`);
    if (!res.ok) { showToast(await apiError(res, "Rechnung nicht gefunden."), "error"); return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = `Rechnung-${r.invoice.number}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const sendInvoice = async (r) => {
    if (!(await confirm({ title: `Rechnung ${r.invoice.number} verschicken?`, message: `An ${r.invoice.email}.`, confirmLabel: "Verschicken" }))) return;
    setBusy(true);
    const res = await authFetch(`/fuel-receipts/${r.id}/invoice/send`, { method: "POST" });
    setBusy(false);
    if (!res.ok) { showToast(await apiError(res, "Versand fehlgeschlagen."), "error"); return; }
    const d = await res.json();
    if (d.error) showToast(`Versand fehlgeschlagen: ${d.error}`, "error");
    else showToast(`Rechnung an ${d.email} verschickt.`);
    load();
  };

  const book = async () => {
    setBusy(true);
    const res = await authFetch("/fuel-receipts/export-vereinsflieger", { method: "POST" });
    setBusy(false);
    if (!res.ok) { showToast(await apiError(res, "Buchung fehlgeschlagen."), "error"); return; }
    const d = await res.json();
    showToast(`${d.exported} gebucht, ${d.skipped} ohne Artikel-ID oder Mitgliedsnummer, ${d.failed} fehlgeschlagen.`, d.failed ? "error" : "success");
    load();
  };

  const bookOne = async (r) => {
    setBusy(true);
    const res = await authFetch(`/fuel-receipts/${r.id}/export-vereinsflieger`, { method: "POST" });
    setBusy(false);
    if (!res.ok) { showToast(await apiError(res, "Buchung fehlgeschlagen."), "error"); return; }
    const d = await res.json();
    if (d.exported) showToast(`Beleg ${r.receipt_no || r.id} gebucht.`);
    else if (d.skipped) showToast("Ohne Artikel-ID oder Mitgliedsnummer nicht buchbar.", "error");
    else showToast("Buchung fehlgeschlagen. Details im Protokoll.", "error");
    load();
  };

  const importRange = async () => {
    const call = (preview) => authFetch("/fuel-receipts/import-vereinsflieger", {
      method: "POST", body: JSON.stringify({ datefrom: from, dateto: to, preview }),
    });
    setBusy(true);
    try {
      const check = await call(true);
      if (!check.ok) { showToast(await apiError(check, "Import fehlgeschlagen."), "error"); return; }
      const found = await check.json();
      if (!found.importable) { showToast(`Nichts Neues zu importieren (${found.skipped} übersprungen).`); return; }
      if (!(await confirm({
        title: `${found.importable} Tankbelege importieren?`,
        message: `Aus Vereinsflieger, ${found.skipped} werden als bereits vorhanden übersprungen.`,
        confirmLabel: "Importieren",
      }))) return;
      const res = await call(false);
      if (!res.ok) { showToast(await apiError(res, "Import fehlgeschlagen."), "error"); return; }
      showToast(`${(await res.json()).imported} Belege importiert.`);
      load();
    } finally {
      setBusy(false);
    }
  };

  const liters = rows.reduce((s, r) => s + r.liters, 0);
  const total = rows.reduce((s, r) => s + r.total, 0);
  const hasInvoices = rows.some((r) => r.invoice);
  const columns = ["Beleg", "Flugzeug", "Kraftstoff", "Menge", "Summe", "Pilot",
    ...(hasInvoices ? ["Rechnung"] : []), ...(vereinsflieger ? ["Vereinsflieger"] : []), ""];

  return (
    <>
      <SectionCard
        title="Tankbelege"
        bodyClassName=""
        actions={
          <>
            <input type="search" aria-label="Nach Kennzeichen oder Pilot suchen" placeholder="Kennzeichen oder Pilot" className="text-sm w-48" style={{ margin: 0, height: 36 }} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            {fuelNames.length > 1 && (
              <select aria-label="Nach Kraftstoff filtern" className="text-sm" style={{ margin: 0, height: 36, padding: "0 10px" }} value={fuel} onChange={(e) => { setFuel(e.target.value); setPage(1); }}>
                <option value="">Alle Kraftstoffe</option>
                {fuelNames.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            )}
            <div className="flex items-center h-9 rounded-lg border border-slate-200 dark:border-slate-700">
              <IconButton icon={ChevronLeft} label="Vorheriger Monat" className="h-8" onClick={() => shift(-1)} />
              <span className="text-sm font-medium min-w-32 text-center">{monthLabel(month)}</span>
              <IconButton icon={ChevronRight} label="Nächster Monat" className="h-8" onClick={() => shift(1)} />
            </div>
            {vereinsflieger && (
              <Button variant="secondary" size="sm" className="h-9" disabled={busy} onClick={book}>Offene buchen</Button>
            )}
            <Button variant="secondary" size="sm" className="h-9 gap-1.5" onClick={download}><Download size={15} aria-hidden="true" />Excel</Button>
          </>
        }
      >
        <dl className="grid grid-cols-3 m-0 divide-x divide-slate-200 dark:divide-slate-800 border-b border-slate-200 dark:border-slate-800">
          {[["Belege", rows.length], ["Getankt", `${liters.toFixed(1).replace(".", ",")} l`], ["Umsatz", euro(total)]].map(([label, value]) => (
            <div key={label} className="px-4 sm:px-6 py-3">
              <dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt>
              <dd className="m-0 mt-0.5 text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">{receipts ? value : "–"}</dd>
            </div>
          ))}
        </dl>
        <div className="overflow-x-auto">
          <table className="table-cards w-full" style={{ margin: 0 }}>
            <thead>
              <tr>
                {columns.map((h, i) => (
                  <th key={i} className={`th-modern ${h === "Menge" || h === "Summe" ? "!text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {receipts && rows.length === 0 && <EmptyRow colSpan={columns.length} icon={Fuel} title="Keine Tankbelege" hint={all.length ? "Suche oder Filter passt zu keinem Beleg dieses Monats." : "In diesem Monat wurde nichts erfasst."} />}
              {rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE).map((r) => (
                <tr key={r.id}>
                  <td data-label="Beleg" className="text-sm whitespace-nowrap">
                    <div>
                      <div className="font-semibold">{r.receipt_no || `ID ${r.id}`}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{timeLabel(r.timestamp)}</div>
                    </div>
                  </td>
                  <td data-label="Flugzeug" className="text-sm whitespace-nowrap">
                    <div>
                      <span className="font-medium">{r.registration}</span> <Badge variant={CUSTOMER_BADGE[r.customer_type]} className="ml-1">{CUSTOMER[r.customer_type]}</Badge>
                    </div>
                  </td>
                  <td data-label="Kraftstoff" className="text-sm">{r.fuel_type}</td>
                  <td data-label="Menge" className="text-sm text-right tabular-nums whitespace-nowrap">
                    <div>
                      <div>{comma(r.liters)} l</div>
                      {r.counter != null && <div className="text-xs text-slate-500 dark:text-slate-400">Zähler {comma(r.counter)}</div>}
                      {r.counter_gap != null && (
                        <Badge variant="warning" title={r.counter_gap > 0
                          ? "Die Tankuhr ist weiter gelaufen als erfasst. Vielleicht fehlt ein Beleg."
                          : "Die Tankuhr zeigt weniger an als erfasst. Zählerstand oder Liter prüfen."}>
                          Zähler {r.counter_gap > 0 ? "+" : "−"}{comma(Math.abs(r.counter_gap))} l
                        </Badge>
                      )}
                    </div>
                  </td>
                  <td data-label="Summe" className="text-sm font-semibold text-right tabular-nums whitespace-nowrap">{euro(r.total)}</td>
                  <td data-label="Pilot" className="text-sm">{r.pilot_name || "–"}</td>
                  {hasInvoices && (
                    <td data-label="Rechnung" className="text-sm whitespace-nowrap">
                      {r.invoice ? (
                        <div>
                          <div className="tabular-nums">{r.invoice.number}</div>
                          <Badge variant={r.invoice.sent ? "success" : "warning"}>{r.invoice.sent ? "versendet" : "nicht versendet"}</Badge>
                        </div>
                      ) : "–"}
                    </td>
                  )}
                  {vereinsflieger && <td data-label="Vereinsflieger">{r.exported ? <Badge variant="success">gebucht</Badge> : <Badge>offen</Badge>}</td>}
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    {vereinsflieger && !r.exported && <IconButton icon={Upload} label={`Beleg ${r.receipt_no || r.id} nach Vereinsflieger buchen`} disabled={busy} onClick={() => bookOne(r)} />}
                    {r.invoice && <IconButton icon={FileText} label={`Rechnung ${r.invoice.number} als PDF`} onClick={() => invoicePdf(r)} />}
                    {r.invoice && <IconButton icon={Mail} label={`Rechnung ${r.invoice.number} verschicken`} disabled={busy} onClick={() => sendInvoice(r)} />}
                    <IconButton icon={Trash2} label={`Beleg ${r.receipt_no || r.id} löschen`} danger onClick={() => remove(r)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager page={current} pages={pages} count={rows.length} onChange={setPage} />
      </SectionCard>

      {vereinsflieger && (
        <SectionCard title="Aus Vereinsflieger importieren" description="Holt frühere Tank-Verkäufe als Belege. Vorhandene werden übersprungen.">
          <div className="flex items-end gap-3 flex-wrap">
            <div><FieldLabel>Von</FieldLabel><input type="date" aria-label="Import von" style={{ margin: 0 }} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><FieldLabel>Bis</FieldLabel><input type="date" aria-label="Import bis" style={{ margin: 0 }} value={to} onChange={(e) => setTo(e.target.value)} /></div>
            <Button variant="secondary" disabled={busy} onClick={importRange}>Importieren</Button>
          </div>
        </SectionCard>
      )}
    </>
  );
}

/* ── Flugzeuge ──────────────────────────────────────────────────────── */

function Aircraft({ fuelTypes, showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [list, setList] = useState(null);
  const [edit, setEdit] = useState(null); // Flugzeug im Dialog (ohne id = neu)
  const [error, setError] = useState("");

  const load = async () => {
    const res = await authFetch("/aircraft");
    if (res.ok) setList(await res.json());
  };
  useLive(load);
  useEffect(() => { load(); }, []);

  const open = (a) => { setError(""); setEdit(a ? { ...a, tank_capacity: a.tank_capacity ?? "" } : { ...EMPTY_AIRCRAFT }); };

  const save = async (e) => {
    e.preventDefault();
    const res = await authFetch(edit.id ? `/aircraft/${edit.id}` : "/aircraft", {
      method: edit.id ? "PUT" : "POST", body: JSON.stringify(edit),
    });
    if (res.ok) { setEdit(null); load(); }
    else setError(await apiError(res, "Speichern fehlgeschlagen."));
  };

  const toggle = async (a) => {
    const res = await authFetch(`/aircraft/${a.id}`, { method: "PUT", body: JSON.stringify({ active: !a.active }) });
    if (!res.ok) showToast(await apiError(res, "Speichern fehlgeschlagen."), "error");
    load();
  };

  const remove = async (a) => {
    if (!(await confirm({
      title: `Flugzeug ${a.registration} löschen?`, message: "Vorhandene Tankbelege bleiben erhalten.",
      confirmLabel: "Flugzeug löschen", danger: true,
    }))) return;
    const res = await authFetch(`/aircraft/${a.id}`, { method: "DELETE" });
    if (!res.ok) showToast(await apiError(res, "Löschen fehlgeschlagen."), "error");
    load();
  };

  const fromReceipts = async () => {
    const call = (preview) => authFetch("/aircraft/from-receipts", { method: "POST", body: JSON.stringify({ preview }) });
    const check = await call(true);
    if (!check.ok) { showToast(await apiError(check, "Fehlgeschlagen."), "error"); return; }
    const found = (await check.json()).aircraft;
    if (!found.length) { showToast("Alle Kennzeichen aus den Belegen sind schon angelegt."); return; }
    if (!(await confirm({
      title: `${found.length} Flugzeuge anlegen?`,
      message: found.map((a) => `${a.registration} (${CUSTOMER[a.customer_type]})`).join(", "),
      confirmLabel: "Anlegen",
    }))) return;
    const res = await call(false);
    if (!res.ok) { showToast(await apiError(res, "Fehlgeschlagen."), "error"); return; }
    const { created } = await res.json();
    showToast(`${created.length} Flugzeug${created.length === 1 ? "" : "e"} angelegt.`);
    load();
  };

  const field = (key, value) => setEdit((a) => ({ ...a, [key]: value }));

  return (
    <SectionCard title="Flugzeuge" description="Die Kundenart bestimmt Preisgruppe und Vereinsflieger-Artikel." bodyClassName=""
      actions={
        <>
          <Button variant="secondary" size="sm" onClick={fromReceipts}>Aus Belegen anlegen</Button>
          <Button size="sm" onClick={() => open(null)}>Neues Flugzeug</Button>
        </>
      }>
      <div className="overflow-x-auto">
        <table className="table-cards w-full" style={{ margin: 0 }}>
          <thead>
            <tr>{["Kennzeichen", "Muster", "Kundenart", "Kraftstoff", "Tankinhalt", ""].map((h, i) => <th key={i} className="th-modern">{h}</th>)}</tr>
          </thead>
          <tbody>
            {list && list.length === 0 && <EmptyRow colSpan={6} icon={Plane} title="Noch keine Flugzeuge" hint="Lege das erste Flugzeug an." />}
            {(list || []).map((a) => (
              <tr key={a.id} style={{ opacity: a.active ? 1 : 0.6 }}>
                <td data-label="Kennzeichen" className="font-semibold text-sm"><div>{a.registration} {!a.active && <Badge className="ml-1">ausgeblendet</Badge>}</div></td>
                <td data-label="Muster" className="text-sm">{a.type || "–"}</td>
                <td data-label="Kundenart"><Badge variant={CUSTOMER_BADGE[a.customer_type]}>{CUSTOMER[a.customer_type]}</Badge></td>
                <td data-label="Kraftstoff" className="text-sm">{a.fuel_type || "–"}</td>
                <td data-label="Tankinhalt" className="text-sm">{a.tank_capacity ? `${comma(a.tank_capacity)} l` : "–"}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  <IconButton icon={Pencil} label={`${a.registration} bearbeiten`} onClick={() => open(a)} />
                  <IconButton icon={a.active ? EyeOff : Eye} label={a.active ? `${a.registration} am Terminal ausblenden` : `${a.registration} am Terminal anzeigen`} onClick={() => toggle(a)} />
                  <IconButton icon={Trash2} label={`${a.registration} löschen`} danger onClick={() => remove(a)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {edit && (
        <Modal title={edit.id ? "Flugzeug bearbeiten" : "Neues Flugzeug"} onClose={() => setEdit(null)} width={440}>
          <form onSubmit={save}>
            <ModalBody className="flex flex-col gap-3">
              <div><FieldLabel>Kennzeichen</FieldLabel><input aria-label="Kennzeichen" placeholder="D-EABC" maxLength={20} style={{ width: "100%", margin: 0 }} value={edit.registration} onChange={(e) => field("registration", e.target.value)} /></div>
              <div><FieldLabel>Muster</FieldLabel><input aria-label="Muster" placeholder="z. B. C172" maxLength={40} style={{ width: "100%", margin: 0 }} value={edit.type} onChange={(e) => field("type", e.target.value)} /></div>
              <div>
                <FieldLabel>Kundenart</FieldLabel>
                <select aria-label="Kundenart" style={{ width: "100%", margin: 0 }} value={edit.customer_type} onChange={(e) => field("customer_type", e.target.value)}>
                  {Object.entries(CUSTOMER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </div>
              <div>
                <FieldLabel>Üblicher Kraftstoff</FieldLabel>
                <select aria-label="Üblicher Kraftstoff" style={{ width: "100%", margin: 0 }} value={edit.fuel_type} onChange={(e) => field("fuel_type", e.target.value)}>
                  <option value="">keine Vorgabe</option>
                  {fuelTypes.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
                </select>
              </div>
              <div><FieldLabel>Tankinhalt in Litern</FieldLabel><input aria-label="Tankinhalt in Litern" inputMode="decimal" placeholder="optional, für die Plausibilitätsprüfung" style={{ width: "100%", margin: 0 }} value={edit.tank_capacity} onChange={(e) => field("tank_capacity", e.target.value)} /></div>
              {error && <p role="alert" className="text-sm text-red-500 m-0">{error}</p>}
            </ModalBody>
            <ModalFooter>
              <Button type="button" variant="secondary" onClick={() => setEdit(null)}>Abbrechen</Button>
              <Button type="submit">Speichern</Button>
            </ModalFooter>
          </form>
        </Modal>
      )}
    </SectionCard>
  );
}

/* ── Einstellungen ──────────────────────────────────────────────────── */

function Config({ config, reload, vereinsflieger, showToast }) {
  const authFetch = useAuth();
  // Ein früher hinterlegter allgemeiner Preis wandert in die Felder der Kundenarten, die noch keinen haben
  const toForm = (t) => ({ ...t, price: "", ...Object.fromEntries(Object.keys(CUSTOMER).map((k) => {
    const own = t[`price_${k}`] != null ? t[`price_${k}`] : t.price > 0 ? t.price : null;
    return [`price_${k}`, own != null ? comma(own) : ""];
  })) });
  const [types, setTypes] = useState(() => config.fuel_types.map(toForm));
  const [buyers, setBuyers] = useState({ club: "", private: "", foreign: "", ...config.fuel_memberids });
  const [format, setFormat] = useState(config.fuel_comment_format);
  const [spid, setSpid] = useState(String(config.fuel_spid || ""));
  const [articles, setArticles] = useState(null);
  const [invoice, setInvoice] = useState({
    fuel_invoice_issuer: config.fuel_invoice_issuer || "", fuel_invoice_tax_id: config.fuel_invoice_tax_id || "",
    fuel_invoice_iban: config.fuel_invoice_iban || "", fuel_invoice_vat: config.fuel_invoice_vat ?? 19,
    fuel_invoice_days: config.fuel_invoice_days ?? 14,
  });
  const [design, setDesign] = useState(null);   // offener Editor: {template, layout}
  const [preview, setPreview] = useState("");
  const editDesign = async () => {
    const res = await authFetch("/fuel-invoice/starter", { method: "POST" });
    if (!res.ok) { showToast(await apiError(res, "Der Editor konnte nicht geöffnet werden."), "error"); return; }
    const starter = await res.json();
    setDesign(config.fuel_invoice_layout?.texts
      ? { template: config.fuel_invoice_template || starter.template, layout: config.fuel_invoice_layout }
      : starter);
  };
  const showPreview = async () => {
    const res = await authFetch("/fuel-invoice/preview", { method: "POST", body: JSON.stringify({}) });
    if (!res.ok) { showToast(await apiError(res, "Vorschau nicht möglich."), "error"); return; }
    setPreview(URL.createObjectURL(await res.blob()));
  };
  const invoiceReady = !!(config.fuel_invoice_issuer && config.fuel_invoice_tax_id);

  const save = async (patch, text = "Gespeichert.") => {
    const res = await authFetch("/settings", { method: "POST", body: JSON.stringify(patch) });
    if (res.ok) { showToast(text); await reload(); }
    else showToast(await apiError(res, "Speichern fehlgeschlagen."), "error");
    return res.ok;
  };

  const change = (i, key, value) => setTypes((list) => list.map((t, j) => (j === i ? { ...t, [key]: value } : t)));

  const loadArticles = async () => {
    const res = await authFetch("/fuel-types/vereinsflieger");
    if (!res.ok) { showToast(await apiError(res, "Abruf fehlgeschlagen."), "error"); return; }
    setArticles((await res.json()).map((a) => ({ ...a, selected: a.assigned || a.likely_fuel })));
  };

  const assign = async () => {
    const items = articles.filter((a) => a.selected).map(({ articleid, name, customer_type, price }) => ({ articleid, name, customer_type, price }));
    const res = await authFetch("/fuel-types/vereinsflieger", { method: "POST", body: JSON.stringify({ items }) });
    if (!res.ok) { showToast(await apiError(res, "Zuordnen fehlgeschlagen."), "error"); return; }
    const d = await res.json();
    setArticles(null);
    setTypes(d.fuel_types.map(toForm));
    reload();
    showToast(`${d.added.length} Sorten angelegt, ${d.updated.length} aktualisiert, Preise übernommen.`);
  };

  const patchArticle = (i, patch) => setArticles((list) => list.map((a, j) => (j === i ? { ...a, ...patch } : a)));

  return (
    <>
      <SectionCard title="Kraftstoffsorten" description="Mit Preis gilt dieser fest am Terminal. Ohne Preis gibt ihn der Pilot ein. Die nächste Belegnummer jeder Sorte ist die letzte Beleg-Nr. plus 1 und rückt mit jedem Beleg nach. Die Preise kommen mit dem Knopf „Artikel aus Vereinsflieger“ oder werden hier je Kundenart eingetragen."
        actions={vereinsflieger && <Button variant="secondary" size="sm" onClick={loadArticles}>Artikel aus Vereinsflieger</Button>}>
        <div className="flex flex-col gap-3">
          {types.map((t, i) => (
            <div key={i} className="flex items-end gap-2 flex-wrap">
              <div className="flex-1" style={{ minWidth: 150 }}><FieldLabel>Sorte</FieldLabel><input aria-label="Sorte" maxLength={40} style={{ width: "100%", margin: 0 }} value={t.name} onChange={(e) => change(i, "name", e.target.value)} /></div>
              <div><FieldLabel>Letzte Beleg-Nr.</FieldLabel><input aria-label="Letzte Belegnummer" inputMode="numeric" maxLength={9} style={{ width: 100, margin: 0 }}
                value={t.last_receipt_no ?? ""} onChange={(e) => change(i, "last_receipt_no", e.target.value.replace(/\D/g, ""))} /></div>
              {Object.entries(CUSTOMER).map(([k, label]) => (
                <div key={k}><FieldLabel>€/l {label}</FieldLabel><input aria-label={`Preis pro Liter ${label}`} inputMode="decimal" style={{ width: 100, margin: 0 }}
                  value={t[`price_${k}`] ?? ""} onChange={(e) => change(i, `price_${k}`, e.target.value)} /></div>
              ))}
              {vereinsflieger && Object.entries(CUSTOMER).map(([k, label]) => (
                <div key={k}><FieldLabel>Artikel {label}</FieldLabel><input aria-label={`Artikel-ID ${label}`} maxLength={20} style={{ width: 100, margin: 0 }}
                  value={t[`articleid_${k}`] ?? t.articleid ?? ""} onChange={(e) => change(i, `articleid_${k}`, e.target.value)} /></div>
              ))}
              <IconButton icon={Trash2} label={`Sorte ${t.name || i + 1} entfernen`} danger onClick={() => setTypes((list) => list.filter((_, j) => j !== i))} />
            </div>
          ))}
          {types.length === 0 && <p className="text-sm text-slate-500 m-0">Noch keine Sorten.</p>}
        </div>
        <div className="flex gap-2 mt-4">
          <Button variant="secondary" onClick={() => setTypes((l) => [...l, { name: "", price: "" }])}>Sorte hinzufügen</Button>
          <Button onClick={() => save({ fuel_types: types }, "Kraftstoffsorten gespeichert.")}>Sorten speichern</Button>
        </div>
      </SectionCard>

      <SectionCard title="Rechnung für Gäste" description="Wer ohne Mitgliedskonto tankt, gibt am Terminal Anschrift und E-Mail an und bekommt die Rechnung als PDF. Dafür muss der E-Mail-Versand eingerichtet sein. Rechnet der Verein diese Verkäufe auch über Vereinsflieger ab, bekommt der Kunde sonst zwei Rechnungen.">
        <ToggleSwitch checked={!!config.fuel_invoice_enabled}
          onChange={() => (invoiceReady || config.fuel_invoice_enabled
            ? save({ fuel_invoice_enabled: !config.fuel_invoice_enabled })
            : showToast("Bitte zuerst Anschrift und Steuernummer speichern.", "error"))}>
          Rechnung automatisch verschicken
        </ToggleSwitch>
        <div className="mt-4">
          <FieldLabel>Name und Anschrift des Vereins</FieldLabel>
          <textarea aria-label="Name und Anschrift des Vereins" rows={4} placeholder={"Demoverein e.V.\nAm Flugplatz 1\n12345 Musterstadt"} className="w-full max-w-md rounded-md border border-slate-300 dark:border-slate-600 bg-transparent px-3 py-2 text-sm"
            value={invoice.fuel_invoice_issuer} onChange={(e) => setInvoice({ ...invoice, fuel_invoice_issuer: e.target.value })} />
        </div>
        <div className="flex items-end gap-3 flex-wrap mt-3">
          {[["fuel_invoice_tax_id", "Steuernummer / USt-IdNr.", 220], ["fuel_invoice_iban", "IBAN", 280],
            ["fuel_invoice_vat", "MwSt % (0 = Kleinunternehmer)", 120], ["fuel_invoice_days", "Zahlungsziel (Tage)", 120]].map(([key, label, width]) => (
            <div key={key}><FieldLabel>{label}</FieldLabel><input aria-label={label} style={{ width, margin: 0 }}
              value={invoice[key]} onChange={(e) => setInvoice({ ...invoice, [key]: e.target.value })} /></div>
          ))}
        </div>
        <div className="mt-4"><Button onClick={() => save(invoice)}>Rechnungsangaben speichern</Button></div>
        <div className="mt-4 flex items-center gap-2 flex-wrap">
          <Button variant="secondary" onClick={editDesign}>Design bearbeiten</Button>
          <Button variant="secondary" onClick={showPreview}>Vorschau</Button>
          {!!config.fuel_invoice_layout?.texts && (
            <Button variant="ghost" onClick={() => save({ fuel_invoice_layout: {}, fuel_invoice_template: "" }, "Standard-Design wiederhergestellt.")}>Auf Standard zurücksetzen</Button>
          )}
        </div>
        {design && (
          <VoucherTemplateEditor invoice template={design.template} layout={design.layout} fields={[]} showToast={showToast}
            onClose={() => setDesign(null)}
            onApply={async (layout, template) => {
              if (await save({ fuel_invoice_layout: layout, fuel_invoice_template: template }, "Design gespeichert.")) setDesign(null);
            }} />
        )}
        {preview && (
          <Modal title="Vorschau Tankrechnung" width={640} onClose={() => { URL.revokeObjectURL(preview); setPreview(""); }}>
            <ModalBody><img src={preview} alt="Vorschau der Rechnung" style={{ width: "100%", border: "1px solid #cbd5e1" }} /></ModalBody>
          </Modal>
        )}
      </SectionCard>

      {vereinsflieger ? (
        <SectionCard title="Buchen nach Vereinsflieger">
          <ToggleSwitch checked={!!config.fuel_export_enabled} onChange={() => save({ fuel_export_enabled: !config.fuel_export_enabled })}>
            Neue Tankbelege automatisch buchen
          </ToggleSwitch>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-4 mb-2">
            Käufer je Kundenart: Mitgliedsnummer aus Vereinsflieger (auch mit Buchstaben). Der Käufer muss dort eine Mitgliedsnummer haben. Leer heißt: Mitgliedsnummer des Piloten.
          </p>
          <div className="flex items-end gap-3 flex-wrap">
            {Object.entries(CUSTOMER).map(([k, label]) => (
              <div key={k}><FieldLabel>{label}</FieldLabel><input aria-label={`Mitgliedsnummer ${label}`} maxLength={12} style={{ width: 130, margin: 0 }}
                value={buyers[k]} onChange={(e) => setBuyers({ ...buyers, [k]: e.target.value.replace(/[^A-Za-z0-9]/g, "") })} /></div>
            ))}
            <div><FieldLabel>Sphäre</FieldLabel><input aria-label="Sphäre" inputMode="numeric" maxLength={9} placeholder="0" style={{ width: 90, margin: 0 }} value={spid} onChange={(e) => setSpid(e.target.value.replace(/\D/g, ""))} /></div>
          </div>
          <div className="mt-4">
            <FieldLabel>Bemerkung der Buchung</FieldLabel>
            <input aria-label="Bemerkung der Buchung" maxLength={100} style={{ width: "100%", maxWidth: 360, margin: 0 }} value={format} onChange={(e) => setFormat(e.target.value)} />
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-0">
              Platzhalter: {"{nr}"} Belegnummer, {"{pilot}"} Pilot, {"{registration}"} Kennzeichen. „{"#{nr} {pilot}"}“ ergibt „#3219 Max Mustermann“.
            </p>
          </div>
          <div className="mt-4">
            <Button onClick={() => save({ fuel_memberids: buyers, fuel_comment_format: format, fuel_spid: spid || 0 })}>Speichern</Button>
          </div>
        </SectionCard>
      ) : (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Buchen und Importieren über Vereinsflieger erscheinen hier, sobald Vereinsflieger unter Einstellungen aktiviert ist.
        </p>
      )}

      {articles && (
        <Modal title="Artikel zuordnen" onClose={() => setArticles(null)} width={640}>
          <ModalBody className="flex flex-col gap-3">
            <p className="text-sm text-slate-500 dark:text-slate-400 m-0">Jeder Artikel gehört zu einer Sorte und einer Kundenart.</p>
            {articles.length === 0 && <p className="text-sm m-0">Keine Artikel mit der Einheit Liter gefunden.</p>}
            {articles.map((a, i) => (
              <div key={a.articleid} className="flex flex-col gap-1 border-b border-slate-200 dark:border-slate-800 pb-2">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" style={{ margin: 0 }} checked={a.selected} onChange={(e) => patchArticle(i, { selected: e.target.checked })} />
                  <span><strong>{a.articleid}</strong> {a.designation}</span>
                  {a.assigned && <Badge>zugeordnet</Badge>}
                </label>
                <div className="flex gap-2">
                  <input aria-label={`Sorte für Artikel ${a.articleid}`} className="flex-1" style={{ margin: 0, minWidth: 0 }} value={a.name} onChange={(e) => patchArticle(i, { name: e.target.value, selected: true })} />
                  <select aria-label={`Kundenart für Artikel ${a.articleid}`} style={{ margin: 0 }} value={a.customer_type} onChange={(e) => patchArticle(i, { customer_type: e.target.value, selected: true })}>
                    <option value="all">Alle</option>
                    {Object.entries(CUSTOMER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </div>
              </div>
            ))}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={() => setArticles(null)}>Abbrechen</Button>
            <Button disabled={!articles.some((a) => a.selected)} onClick={assign}>Übernehmen</Button>
          </ModalFooter>
        </Modal>
      )}
    </>
  );
}
