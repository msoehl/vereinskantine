// Kartenzahlung: gespeichert, bei älteren Buchungen aus dem Kommentar erkannt
export const isCardPayment = (t) => t.payment === "karte" || (!t.payment && /Kartenzahlung/.test(t.comment || ""));
