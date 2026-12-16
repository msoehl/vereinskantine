import { useEffect, useRef, useState } from "react";
import { Check, FileDown, Gift, Mail, ScanQrCode, Trash2, Undo2, Upload } from "lucide-react";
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
import { EmptyRow, Pager, apiError } from "./ui/list-helpers";
import VoucherTemplateEditor from "./VoucherTemplateEditor";
import ToggleSwitch from "./ToggleSwitch";
import { readQrCode } from "../lib/qr";
import { useLive } from "../lib/live";

const PAGE_SIZE = 15;
const LAYOUT = { x: 50, y: 30, w: 45, qr_x: 0, qr_y: 0, qr_size: 0, table: true, texts: [], images: [], shapes: [], bg: "", table_bg: "#d9d9d9", table_color: "#0f172a" };

const euro = (v) => `${Number(v || 0).toFixed(2).replace(".", ",")} €`;
const day = (ts) => new Date(ts).toLocaleDateString("de-DE");
const num = (v) => Number(String(v).replace(",", "."));
const isExpired = (v) => !v.redeemed_at && !!v.valid_until && new Date(`${v.valid_until}T23:59:59`) < new Date();
const stateOf = (v) => (v.redeemed_at ? "redeemed" : isExpired(v) ? "expired" : "open");
const STATES = [["all", "Alle"], ["open", "Offen"], ["redeemed", "Eingelöst"], ["expired", "Abgelaufen"]];

export default function GutscheineView({ isAdministrator, vereinsflieger, showToast }) {
  const [tab, setTab] = useState("list");
  const tabs = [["list", "Verkaufte"]];
  if (isAdministrator) tabs.push(["types", "Gutscheinarten"]);
  if (isAdministrator && vereinsflieger) tabs.push(["vf", "Vereinsflieger"]);

  return (
    <>
      <PageHeader title="Gutscheine" description="Gutscheine werden am Terminal verkauft."
        actions={<a href="/gutschein" target="_blank" rel="noreferrer" className="text-sm text-blue-600 dark:text-blue-400 underline">Verkaufs-Terminal öffnen</a>} />
      {tabs.length > 1 && <Tabs label="Bereiche der Gutscheine" tabs={tabs} value={tab} onChange={setTab} idPrefix="voucher" />}
      {tab === "list" && <VoucherList vereinsflieger={vereinsflieger} showToast={showToast} />}
      {tab === "vf" && <VereinsfliegerSettings showToast={showToast} />}
      {tab === "types" && <VoucherTypes showToast={showToast} />}
    </>
  );
}

/* ── Verkaufte Gutscheine ───────────────────────────────────────────── */

