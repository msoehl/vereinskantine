/* Einkaufsliste: alle Produkte unter dem Mindestbestand, nach Kategorien geordnet */

export const DEFAULT_MIN_STOCK = 5; // wie LOW_STOCK_THRESHOLD im Backend

export const isLow = (p) => p.stock != null && p.stock <= (p.min_stock ?? DEFAULT_MIN_STOCK);

export function printShoppingList(categories, products) {
  const low = products.filter(isLow);
  if (!low.length) return "empty";
  const win = window.open("", "_blank");
  if (!win) return "blocked";

  const known = categories.map(c => c.name);
  const groups = known.map(name => ({ name, items: low.filter(p => p.category === name) }));
  const rest = low.filter(p => !known.includes(p.category));
  if (rest.length) groups.push({ name: "Ohne Kategorie", items: rest });

  const doc = win.document;
  doc.title = "Einkaufsliste";
  const style = doc.createElement("style");
  style.textContent = `
    @page { size: A4; margin: 15mm; }
    body { font-family: sans-serif; color: #000; margin: 0; }
    h1 { font-size: 18pt; margin: 0 0 2mm; }
    .sub { font-size: 9pt; color: #444; margin: 0 0 6mm; }
    h2 { font-size: 12pt; margin: 6mm 0 1mm; break-after: avoid; }
    table { width: 100%; border-collapse: collapse; font-size: 11pt; }
    th { text-align: left; font-size: 9pt; color: #444; border-bottom: 0.4mm solid #000; padding: 1mm 2mm; }
    td { border-bottom: 0.2mm solid #aaa; padding: 2.4mm 2mm; }
    td.num, th.num { text-align: right; width: 22mm; }
    td.order { width: 38mm; }
    tr { break-inside: avoid; }
    .zero { font-weight: 700; }
  `;
  doc.head.appendChild(style);
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  doc.body.appendChild(el("h1", "", "Einkaufsliste"));
  doc.body.appendChild(el("p", "sub", `Stand ${new Date().toLocaleDateString("de-DE")} · ${low.length} Produkt${low.length === 1 ? "" : "e"} unter dem Mindestbestand`));
  for (const group of groups.filter(g => g.items.length)) {
    doc.body.appendChild(el("h2", "", group.name));
    const table = el("table");
    const head = el("tr");
    [["Produkt", ""], ["Bestand", "num"], ["Mindest", "num"], ["Bestellen", "order"]].forEach(([t, c]) => head.appendChild(el("th", c, t)));
    table.appendChild(head);
    for (const p of group.items) {
      const row = el("tr");
      row.appendChild(el("td", "", p.name));
      row.appendChild(el("td", `num${p.stock === 0 ? " zero" : ""}`, String(p.stock)));
      row.appendChild(el("td", "num", String(p.min_stock ?? DEFAULT_MIN_STOCK)));
      row.appendChild(el("td", "order", ""));
      table.appendChild(row);
    }
    doc.body.appendChild(table);
  }
  setTimeout(() => win.print(), 300);
  return "ok";
}

/* Inventurbericht: gezählt gegen Bestand, Abweichungen zuerst.
   rows: [{ product, counted }], source: woher der Sollbestand kommt (für die Überschrift) */
export function printInventoryReport(categories, rows, source) {
  const win = window.open("", "_blank");
  if (!win) return "blocked";
  const diffOf = (r) => (r.product.stock == null ? null : r.counted - r.product.stock);
  const off = rows.filter(r => { const d = diffOf(r); return d != null && d !== 0; });
  const rest = rows.filter(r => !off.includes(r));
  const order = categories.map(c => c.name);
  const byCategory = (a, b) => {
    const ia = order.indexOf(a.product.category), ib = order.indexOf(b.product.category);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.product.name.localeCompare(b.product.name, "de");
  };

  const doc = win.document;
  doc.title = "Inventurbericht";
  const style = doc.createElement("style");
  style.textContent = `
    @page { size: A4; margin: 15mm; }
    body { font-family: sans-serif; color: #000; margin: 0; }
    h1 { font-size: 18pt; margin: 0 0 2mm; }
    .sub { font-size: 9pt; color: #444; margin: 0 0 5mm; }
    h2 { font-size: 12pt; margin: 6mm 0 1mm; break-after: avoid; }
    table { width: 100%; border-collapse: collapse; font-size: 11pt; }
    th { text-align: left; font-size: 9pt; color: #444; border-bottom: 0.4mm solid #000; padding: 1mm 2mm; }
    td { border-bottom: 0.2mm solid #aaa; padding: 2mm; }
    .num { text-align: right; width: 24mm; }
    .more { font-weight: 700; } .less { font-weight: 700; }
    tr { break-inside: avoid; }
    .ok { color: #555; }
  `;
  doc.head.appendChild(style);
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  doc.body.appendChild(el("h1", "", "Inventurbericht"));
  doc.body.appendChild(el("p", "sub",
    `${new Date().toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" })} · ${rows.length} Produkte gezählt, ${off.length} mit Abweichung · Soll: ${source}`));

  const section = (title, list, withDiff) => {
    if (!list.length) return;
    doc.body.appendChild(el("h2", "", title));
    const table = el("table");
    const head = el("tr");
    [["Produkt", ""], ["Kategorie", ""], ["Soll", "num"], ["Gezählt", "num"], ...(withDiff ? [["Abweichung", "num"]] : [])]
      .forEach(([t, c]) => head.appendChild(el("th", c, t)));
    table.appendChild(head);
    for (const r of [...list].sort(byCategory)) {
      const d = diffOf(r);
      const row = el("tr");
      row.appendChild(el("td", "", r.product.name));
      row.appendChild(el("td", "", r.product.category || ""));
      row.appendChild(el("td", "num", r.product.stock == null ? "–" : String(r.product.stock)));
      row.appendChild(el("td", "num", String(r.counted)));
      if (withDiff) row.appendChild(el("td", `num ${d > 0 ? "more" : "less"}`, d > 0 ? `+${d}` : String(d)));
      table.appendChild(row);
    }
    doc.body.appendChild(table);
  };
  section("Abweichungen", off, true);
  section("Stimmt oder ohne Sollwert", rest, false);
  setTimeout(() => win.print(), 300);
  return "ok";
}
