/* EAN-13 und EAN-8 als SVG zeichnen und ein druckbares Blatt mit allen Produkten bauen */

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = L.map(c => [...c].map(b => (b === "1" ? "0" : "1")).join(""));
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

export function checkDigit(body) {
  let sum = 0;
  [...body].reverse().forEach((d, i) => { sum += Number(d) * (i % 2 === 0 ? 3 : 1); });
  return String((10 - (sum % 10)) % 10);
}

export function isValidEan(code) {
  return /^(\d{8}|\d{13})$/.test(code) && checkDigit(code.slice(0, -1)) === code.slice(-1);
}

/* Muster aus Strichen (1) und Lücken (0) */
function modules(code) {
  const digits = [...code].map(Number);
  if (code.length === 8) {
    return "101" + digits.slice(0, 4).map(d => L[d]).join("") + "01010" + digits.slice(4).map(d => R[d]).join("") + "101";
  }
  const parity = PARITY[digits[0]];
  const left = digits.slice(1, 7).map((d, i) => (parity[i] === "L" ? L : G)[d]).join("");
  return "101" + left + "01010" + digits.slice(7).map(d => R[d]).join("") + "101";
}

/* Gültiger Code → SVG-Text, sonst null. Es kommen nur Ziffern hinein, daher ist das Einfügen als HTML unbedenklich. */
export function eanSvg(code) {
  if (!isValidEan(code)) return null;
  const bits = modules(code);
  const quiet = 9, bar = 46, guard = 52;
  const width = bits.length + quiet * 2;
  const guardAt = code.length === 8 ? [0, 1, 2, 31, 32, 33, 34, 35, 64, 65, 66] : [0, 1, 2, 45, 46, 47, 48, 49, 92, 93, 94];
  let rects = "";
  for (let i = 0; i < bits.length;) {
    if (bits[i] === "0") { i++; continue; }
    let j = i;
    while (j < bits.length && bits[j] === "1") j++;
    const tall = guardAt.includes(i);
    rects += `<rect x="${quiet + i}" y="0" width="${j - i}" height="${tall ? guard : bar}"/>`;
    i = j;
  }
  const text = (x, str) => `<text x="${x}" y="${guard + 8}" font-size="9" text-anchor="middle" font-family="monospace" letter-spacing="1.4">${str}</text>`;
  const labels = code.length === 8
    ? text(quiet + 17, code.slice(0, 4)) + text(quiet + 50, code.slice(4))
    : `<text x="${quiet - 2}" y="${guard + 8}" font-size="9" text-anchor="end" font-family="monospace">${code[0]}</text>`
      + text(quiet + 24, code.slice(1, 7)) + text(quiet + 71, code.slice(7));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${guard + 11}" shape-rendering="crispEdges" fill="#000">${rects}${labels}</svg>`;
}

/* Öffnet ein Blatt mit allen Produkten, nach Kategorien geordnet, und startet den Druck.
   categories: Kategorien in der Reihenfolge der Verwaltung, products: Produkte mit ean. */
export function printEanSheet(categories, products, clubName = "") {
  const win = window.open("", "_blank");
  if (!win) return false;
  const known = categories.map(c => c.name);
  const groups = known.map(name => ({ name, items: products.filter(p => p.category === name) }));
  const rest = products.filter(p => !known.includes(p.category));
  if (rest.length) groups.push({ name: "Ohne Kategorie", items: rest });

  const doc = win.document;
  doc.title = "Produkt-Strichcodes";
  const style = doc.createElement("style");
  style.textContent = `
    @page { size: A4; margin: 12mm; }
    body { font-family: sans-serif; color: #000; margin: 0; }
    h1 { font-size: 16pt; margin: 0 0 2mm; }
    .sub { font-size: 9pt; color: #444; margin: 0 0 6mm; }
    section { margin-bottom: 6mm; }
    h2 { font-size: 12pt; margin: 0 0 2mm; padding-bottom: 1mm; border-bottom: 0.4mm solid #000; break-after: avoid; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; }
    .card { border: 0.2mm solid #888; border-radius: 1.5mm; padding: 2mm 3mm; text-align: center; break-inside: avoid; }
    .name { font-size: 9.5pt; font-weight: 600; margin-bottom: 1mm; overflow-wrap: anywhere; }
    .card svg { width: 100%; max-width: 48mm; height: auto; display: block; margin: 0 auto; }
    .plain { font-family: monospace; font-size: 11pt; padding: 6mm 0; }
    .hint { font-size: 7.5pt; color: #555; }
  `;
  doc.head.appendChild(style);

  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  doc.body.appendChild(el("h1", "", "Produkt-Strichcodes"));
  doc.body.appendChild(el("p", "sub", `${clubName ? clubName + " · " : ""}Stand ${new Date().toLocaleDateString("de-DE")} · Code mit dem Scanner an der Kasse einlesen`));
  for (const group of groups.filter(g => g.items.length)) {
    const section = el("section");
    section.appendChild(el("h2", "", group.name));
    const grid = el("div", "grid");
    for (const p of group.items) {
      const card = el("div", "card");
      card.appendChild(el("div", "name", p.name));
      const svg = eanSvg(String(p.ean || ""));
      if (svg) card.insertAdjacentHTML("beforeend", svg);
      else {
        card.appendChild(el("div", "plain", String(p.ean || "–")));
        card.appendChild(el("div", "hint", "Kein gültiger EAN-Code, so nicht scannbar"));
      }
      grid.appendChild(card);
    }
    section.appendChild(grid);
    doc.body.appendChild(section);
  }
  setTimeout(() => win.print(), 300);
  return true;
}
