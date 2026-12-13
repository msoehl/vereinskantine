import { useEffect, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Download, PartyPopper, Plus, Trash2 } from "lucide-react";
import { useAuth } from "../AuthContext";
import { formatEuro } from "../lib/money";
import { PageHeader } from "./ui/page-header";
import { SectionCard } from "./ui/section-card";
import { Tabs } from "./ui/tabs";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { IconButton } from "./ui/icon-button";
import { FieldLabel } from "./ui/field";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { useConfirm } from "./ui/confirm";
import { apiError } from "./ui/list-helpers";
import { useLive } from "../lib/live";

const day = (ts) => new Date(ts).toLocaleDateString("de-DE");
const State = ({ closed }) => <Badge variant={closed ? "default" : "success"}>{closed ? "Beendet" : "Läuft"}</Badge>;

export default function EventsView({ showToast }) {
  const authFetch = useAuth();
  const [events, setEvents] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [create, setCreate] = useState(null); // { name, source, trackStock, busy }

  const load = async () => {
    const res = await authFetch("/events");
    if (res.ok) setEvents(await res.json());
    else showToast(await apiError(res, "Veranstaltungen konnten nicht geladen werden."), "error");
  };
  useEffect(() => { load(); }, []);
  useLive(load);

  const submit = async (e) => {
    e.preventDefault();
    setCreate((c) => ({ ...c, busy: true }));
    const res = await authFetch("/events", { method: "POST", body: JSON.stringify({ name: create.name, source: create.source, track_stock: create.trackStock }) });
    if (!res.ok) {
      showToast(await apiError(res, "Anlegen fehlgeschlagen."), "error");
      setCreate((c) => ({ ...c, busy: false }));
      return;
    }
    const event = await res.json();
    setCreate(null);
    await load();
    setOpenId(event.id);
  };

  if (openId) {
    return <EventDetail id={openId} showToast={showToast} onBack={() => { setOpenId(null); load(); }} />;
  }

  return (
    <>
      <PageHeader title="Feste" description="Eigene Preisliste je Veranstaltung. Helfer kassieren mit ihrem Handy."
        actions={
          <Button onClick={() => setCreate({ name: "", source: "products", trackStock: false, busy: false })}>
            <Plus size={16} aria-hidden="true" /> Neue Veranstaltung
          </Button>
        } />
      {events && !events.length && (
        <div className="empty-state">
          <PartyPopper size={42} aria-hidden="true" className="empty-state-icon" />
          <div className="empty-state-title">Noch keine Veranstaltung</div>
          <div className="empty-state-hint">Lege eine an, zum Beispiel „Sommerfest“.</div>
        </div>
      )}
      <div className="flex flex-col gap-2">
        {(events || []).map((ev) => (
          <button key={ev.id} type="button" onClick={() => setOpenId(ev.id)}
            className="w-full flex items-center gap-3 flex-wrap text-left p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
            <span className="flex-1 min-w-40">
              <span className="block font-semibold break-words">{ev.name}</span>
              <span className="block text-sm text-slate-500 dark:text-slate-400">angelegt am {day(ev.created)} · {ev.count} {ev.count === 1 ? "Verkauf" : "Verkäufe"}</span>
            </span>
            <strong className="tabular-nums">{formatEuro(ev.total)}</strong>
            <State closed={ev.closed} />
          </button>
        ))}
      </div>

      {create && (
        <Modal title="Neue Veranstaltung" onClose={() => setCreate(null)} width={440} initialFocus="input">
          <form onSubmit={submit}>
            <ModalBody>
              <FieldLabel>Name</FieldLabel>
              <input aria-label="Name" required maxLength={60} placeholder="Sommerfest 2027" value={create.name}
                onChange={(e) => setCreate((c) => ({ ...c, name: e.target.value }))} style={{ width: "100%", margin: "0 0 12px" }} />
              <FieldLabel>Preisliste</FieldLabel>
              <select aria-label="Preisliste" value={create.source} onChange={(e) => setCreate((c) => ({ ...c, source: e.target.value }))} style={{ width: "100%", margin: 0 }}>
                <option value="products">Artikel der Kantine übernehmen (Gastpreise)</option>
                {(events || []).map((ev) => <option key={ev.id} value={String(ev.id)}>Kopie von „{ev.name}“</option>)}
                <option value="">Leer anfangen</option>
              </select>
              <p className="text-xs text-slate-400 mt-2 mb-0">Du kannst die Preisliste danach ändern. Die Kantine bleibt unverändert.</p>
              <label className="flex items-center gap-2 mt-3 text-sm cursor-pointer">
                <input type="checkbox" checked={create.trackStock} onChange={(e) => setCreate((c) => ({ ...c, trackStock: e.target.checked }))} style={{ width: "auto", margin: 0 }} />
                Lagerbestand führen
              </label>
              <p className="text-xs text-slate-400 mt-1 mb-0">Du trägst je Artikel die mitgebrachte Menge ein, die Handys zeigen den Rest. Der Bestand der Kantine bleibt unverändert.</p>
            </ModalBody>
            <ModalFooter>
              <Button type="button" variant="secondary" onClick={() => setCreate(null)}>Abbrechen</Button>
              <Button type="submit" disabled={create.busy || !create.name.trim()}>Anlegen</Button>
            </ModalFooter>
          </form>
        </Modal>
      )}
    </>
  );
}