function VoucherList({ vereinsflieger, showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [vouchers, setVouchers] = useState(null);
  const [mailReady, setMailReady] = useState(false);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [mail, setMail] = useState(null); // { voucher, to, busy, error }
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const camera = useRef(null);

  const load = async () => {
    const res = await authFetch("/vouchers");
    if (!res.ok) { showToast(await apiError(res, "Gutscheine konnten nicht geladen werden."), "error"); return null; }
    const list = await res.json();
    setVouchers(list);
    return list;
  };
  useLive(load);
  useEffect(() => {
    load();
    authFetch("/vouchers/mail-status").then((r) => (r.ok ? r.json() : null)).then((d) => setMailReady(!!d?.configured)).catch(() => {});
  }, []);

  const query = search.trim().toLowerCase();
  const rows = (vouchers || []).filter((v) => (status === "all" || stateOf(v) === status) && (!query
    || [v.code, v.buyer_name, v.recipient_name, v.guest_name, v.product_name].some((s) => s.toLowerCase().includes(query))));
  const counts = (vouchers || []).reduce((c, v) => ({ ...c, [stateOf(v)]: (c[stateOf(v)] || 0) + 1 }), { all: (vouchers || []).length });
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const open = (vouchers || []).filter((v) => stateOf(v) === "open");
  const pending = vereinsflieger ? (vouchers || []).filter((v) => v.vf_pending).length : 0;

  const transferOne = async (v) => {
    setBusy(true);
    const res = await authFetch(`/vouchers/${v.id}/export-vereinsflieger`, { method: "POST" });
    setBusy(false);
    if (!res.ok) showToast(await apiError(res, "Übertragung fehlgeschlagen."), "error");
    else {
      const d = await res.json();
      if (d.failed) showToast(`${v.code} konnte nicht übertragen werden. Details im Protokoll.`, "error");
      else showToast(`${v.code} ${d.updated ? "aktualisiert" : "übertragen"}.`);
    }
    load();
  };

  const transfer = async () => {
    if (!(await confirm({
      title: `${pending} ${pending === 1 ? "Gutschein" : "Gutscheine"} übertragen?`,
      message: "Alles, was in Vereinsflieger noch fehlt, wird dort angelegt. Von Hand eingetragene Gutscheine stehen danach doppelt da.",
      confirmLabel: "Übertragen",
    }))) return;
    setBusy(true);
    const res = await authFetch("/vouchers/export-vereinsflieger", { method: "POST" });
    setBusy(false);
    if (!res.ok) showToast(await apiError(res, "Übertragung fehlgeschlagen."), "error");
    else {
      const d = await res.json();
      showToast(`${d.exported} übertragen, ${d.updated} aktualisiert, ${d.failed} fehlgeschlagen.`, d.failed ? "error" : "success");
    }
    load();
  };

  const download = async (v) => {
    const res = await authFetch(`/vouchers/${v.id}/render?format=pdf`);
    if (!res.ok) { showToast(await apiError(res, "Das PDF konnte nicht erzeugt werden."), "error"); return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = `Gutschein-${v.code}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const redeem = async (v) => {
    if (!(await confirm({
      title: `Gutschein ${v.code} einlösen?`,
      message: `${isExpired(v) ? `Achtung: seit ${day(v.valid_until)} abgelaufen. ` : ""}${v.product_name}, ${euro(v.value)}, Käufer: ${v.buyer_name}.`,
      confirmLabel: "Einlösen",
    }))) return;
    const res = await authFetch(`/vouchers/${v.id}/redeem`, { method: "POST" });
    if (res.ok) showToast("Gutschein eingelöst.");
    else showToast(await apiError(res, "Einlösen fehlgeschlagen."), "error");
    load();
  };

  const unredeem = async (v) => {
    if (!(await confirm({
      title: `Einlösen von ${v.code} zurücknehmen?`,
      message: `Der Gutschein über ${euro(v.value)} ist danach wieder offen und kann erneut eingelöst werden.`,
      confirmLabel: "Zurücknehmen",
    }))) return;
    const res = await authFetch(`/vouchers/${v.id}/unredeem`, { method: "POST" });
    if (res.ok) showToast("Gutschein ist wieder offen.");
    else showToast(await apiError(res, "Zurücknehmen fehlgeschlagen."), "error");
    load();
  };

  // Foto statt Live-Bild: Der Browser gibt die Kamera nur über HTTPS frei, ein Foto geht immer
  const scan = async (input) => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    setScanning(true);
    const code = (await readQrCode(file).catch(() => ""))?.trim().toUpperCase();
    const list = code ? await load() : null;
    setScanning(false);
    if (!code) { showToast("Kein QR-Code erkannt. Bitte näher herangehen und erneut fotografieren.", "error"); return; }
    if (!list) return;
    const v = list.find((x) => x.code === code);
    if (!v) { showToast("Zu diesem QR-Code gibt es keinen Gutschein.", "error"); return; }
    setSearch(v.code);
    setStatus("all");
    setPage(1);
    if (v.redeemed_at) showToast(`${v.code} wurde schon am ${day(v.redeemed_at)} eingelöst.`, "error");
    else redeem(v);
  };

  const remove = async (v) => {
    if (!(await confirm({
      title: `Gutschein ${v.code} löschen?`,
      message: `${euro(v.value)}, Käufer: ${v.buyer_name}. Der Gutschein ist danach ungültig.`,
      confirmLabel: "Gutschein löschen", danger: true,
    }))) return;
    const res = await authFetch(`/vouchers/${v.id}`, { method: "DELETE" });
    if (!res.ok) showToast(await apiError(res, "Löschen fehlgeschlagen."), "error");
    load();
  };

  const send = async (e) => {
    e.preventDefault();
    setMail((m) => ({ ...m, busy: true, error: "" }));
    const res = await authFetch(`/vouchers/${mail.voucher.id}/send-mail`, { method: "POST", body: JSON.stringify({ to: mail.to.trim() }) });
    if (res.ok) { setMail(null); showToast("Gutschein gesendet."); load(); }
    else {
      const error = await apiError(res, "Versand fehlgeschlagen.");
      setMail((m) => ({ ...m, busy: false, error }));
      load();
    }
  };

  return (
    <SectionCard title="Verkaufte Gutscheine" bodyClassName=""
      description={`${open.length} offen · ${euro(open.reduce((s, v) => s + v.value, 0))} noch einzulösen`}
      actions={
        <>
          {pending > 0 && <Button variant="secondary" size="sm" disabled={busy} onClick={transfer}>{busy ? "Übertrage…" : `Offene übertragen (${pending})`}</Button>}
          <Button variant="secondary" size="sm" disabled={scanning} onClick={() => camera.current.click()}>
            <ScanQrCode size={16} aria-hidden="true" /> {scanning ? "Lese…" : "QR scannen"}
          </Button>
          <input ref={camera} type="file" accept="image/*" capture="environment" aria-label="QR-Code fotografieren" className="sr-only" tabIndex={-1} onChange={(e) => scan(e.target)} />
          <select aria-label="Nach Status filtern" style={{ margin: 0 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            {STATES.map(([k, label]) => <option key={k} value={k}>{label} ({counts[k] || 0})</option>)}
          </select>
          <input type="search" aria-label="Gutscheine suchen" placeholder="Code oder Name suchen" style={{ margin: 0, width: 220, maxWidth: "100%" }} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </>
      }>
      <div className="overflow-x-auto">
        <table className="table-cards w-full" style={{ margin: 0 }}>
          <thead>
            <tr>{["Code", "Verkauft", "Gültig bis", "Gutschein", "Wert", "Käufer", "Zahlung", "Status", ""].map((h, i) => <th key={i} className="th-modern">{h}</th>)}</tr>
          </thead>
          <tbody>
            {vouchers && rows.length === 0 && <EmptyRow colSpan={9} icon={Gift} title={query || status !== "all" ? "Nichts gefunden" : "Noch keine Gutscheine verkauft"} />}
            {rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE).map((v) => (
              <tr key={v.id}>
                <td data-label="Code" className="font-semibold text-sm whitespace-nowrap">{v.code}</td>
                <td data-label="Verkauft" className="text-sm">{day(v.created_at)}</td>
                <td data-label="Gültig bis" className={`text-sm ${isExpired(v) ? "text-red-500 font-semibold" : ""}`}>{v.valid_until ? day(v.valid_until) : "unbegrenzt"}</td>
                <td data-label="Gutschein" className="text-sm">
                  <div className="min-w-0 max-sm:text-right">
                    <div>{v.product_name}</div>
                    {v.extra.length > 0 && <div className="text-xs text-slate-500">{v.extra.map((e) => `${e.label}: ${e.value}`).join(" · ")}</div>}
                  </div>
                </td>
                <td data-label="Wert" className="text-sm font-semibold whitespace-nowrap">{euro(v.value)}</td>
                <td data-label="Käufer" className="text-sm">
                  <div className="min-w-0 max-sm:text-right">
                    <div>{v.buyer_name}</div>
                    {(v.recipient_name || v.guest_name) && <div className="text-xs text-slate-500">für {[v.recipient_name, v.guest_name].filter(Boolean).join(", ")}</div>}
                    {(v.street || v.zipcode || v.town || v.phone || v.email) && <div className="text-xs text-slate-500 break-words">{[v.street, [v.zipcode, v.town].filter(Boolean).join(" "), v.phone, v.email].filter(Boolean).join(" · ")}</div>}
                  </div>
                </td>
                <td data-label="Zahlung" className="text-sm">
                  <div className="min-w-0 max-sm:text-right">
                    <div>{v.payment_method === "cash" ? "bar" : "Karte"}</div>
                    {v.sold_by && <div className="text-xs text-slate-500">bei {v.sold_by}</div>}
                  </div>
                </td>
                <td data-label="Status">
                  <div className="min-w-0 max-sm:text-right">
                    {v.redeemed_at ? <Badge>eingelöst {day(v.redeemed_at)}</Badge>
                      : isExpired(v) ? <Badge variant="destructive">abgelaufen</Badge> : <Badge variant="success">offen</Badge>}
                    {v.mail_status === "sent" && <Badge variant="blue" className="ml-1">gemailt</Badge>}
                    {v.mail_status === "failed" && <Badge variant="destructive" className="ml-1" title={v.mail_error}>Mail-Fehler</Badge>}
                    {vereinsflieger && !v.vf_pending && <Badge variant="blue" className="ml-1">in Vereinsflieger</Badge>}
                    {vereinsflieger && v.vf_pending && (v.vf_error
                      ? <Badge variant="destructive" className="ml-1" title={v.vf_error}>VF-Fehler</Badge>
                      : <Badge className="ml-1">VF offen</Badge>)}
                    {v.redeemed_by && <div className="text-xs text-slate-500 mt-1">von {v.redeemed_by}</div>}
                  </div>
                </td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {vereinsflieger && v.vf_pending && <IconButton icon={Upload} label={`${v.code} nach Vereinsflieger übertragen`} disabled={busy} onClick={() => transferOne(v)} />}
                  {!v.redeemed_at && <IconButton icon={Check} label={`${v.code} einlösen`} onClick={() => redeem(v)} />}
                  {v.redeemed_at && <IconButton icon={Undo2} label={`Einlösen von ${v.code} zurücknehmen`} onClick={() => unredeem(v)} />}
                  <IconButton icon={FileDown} label={`PDF von ${v.code} herunterladen`} onClick={() => download(v)} />
                  {mailReady && <IconButton icon={Mail} label={`${v.code} per E-Mail senden`} onClick={() => setMail({ voucher: v, to: v.email || v.recipient_email, busy: false, error: "" })} />}
                  <IconButton icon={Trash2} label={`${v.code} löschen`} danger onClick={() => remove(v)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={current} pages={pages} count={rows.length} onChange={setPage} />

      {mail && (
        <Modal title={`${mail.voucher.code} per E-Mail senden`} onClose={() => setMail(null)} width={440}>
          <form onSubmit={send} noValidate>
            <ModalBody>
              <FieldLabel>E-Mail-Adresse</FieldLabel>
              <input type="email" aria-label="E-Mail-Adresse" style={{ width: "100%", margin: 0 }} value={mail.to} onChange={(e) => setMail({ ...mail, to: e.target.value })} />
              {mail.error && <p role="alert" className="text-sm text-red-500 mt-2 mb-0">{mail.error}</p>}
            </ModalBody>
            <ModalFooter>
              <Button type="button" variant="secondary" onClick={() => setMail(null)}>Abbrechen</Button>
              <Button type="submit" disabled={mail.busy || !mail.to.trim()}>{mail.busy ? "Sende…" : "Senden"}</Button>
            </ModalFooter>
          </form>
        </Modal>
      )}
    </SectionCard>
  );
}

/* ── Gutscheinarten ─────────────────────────────────────────────────── */

const splitFields = (text) => [...new Set(text.split(",").map((f) => f.trim()).filter(Boolean))].slice(0, 6);

// Bezeichnung der Mengenangabe, so wie der Server sie speichert
const calcLabel = (t) => (t.calc_mode ? t.calc_label.replaceAll(",", " ").replace(/\s+/g, " ").trim() : "");
// Zusatzangaben samt Mengenangabe, in der Reihenfolge des Servers
const allFields = (t) => {
  const label = calcLabel(t);
  const fields = splitFields(t.fields);
  if (!label || fields.includes(label)) return fields;
  return t.calc_mode === "unit" ? [label, ...fields.slice(0, 5)] : [...fields.slice(0, 5), label];
};

const Line = ({ children }) => <div className="flex flex-wrap items-center gap-2">{children}</div>;

// Formularwerte → das Format, das der Server speichert
// Beispielnummer für den Design-Editor
const codeSample = (pattern) => (pattern || "GS-{XXXXXXXX}")
  .replace("{JJJJ}", new Date().getFullYear()).replace("{JJ}", String(new Date().getFullYear()).slice(2))
  .replace(/\{(N+)\}/g, (_, n) => "1".padStart(n.length, "0")).replace(/\{(X+)\}/g, (_, x) => "ABCD2345EF".slice(0, x.length));

const toPayload = (t) => ({
  name: t.name.trim(),
  price: num(t.price) || 0,
  calc: t.calc_mode ? {
    mode: t.calc_mode, label: calcLabel(t), unit: t.calc_unit.trim(),
    base: num(t.calc_base) || 0, block: num(t.calc_block) || 0, step: num(t.calc_step) || 0,
  } : null,
  fields: allFields(t),
  valid_years: Number(t.valid_years),
  code_pattern: t.code_pattern.trim(),
  template: t.template,
  layout: t.layout,
});
const german = (value) => (value ? String(value).replace(".", ",") : "");
const toForm = (t) => ({
  name: t.name || "", price: german(t.price), valid_years: t.valid_years ?? 3, code_pattern: t.code_pattern || "",
  calc_mode: t.calc?.mode || "", calc_label: t.calc?.label || "", calc_unit: t.calc?.unit || "",
  calc_base: String(t.calc?.base ?? ""), calc_block: String(t.calc?.block ?? ""), calc_step: german(t.calc?.step),
  // Die Mengenangabe steht im eigenen Feld, sonst bliebe sie beim Umbenennen doppelt stehen
  fields: (t.fields || []).filter((f) => f !== t.calc?.label).join(", "),
  template: t.template || "", layout: { ...LAYOUT, ...(t.layout || {}) },
});

function VoucherTypes({ showToast }) {
  const authFetch = useAuth();
  const [types, setTypes] = useState(null);
  const [preview, setPreview] = useState(null); // { name, url }
  const [editing, setEditing] = useState(null); // { index, template, layout } im Design-Editor
  const [copying, setCopying] = useState(null); // { from, to: [Index] }

  useEffect(() => {
    fetch("/settings").then((r) => r.json()).then((c) => setTypes((c.voucher_types || []).map(toForm))).catch(() => {});
  }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  if (!types) return null;

  const change = (i, patch) => setTypes((list) => list.map((t, j) => (j === i ? { ...t, ...patch } : t)));

  const save = async (list = types, done = "Gutscheinarten gespeichert.") => {
    const broken = list.find((t) => t.calc_mode && (!calcLabel(t)
      || (t.calc_mode === "step" && !(num(t.calc_block) >= 1 && num(t.calc_step) >= 0.01 && num(t.calc_step) <= 1000))));
    if (broken) {
      showToast(`${broken.name.trim() || "Gutscheinart"}: Bitte die Preisberechnung vollständig ausfüllen.`, "error");
      return;
    }
    const res = await authFetch("/settings", { method: "POST", body: JSON.stringify({ voucher_types: list.map(toPayload) }) });
    if (res.ok) showToast(done);
    else showToast(await apiError(res, "Speichern fehlgeschlagen."), "error");
  };

  // Ohne eigene Vorlage startet der Editor mit dem Standard-Design
  const design = async (i) => {
    const t = types[i];
    if (t.template) { setEditing({ index: i, template: t.template, layout: t.layout }); return; }
    const res = await authFetch("/voucher-templates/starter", { method: "POST" });
    if (!res.ok) { showToast(await apiError(res, "Der Editor konnte nicht geöffnet werden."), "error"); return; }
    setEditing({ index: i, ...(await res.json()) });
  };

  const applyDesign = (layout, template) => {
    const list = types.map((t, i) => (i === editing.index ? { ...t, layout, template } : t));
    setTypes(list);
    setEditing(null);
    save(list, "Design gespeichert.");
  };

  // Lücke in den Sätzen der Preisangabe
  const blank = (i, key, label, placeholder, width, maxLength) => (
    <input aria-label={label} placeholder={placeholder} maxLength={maxLength} style={{ width, margin: 0 }}
      value={types[i][key]} onChange={(e) => change(i, { [key]: e.target.value })} />
  );

  const typeName = (i) => types[i].name.trim() || `Gutscheinart ${i + 1}`;
  const copyDesign = () => {
    const { template, layout } = types[copying.from];
    const list = types.map((t, i) => (copying.to.includes(i) ? { ...t, template, layout: structuredClone(layout) } : t));
    setTypes(list);
    setCopying(null);
    save(list, "Design kopiert.");
  };

  const show = async (t) => {
    const res = await authFetch("/voucher-templates/preview", { method: "POST", body: JSON.stringify(toPayload(t)) });
    if (!res.ok) { showToast(await apiError(res, "Vorschau nicht möglich."), "error"); return; }
    setPreview({ name: t.name, url: URL.createObjectURL(await res.blob()) });
  };

  return (
    <SectionCard title="Gutscheinarten" description="Jede Art hat Name und Preis. Zusatzangaben fragt das Terminal beim Verkauf ab.">
      <div className="flex flex-col gap-3">
        {types.length === 0 && <p className="text-sm text-slate-500 m-0">Noch keine Gutscheinart angelegt.</p>}
        {types.map((t, i) => (
          <fieldset key={i} className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 m-0 min-w-0 flex flex-col gap-3">
            <div className="flex items-end gap-2">
              <div className="flex-1 min-w-0"><FieldLabel>Name</FieldLabel><input aria-label="Name der Gutscheinart" placeholder="z. B. Schnupperkurs 30 min" maxLength={60} style={{ width: "100%", margin: 0 }} value={t.name} onChange={(e) => change(i, { name: e.target.value })} /></div>
              <IconButton icon={Trash2} label={`Gutscheinart ${t.name || i + 1} entfernen`} danger onClick={() => setTypes((l) => l.filter((_, j) => j !== i))} />
            </div>
            <div className="flex flex-col gap-2 text-sm">
              <FieldLabel>Preis</FieldLabel>
              <div className="flex flex-wrap gap-x-5 gap-y-1">
                {[["", "Fester Preis"], ["unit", "Preis pro Einheit"], ["step", "Grundpreis + Aufpreis"]].map(([mode, text]) => (
                  <label key={mode} className="flex items-center gap-2 cursor-pointer min-h-11">
                    <input type="radio" name={`preisart-${i}`} style={{ margin: 0, width: 18, height: 18 }} checked={t.calc_mode === mode} onChange={() => change(i, { calc_mode: mode })} />
                    {text}
                  </label>
                ))}
              </div>
              {t.calc_mode === "" && (
                <Line>Der Gutschein kostet {blank(i, "price", "Preis", "40,00", 90)} €.</Line>
              )}
              {t.calc_mode === "unit" && (
                <>
                  <Line>Das Terminal fragt nach {blank(i, "calc_label", "Name der Angabe", "z. B. Stunden", 180, 40)}</Line>
                  <Line>Jede {blank(i, "calc_unit", "Einheit", "Std.", 80, 10)} kostet {blank(i, "price", "Preis", "12,00", 90)} €.</Line>
                </>
              )}
              {t.calc_mode === "step" && (
                <>
                  <Line>Das Terminal fragt nach {blank(i, "calc_label", "Name der Angabe", "z. B. Ausklinkhöhe", 180, 40)} in {blank(i, "calc_unit", "Einheit", "m", 80, 10)}</Line>
                  <Line>Bis {blank(i, "calc_base", "Grundmenge", "500", 90)} {t.calc_unit} kostet der Gutschein {blank(i, "price", "Grundpreis", "40,00", 90)} €.</Line>
                  <Line>Darüber kommen je angefangene {blank(i, "calc_block", "Schrittgröße", "100", 90)} {t.calc_unit} {blank(i, "calc_step", "Aufpreis in Euro", "5,00", 90)} € dazu.</Line>
                </>
              )}
            </div>
            <div><FieldLabel>Weitere Angaben ohne Einfluss auf den Preis (mit Komma getrennt)</FieldLabel><input aria-label="Zusatzangaben" placeholder="z. B. Anzahl Personen, Wunschtermin" style={{ width: "100%", margin: 0 }} value={t.fields} onChange={(e) => change(i, { fields: e.target.value })} /></div>
            <div>
              <FieldLabel>Nummernmuster</FieldLabel>
              <input aria-label="Nummernmuster" maxLength={40} placeholder="GS-{XXXXXXXX}" style={{ margin: 0, maxWidth: "100%" }}
                value={t.code_pattern} onChange={(e) => change(i, { code_pattern: e.target.value.toUpperCase() })} />
              <p className="text-xs text-slate-500 mt-1 mb-0">Z. B. {"SF-{JJJJ}-{NNN}"} ergibt SF-2026-001. {"{XXXX}"} steht für Zufallszeichen. Leer: GS- und 8 Zufallszeichen.</p>
            </div>
            <div>
              <FieldLabel>Gültigkeit</FieldLabel>
              <select aria-label="Gültigkeit" style={{ margin: 0, maxWidth: "100%" }} value={t.valid_years} onChange={(e) => change(i, { valid_years: Number(e.target.value) })}>
                <option value={0}>Ohne Ablaufdatum</option>
                {[...new Set([1, 2, 3, 4, 5, 10, Number(t.valid_years)])].filter(Boolean).sort((a, b) => a - b)
                  .map((n) => <option key={n} value={n}>{n} {n === 1 ? "Jahr" : "Jahre"}{n === 3 ? " (Standard)" : ""}</option>)}
              </select>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" onClick={() => design(i)}>Design bearbeiten</Button>
              <Button variant="secondary" size="sm" onClick={() => show(t)}>Vorschau</Button>
              <Badge variant={t.template ? "blue" : "default"}>{t.template ? "eigenes Design" : "Standard-Design"}</Badge>
              {t.template && types.length > 1 && <Button variant="secondary" size="sm" onClick={() => setCopying({ from: i, to: [] })}>Design kopieren</Button>}
              {t.template && <Button variant="secondary" size="sm" onClick={() => change(i, { template: "", layout: { ...LAYOUT } })}>Zurück zum Standard</Button>}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="flex gap-2 mt-4">
        <Button variant="secondary" onClick={() => setTypes((l) => [...l, toForm({})])}>Gutscheinart hinzufügen</Button>
        <Button onClick={() => save()}>Speichern</Button>
      </div>

      {editing && types[editing.index] && (
        <VoucherTemplateEditor title={types[editing.index].name.trim()} price={num(types[editing.index].price) || 0}
          template={editing.template} layout={{ ...LAYOUT, ...editing.layout }} fields={allFields(types[editing.index])} validYears={Number(types[editing.index].valid_years)} codeSample={codeSample(types[editing.index].code_pattern)}
          showToast={showToast} onClose={() => setEditing(null)} onApply={applyDesign} />
      )}

      {copying && (
        <Modal title={`Design von ${typeName(copying.from)} kopieren`} onClose={() => setCopying(null)} width={440}>
          <ModalBody className="flex flex-col gap-2">
            <p className="text-sm text-slate-500 m-0">Das bisherige Design der ausgewählten Arten wird ersetzt.</p>
            {types.map((t, i) => i !== copying.from && (
              <label key={i} className="flex items-center gap-2 text-sm cursor-pointer min-h-11">
                <input type="checkbox" style={{ width: 18, height: 18, margin: 0, padding: 0 }} checked={copying.to.includes(i)}
                  onChange={(e) => setCopying({ ...copying, to: e.target.checked ? [...copying.to, i] : copying.to.filter((j) => j !== i) })} />
                {typeName(i)}
              </label>
            ))}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={() => setCopying(null)}>Abbrechen</Button>
            <Button disabled={copying.to.length === 0} onClick={copyDesign}>Kopieren</Button>
          </ModalFooter>
        </Modal>
      )}

      {preview && (
        <Modal title={`Vorschau: ${preview.name}`} onClose={() => setPreview(null)} width={800}>
          <ModalBody><img src={preview.url} alt={`Vorschau ${preview.name}`} className="w-full rounded bg-white" /></ModalBody>
        </Modal>
      )}
    </SectionCard>
  );
}

/* ── Vereinsflieger ─────────────────────────────────────────────────── */

function VereinsfliegerSettings({ showToast }) {
  const authFetch = useAuth();
  const [enabled, setEnabled] = useState(null);

  useEffect(() => {
    fetch("/settings").then((r) => r.json()).then((c) => setEnabled(!!c.voucher_export_enabled)).catch(() => {});
  }, []);

  if (enabled === null) return null;

  const toggle = async () => {
    const res = await authFetch("/settings", { method: "POST", body: JSON.stringify({ voucher_export_enabled: !enabled }) });
    if (res.ok) { setEnabled(!enabled); showToast("Gespeichert."); }
    else showToast(await apiError(res, "Speichern fehlgeschlagen."), "error");
  };

  return (
    <SectionCard title="Übertragung nach Vereinsflieger">
      <ToggleSwitch checked={enabled} onChange={toggle}>Gutscheine automatisch übertragen</ToggleSwitch>
      <p className="text-sm text-slate-500 dark:text-slate-400 mt-4 mb-0">
        Verkaufte Gutscheine erscheinen in der Gutscheinverwaltung von Vereinsflieger. Beim Einlösen wird der Status dort auf „Eingelöst“ gesetzt, beim Löschen auf „Storniert“.
        Das Verkaufs-Terminal fragt dann Vor- und Nachname getrennt ab.
      </p>
    </SectionCard>
  );
}
