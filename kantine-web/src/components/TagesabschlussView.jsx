import { useState, useEffect, useCallback } from "react";
import { formatEuro } from "../lib/money";
import { Card } from "./ui/card";
import { SectionHeader } from "./ui/section-card";
import { Button } from "./ui/button";
import { useAuth } from "../AuthContext";
import { useLive } from "../lib/live";

function todayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export default function TagesabschlussView() {
  const authFetch = useAuth();
  const [date, setDate] = useState(todayStr());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchData = useCallback(async (d) => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`/tagesabschluss?date=${d}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Fehler ${res.status}`);
      }
      setData(await res.json());
    } catch (e) {
      setError(e.message || "Unbekannter Fehler");
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => { fetchData(date); }, [date]);
  useLive(() => fetchData(date));

  const handleExport = () => {
    const url = `/tagesabschluss/export?date=${date}`;
    const a = document.createElement("a");
    a.href = url;
    a.setAttribute("download", "");
    // Include auth via fetch + blob for authenticated download
    authFetch(url)
      .then(r => {
        const disposition = r.headers.get("content-disposition") || "";
        const match = disposition.match(/filename="?([^"]+)"?/);
        const filename = match ? match[1] : `tagesabschluss_${date}.xlsx`;
        return r.blob().then(blob => ({ blob, filename }));
      })
      .then(({ blob, filename }) => {
        const objUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = objUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(objUrl);
      })
      .catch(() => {});
  };

  const fmtEur = (n) => typeof n === "number" ? formatEuro(n) : "–";

  return (
    <>
      <Card className="mb-6">
        {/* Header */}
        <SectionHeader title="Tagesabschluss" actions={<>
            <input
              type="date"
              value={date}
              max={todayStr()}
              onChange={(e) => setDate(e.target.value)}
              style={{ margin: 0 }}
            />
            <Button variant="secondary" size="sm" onClick={() => fetchData(date)} disabled={loading}>
              {loading ? "Laden…" : "Aktualisieren"}
            </Button>
            <Button variant="secondary" size="sm" onClick={handleExport} disabled={!data}>
              Excel exportieren
            </Button>
          </>} />

        <div className="p-4 sm:p-6">
          {error && (
            <div
              style={{
                background: "rgba(220,38,38,0.1)",
                border: "1px solid rgba(220,38,38,0.5)",
                borderRadius: 8,
                padding: "12px 16px",
                color: "#dc2626",
                fontSize: 14,
                marginBottom: 20,
              }}
            >
              Fehler: {error}
            </div>
          )}

          {loading && !data && (
            <p style={{ color: "#94a3b8", fontSize: 14 }}>Daten werden geladen…</p>
          )}

          {data && (
            <>
              {/* KPI Cards */}
              <div
                className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-7 gap-3"
                style={{ marginBottom: 28 }}
              >
                {[
                  { label: "Gesamtumsatz",       value: fmtEur(data.total_revenue) },
                  { label: "Transaktionen",       value: data.transaction_count },
                  { label: "Ø pro Transaktion",   value: fmtEur(data.average_transaction) },
                  { label: "Freigetränke",        value: data.free_drinks_count },
                  { label: "Barzahlungen",        value: fmtEur(data.cash_total),    count: data.cash_transactions },
                  { label: "Kartenzahlungen",     value: fmtEur(data.card_total),    count: data.card_transactions },
                  { label: "Guthabenzahlungen",   value: fmtEur(data.balance_total), count: data.balance_transactions },
                ].map(({ label, value, count }) => (
                  <div
                    key={label}
                    style={{
                      background: "var(--surface-soft)",
                      border: "1px solid var(--border-default)",
                      borderRadius: 10,
                      padding: "16px 20px",
                    }}
                  >
                    <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 6, fontWeight: 500 }}>{label}</div>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>{value}</div>
                    {count !== undefined && <div style={{ fontSize: 12, color: "#94a3b8" }}>{count} {count === 1 ? "Buchung" : "Buchungen"}</div>}
                  </div>
                ))}
              </div>

              {/* Top User */}
              {data.top_user && (
                <div
                  style={{
                    background: "var(--surface-soft)",
                    border: "1px solid var(--border-default)",
                    borderRadius: 10,
                    padding: "14px 20px",
                    marginBottom: 28,
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    fontSize: 14,
                  }}
                >
                  <span style={{ fontSize: 20 }}>🏆</span>
                  <span style={{ fontWeight: 600 }}>Top-Käufer:</span>
                  <span>{data.top_user.username}</span>
                  <span style={{ marginLeft: "auto", fontWeight: 700 }}>
                    {fmtEur(data.top_user.spent)}
                  </span>
                </div>
              )}

              {/* MwSt-Aufschlüsselung */}
              {data.vat_breakdown?.length > 0 && (
                <div style={{ marginBottom: 28 }}>
                  <p style={{ fontSize: 14, fontWeight: 600, color: "#94a3b8", margin: "0 0 10px" }}>
                    Mehrwertsteuer
                  </p>
                  <div className="overflow-x-auto">
                    <table className="modal-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                      <thead>
                        <tr>
                          {["MwSt-Satz", "Netto", "MwSt-Betrag", "Brutto"].map((h, i) => (
                            <th key={h} style={{ textAlign: i === 0 ? "left" : "right", fontWeight: 500, paddingBottom: 6, color: "#64748b", borderBottom: "1px solid var(--border-default)", fontSize: 12 }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {data.vat_breakdown.map(row => (
                          <tr key={row.rate}>
                            <td style={{ padding: "6px 0", borderBottom: "1px solid var(--border-subtle)", fontWeight: 500 }}>{row.rate} %</td>
                            <td style={{ textAlign: "right", padding: "6px 0", borderBottom: "1px solid var(--border-subtle)", color: "#94a3b8" }}>{fmtEur(row.net)}</td>
                            <td style={{ textAlign: "right", padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>{fmtEur(row.vat)}</td>
                            <td style={{ textAlign: "right", padding: "6px 0", borderBottom: "1px solid var(--border-subtle)", fontWeight: 600 }}>{fmtEur(row.gross)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Tables row */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(min(320px, 100%), 1fr))",
                  gap: 20,
                }}
              >
                {/* By Product */}
                <div>
                  <p
                    style={{
                      fontSize: 14,
                      fontWeight: 600,
                      color: "#94a3b8",
                      margin: "0 0 10px",
                    }}
                  >
                    Nach Produkt
                  </p>
                  {data.by_product.length === 0 ? (
                    <p style={{ color: "#64748b", fontSize: 13 }}>Keine Daten</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="modal-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                        <thead>
                          <tr>
                            {["Produkt", "Anzahl", "Umsatz"].map((h, i) => (
                              <th
                                key={h}
                                style={{
                                  textAlign: i === 0 ? "left" : "right",
                                  fontWeight: 500,
                                  paddingBottom: 6,
                                  color: "#64748b",
                                  borderBottom: "1px solid var(--border-default)",
                                  fontSize: 12,
                                }}
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {data.by_product.map((row) => (
                            <tr key={row.name}>
                              <td
                                style={{
                                  padding: "6px 0",
                                  borderBottom: "1px solid var(--border-subtle)",
                                  fontWeight: 500,
                                }}
                              >
                                {row.name}
                              </td>
                              <td
                                style={{
                                  textAlign: "right",
                                  padding: "6px 0",
                                  borderBottom: "1px solid var(--border-subtle)",
                                }}
                              >
                                {row.count}×
                              </td>
                              <td
                                style={{
                                  textAlign: "right",
                                  padding: "6px 0",
                                  borderBottom: "1px solid var(--border-subtle)",
                                  fontWeight: 600,
                                }}
                              >
                                {fmtEur(row.revenue)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* By Category */}
                <div>
                  <p
                    style={{
                      fontSize: 14,
                      fontWeight: 600,
                      color: "#94a3b8",
                      margin: "0 0 10px",
                    }}
                  >
                    Nach Kategorie
                  </p>
                  {data.by_category.length === 0 ? (
                    <p style={{ color: "#64748b", fontSize: 13 }}>Keine Daten</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="modal-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                        <thead>
                          <tr>
                            {["Kategorie", "Anzahl", "Umsatz"].map((h, i) => (
                              <th
                                key={h}
                                style={{
                                  textAlign: i === 0 ? "left" : "right",
                                  fontWeight: 500,
                                  paddingBottom: 6,
                                  color: "#64748b",
                                  borderBottom: "1px solid var(--border-default)",
                                  fontSize: 12,
                                }}
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {data.by_category.map((row) => (
                            <tr key={row.category}>
                              <td
                                style={{
                                  padding: "6px 0",
                                  borderBottom: "1px solid var(--border-subtle)",
                                  fontWeight: 500,
                                }}
                              >
                                {row.category}
                              </td>
                              <td
                                style={{
                                  textAlign: "right",
                                  padding: "6px 0",
                                  borderBottom: "1px solid var(--border-subtle)",
                                }}
                              >
                                {row.count}×
                              </td>
                              <td
                                style={{
                                  textAlign: "right",
                                  padding: "6px 0",
                                  borderBottom: "1px solid var(--border-subtle)",
                                  fontWeight: 600,
                                }}
                              >
                                {fmtEur(row.revenue)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </Card>
    </>
  );
}
