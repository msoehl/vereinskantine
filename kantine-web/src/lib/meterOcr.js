/* Zählerstand aus einem Foto lesen. Die Erkennung (Tesseract) läuft auf dem Handy; das Foto
   verlässt das Gerät nicht. Die Dateien dafür liefert die Kantine selbst unter /assets/ocr
   aus, sie funktioniert also ohne Internet. */

const MAX_REFUEL = 2000; // Liter; mehr nimmt auch der Server nicht an

let workerPromise = null;

function getWorker() {
  workerPromise ||= (async () => {
    const { createWorker } = await import("tesseract.js");
    const base = `${window.location.origin}/assets/ocr`;
    return createWorker("eng", 1, { workerPath: `${base}/worker.min.js`, corePath: base, langPath: base });
  })().catch((e) => {
    workerPromise = null; // beim nächsten Foto neu versuchen
    throw e;
  });
  return workerPromise;
}

/* Schwellwert zwischen dunkel und hell nach Otsu */
function threshold(gray) {
  const hist = new Array(256).fill(0);
  for (const v of gray) hist[v]++;
  const sum = hist.reduce((s, n, i) => s + n * i, 0);
  let sumDark = 0, dark = 0, best = 0, result = 127;
  for (let t = 0; t < 256; t++) {
    dark += hist[t];
    if (!dark) continue;
    const light = gray.length - dark;
    if (!light) break;
    sumDark += t * hist[t];
    const diff = sumDark / dark - (sum - sumDark) / light;
    const variance = dark * light * diff * diff;
    if (variance > best) { best = variance; result = t; }
  }
  return result;
}

/* Ausschnitt aus der Bildmitte (Anteile der Bildgröße), Schrift dunkel auf hell.
   rotate: schief gehaltenes Handy ausgleichen (Grad). bright: nur sehr helle Stellen gelten als
   Schrift – für Rollenzählwerke mit weißen Ziffern in schwarzen Feldern auf grauem Blech. */
function prepare(image, { w, h, binary, bright, rotate = 0 }) {
  const sw = image.width * w, sh = image.height * h;
  const scale = Math.min(2, 1200 / sw);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotate * Math.PI) / 180);
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, -canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = pixels.data;
  const gray = new Uint8Array(d.length / 4);
  for (let i = 0; i < gray.length; i++) gray[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
  const t = bright ? 200 : threshold(gray);
  // Zählwerke haben oft weiße Ziffern auf schwarzem Grund: überwiegt Dunkles, wird umgekehrt
  let darkCount = 0;
  for (const v of gray) if (v <= t) darkCount++;
  const invert = bright || darkCount > gray.length / 2;
  for (let i = 0; i < gray.length; i++) {
    let v = binary ? (gray[i] > t ? 255 : 0) : gray[i];
    if (invert) v = 255 - v;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

/* Zahlen aus dem erkannten Text. Rollenzählwerke haben Lücken zwischen den Ziffern,
   deshalb zählt auch jede Zeile ohne Leerzeichen. */
function tokens(text) {
  const found = new Set();
  for (const line of text.split("\n")) {
    for (const part of [...line.split(/\s+/), line.replace(/\s+/g, "")]) {
      const clean = part.replace(/[^0-9.,]/g, "").replace(/^[.,]+|[.,]+$/g, "");
      if (clean.replace(/[.,]/g, "").length >= 3) found.add(clean);
    }
  }
  return [...found];
}

/* Mögliche Werte einer Zahl. Das Komma wird oft übersehen oder ist nur eine andere Farbe,
   daher auch mit einer oder zwei Nachkommastellen. */
function values(token) {
  const digits = token.replace(/[.,]/g, "");
  const result = [];
  const separator = Math.max(token.lastIndexOf("."), token.lastIndexOf(","));
  if (separator > 0) {
    const decimals = token.length - separator - 1;
    result.push({ value: Number(digits) / 10 ** decimals, weight: 3 });
  }
  result.push({ value: Number(digits), weight: 2 });
  result.push({ value: Number(digits) / 10, weight: 1 });
  result.push({ value: Number(digits) / 100, weight: 0.5 });
  return result.filter((r) => r.value < 1e9);
}

/* Liefert den wahrscheinlichsten Zählerstand oder null. Ist der letzte Stand bekannt,
   kommt nur ein Wert in Frage, der darüber liegt und zu einer Tankfüllung passt. */
export async function readMeter(file, lastCounter) {
  const image = await createImageBitmap(file);
  const worker = await getWorker();
  const score = new Map();
  const variants = [
    { w: 1, h: 1, binary: false, mode: "11" },
    { w: 0.9, h: 0.5, binary: true, mode: "6" },
    { w: 0.8, h: 0.35, binary: false, mode: "7" },
    { w: 1, h: 1, binary: true, mode: "6" },
    { w: 0.7, h: 0.28, binary: true, bright: true, mode: "7" },
    { w: 0.65, h: 0.28, binary: true, mode: "7" },
    { w: 0.8, h: 0.35, binary: false, rotate: -4, mode: "7" },
    { w: 0.8, h: 0.35, binary: false, rotate: 4, mode: "7" },
  ];
  for (const variant of variants) {
    await worker.setParameters({ tessedit_char_whitelist: "0123456789.,", tessedit_pageseg_mode: variant.mode });
    const { data } = await worker.recognize(prepare(image, variant));
    const seen = new Map(); // je Bildvariante zählt jeder Wert nur einmal
    for (const token of tokens(data.text)) {
      for (const { value, weight } of values(token)) {
        if (lastCounter != null) {
          if (!(value > lastCounter && value - lastCounter <= MAX_REFUEL)) continue;
        } else if (weight < 2) continue; // ohne Vergleich nicht raten, wo das Komma steht
        const points = weight + token.length / 10;
        seen.set(value, Math.max(seen.get(value) || 0, points));
      }
    }
    for (const [value, points] of seen) score.set(value, (score.get(value) || 0) + points);
  }
  image.close?.();
  const best = [...score].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}
