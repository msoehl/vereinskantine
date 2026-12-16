import { useEffect, useRef, useState } from "react";
import { QrCode, Undo2 } from "lucide-react";
import { useAuth } from "../AuthContext";
import { Button } from "./ui/button";
import { FieldLabel } from "./ui/field";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { apiError } from "./ui/list-helpers";
import SYMBOLS from "../../../Backend/voucher_symbols.json";

/* Visueller Editor für eigene Gutschein-Vorlagen. Alle Positionen und Größen sind Prozentwerte des Bildes
   (Breiten und Schriftgrößen bezogen auf die Bildbreite), genau so zeichnet sie auch der Server. */

const TEXT_TYPES = [
  ["name", "Gutscheinart", "Schnupperkurs 30 min"],
  ["value", "Wert", "99,00 €"],
  ["code", "Gutscheinnummer", "GS-ABCD2345"],
  ["date", "Ausstellungsdatum", new Date().toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })],
  ["valid_until", "Gültig bis", `Gültig bis 31.12.${new Date().getFullYear() + 3}`],
  ["buyer", "Käufer", "Max Mustermann"],
  ["recipient", "Beschenkte Person", "Erika Beispiel"],
  ["guest", "Gast", "Anna Beispiel"],
];
// Tankrechnung: dieselbe Fläche, andere Angaben; die Positionstabelle ist immer dabei
const today = new Date().toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const INVOICE_TYPES = [
  ["inv_issuer", "Anschrift des Vereins", "Demoverein e.V.\nAm Flugplatz 1\n12345 Musterstadt"],
  ["inv_recipient", "Anschrift des Empfängers", "Erika Beispiel\nMusterweg 2\n12345 Musterstadt"],
  ["inv_number", "Rechnungsnummer", "Rechnung T2026-00001"],
  ["inv_date", "Datum", `Rechnungs- und Leistungsdatum: ${today}`],
  ["inv_tax_id", "Steuernummer", "Steuernummer / USt-IdNr.: 12/345/67890"],
  ["inv_aircraft", "Flugzeug und Tankbeleg", "Flugzeug: D-EABC   Tankbeleg: 3219"],
  ["inv_payment", "Zahlungshinweis", "Bitte überweise den Betrag bis zum …\nIBAN: DE00 0000 0000 0000 0000 00\nVerwendungszweck: T2026-00001"],
];
const INVOICE_TABLE = [["Leistung", "Menge", "Preis je Liter", "Betrag"], ["AVGAS 100LL", "62,50 l", "2,890 €", "180,63 €"],
  ["", "", "Netto", "151,79 €"], ["", "", "Umsatzsteuer 19 %", "28,84 €"], ["", "", "Gesamtbetrag", "180,63 €"]];
const ALL_TYPES = [...TEXT_TYPES, ...INVOICE_TYPES];
const MAX_TEXTS = 20;
const MAX_IMAGES = 10;
const imageIndex = (id) => (String(id).startsWith("img:") ? Number(id.slice(4)) : null);
const shapeIndex = (id) => (String(id).startsWith("shape:") ? Number(id.slice(6)) : null);
const MAX_SHAPES = 20;
// Dieselben Symbole zeichnet auch der Server (voucher_render._draw_symbol)
const SHAPES = { rect: "Rechteck", ellipse: "Kreis", ...Object.fromEntries(Object.entries(SYMBOLS).map(([k, v]) => [k, v.label])) };
const isSymbol = (kind) => kind in SYMBOLS;
const ShapeSymbol = ({ kind, color }) => (
  <svg viewBox="-1 -1 2 2" fill={color} style={{ position: "relative", display: "block", width: "100%", height: "100%" }} aria-hidden="true">
    {SYMBOLS[kind].parts.map((p, i) => (p.c ? <circle key={i} cx={p.c[0]} cy={p.c[1]} r={p.c[2]} /> : <polygon key={i} points={p.p.join(" ")} />))}
  </svg>
);
const shapeName = (shapes, i) => {
  const kind = shapes[i].kind;
  const same = shapes.slice(0, i + 1).filter((s) => s.kind === kind).length;
  return `${SHAPES[kind]} ${same}`;
};
const clamp = (v, low, high) => Math.round(Math.min(Math.max(v, low), Math.max(low, high)) * 10) / 10;

