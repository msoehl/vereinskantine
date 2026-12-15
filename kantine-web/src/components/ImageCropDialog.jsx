/* Ausschnitt für ein Produktbild wählen. Beim Öffnen ist der Bildinhalt schon erkannt
   (ohne Rand bzw. transparenten Hintergrund), der Rahmen lässt sich verschieben und ziehen. */
import { useEffect, useRef, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { Button } from "./ui/button";

const MAX_W = 520;
const MAX_H = 400;
const MIN_SIZE = 16;      // kleinster Ausschnitt in Bildpunkten
const OUT_MAX = 1600;     // der Server verkleinert ohnehin auf 1200
const HANDLES = [
  ["nw", 0, 0], ["n", 0.5, 0], ["ne", 1, 0], ["e", 1, 0.5],
  ["se", 1, 1], ["s", 0.5, 1], ["sw", 0, 1], ["w", 0, 0.5],
];
const CURSORS = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };

/* Findet den Bereich mit Inhalt: bei Transparenz alles Sichtbare, sonst alles, was sich
   von der Randfarbe abhebt. Rückgabe in Bildpunkten, Standard ist das ganze Bild. */
function detectContent(img) {
  const W = img.naturalWidth, H = img.naturalHeight;
  const full = { x: 0, y: 0, w: W, h: H };
  const scale = Math.min(1, 300 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  let data;
  try { data = ctx.getImageData(0, 0, w, h).data; } catch { return full; }

  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) clear++;
  const hasAlpha = clear > w * h * 0.01;

  let isBackground;
  if (hasAlpha) {
    isBackground = i => data[i + 3] < 24;
  } else {
    const rs = [], gs = [], bs = [];
    const edge = (x, y) => { const i = (y * w + x) * 4; rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]); };
    for (let x = 0; x < w; x++) { edge(x, 0); edge(x, h - 1); }
    for (let y = 1; y < h - 1; y++) { edge(0, y); edge(w - 1, y); }
    const median = list => list.sort((a, b) => a - b)[list.length >> 1];
    const mr = median(rs), mg = median(gs), mb = median(bs);
    isBackground = i => Math.abs(data[i] - mr) + Math.abs(data[i + 1] - mg) + Math.abs(data[i + 2] - mb) < 60;
  }

  const cols = new Array(w).fill(0), rows = new Array(h).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isBackground((y * w + x) * 4)) { cols[x]++; rows[y]++; }
    }
  }
  const first = list => list.findIndex(n => n >= 2);
  const last = list => list.length - 1 - [...list].reverse().findIndex(n => n >= 2);
  const x0 = first(cols), x1 = last(cols), y0 = first(rows), y1 = last(rows);
  if (x0 < 0 || y0 < 0 || x1 < x0 || y1 < y0) return full;

  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.04) + 1;
  const left = Math.max(0, x0 - pad), top = Math.max(0, y0 - pad);
  const right = Math.min(w, x1 + 1 + pad), bottom = Math.min(h, y1 + 1 + pad);
  const box = {
    x: Math.round(left / scale), y: Math.round(top / scale),
    w: Math.min(W, Math.round((right - left) / scale)), h: Math.min(H, Math.round((bottom - top) / scale)),
  };
  // Ein winziger Treffer ist meist Rauschen, dann lieber das ganze Bild anbieten
  return box.w * box.h < W * H * 0.04 ? full : box;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export default function ImageCropDialog({ file, onCancel, onConfirm }) {
  const [url, setUrl] = useState(null);
  const [img, setImg] = useState(null);
  const [crop, setCrop] = useState(null);
  const [failed, setFailed] = useState(false);
  const drag = useRef(null);

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    const image = new Image();
    image.onload = () => { setImg(image); setCrop(detectContent(image)); };
    image.onerror = () => setFailed(true);
    image.src = objectUrl;
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  if (failed) {
    // Nicht lesbar im Browser (zum Beispiel TIFF): das Original geht unverändert an den Server
    return (
      <Modal title="Bildausschnitt" onClose={onCancel}>
        <ModalBody>
          <p className="text-sm">Dieses Bild lässt sich hier nicht anzeigen. Es kann trotzdem ohne Ausschnitt hochgeladen werden.</p>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onCancel}>Abbrechen</Button>
          <Button type="button" onClick={() => onConfirm(file)}>Ohne Ausschnitt hochladen</Button>
        </ModalFooter>
      </Modal>
    );
  }

  const W = img?.naturalWidth || 1, H = img?.naturalHeight || 1;
  const scale = Math.min(MAX_W / W, MAX_H / H, 1);
  const shownW = Math.round(W * scale), shownH = Math.round(H * scale);

  const begin = (mode) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, startX: e.clientX, startY: e.clientY, from: { ...crop } };
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.startX) / scale, dy = (e.clientY - d.startY) / scale;
    let { x, y, w, h } = d.from;
    if (d.mode === "move") {
      x = clamp(x + dx, 0, W - w);
      y = clamp(y + dy, 0, H - h);
    } else {
      let x1 = x + w, y1 = y + h;
      if (d.mode.includes("w")) x = clamp(x + dx, 0, x1 - MIN_SIZE);
      if (d.mode.includes("e")) x1 = clamp(x1 + dx, x + MIN_SIZE, W);
      if (d.mode.includes("n")) y = clamp(y + dy, 0, y1 - MIN_SIZE);
      if (d.mode.includes("s")) y1 = clamp(y1 + dy, y + MIN_SIZE, H);
      w = x1 - x; h = y1 - y;
    }
    setCrop({ x, y, w, h });
  };
  const end = () => { drag.current = null; };

  const confirm = () => {
    const c = { x: Math.round(crop.x), y: Math.round(crop.y), w: Math.round(crop.w), h: Math.round(crop.h) };
    const k = Math.min(1, OUT_MAX / Math.max(c.w, c.h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(c.w * k));
    canvas.height = Math.max(1, Math.round(c.h * k));
    canvas.getContext("2d").drawImage(img, c.x, c.y, c.w, c.h, 0, 0, canvas.width, canvas.height);
    // PNG behält Transparenz; der Server wandelt ohnehin in WebP um
    canvas.toBlob(blob => {
      if (!blob) { onConfirm(file); return; }
      onConfirm(new File([blob], "produktbild.png", { type: "image/png" }));
    }, "image/png");
  };

  const changed = crop && (crop.x > 0 || crop.y > 0 || crop.w < W || crop.h < H);

  return (
    <Modal title="Bildausschnitt wählen" onClose={onCancel} width={600}>
      <ModalBody>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
          Der Rahmen zeigt, was später als Produktbild erscheint. Verschiebe ihn oder ziehe an den Rändern. Der Vorschlag ist automatisch erkannt.
        </p>
        {img && crop ? (
          <div
            style={{ position: "relative", width: shownW, height: shownH, margin: "0 auto", userSelect: "none", touchAction: "none", overflow: "hidden", borderRadius: 6,
              backgroundImage: "linear-gradient(45deg,#cbd5e1 25%,transparent 25%,transparent 75%,#cbd5e1 75%),linear-gradient(45deg,#cbd5e1 25%,#f1f5f9 25%,#f1f5f9 75%,#cbd5e1 75%)",
              backgroundSize: "16px 16px", backgroundPosition: "0 0,8px 8px" }}
            onPointerMove={move} onPointerUp={end} onPointerCancel={end}
          >
            <img src={url} alt="" draggable={false} style={{ width: shownW, height: shownH, display: "block", pointerEvents: "none" }} />
            <div
              onPointerDown={begin("move")}
              style={{
                position: "absolute", left: crop.x * scale, top: crop.y * scale, width: crop.w * scale, height: crop.h * scale,
                boxShadow: "0 0 0 9999px rgba(15,23,42,0.55)", border: "2px solid #3b82f6", cursor: "move", boxSizing: "border-box",
              }}
            >
              {HANDLES.map(([name, fx, fy]) => (
                <div
                  key={name}
                  onPointerDown={begin(name)}
                  style={{
                    position: "absolute", left: `calc(${fx * 100}% - 8px)`, top: `calc(${fy * 100}% - 8px)`, width: 16, height: 16,
                    background: "#fff", border: "2px solid #3b82f6", borderRadius: 4, cursor: CURSORS[name], boxSizing: "border-box",
                  }}
                />
              ))}
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-400">Bild wird geladen…</p>
        )}
        {crop && (
          <p className="text-xs text-slate-400 mt-3 mb-0 text-center">
            Ausschnitt: {Math.round(crop.w)} × {Math.round(crop.h)} Punkte
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="ghost" onClick={() => img && setCrop(detectContent(img))} disabled={!img}>Automatisch erkennen</Button>
        <Button type="button" variant="ghost" onClick={() => setCrop({ x: 0, y: 0, w: W, h: H })} disabled={!img}>Ganzes Bild</Button>
        <Button type="button" variant="secondary" onClick={onCancel}>Abbrechen</Button>
        <Button type="button" onClick={confirm} disabled={!crop}>{changed ? "Zuschneiden und hochladen" : "Hochladen"}</Button>
      </ModalFooter>
    </Modal>
  );
}
