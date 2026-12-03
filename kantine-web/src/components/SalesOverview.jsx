import { useState } from "react";
import { formatEuro } from "../lib/money";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";

export const SALES_DAYS = 14;
const TOP_PRODUCTS = 5;

const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Die letzten SALES_DAYS Tage einschließlich heute, älteste zuerst
function lastDays(now = new Date()) {
  return Array.from({ length: SALES_DAYS }, (_, i) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - (SALES_DAYS - 1 - i)));
}

// Monate (YYYY-MM), die für diesen Zeitraum geladen werden müssen
export function salesMonths() {
  return [...new Set(lastDays().map(d => dayKey(d).slice(0, 7)))];
}

function summarize(transactions) {
  const days = lastDays().map(date => ({ date, key: dayKey(date), revenue: 0, count: 0 }));
  const byKey = Object.fromEntries(days.map(d => [d.key, d]));
  const products = {};
  for (const t of transactions) {
    const day = byKey[dayKey(new Date(t.timestamp))];
    if (!day) continue;
    day.revenue += t.total;
    day.count += 1;
    for (const item of t.items) {
      const p = (products[item.product_name] ??= { name: item.product_name, amount: 0, revenue: 0 });
      p.amount += item.amount ?? 1;
      p.revenue += item.price * (item.amount ?? 1);
    }
  }
  const top = Object.values(products)
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "de"))
    .slice(0, TOP_PRODUCTS);
  return { days, top };
}

// Nächste "glatte" Obergrenze für die Achse: 1, 2 oder 5 mal Zehnerpotenz
function niceMax(value) {
  if (value <= 0) return 10;
  const pow = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map(f => f * pow).find(v => v >= value);
}

const shortDate = d => d.toLocaleDateString("de-DE", { day: "numeric", month: "numeric" });
const longDate = d => d.toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "long" });
const axisEuro = v => `${v.toLocaleString("de-DE")} €`;

const TITLE = "text-slate-700 dark:text-slate-300 text-sm font-semibold";
const MUTED = "text-slate-500 dark:text-slate-400";

function RevenueChart({ days }) {
  const [active, setActive] = useState(null);
  const [asTable, setAsTable] = useState(false);
  const max = niceMax(Math.max(...days.map(d => d.revenue)));
  const total = days.reduce((s, d) => s + d.revenue, 0);
  const shown = active != null ? days[active] : null;

  return (
    <Card className="lg:col-span-2">
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
        <div>
          <CardTitle className={TITLE}>Umsatz der letzten {SALES_DAYS} Tage</CardTitle>
          {/* Wert des überfahrenen oder fokussierten Tages, sonst die Summe */}
          <p className={`text-sm mt-1 mb-0 ${MUTED}`} aria-live="polite">
            <span className="text-lg font-bold text-slate-900 dark:text-slate-50 mr-2">{formatEuro(shown ? shown.revenue : total)}</span>
            {shown ? `${longDate(shown.date)}, ${shown.count} Buchungen` : "insgesamt"}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setAsTable(v => !v)}>
          {asTable ? "Diagramm" : "Tabelle"}
        </Button>
      </CardHeader>
      <CardContent className="pt-0">
        {asTable ? (
          <div className="max-h-56 overflow-y-auto">
            <table className="w-full text-sm" style={{ margin: 0 }}>
              <thead>
                <tr><th>Tag</th><th style={{ textAlign: "right" }}>Buchungen</th><th style={{ textAlign: "right" }}>Umsatz</th></tr>
              </thead>
              <tbody>
                {days.map(d => (
                  <tr key={d.key}>
                    <td>{longDate(d.date)}</td>
                    <td style={{ textAlign: "right" }}>{d.count}</td>
                    <td style={{ textAlign: "right" }}>{formatEuro(d.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="flex gap-2">
            <div className={`flex flex-col justify-between h-48 text-xs text-right tabular-nums ${MUTED}`} aria-hidden="true">
              <span>{axisEuro(max)}</span><span>{axisEuro(max / 2)}</span><span>0 €</span>
            </div>
            <div className="flex-1 min-w-0">
              <div className="relative h-48" onMouseLeave={() => setActive(null)}>
                {[0, 50, 100].map(p => (
                  <div key={p} className="absolute inset-x-0 border-t border-slate-200 dark:border-slate-800" style={{ top: `${p}%` }} />
                ))}
                <div className="absolute inset-0 flex items-stretch gap-0.5">
                  {days.map((d, i) => (
                    // Trefferfläche ist die ganze Spalte, nicht nur der Balken
                    <div key={d.key} tabIndex={0} role="img"
                      aria-label={`${longDate(d.date)}: ${formatEuro(d.revenue)}`}
                      onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
                      onClick={() => setActive(i)}
                      className={`flex-1 flex items-end justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-blue-500 ${active === i ? "bg-slate-100 dark:bg-slate-800/70" : ""}`}>
                      <div className="w-full max-w-6 rounded-t bg-blue-600 dark:bg-blue-500"
                        style={{ height: `${(d.revenue / max) * 100}%`, minHeight: d.revenue > 0 ? 3 : 0 }} />
                    </div>
                  ))}
                </div>
              </div>
              <div className={`flex justify-between mt-1 text-xs ${MUTED}`} aria-hidden="true">
                <span>{shortDate(days[0].date)}</span>
                <span>{shortDate(days[Math.floor(days.length / 2)].date)}</span>
                <span>Heute</span>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TopProducts({ products }) {
  const max = products[0]?.amount || 1;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className={TITLE}>Meistverkauft in {SALES_DAYS} Tagen</CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        {products.length === 0 ? (
          <p className={`text-sm m-0 ${MUTED}`}>Noch keine Verkäufe in diesem Zeitraum.</p>
        ) : (
          <ol className="list-none p-0 m-0 space-y-3">
            {products.map(p => (
              <li key={p.name}>
                <div className="flex justify-between gap-3 text-sm">
                  <span className="truncate text-slate-700 dark:text-slate-300" title={p.name}>{p.name}</span>
                  <span className="whitespace-nowrap font-semibold tabular-nums text-slate-900 dark:text-slate-50">{p.amount} Stück</span>
                </div>
                <div className="mt-1 h-2" aria-hidden="true">
                  <div className="h-full rounded-r bg-blue-600 dark:bg-blue-500" style={{ width: `${(p.amount / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

export default function SalesOverview({ transactions }) {
  if (!transactions) {
    return <Card><CardContent className={`pt-6 text-sm ${MUTED}`}>Verkaufszahlen werden geladen…</CardContent></Card>;
  }
  const { days, top } = summarize(transactions);
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <RevenueChart days={days} />
      <TopProducts products={top} />
    </div>
  );
}