const textName = (e) => (e.key === "custom" ? "Eigener Text" : e.key.startsWith("field:") ? e.key.slice(6) : ALL_TYPES.find(([k]) => k === e.key)?.[1] || e.key);
const textSample = (e) => (e.key === "custom" ? e.text || "Text" : e.key.startsWith("field:") ? `[${e.key.slice(6)}]` : ALL_TYPES.find(([k]) => k === e.key)?.[2] || "");

export default function VoucherTemplateEditor({ title, price, template: initialTemplate, layout: initial, fields, validYears = 3, invoice = false, codeSample = "GS-ABCD2345", onApply, onClose, showToast }) {
  const [template, setTemplate] = useState(initialTemplate); // Hintergrundbild
  // Beispieltext im Editor: Name und Preis dieser Gutscheinart, sonst ein Platzhalter
  const sample = (t) => (t.key === "valid_until" ? (validYears ? `Gültig bis 31.12.${new Date().getFullYear() + validYears}` : "(ohne Ablaufdatum)")
    : t.key === "name" && title ? title : t.key === "code" ? codeSample : t.key === "value" && price ? `${price.toFixed(2).replace(".", ",")} €` : textSample(t));
  const authFetch = useAuth();
  const [url, setUrl] = useState(null);
  const [size, setSize] = useState(null); // Pixelgröße der Vorlage
  const [layout, setLayout] = useState(() => ({
    ...initial, table: initial.table !== false, texts: initial.texts || [], images: initial.images || [], shapes: initial.shapes || [],
    bg: initial.bg || "", table_bg: initial.table_bg || "#d9d9d9", table_color: initial.table_color || "#0f172a",
  }));
  const [palette, setPalette] = useState(false);
  const [zoom, setZoom] = useState(1); // 1 = ganze Vorlage sichtbar
  const [selected, setSelected] = useState(null); // "table" | "qr" | "img:<Index>" | "shape:<Index>" | Index eines Textes
  const [pictures, setPictures] = useState({}); // Dateiname → { url, ratio (Höhe/Breite) }
  const [uploading, setUploading] = useState(false);
  const objectUrls = useRef([]);
  const stage = useRef(null);
  const drag = useRef(null);
  const [history, setHistory] = useState([]); // frühere Stände für "Rückgängig"
  const now = useRef(null);
  now.current = { layout, template };
  const lastChange = useRef({});

  // Vor jeder Änderung aufrufen. Gleicher Schlüssel kurz hintereinander (Regler, Tippen) zählt als ein Schritt.
  const remember = (key) => {
    const time = Date.now();
    const same = key && lastChange.current.key === key && time - lastChange.current.time < 1000;
    lastChange.current = { key, time };
    if (same) return;
    const state = now.current;
    setHistory((h) => [...h.slice(-99), state]);
  };
  const undo = () => {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory((h) => h.slice(0, -1));
    lastChange.current = {};
    setSelected(null);
    setLayout(previous.layout);
    if (previous.template !== template) {
      setSize(null);
      setUrl(null);
      setTemplate(previous.template);
    }
  };
  const undoRef = useRef(undo);
  undoRef.current = undo;
  useEffect(() => {
    const onUndoKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
      if (e.target.matches?.("input:not([type=range]):not([type=checkbox]):not([type=color])")) return; // dort gilt das Rückgängig des Browsers
      e.preventDefault();
      undoRef.current();
    };
    window.addEventListener("keydown", onUndoKey, true); // das Popup hält Tasten sonst zurück
    return () => window.removeEventListener("keydown", onUndoKey, true);
  }, []);

  useEffect(() => {
    let objectUrl;
    let gone = false;
    authFetch(`/voucher-templates/${template}`).then(async (res) => {
      if (!res.ok) { showToast(await apiError(res, "Vorlage konnte nicht geladen werden."), "error"); onClose(); return; }
      const blob = await res.blob();
      if (gone) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => { gone = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [template]);

  // Eingefügte Bilder nachladen; das Seitenverhältnis braucht der Editor für die Grenzen
  const loadPicture = async (file) => {
    const res = await authFetch(`/voucher-templates/${file}`);
    if (!res.ok) return null;
    const pictureUrl = URL.createObjectURL(await res.blob());
    objectUrls.current.push(pictureUrl);
    const image = new Image();
    image.src = pictureUrl;
    await image.decode();
    const picture = { url: pictureUrl, ratio: image.naturalHeight / image.naturalWidth };
    setPictures((p) => ({ ...p, [file]: picture }));
    return picture;
  };
  useEffect(() => {
    [...new Set((initial.images || []).map((i) => i.file))].forEach(loadPicture);
    return () => objectUrls.current.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const ratio = size ? size.w / size.h : 1;
  const imageMax = (file) => Math.min(100, Math.floor(1000 / ((pictures[file]?.ratio || 1) * ratio)) / 10);
  const rows = ["Ausstellungsdatum", ...fields, "Gutscheinnummer"];
  const rowHeight = (w) => (invoice ? w * 0.048 : Math.max(size ? 2400 / size.w : 0, w * 0.075)); // in Prozent der Bildbreite
  const qrMin = size ? Math.max(5, Math.ceil(4000 / size.w)) : 5;
  const qrMax = Math.min(60, Math.floor(100 / ratio));

  // Element verschieben oder skalieren, ohne dass es aus dem Bild läuft
  const place = (l, id, patch) => {
    if (id === "table") {
      const n = { x: Number(l.x), y: Number(l.y), w: Number(l.w), ...patch };
      const w = clamp(n.w, invoice ? 40 : 10, 100);
      return { ...l, w, x: clamp(n.x, 0, 100 - w), y: clamp(n.y, 0, 100 - rows.length * rowHeight(w) * ratio) };
    }
    if (id === "qr") {
      const n = { qr_x: Number(l.qr_x), qr_y: Number(l.qr_y), qr_size: Number(l.qr_size), ...patch };
      const s = clamp(n.qr_size, qrMin, qrMax);
      return { ...l, qr_size: s, qr_x: clamp(n.qr_x, 0, 100 - s), qr_y: clamp(n.qr_y, 0, 100 - s * ratio) };
    }
    const shape = shapeIndex(id);
    if (shape !== null) {
      return {
        ...l,
        shapes: l.shapes.map((e, i) => {
          if (i !== shape) return e;
          const n = { ...e, ...patch };
          const square = isSymbol(e.kind); // die Höhe folgt der Breite
          const w = clamp(n.w, 0.2, square ? Math.min(100, Math.floor(1000 / ratio) / 10) : 100);
          const h = square ? clamp(w * ratio, 0.1, 100) : clamp(n.h, 0.1, 100);
          return { ...n, w, h, x: clamp(n.x, 0, 100 - w), y: clamp(n.y, 0, 100 - h) };
        }),
      };
    }
    const img = imageIndex(id);
    if (img !== null) {
      return {
        ...l,
        images: l.images.map((e, i) => {
          if (i !== img) return e;
          const n = { ...e, ...patch };
          const w = clamp(n.w, 2, imageMax(e.file));
          return { ...n, w, x: clamp(n.x, 0, 100 - w), y: clamp(n.y, 0, 100 - w * (pictures[e.file]?.ratio || 1) * ratio) };
        }),
      };
    }
    return {
      ...l,
      texts: l.texts.map((t, i) => {
        if (i !== id) return t;
        const n = { ...t, ...patch };
        const s = clamp(n.size, 1, 20);
        return { ...n, size: s, x: clamp(n.x, 0, 100), y: clamp(n.y, 0, 100 - s * ratio) };
      }),
    };
  };
  const update = (id, patch) => {
    remember(`${id}:${Object.keys(patch)}`);
    setLayout((l) => place(l, id, patch));
  };
  const setColor = (key, value) => {
    remember(key);
    setLayout((l) => ({ ...l, [key]: value }));
  };

  const values = (l, id) => (id === "table" ? { x: Number(l.x), y: Number(l.y), size: Number(l.w) }
    : id === "qr" ? { x: Number(l.qr_x), y: Number(l.qr_y), size: Number(l.qr_size) }
      : imageIndex(id) !== null ? { x: l.images[imageIndex(id)].x, y: l.images[imageIndex(id)].y, size: l.images[imageIndex(id)].w }
        : shapeIndex(id) !== null ? { x: l.shapes[shapeIndex(id)].x, y: l.shapes[shapeIndex(id)].y, size: l.shapes[shapeIndex(id)].w, height: l.shapes[shapeIndex(id)].h }
          : { x: l.texts[id].x, y: l.texts[id].y, size: l.texts[id].size });
  const keys = (id) => (id === "table" || imageIndex(id) !== null || shapeIndex(id) !== null ? { x: "x", y: "y", size: "w" } : id === "qr" ? { x: "qr_x", y: "qr_y", size: "qr_size" } : { x: "x", y: "y", size: "size" });

  const start = (e, id, mode) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.closest("[data-element]").focus({ preventScroll: true });
    setSelected(id);
    drag.current = { id, mode, px: e.clientX, py: e.clientY, from: values(layout, id) };
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    if (!d.saved) {
      if (Math.abs(e.clientX - d.px) + Math.abs(e.clientY - d.py) < 3) return; // nur angetippt
      d.saved = true;
      remember();
    }
    const box = stage.current.getBoundingClientRect();
    const dx = ((e.clientX - d.px) / box.width) * 100;
    const k = keys(d.id);
    if (d.mode === "move") {
      const patch = { [k.x]: d.from.x + dx, [k.y]: d.from.y + ((e.clientY - d.py) / box.height) * 100 };
      setLayout((l) => place(l, d.id, patch));
    } else {
      // Texte wachsen mit der Höhe des Griffs, Tabelle und QR-Code mit der Breite
      const delta = typeof d.id === "number" ? ((e.clientY - d.py) / box.width) * 100 : dx;
      const patch = { [k.size]: d.from.size + delta };
      if (shapeIndex(d.id) !== null) patch.h = d.from.height + ((e.clientY - d.py) / box.height) * 100;
      setLayout((l) => place(l, d.id, patch));
    }
  };
  const stop = () => { drag.current = null; };

  const onKey = (e, id) => {
    const step = e.shiftKey ? 2 : 0.5;
    const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!arrows[e.key]) return;
    e.preventDefault();
    const from = values(layout, id);
    const k = keys(id);
    update(id, { [k.x]: from.x + arrows[e.key][0], [k.y]: from.y + arrows[e.key][1] });
  };

  const toggleTable = (on) => {
    remember();
    setLayout((l) => (on ? place({ ...l, table: true }, "table", {}) : { ...l, table: false }));
    setSelected(on ? "table" : null);
  };
  const toggleQr = (on) => {
    remember();
    if (!on) { setLayout((l) => ({ ...l, qr_size: 0 })); setSelected(null); return; }
    const s = Math.min(20, qrMax);
    setLayout((l) => place(l, "qr", { qr_size: s, qr_x: 100 - s - 3, qr_y: 100 - s * ratio - 3 }));
    setSelected("qr");
  };
  const addText = (key) => {
    if (!key) return;
    const n = layout.texts.length;
    const element = { key, x: 10, y: 10, size: invoice ? 2.1 : 4, color: "#0f172a", bold: false, center: false, text: key === "custom" ? "Neuer Text" : "" };
    element.y = clamp(10 + (n % 8) * 9, 0, 90);
    remember();
    setLayout((l) => ({ ...l, texts: [...l.texts, element] }));
    setSelected(n);
  };
  const removeText = (i) => {
    remember();
    setLayout((l) => ({ ...l, texts: l.texts.filter((_, j) => j !== i) }));
    setSelected(null);
  };

  const addImage = async (input) => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    setUploading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await authFetch("/voucher-templates/image", { method: "POST", body });
      if (!res.ok) { showToast(await apiError(res, "Upload fehlgeschlagen."), "error"); return; }
      const { file: name } = await res.json();
      const picture = await loadPicture(name);
      if (!picture) { showToast("Bild konnte nicht geladen werden.", "error"); return; }
      const w = clamp(25, 2, Math.min(100, 50 / (picture.ratio * ratio))); // höchstens halbe Vorlagenhöhe
      remember();
      setLayout((l) => ({ ...l, images: [...l.images, { file: name, x: 5, y: 5, w }] }));
      setSelected(`img:${layout.images.length}`);
    } finally {
      setUploading(false);
    }
  };
  const removeImage = (i) => {
    remember();
    setLayout((l) => ({ ...l, images: l.images.filter((_, j) => j !== i) }));
    setSelected(null);
  };

  const changeBackground = async (input) => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    setUploading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await authFetch("/voucher-templates", { method: "POST", body });
      if (!res.ok) { showToast(await apiError(res, "Upload fehlgeschlagen."), "error"); return; }
      const next = (await res.json()).template;
      remember();
      setSize(null);
      setUrl(null);
      setTemplate(next);
      setLayout((l) => ({ ...l, bg: "" })); // sonst würde die Hintergrundfarbe das neue Bild verdecken
    } finally {
      setUploading(false);
    }
  };

  const addShape = (kind) => {
    const w = isSymbol(kind) ? 12 : 20;
    const element = { kind, x: 40, y: 40, w, h: kind === "rect" ? 8 : w * ratio, color: isSymbol(kind) ? "#eab308" : "#2563eb" };
    setPalette(false);
    remember();
    setLayout((l) => ({ ...l, shapes: [...l.shapes, element] }));
    setSelected(`shape:${layout.shapes.length}`);
  };
  const removeShape = (i) => {
    remember();
    setLayout((l) => ({ ...l, shapes: l.shapes.filter((_, j) => j !== i) }));
    setSelected(null);
  };

  const used = new Set(layout.texts.map((t) => t.key));
  const options = [...(invoice ? INVOICE_TYPES : TEXT_TYPES).map(([k, label]) => [k, label]), ...fields.map((f) => [`field:${f}`, f])].filter(([k]) => !used.has(k));
  const text = typeof selected === "number" ? layout.texts[selected] : null;
  const qrOn = Number(layout.qr_size) > 0;
  const picked = imageIndex(selected);
  const shapeAt = shapeIndex(selected);
  const shape = shapeAt !== null ? layout.shapes[shapeAt] : null;
  const sizeRange = shape ? [0.2, 100] : selected === "table" ? [invoice ? 40 : 10, 100] : selected === "qr" ? [qrMin, qrMax]
    : picked !== null && layout.images[picked] ? [2, imageMax(layout.images[picked].file)] : [1, 20];

  // Rahmen mit Anfasser unten rechts, für alle Elementarten gleich
  const element = (id, label, style, children) => (
    // Formen bleiben beim Auswählen hinten, sonst verdeckt ein Farbband alles darauf
    <div key={id} data-element={id} role="group" tabIndex={0} aria-label={label}
      onPointerDown={(e) => start(e, id, "move")} onKeyDown={(e) => onKey(e, id)} onFocus={() => setSelected(id)}
      style={{ position: "absolute", cursor: "move", touchAction: "none", userSelect: "none", outline: selected === id ? "2px solid #2563eb" : "1px dashed rgba(37,99,235,.7)", outlineOffset: 1, zIndex: shapeIndex(id) !== null ? "auto" : selected === id ? 2 : 1, ...style }}>
      {/* größere Greiffläche für dünne Linien */}
      {shapeIndex(id) !== null && <div style={{ position: "absolute", inset: -6 }} />}
      {children}
      {selected === id && (
        <div data-resize aria-hidden="true" onPointerDown={(e) => start(e, id, "resize")}
          style={{ position: "absolute", right: -14, bottom: -14, zIndex: 3, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "nwse-resize", touchAction: "none" }}>
          <div style={{ width: 14, height: 14, borderRadius: 7, background: "#2563eb", border: "2px solid #fff" }} />
        </div>
      )}
    </div>
  );

  const check = (label, checked, onChange) => (
    <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 18, height: 18, margin: 0, padding: 0 }} />
      {label}
    </label>
  );

  const colorField = (label, value, onChange) => (
    <div><FieldLabel>{label}</FieldLabel><input type="color" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 48, height: 36, margin: 0, padding: 2, display: "block" }} /></div>
  );
  const slider = (label, value, [min, max], onChange) => (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <input type="range" aria-label={label} step="0.1" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: 160, margin: 0, padding: 0, display: "block", height: 36 }} />
    </div>
  );

  const rowCqw = rowHeight(Number(layout.w));
  const gap = size ? 300 / size.w : 0;

  return (
    <Modal title={`Design: ${title || (invoice ? "Tankrechnung" : "Gutschein")}`} onClose={onClose} width={960}>
      <ModalBody className="flex flex-col gap-3">
        <p className="text-sm text-slate-500 m-0">Elemente mit Maus oder Finger verschieben. Der blaue Punkt ändert die Größe.</p>

        <div className="flex items-center gap-4 flex-wrap">
          <Button variant="secondary" size="sm" disabled={!size || history.length === 0} onClick={undo}>
            <Undo2 size={14} aria-hidden="true" /> Rückgängig
          </Button>
          <select aria-label="Text hinzufügen" value="" disabled={!size || layout.texts.length >= MAX_TEXTS} onChange={(e) => addText(e.target.value)} style={{ margin: 0, maxWidth: "100%" }}>
            <option value="">+ Text hinzufügen</option>
            {options.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            <option value="custom">Eigener Text</option>
          </select>
          <Button variant="secondary" size="sm" aria-expanded={palette} disabled={!size || layout.shapes.length >= MAX_SHAPES} onClick={() => setPalette((v) => !v)}>
            + Form oder Symbol
          </Button>
          {size && layout.images.length < MAX_IMAGES && (
            <label className="inline-flex items-center cursor-pointer text-sm text-blue-600 dark:text-blue-400 underline focus-within:outline focus-within:outline-2">
              {uploading ? "Lade hoch…" : "Bild einfügen"}
              <input type="file" accept="image/png,image/jpeg" aria-label="Bild einfügen" className="sr-only" disabled={uploading} onChange={(e) => addImage(e.target)} />
            </label>
          )}
          {!invoice && check("Tabelle", layout.table, toggleTable)}
          {!invoice && check("QR-Code", qrOn, toggleQr)}
          <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
            <input type="color" aria-label="Hintergrundfarbe" value={layout.bg || "#ffffff"} onChange={(e) => setColor("bg", e.target.value)} style={{ width: 40, height: 30, margin: 0, padding: 2 }} />
            Hintergrundfarbe
          </label>
          {size && (
            <label className="inline-flex items-center cursor-pointer text-sm text-blue-600 dark:text-blue-400 underline focus-within:outline focus-within:outline-2">
              Hintergrundbild hochladen
              <input type="file" accept="image/png,image/jpeg" aria-label="Hintergrundbild hochladen" className="sr-only" disabled={uploading} onChange={(e) => changeBackground(e.target)} />
            </label>
          )}
        </div>

        {palette && (
          <div role="group" aria-label="Formen und Symbole" style={{ display: "flex", flexWrap: "wrap", gap: 6, flexShrink: 0 }}>
            {Object.entries(SHAPES).map(([k, label]) => (
              <button key={k} type="button" aria-label={label} title={label} onClick={() => addShape(k)}
                className="border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                style={{ width: 44, height: 44, padding: 9, margin: 0, borderRadius: 8, cursor: "pointer", display: "block" }}>
                {isSymbol(k) ? <ShapeSymbol kind={k} color="currentColor" />
                  : <span style={{ display: "block", width: "100%", height: k === "rect" ? "60%" : "100%", background: "currentColor", borderRadius: k === "ellipse" ? "50%" : 2 }} />}
              </button>
            ))}
          </div>
        )}

        {url && (
          <div role="group" aria-label="Zoom" className="flex items-center justify-center gap-2">
            <Button variant="secondary" size="sm" aria-label="Verkleinern" disabled={zoom <= 1} onClick={() => setZoom((z) => z - 0.5)}>−</Button>
            <span className="text-sm text-center" style={{ minWidth: 48 }} aria-live="polite">{zoom * 100} %</span>
            <Button variant="secondary" size="sm" aria-label="Vergrößern" disabled={zoom >= 4} onClick={() => setZoom((z) => z + 0.5)}>+</Button>
          </div>
        )}

        {url && (
          // eigener Rollbereich; der Rand lässt Platz für den Anfasser an den Kanten
          <div style={{ overflow: "auto", maxHeight: "calc(55dvh + 32px)", padding: 16, flexShrink: 0 }}>
          <div ref={stage} data-testid="template-stage" onPointerMove={move} onPointerUp={stop} onPointerCancel={stop}
            onPointerDown={() => setSelected(null)}
            style={{ position: "relative", containerType: "inline-size", width: `calc(min(100%, 55dvh * ${ratio}) * ${zoom})`, margin: "0 auto", overflow: "visible", background: layout.bg || "#fff", boxShadow: "0 0 0 1px rgba(148,163,184,.5)" }}>
            <img src={url} alt="Vorlage" draggable={false} onLoad={(e) => setSize({ w: e.target.naturalWidth, h: e.target.naturalHeight })}
              style={{ display: "block", width: "100%", pointerEvents: "none", opacity: layout.bg ? 0 : 1 }} />

            {size && layout.shapes.map((e, i) => element(`shape:${i}`, shapeName(layout.shapes, i), {
              left: `${e.x}%`, top: `${e.y}%`, width: `${e.w}%`,
              ...(isSymbol(e.kind) ? { aspectRatio: "1" } : { height: `${e.h}%`, background: e.color, borderRadius: e.kind === "ellipse" ? "50%" : 0 }),
            }, isSymbol(e.kind) && <ShapeSymbol kind={e.kind} color={e.color} />))}

            {size && layout.images.map((e, i) => pictures[e.file] && element(`img:${i}`, `Bild ${i + 1}`, { left: `${e.x}%`, top: `${e.y}%`, width: `${e.w}%`, aspectRatio: `${1 / pictures[e.file].ratio}` },
              <img src={pictures[e.file].url} alt="" draggable={false} style={{ display: "block", width: "100%", height: "100%", pointerEvents: "none" }} />))}

            {size && invoice && element("table", "Positionen", { left: `${layout.x}%`, top: `${layout.y}%`, width: `${layout.w}%`, color: layout.table_color, fontSize: `${Number(layout.w) * 26 / 1020}cqw`, fontFamily: "'DejaVu Sans', Arial, sans-serif", whiteSpace: "nowrap" },
              INVOICE_TABLE.map((cells, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "38% 20% 20% 22%", lineHeight: 1.7, textAlign: "right", fontWeight: i === 0 || i === 4 ? 700 : 400, borderBottom: i < 2 ? "1px solid currentColor" : 0 }}>
                  {cells.map((c, j) => <span key={j} style={{ textAlign: j === 0 ? "left" : "right" }}>{c}</span>)}
                </div>
              )))}

            {size && !invoice && layout.table && element("table", "Tabelle", { left: `${layout.x}%`, top: `${layout.y}%`, width: `${layout.w}%` },
              rows.map((r, i) => (
                <div key={i} style={{ display: "flex", gap: `${gap}cqw`, height: `${rowCqw - gap}cqw`, marginBottom: `${gap}cqw`, fontSize: `${rowCqw * 0.46}cqw`, lineHeight: 1, color: layout.table_color }}>
                  {[`${r}:`, i === 0 ? textSample({ key: "date" }) : i === rows.length - 1 ? codeSample : "…"].map((cell, j) => (
                    <div key={j} style={{ width: j ? "54%" : "46%", background: layout.table_bg, display: "flex", alignItems: "center", paddingLeft: `${rowCqw * 0.25}cqw`, overflow: "hidden", whiteSpace: "nowrap", fontWeight: j ? 700 : 400 }}>{cell}</div>
                  ))}
                </div>
              )))}

            {size && layout.texts.map((t, i) => element(i, textName(t), {
              left: `${t.x}%`, top: `${t.y}%`, transform: t.center ? "translateX(-50%)" : undefined,
              fontSize: `${t.size}cqw`, lineHeight: `${t.size * (invoice ? 1.35 : 1)}cqw`,
              ...(invoice ? { marginTop: `-${t.size * 0.175}cqw`, whiteSpace: "pre" } : { height: `${t.size}cqw`, whiteSpace: "nowrap" }),
              color: t.color, fontWeight: t.bold ? 700 : 400, fontFamily: "'DejaVu Sans', Arial, sans-serif",
            }, sample(t)))}

            {size && qrOn && element("qr", "QR-Code", { left: `${layout.qr_x}%`, top: `${layout.qr_y}%`, width: `${layout.qr_size}%`, aspectRatio: "1", background: "#fff", color: "#000" },
              <QrCode style={{ width: "100%", height: "100%" }} strokeWidth={1.5} />)}
          </div>
          </div>
        )}

        {/* feste Mindesthöhe, damit die Vorlage beim Auswählen nicht springt */}
        <div className="flex items-end gap-3 flex-wrap" style={{ minHeight: 62 }}>
          {selected === null && <span className="text-sm text-slate-500 self-center">Element antippen, um es einzustellen.</span>}
          {text?.key === "custom" && (
            <div><FieldLabel>Text</FieldLabel><input aria-label="Text" maxLength={80} value={text.text} onChange={(e) => update(selected, { text: e.target.value })} style={{ margin: 0 }} /></div>
          )}
          {selected !== null && slider(shape && !isSymbol(shape.kind) ? "Breite" : "Größe", values(layout, selected).size, sizeRange, (v) => update(selected, { [keys(selected).size]: v }))}
          {shape && !isSymbol(shape.kind) && slider("Höhe", shape.h, [0.1, 100], (v) => update(selected, { h: v }))}
          {shape && (
            <>
              {colorField("Farbe", shape.color, (v) => update(selected, { color: v }))}
              <Button variant="secondary" size="sm" onClick={() => removeShape(shapeAt)}>Form entfernen</Button>
            </>
          )}
          {selected === "table" && (
            <>
              {!invoice && colorField("Zellenfarbe", layout.table_bg, (v) => setColor("table_bg", v))}
              {colorField("Schriftfarbe", layout.table_color, (v) => setColor("table_color", v))}
            </>
          )}
          {picked !== null && <Button variant="secondary" size="sm" onClick={() => removeImage(picked)}>Bild entfernen</Button>}
          {text && (
            <>
              {colorField("Farbe", text.color, (v) => update(selected, { color: v }))}
              <div className="flex items-center gap-3 h-9">
                {check("Fett", text.bold, (v) => update(selected, { bold: v }))}
                {check("Zentriert", text.center, (v) => update(selected, { center: v }))}
              </div>
              <Button variant="secondary" size="sm" onClick={() => removeText(selected)}>Text entfernen</Button>
            </>
          )}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="secondary" onClick={onClose}>Abbrechen</Button>
        <Button type="button" disabled={!size} onClick={() => onApply({ ...layout, texts: layout.texts.filter((t) => t.key !== "custom" || t.text.trim()) }, template)}>Design speichern</Button>
      </ModalFooter>
    </Modal>
  );
}
