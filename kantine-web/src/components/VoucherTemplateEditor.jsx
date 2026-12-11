import { useEffect, useRef, useState } from "react";
import { QrCode } from "lucide-react";
import { useAuth } from "../AuthContext";
import { Button } from "./ui/button";
import { FieldLabel } from "./ui/field";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { apiError } from "./ui/list-helpers";

/* Visueller Editor für eigene Gutschein-Vorlagen. Alle Positionen und Größen sind Prozentwerte des Bildes
   (Breiten und Schriftgrößen bezogen auf die Bildbreite), genau so zeichnet sie auch der Server. */

const TEXT_TYPES = [
  ["name", "Gutscheinart", "Schnupperflug 30 min"],
  ["value", "Wert", "99,00 €"],
  ["code", "Gutscheinnummer", "GS-ABCD2345"],
  ["date", "Ausstellungsdatum", new Date().toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })],
  ["buyer", "Käufer", "Max Mustermann"],
  ["recipient", "Beschenkte Person", "Erika Beispiel"],
  ["guest", "Fluggast", "Anna Beispiel"],
];
const MAX_TEXTS = 20;
const MAX_IMAGES = 10;
const imageIndex = (id) => (String(id).startsWith("img:") ? Number(id.slice(4)) : null);
const clamp = (v, low, high) => Math.round(Math.min(Math.max(v, low), Math.max(low, high)) * 10) / 10;

const textName = (e) => (e.key === "custom" ? "Eigener Text" : e.key.startsWith("field:") ? e.key.slice(6) : TEXT_TYPES.find(([k]) => k === e.key)?.[1] || e.key);
const textSample = (e) => (e.key === "custom" ? e.text || "Text" : e.key.startsWith("field:") ? `[${e.key.slice(6)}]` : TEXT_TYPES.find(([k]) => k === e.key)?.[2] || "");