function EventDetail({ id, showToast, onBack }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [event, setEvent] = useState(null);
  const [tab, setTab] = useState(null);

  const load = async () => {
    const res = await authFetch(`/events/${id}`);
    if (!res.ok) { showToast(await apiError(res, "Veranstaltung konnte nicht geladen werden."), "error"); return; }
    const data = await res.json();
    setEvent(data);
    // Ohne Preisliste geht nichts, danach interessiert der Zugang für die Handys
    setTab((t) => t || (data.closed || data.count ? "stats" : data.items.length ? "phones" : "prices"));
  };
  useEffect(() => { load(); }, [id]);
  useLive(load);

  // Während das Fest läuft, die Zahlen aktuell halten
  useEffect(() => {
    if (tab !== "stats" || !event || event.closed) return;
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [tab, event?.closed]);

  const post = async (path, fallback) => {
    const res = await authFetch(`/events/${id}/${path}`, { method: "POST" });
    if (!res.ok) showToast(await apiError(res, fallback), "error");
    await load();
    return res.ok;
  };

  const close = async () => {
    if (!(await confirm({ title: `„${event.name}“ beenden?`, message: "Die Handys können danach nicht mehr kassieren. Die Abrechnung bleibt erhalten.", confirmLabel: "Veranstaltung beenden" }))) return;
    if (await post("close", "Beenden fehlgeschlagen.")) setTab("stats");
  };

  const remove = async () => {
    if (!(await confirm({ title: `„${event.name}“ löschen?`, message: "Die Preisliste geht verloren.", confirmLabel: "Löschen", danger: true }))) return;
    const res = await authFetch(`/events/${id}`, { method: "DELETE" });
    if (res.ok) onBack();
    else showToast(await apiError(res, "Löschen fehlgeschlagen."), "error");
  };

  const back = (
    <Button variant="secondary" size="sm" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> Alle Feste</Button>
  );
  if (!event) return back;

  const tabs = [["stats", "Abrechnung"]];
  tabs.push(["prices", "Preisliste"]);
  if (!event.closed) tabs.push(["phones", "Handys verbinden"]);
  const active = tabs.some(([t]) => t === tab) ? tab : "stats";

  return (
    <>
      <div className="mb-3">{back}</div>
      <PageHeader title={event.name} description={event.closed ? `Beendet am ${day(event.closed)}` : "Läuft – Handys können kassieren."}
        actions={
          <>
            {!event.count && <Button variant="ghost" size="sm" onClick={remove}>Löschen</Button>}
            {event.closed
              ? <Button variant="secondary" size="sm" onClick={() => post("reopen", "Öffnen fehlgeschlagen.")}>Wieder öffnen</Button>
              : <Button variant="secondary" size="sm" onClick={close}>Veranstaltung beenden</Button>}
          </>
        } />
      <Tabs label="Bereiche der Veranstaltung" tabs={tabs} value={active} onChange={(t) => { setTab(t); if (t === "stats") load(); }} idPrefix="event" />
      {active === "stats" && <Stats event={event} showToast={showToast} />}
      {active === "prices" && <PriceList event={event} showToast={showToast} onSaved={load} />}
      {active === "phones" && <Phones event={event} showToast={showToast} />}
    </>
  );
}

function Table({ head, rows }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" style={{ margin: 0, display: "table" }}>
        <thead>
          <tr>{head.map((h, i) => <th key={h} className={`th-modern ${i ? "!text-right" : ""}`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>{row.map((cell, i) => <td key={i} className={i ? "text-right tabular-nums whitespace-nowrap" : "break-words"}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Stats({ event, showToast }) {
  const authFetch = useAuth();
  const s = event.stats;

  const download = async () => {
    const res = await authFetch(`/events/${event.id}/export`);
    if (!res.ok) { showToast(await apiError(res, "Export fehlgeschlagen."), "error"); return; }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || "fest.xlsx";
    a.click();
    URL.revokeObjectURL(url);
  };

  const stocked = event.items.filter((i) => i.stock != null);

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        {[["Einnahmen", formatEuro(s.total)], ["davon bar", formatEuro(s.bar)], ["davon Karte", formatEuro(s.karte)], ["Verkäufe", s.count]].map(([label, value]) => (
          <div key={label} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="text-sm text-slate-500 dark:text-slate-400">{label}</div>
            <div className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-50">{value}</div>
          </div>
        ))}
      </div>
      {event.track_stock && (
        <SectionCard title="Bestand" description={stocked.length ? undefined : "Trage in der Preisliste je Artikel die mitgebrachte Menge ein."} bodyClassName="">
          {stocked.length > 0 && (
            <Table head={["Artikel", "Mitgebracht", "Verkauft", "Rest"]}
              rows={stocked.map((i) => [i.name, i.stock, i.stock - i.remaining,
                <span className={i.remaining <= 0 ? "text-red-500 font-semibold" : ""}>{i.remaining}</span>])} />
          )}
        </SectionCard>
      )}
      {!s.count ? (
        <p className="text-sm text-slate-500">Noch keine Verkäufe.{s.voided ? ` ${s.voided} storniert.` : ""}</p>
      ) : (
        <>
          <SectionCard title="Abrechnung je Helfer" description="So viel Bargeld sollte jede Person abgeben (ohne Wechselgeld vom Anfang)." bodyClassName=""
            actions={<Button variant="secondary" size="sm" onClick={download}><Download size={16} aria-hidden="true" /> Excel</Button>}>
            <Table head={["Name", "Verkäufe", "Bar", "Karte", "Gesamt"]}
              rows={s.cashiers.map((c) => [c.name, c.count, formatEuro(c.bar), formatEuro(c.karte), formatEuro(c.total)])} />
          </SectionCard>
          <SectionCard title="Verkaufte Artikel" description={s.voided ? `Stornierte Verkäufe (${s.voided}) sind nicht mitgezählt.` : undefined} bodyClassName="">
            <Table head={["Artikel", "Preis", "Anzahl", "Umsatz"]}
              rows={s.items.map((i) => [i.name, formatEuro(i.price), i.amount, formatEuro(i.total)])} />
          </SectionCard>
        </>
      )}
    </>
  );
}

let rowKey = 0;
const toRow = (i) => ({ key: ++rowKey, id: i.id, name: i.name, price: i.price.toFixed(2).replace(".", ","), stock: i.stock ?? "", min_age: i.min_age || 0 });

function PriceList({ event, showToast, onSaved }) {
  const authFetch = useAuth();
  const [rows, setRows] = useState(() => event.items.map(toRow));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  const update = (next) => { setRows(next); setDirty(true); };
  const set = (index, field, value) => update(rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  const move = (index, delta) => {
    const next = [...rows];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    update(next);
  };

  const save = async (e) => {
    e.preventDefault();
    const items = rows.map((r) => ({
      id: r.id, name: r.name.trim(), price: Number(r.price.replace(",", ".")), min_age: r.min_age || 0,
      ...(event.track_stock ? { stock: String(r.stock).trim() === "" ? null : Number(r.stock) } : {}),
    }));
    const bad = items.find((i, n) => !i.name || !rows[n].price.trim() || !Number.isFinite(i.price) || i.price < 0);
    if (bad) { showToast("Jeder Artikel braucht einen Namen und einen Preis.", "error"); return; }
    if (items.some((i) => i.stock != null && (!Number.isInteger(i.stock) || i.stock < 0))) {
      showToast("Der Bestand muss eine ganze Zahl sein.", "error");
      return;
    }
    setBusy(true);
    const res = await authFetch(`/events/${event.id}`, { method: "PUT", body: JSON.stringify({ items }) });
    setBusy(false);
    if (!res.ok) { showToast(await apiError(res, "Speichern fehlgeschlagen."), "error"); return; }
    setRows((await res.json()).items.map(toRow));
    setDirty(false);
    showToast("Preisliste gespeichert.");
    onSaved();
  };

  return (
    <SectionCard title="Preisliste" description={`Gilt nur für diese Veranstaltung. Die Handys übernehmen Änderungen innerhalb von 30 Sekunden.${event.track_stock ? " Bestand ist die insgesamt mitgebrachte Menge. Bei Nachschub erhöhst du die Zahl. Leer lassen, wenn du einen Artikel nicht zählen willst." : ""}`}>
      <form onSubmit={save} style={{ maxWidth: 620 }}>
        {rows.map((r, i) => (
          <div key={r.key} className="flex items-center gap-1 flex-wrap sm:flex-nowrap mb-2">
            <input aria-label={`Artikel ${i + 1}: Name`} placeholder="Artikel" maxLength={60} value={r.name} onChange={(e) => set(i, "name", e.target.value)} className="flex-1 min-w-0 basis-full sm:basis-0" style={{ margin: 0 }} />
            <input aria-label={`Artikel ${i + 1}: Preis in Euro`} placeholder="0,00" inputMode="decimal" value={r.price} onChange={(e) => set(i, "price", e.target.value)} style={{ margin: 0, width: 90, textAlign: "right" }} />
            <span className="text-sm text-slate-500 mr-auto sm:mr-2">€</span>
            <select aria-label={`Artikel ${i + 1}: Altersgrenze`} value={r.min_age || 0} onChange={(e) => set(i, "min_age", Number(e.target.value))} style={{ margin: 0, width: 90 }}>
              <option value={0}>ohne</option>
              <option value={16}>ab 16</option>
              <option value={18}>ab 18</option>
            </select>
            {event.track_stock && (
              <input aria-label={`Artikel ${i + 1}: Bestand`} placeholder="Bestand" inputMode="numeric" value={r.stock} onChange={(e) => set(i, "stock", e.target.value)} style={{ margin: 0, width: 90, textAlign: "right" }} />
            )}
            <IconButton icon={ArrowUp} label={`Artikel ${i + 1} nach oben`} disabled={!i} onClick={() => move(i, -1)} />
            <IconButton icon={ArrowDown} label={`Artikel ${i + 1} nach unten`} disabled={i === rows.length - 1} onClick={() => move(i, 1)} />
            <IconButton icon={Trash2} danger label={`Artikel ${i + 1} entfernen`} onClick={() => update(rows.filter((_, n) => n !== i))} />
          </div>
        ))}
        <div className="flex gap-2 flex-wrap mt-3">
          <Button type="button" variant="secondary" size="sm" onClick={() => update([...rows, { key: ++rowKey, name: "", price: "", stock: "", min_age: 0 }])}>
            <Plus size={16} aria-hidden="true" /> Artikel hinzufügen
          </Button>
          <Button type="submit" size="sm" disabled={!dirty || busy}>Preisliste speichern</Button>
        </div>
      </form>
    </SectionCard>
  );
}

function Phones({ event, showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [qr, setQr] = useState(null);

  const load = async () => {
    const res = await authFetch(`/events/${event.id}/qr?origin=${encodeURIComponent(window.location.origin)}`);
    if (res.ok) setQr(await res.json());
    else showToast(await apiError(res, "QR-Code konnte nicht erzeugt werden."), "error");
  };
  useEffect(() => { load(); }, [event.id]);

  const renew = async () => {
    if (!(await confirm({ title: "Neuen Zugang erzeugen?", message: "Alle verbundenen Handys werden getrennt und müssen den neuen QR-Code scannen.", confirmLabel: "Neuen Zugang erzeugen" }))) return;
    const res = await authFetch(`/events/${event.id}/new-link`, { method: "POST" });
    if (res.ok) { await load(); showToast("Neuer QR-Code erzeugt."); }
    else showToast(await apiError(res, "Das hat nicht geklappt."), "error");
  };

  return (
    <SectionCard title="Handys verbinden" description="Helfer öffnen die Seite /fest auf dem Handy und melden sich mit dem Code an, oder sie scannen den QR-Code mit der Kamera. Dann geben sie ihren Namen ein und können kassieren. Das Handy muss im selben WLAN sein wie die Kantine.">
      {!event.items.length && <p role="alert" className="text-sm text-amber-600 mt-0">Die Preisliste ist noch leer.</p>}
      {qr && (
        <div className="flex flex-col items-start gap-3">
          {!qr.reachable && <p role="alert" className="text-sm text-red-500 m-0">Der Rechner ist in keinem Netzwerk. Handys können ihn so nicht erreichen.</p>}
          <img src={qr.qr_image} alt="QR-Code für die Handy-Kasse" className="w-56 max-w-full rounded-lg bg-white" />
          <a href={qr.url} target="_blank" rel="noreferrer" className="text-sm text-blue-600 dark:text-blue-400 underline break-all">{qr.url}</a>
          {qr.code && (
            <p className="m-0 text-sm">Code zum Anmelden: <strong className="text-2xl tracking-widest font-mono">{qr.code}</strong></p>
          )}
          <p className="text-xs text-slate-400 m-0 max-w-md">Wer diesen Code hat, kann für diese Veranstaltung Verkäufe buchen. Beim Beenden wird er ungültig.</p>
          <Button variant="secondary" size="sm" onClick={renew}>Neuen Zugang erzeugen</Button>
        </div>
      )}
    </SectionCard>
  );
}
