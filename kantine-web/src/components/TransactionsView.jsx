import React, { useState, useEffect } from "react";
import { formatEuro } from "../lib/money";
import { Card } from "./ui/card";
import { Modal, ModalBody } from "./ui/modal";
import { PageHeader } from "./ui/page-header";
import { Tabs } from "./ui/tabs";
import { Download, ReceiptText, RefreshCw } from "lucide-react";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import TagesabschlussView from "./TagesabschlussView";
import VereinsfliegerSync from "./VereinsfliegerSync";
import { ReportSettings } from "./EmailSettings";
import { useAuth } from "../AuthContext";
import { isCardPayment } from "../lib/payment";

const TX_TYPES = {
  normal:      { label: "Mitgliedskauf",            color: "#3b82f6", bg: "rgba(59,130,246,0.12)" },
  gastverkauf: { label: "Gastverkauf",               color: "#f59e0b", bg: "rgba(245,158,11,0.12)" },
  fuer_andere: { label: "Für ein anderes Mitglied",  color: "#a78bfa", bg: "rgba(167,139,250,0.12)" },
};

// Buchungen von früher haben noch kein Feld "kind": dort entscheidet der Kommentartext
function getTxType(t) {
  if (t.kind === "gast") return "gastverkauf";
  if (t.kind === "fuer_andere") return "fuer_andere";
  if (t.kind === "normal") return "normal";
  if (!t.comment) return "normal";
  if (t.comment.startsWith("Kantinenkauf: Gastverkauf")) return "gastverkauf";
  if (t.comment.startsWith("Kantinenkauf: Gekauft von")) return "fuer_andere";
  return "normal";
}