export default function VoucherTemplateEditor({ title, price, template: initialTemplate, layout: initial, fields, onApply, onClose, showToast }) {
  const [template, setTemplate] = useState(initialTemplate); // Hintergrundbild
  // Beispieltext im Editor: Name und Preis dieser Gutscheinart, sonst ein Platzhalter
  const sample = (t) => (t.key === "name" && title ? title : t.key === "value" && price ? `${price.toFixed(2).replace(".", ",")} €` : textSample(t));
  const authFetch = useAuth();
  const [url, setUrl] = useState(null);
  const [size, setSize] = useState(null); // Pixelgröße der Vorlage
  const [layout, setLayout] = useState(() => ({ ...initial, table: initial.table !== false, texts: initial.texts || [], images: initial.images || [] }));
  const [selected, setSelected] = useState(null); // "table" | "qr" | "img:<Index>" | Index eines Textes
  const [pictures, setPictures] = useState({}); // Dateiname → { url, ratio (Höhe/Breite) }
  const [uploading, setUploading] = useState(false);
  const objectUrls = useRef([]);
  const stage = useRef(null);
  const drag = useRef(null);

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
  const rowHeight = (w) => Math.max(size ? 2400 / size.w : 0, w * 0.075); // in Prozent der Bildbreite
  const qrMin = size ? Math.max(5, Math.ceil(4000 / size.w)) : 5;
  const qrMax = Math.min(60, Math.floor(100 / ratio));

  // Element verschieben oder skalieren, ohne dass es aus dem Bild läuft
  const place = (l, id, patch) => {
    if (id === "table") {
      const n = { x: Number(l.x), y: Number(l.y), w: Number(l.w), ...patch };
      const w = clamp(n.w, 10, 100);
      return { ...l, w, x: clamp(n.x, 0, 100 - w), y: clamp(n.y, 0, 100 - rows.length * rowHeight(w) * ratio) };
    }
    if (id === "qr") {
      const n = { qr_x: Number(l.qr_x), qr_y: Number(l.qr_y), qr_size: Number(l.qr_size), ...patch };
      const s = clamp(n.qr_size, qrMin, qrMax);
      return { ...l, qr_size: s, qr_x: clamp(n.qr_x, 0, 100 - s), qr_y: clamp(n.qr_y, 0, 100 - s * ratio) };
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
  const update = (id, patch) => setLayout((l) => place(l, id, patch));

  const values = (l, id) => (id === "table" ? { x: Number(l.x), y: Number(l.y), size: Number(l.w) }
    : id === "qr" ? { x: Number(l.qr_x), y: Number(l.qr_y), size: Number(l.qr_size) }
      : imageIndex(id) !== null ? { x: l.images[imageIndex(id)].x, y: l.images[imageIndex(id)].y, size: l.images[imageIndex(id)].w }
        : { x: l.texts[id].x, y: l.texts[id].y, size: l.texts[id].size });
  const keys = (id) => (id === "table" || imageIndex(id) !== null ? { x: "x", y: "y", size: "w" } : id === "qr" ? { x: "qr_x", y: "qr_y", size: "qr_size" } : { x: "x", y: "y", size: "size" });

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
    const box = stage.current.getBoundingClientRect();
    const dx = ((e.clientX - d.px) / box.width) * 100;
    const k = keys(d.id);
    if (d.mode === "move") {
      update(d.id, { [k.x]: d.from.x + dx, [k.y]: d.from.y + ((e.clientY - d.py) / box.height) * 100 });
    } else {
      // Texte wachsen mit der Höhe des Griffs, Tabelle und QR-Code mit der Breite
      const delta = typeof d.id === "number" ? ((e.clientY - d.py) / box.width) * 100 : dx;
      update(d.id, { [k.size]: d.from.size + delta });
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
    setLayout((l) => (on ? place({ ...l, table: true }, "table", {}) : { ...l, table: false }));
    setSelected(on ? "table" : null);
  };
  const toggleQr = (on) => {
    if (!on) { setLayout((l) => ({ ...l, qr_size: 0 })); setSelected(null); return; }
    const s = Math.min(20, qrMax);
    setLayout((l) => place(l, "qr", { qr_size: s, qr_x: 100 - s - 3, qr_y: 100 - s * ratio - 3 }));
    setSelected("qr");
  };
  const addText = (key) => {
    if (!key) return;
    const n = layout.texts.length;
    const element = { key, x: 10, y: 10, size: 4, color: "#0f172a", bold: false, center: false, text: key === "custom" ? "Neuer Text" : "" };
    element.y = clamp(10 + (n % 8) * 9, 0, 90);
    setLayout((l) => ({ ...l, texts: [...l.texts, element] }));
    setSelected(n);
  };
  const removeText = (i) => {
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
      setLayout((l) => ({ ...l, images: [...l.images, { file: name, x: 5, y: 5, w }] }));
      setSelected(`img:${layout.images.length}`);
    } finally {
      setUploading(false);
    }
  };
  const removeImage = (i) => {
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
      setSize(null);
      setUrl(null);
      setTemplate(next);
    } finally {
      setUploading(false);
    }
  };

  const used = new Set(layout.texts.map((t) => t.key));
  const options = [...TEXT_TYPES.map(([k, label]) => [k, label]), ...fields.map((f) => [`field:${f}`, f])].filter(([k]) => !used.has(k));
  const text = typeof selected === "number" ? layout.texts[selected] : null;
  const qrOn = Number(layout.qr_size) > 0;
  const picked = imageIndex(selected);
  const sizeRange = selected === "table" ? [10, 100] : selected === "qr" ? [qrMin, qrMax]
    : picked !== null && layout.images[picked] ? [2, imageMax(layout.images[picked].file)] : [1, 20];

  // Rahmen mit Anfasser unten rechts, für alle Elementarten gleich
  const element = (id, label, style, children) => (
    <div key={id} data-element={id} role="group" tabIndex={0} aria-label={label}
      onPointerDown={(e) => start(e, id, "move")} onKeyDown={(e) => onKey(e, id)} onFocus={() => setSelected(id)}
      style={{ position: "absolute", cursor: "move", touchAction: "none", userSelect: "none", outline: selected === id ? "2px solid #2563eb" : "1px dashed rgba(37,99,235,.7)", outlineOffset: 1, zIndex: selected === id ? 2 : 1, ...style }}>
      {children}
      {selected === id && (
        <div data-resize aria-hidden="true" onPointerDown={(e) => start(e, id, "resize")}
          style={{ position: "absolute", right: -14, bottom: -14, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "nwse-resize", touchAction: "none" }}>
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

  const rowCqw = rowHeight(Number(layout.w));
  const gap = size ? 300 / size.w : 0;

  return (
    <Modal title={`Design: ${title || "Gutschein"}`} onClose={onClose} width={960}>
      <ModalBody className="flex flex-col gap-3">
        <p className="text-sm text-slate-500 m-0">Elemente mit Maus oder Finger verschieben. Der blaue Punkt ändert die Größe.</p>

        <div className="flex items-center gap-4 flex-wrap">
          <select aria-label="Text hinzufügen" value="" disabled={!size || layout.texts.length >= MAX_TEXTS} onChange={(e) => addText(e.target.value)} style={{ margin: 0, maxWidth: "100%" }}>
            <option value="">+ Text hinzufügen</option>
            {options.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            <option value="custom">Eigener Text</option>
          </select>
          {size && layout.images.length < MAX_IMAGES && (
            <label className="inline-flex items-center cursor-pointer text-sm text-blue-600 dark:text-blue-400 underline focus-within:outline focus-within:outline-2">
              {uploading ? "Lade hoch…" : "Bild einfügen"}
              <input type="file" accept="image/png,image/jpeg" aria-label="Bild einfügen" className="sr-only" disabled={uploading} onChange={(e) => addImage(e.target)} />
            </label>
          )}
          {check("Tabelle", layout.table, toggleTable)}
          {check("QR-Code", qrOn, toggleQr)}
          {size && (
            <label className="inline-flex items-center cursor-pointer text-sm text-blue-600 dark:text-blue-400 underline focus-within:outline focus-within:outline-2">
              Hintergrund ändern
              <input type="file" accept="image/png,image/jpeg" aria-label="Hintergrund ändern" className="sr-only" disabled={uploading} onChange={(e) => changeBackground(e.target)} />
            </label>
          )}
        </div>

        {url && (
          <div ref={stage} data-testid="template-stage" onPointerMove={move} onPointerUp={stop} onPointerCancel={stop}
            onPointerDown={() => setSelected(null)}
            style={{ position: "relative", containerType: "inline-size", width: `min(100%, calc(55dvh * ${ratio}))`, margin: "0 auto", flexShrink: 0, background: "#fff", boxShadow: "0 0 0 1px rgba(148,163,184,.5)" }}>
            <img src={url} alt="Vorlage" draggable={false} onLoad={(e) => setSize({ w: e.target.naturalWidth, h: e.target.naturalHeight })}
              style={{ display: "block", width: "100%", pointerEvents: "none" }} />

            {size && layout.images.map((e, i) => pictures[e.file] && element(`img:${i}`, `Bild ${i + 1}`, { left: `${e.x}%`, top: `${e.y}%`, width: `${e.w}%`, aspectRatio: `${1 / pictures[e.file].ratio}` },
              <img src={pictures[e.file].url} alt="" draggable={false} style={{ display: "block", width: "100%", height: "100%", pointerEvents: "none" }} />))}

            {size && layout.table && element("table", "Tabelle", { left: `${layout.x}%`, top: `${layout.y}%`, width: `${layout.w}%` },
              rows.map((r, i) => (
                <div key={i} style={{ display: "flex", gap: `${gap}cqw`, height: `${rowCqw - gap}cqw`, marginBottom: `${gap}cqw`, fontSize: `${rowCqw * 0.46}cqw`, lineHeight: 1, color: "#282828" }}>
                  {[`${r}:`, i === 0 ? textSample({ key: "date" }) : i === rows.length - 1 ? "GS-ABCD2345" : "…"].map((cell, j) => (
                    <div key={j} style={{ width: j ? "54%" : "46%", background: "#d9d9d9", display: "flex", alignItems: "center", paddingLeft: `${rowCqw * 0.25}cqw`, overflow: "hidden", whiteSpace: "nowrap", fontWeight: j ? 700 : 400 }}>{cell}</div>
                  ))}
                </div>
              )))}

            {size && layout.texts.map((t, i) => element(i, textName(t), {
              left: `${t.x}%`, top: `${t.y}%`, transform: t.center ? "translateX(-50%)" : undefined,
              fontSize: `${t.size}cqw`, height: `${t.size}cqw`, lineHeight: `${t.size}cqw`, whiteSpace: "nowrap",
              color: t.color, fontWeight: t.bold ? 700 : 400, fontFamily: "'DejaVu Sans', Arial, sans-serif",
            }, sample(t)))}

            {size && qrOn && element("qr", "QR-Code", { left: `${layout.qr_x}%`, top: `${layout.qr_y}%`, width: `${layout.qr_size}%`, aspectRatio: "1", background: "#fff", color: "#000" },
              <QrCode style={{ width: "100%", height: "100%" }} strokeWidth={1.5} />)}
          </div>
        )}

        {/* feste Mindesthöhe, damit die Vorlage beim Auswählen nicht springt */}
        <div className="flex items-end gap-3 flex-wrap" style={{ minHeight: 62 }}>
          {selected === null && <span className="text-sm text-slate-500 self-center">Element antippen, um es einzustellen.</span>}
          {text?.key === "custom" && (
            <div><FieldLabel>Text</FieldLabel><input aria-label="Text" maxLength={80} value={text.text} onChange={(e) => update(selected, { text: e.target.value })} style={{ margin: 0 }} /></div>
          )}
          {selected !== null && (
            <div>
              <FieldLabel>Größe</FieldLabel>
              <input type="range" aria-label="Größe" step="0.5"
                min={sizeRange[0]} max={sizeRange[1]}
                value={values(layout, selected).size} onChange={(e) => update(selected, { [keys(selected).size]: Number(e.target.value) })}
                style={{ width: 160, margin: 0, padding: 0, display: "block", height: 36 }} />
            </div>
          )}
          {picked !== null && <Button variant="secondary" size="sm" onClick={() => removeImage(picked)}>Bild entfernen</Button>}
          {text && (
            <>
              <div><FieldLabel>Farbe</FieldLabel><input type="color" aria-label="Farbe" value={text.color} onChange={(e) => update(selected, { color: e.target.value })} style={{ width: 48, height: 36, margin: 0, padding: 2, display: "block" }} /></div>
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
