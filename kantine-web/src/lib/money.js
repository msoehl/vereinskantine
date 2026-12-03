const EURO = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

// Betrag deutsch formatiert: 12.5 → "12,50 €"
export function formatEuro(value) {
  return EURO.format(Number(value) || 0);
}