function DetailModal({ tx, getUsernameById, formatTimestamp, onClose, onStorno }) {
  const [confirmStorno, setConfirmStorno] = React.useState(false);
  const [stornoLoading, setStornoLoading] = React.useState(false);

  if (!tx) return null;
  const type = getTxType(tx);
  const typeDef = TX_TYPES[type];

  const handleStorno = async () => {
    setStornoLoading(true);
    await onStorno(tx.id);
    setStornoLoading(false);
    onClose();
  };

  return (
    <Modal title={
      <span className="flex items-center gap-2 flex-wrap">
            <span>Transaktion #{tx.id}</span>
            <span style={{ background: typeDef.bg, color: typeDef.color, borderRadius: 6, padding: "2px 8px", fontSize: 12, fontWeight: 600 }}>
              {typeDef.label}
            </span>
          </span>} onClose={onClose} width={560}>
      <ModalBody>
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "8px 16px", marginBottom: 20, fontSize: 14 }}>
          <span style={{ color: "#64748b", fontWeight: 500, fontSize: 13 }}>Benutzer</span>
          <span>{getUsernameById(tx.user_id)}</span>
          <span style={{ color: "#64748b", fontWeight: 500, fontSize: 13 }}>Zeitpunkt</span>
          <span>{formatTimestamp(tx.timestamp)}</span>
          <span style={{ color: "#64748b", fontWeight: 500, fontSize: 13 }}>Summe</span>
          <span style={{ color: "#16a34a", fontWeight: 700, fontSize: 16 }}>{formatEuro(tx.total)}</span>
          {tx.comment && (
            <>
              <span style={{ color: "#64748b", fontWeight: 500, fontSize: 13 }}>Kommentar</span>
              <span style={{ color: typeDef.color }}>{tx.comment}</span>
            </>
          )}
        </div>

        <div style={{ borderTop: "1px solid var(--border-default)", paddingTop: 16 }}>
          <p style={{ margin: "0 0 10px", fontSize: 14, fontWeight: 600, color: "#94a3b8" }}>
            Produkte
          </p>
          <table className="modal-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr>
                {["Produkt", "Menge", "Einzelpreis", "Gesamt"].map((h, i) => (
                  <th key={h} style={{ textAlign: i === 0 ? "left" : "right", fontWeight: 500, paddingBottom: 6, color: "#64748b", background: "transparent", textTransform: "none", letterSpacing: "normal", fontSize: 13, borderBottom: "1px solid var(--border-default)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tx.items.map((item, i) => (
                <tr key={i}>
                  <td style={{ padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>{item.product_name}</td>
                  <td style={{ textAlign: "right", padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>{item.amount}</td>
                  <td style={{ textAlign: "right", padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>{formatEuro(item.price)}</td>
                  <td style={{ textAlign: "right", padding: "6px 0", fontWeight: 600, borderBottom: "1px solid var(--border-subtle)" }}>{formatEuro(item.price * item.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--border-default)" }}>
          {!confirmStorno ? (
            <Button variant="secondary" size="sm" onClick={() => setConfirmStorno(true)}
              style={{ color: "#dc2626" }}>
              Transaktion stornieren
            </Button>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span style={{ fontSize: 13, color: "#dc2626", fontWeight: 500 }}>
                Wirklich stornieren? Das lässt sich nicht rückgängig machen.
              </span>
              {isCardPayment(tx) && (
                <span style={{ flexBasis: "100%", fontSize: 12, color: "var(--text-muted, #64748b)" }}>
                  Mit Karte bezahlt: Das Geld wird nicht automatisch erstattet. Bitte in SumUp selbst zurückbuchen.
                </span>
              )}
              <Button variant="danger" size="sm" onClick={handleStorno} disabled={stornoLoading}>
                {stornoLoading ? "…" : "Ja, stornieren"}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setConfirmStorno(false)}>
                Abbrechen
              </Button>
            </div>
          )}
        </div>
      </ModalBody>
    </Modal>
  );
}

function StatBar({ label, value, max, formatted, color }) {
  const pct = max > 0 ? (value / max) * 100 : 0;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
      <span className="stats-bar-label" style={{ width: 140, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 0 }} title={label}>
        {label}
      </span>
      <div className="stats-bar-track" style={{ flex: 1, borderRadius: 4, height: 14, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, background: color, height: "100%", borderRadius: 4, transition: "width 0.3s" }} />
      </div>
      <span className="stats-bar-value" style={{ width: 72, textAlign: "right", fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
        {formatted}
      </span>
    </div>
  );
}

function StatsPanel({ transactions, getUsernameById, mode, setMode, groupBy, setGroupBy }) {
  const txs = Array.isArray(transactions) ? transactions : [];
  const productStats = {};
  const userStats = {};
  let totalRevenue = 0;
  let totalItems = 0;

  txs.forEach(t => {
    totalRevenue += t.total;
    const uname = getUsernameById(t.user_id);
    userStats[uname] = userStats[uname] || { revenue: 0, count: 0 };
    userStats[uname].revenue += t.total;
    t.items.forEach(item => {
      const amt = item.amount ?? 1;
      totalItems += amt;
      productStats[item.product_name] = productStats[item.product_name] || { revenue: 0, count: 0 };
      productStats[item.product_name].revenue += item.price * amt;
      productStats[item.product_name].count += amt;
      userStats[uname].count += amt;
    });
  });

  const TOP = 8;
  const productRows = Object.entries(productStats)
    .sort((a, b) => (mode === "umsatz" ? b[1].revenue - a[1].revenue : b[1].count - a[1].count))
    .slice(0, TOP);
  const userRows = Object.entries(userStats)
    .sort((a, b) => (mode === "umsatz" ? b[1].revenue - a[1].revenue : b[1].count - a[1].count))
    .slice(0, TOP);
  const rows = groupBy === "produkt" ? productRows : userRows;
  const maxVal = rows.length > 0 ? Math.max(...rows.map(([, v]) => mode === "umsatz" ? v.revenue : v.count)) : 1;
  const BAR_COLOR = "#2563eb"; // eine Datenreihe, eine Farbe

  return (
    <div style={{ padding: "0 0 16px" }}>
      <div style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap" }}>
        {[
          { label: "Umsatz",           value: formatEuro(totalRevenue) },
          { label: "Transaktionen",    value: txs.length },
          { label: "Artikel verkauft", value: totalItems },
        ].map(({ label, value }) => (
          <div key={label} className="stats-kpi-card">
            <div className="stats-kpi-label">{label}</div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{value}</div>
          </div>
        ))}
      </div>

      <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
        <div className="stats-toggle-group">
          <button className={`stats-toggle-btn${mode === "umsatz" ? " active" : ""}`} onClick={() => setMode("umsatz")}>Umsatz</button>
          <button className={`stats-toggle-btn${mode === "artikel" ? " active" : ""}`} onClick={() => setMode("artikel")}>Artikelanzahl</button>
        </div>
        <div className="stats-toggle-group">
          <button className={`stats-toggle-btn${groupBy === "produkt" ? " active" : ""}`} onClick={() => setGroupBy("produkt")}>nach Produkt</button>
          <button className={`stats-toggle-btn${groupBy === "benutzer" ? " active" : ""}`} onClick={() => setGroupBy("benutzer")}>nach Benutzer</button>
        </div>
      </div>

      {rows.length === 0
        ? <p style={{ color: "#475569", fontSize: 14 }}>Keine Daten für diesen Monat.</p>
        : rows.map(([name, vals]) => (
            <StatBar
              key={name}
              label={name}
              value={mode === "umsatz" ? vals.revenue : vals.count}
              max={maxVal}
              formatted={mode === "umsatz" ? formatEuro(vals.revenue) : `${vals.count}×`}
              color={BAR_COLOR}
            />
          ))
      }
    </div>
  );
}

const PAGE_SIZE = 50;

export default function TransactionsView({
  filteredTransactions,
  exportTransactions,
  selectedMonth,
  setSelectedMonth,
  getUsernameById,
  fetchTransactions,
  useVereinsfl,
  isDemo,
  showToast,
}) {
  const authFetch = useAuth();
  const [isLoading, setIsLoading]     = useState(false);
  const [selectedTx, setSelectedTx]   = useState(null);
  const [typeFilter, setTypeFilter]   = useState("alle");
  const [searchQuery, setSearchQuery] = useState("");
  const [tab, setTab]                 = useState("buchungen");
  const [statsMode, setStatsMode]     = useState("umsatz");
  const [statsGroupBy, setStatsGroupBy] = useState("produkt");
  const [page, setPage]               = useState(1);

  const handleStorno = async (txId) => {
    const res = await authFetch(`/transactions/${txId}`, {
      method: "DELETE",
    });
    if (res.ok) fetchTransactions();
  };

  const handleRefresh = async () => {
    setIsLoading(true);
    try { await fetchTransactions(); } finally { setIsLoading(false); }
  };

  useEffect(() => { handleRefresh(); }, []);
  useEffect(() => { setPage(1); }, [typeFilter, searchQuery, selectedMonth]); // nicht bei jedem neuen Verkauf zurückspringen

  const shiftMonth = (delta) => {
    const [y, m] = selectedMonth.split("-").map(Number);
    const d = new Date(y, m - 1 + delta);
    setSelectedMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };

  const formatMonthLabel = (ym) => {
    const [y, m] = ym.split("-").map(Number);
    return new Date(y, m - 1).toLocaleString("de-DE", { month: "long", year: "numeric" });
  };

  const formatTimestamp = (ts) =>
    new Date(ts).toLocaleString("de-DE", {
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    });

  const txList = Array.isArray(filteredTransactions) ? filteredTransactions : [];
  const counts = { alle: txList.length, ...Object.fromEntries(Object.keys(TX_TYPES).map(k => [k, 0])) };
  txList.forEach(t => { counts[getTxType(t)]++; });

  const typeFiltered = typeFilter === "alle" ? txList : txList.filter(t => getTxType(t) === typeFilter);
  const q = searchQuery.trim().toLowerCase();
  const displayed = q
    ? typeFiltered.filter(t =>
        getUsernameById(t.user_id).toLowerCase().includes(q) ||
        t.items.some(i => i.product_name.toLowerCase().includes(q))
      )
    : typeFiltered;

  const totalPages = Math.max(1, Math.ceil(displayed.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = displayed.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const monthPicker = (
    <div className="flex items-center gap-2">
      <div className="month-nav">
        <button className="month-nav-arrow" onClick={() => shiftMonth(-1)} title="Vorheriger Monat" aria-label="Vorheriger Monat">‹</button>
        <label className="month-nav-label" title="Monat wählen">
          {formatMonthLabel(selectedMonth)}
          <input type="month" value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)} className="month-nav-input" />
        </label>
        <button className="month-nav-arrow" onClick={() => shiftMonth(1)} title="Nächster Monat" aria-label="Nächster Monat">›</button>
      </div>
      <button onClick={handleRefresh} disabled={isLoading} title="Aktualisieren" aria-label="Aktualisieren" className="refresh-btn inline-flex items-center justify-center" style={{ padding: "8px 10px", lineHeight: 0 }}>
        <RefreshCw size={16} aria-hidden="true" className={isLoading ? "spin" : ""} />
      </button>
    </div>
  );

  return (
    <>
      <PageHeader title="Transaktionen" actions={tab !== "abschluss" && (
        <Button variant="secondary" size="md" onClick={exportTransactions}><Download size={14} aria-hidden="true" /> Monat als Excel</Button>
      )} />

      <Tabs label="Bereiche der Transaktionen" idPrefix="tx" value={tab} onChange={setTab}
        tabs={[["buchungen", "Buchungen"], ["statistik", "Statistik"], ["abschluss", "Tagesabschluss"]]} />

      {tab === "abschluss" && <TagesabschlussView />}
      {/* Administratoren haben beides unter Einstellungen */}
      {tab === "abschluss" && !isDemo && sessionStorage.getItem("userRole") !== "Administrator" && (
        <>
          <ReportSettings sendOnly showToast={showToast} />
          {useVereinsfl && <VereinsfliegerSync />}
        </>
      )}

      {tab === "statistik" && (
        <Card className="mb-6">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800">{monthPicker}</div>
          <div className="p-4 pb-0">
            <StatsPanel
              transactions={txList}
              getUsernameById={getUsernameById}
              mode={statsMode}
              setMode={setStatsMode}
              groupBy={statsGroupBy}
              setGroupBy={setStatsGroupBy}
            />
          </div>
        </Card>
      )}

      {tab === "buchungen" && <Card className="mb-6">
        {/* Eine Werkzeugzeile: Zeitraum, Suche, Art */}
        <div className="flex items-center gap-3 flex-wrap p-4">
          {monthPicker}
          <input
            type="search"
            aria-label="Buchungen durchsuchen"
            placeholder="Suche nach Benutzer oder Produkt …"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            style={{ flex: "1 1 220px", margin: 0 }}
          />
          <select aria-label="Art der Buchung" value={typeFilter} onChange={e => setTypeFilter(e.target.value)} style={{ margin: 0 }}>
            <option value="alle">Alle Arten ({counts.alle})</option>
            {Object.entries(TX_TYPES).map(([key, def]) => (
              <option key={key} value={key}>{def.label} ({counts[key]})</option>
            ))}
          </select>
        </div>

        {/* Tabelle */}
        <div className="overflow-x-auto">
          <table className="table-cards cards-compact cards-tx w-full" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th className="th-modern" style={{ width: 24 }}></th>
                <th className="th-modern">Zeitpunkt</th>
                <th className="th-modern">Benutzer</th>
                <th className="th-modern">Artikel</th>
                <th className="th-modern" style={{ textAlign: "right" }}>Summe</th>
              </tr>
            </thead>
            <tbody>
              {displayed.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ border: "none", padding: 0 }}>
                    <div className="empty-state">
                      <ReceiptText size={42} aria-hidden="true" className="empty-state-icon" />
                      <div className="empty-state-title">Keine Transaktionen gefunden</div>
                      <div className="empty-state-hint">{searchQuery ? "Prüfe den Suchbegriff oder entferne den Filter." : "In diesem Monat wurde noch nichts gekauft."}</div>
                    </div>
                  </td>
                </tr>
              )}
              {paginated.map(t => {
                const first = t.items[0]?.product_name ?? "–";
                const extra = t.items.length - 1;
                const productSummary = extra > 0 ? `${first} +${extra}` : first;
                const type = getTxType(t);
                const typeDef = TX_TYPES[type];
                return (
                  <tr key={t.id} onClick={() => setSelectedTx(t)} tabIndex={0} onKeyDown={e => { if (e.key === "Enter") setSelectedTx(t); }} style={{ cursor: "pointer" }} title="Details anzeigen">
                    <td data-label="" className="c-dot" style={{ textAlign: "center" }}>
                      <span title={typeDef.label} style={{ display: "inline-block", width: 10, height: 10, borderRadius: "50%", background: typeDef.color, cursor: "help" }} />
                    </td>
                    <td data-label="Zeitpunkt" className="c-time" style={{ whiteSpace: "nowrap", color: "#94a3b8", fontSize: 13 }}>{formatTimestamp(t.timestamp)}</td>
                    <td data-label="Benutzer" className="c-title" style={{ fontWeight: 500 }}>{getUsernameById(t.user_id)}</td>
                    <td data-label="Artikel" className="c-items" style={{ color: "#94a3b8", fontSize: 13 }}>{productSummary}</td>
                    <td data-label="Summe" className="c-end" style={{ textAlign: "right", fontWeight: 600, whiteSpace: "nowrap" }}>{formatEuro(t.total)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "12px 16px", borderTop: "1px solid var(--border-default)" }}>
            <button className="month-nav-arrow" aria-label="Vorherige Seite" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={safePage <= 1}>‹</button>
            <span style={{ fontSize: 13, color: "#64748b" }}>
              Seite {safePage} von {totalPages} &nbsp;·&nbsp; {displayed.length} Einträge
            </span>
            <button className="month-nav-arrow" aria-label="Nächste Seite" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={safePage >= totalPages}>›</button>
          </div>
        )}
      </Card>}

      <DetailModal
        tx={selectedTx}
        getUsernameById={getUsernameById}
        formatTimestamp={formatTimestamp}
        onClose={() => setSelectedTx(null)}
        onStorno={handleStorno}
      />
    </>
  );
}
