/* Wartungsmodus für Kasse und Handyseiten: Hinweis über der Seite, statt sie abzubauen –
   so läuft eine begonnene Kartenzahlung darunter weiter und wird noch gebucht. */
import { useEffect, useState } from "react";
import { Wrench } from "lucide-react";

export default function MaintenanceGate({ children }) {
  const [text, setText] = useState(undefined);   // undefined: noch nicht geprüft
  const [mounted, setMounted] = useState(false);  // einmal aufgebaut, bleibt die Seite stehen

  useEffect(() => {
    const check = () => fetch("/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => s && setText(s.maintenance_enabled
        ? s.maintenance_text?.trim() || "Die Kasse wird gerade gewartet. Bitte versuche es später noch einmal."
        : null))
      .catch(() => {});
    // Ohne Antwort (Server nicht erreichbar) trotzdem die Seite zeigen
    check().finally(() => setText((t) => (t === undefined ? null : t)));
    const timer = setInterval(check, 5000);
    return () => clearInterval(timer);
  }, []);

  if (text === null && !mounted) setMounted(true);

  return (
    <div style={{ minHeight: "100dvh", background: "#0f172a" }}>
      {/* inert: auch Tastatur und Scanner erreichen die Seite dahinter nicht */}
      <div inert={text ? "" : undefined}>{mounted && children}</div>
      {text && (
        <div role="alert" style={{
          position: "fixed", inset: 0, zIndex: 10000, background: "#0f172a", color: "#f1f5f9",
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
          gap: 20, padding: 24, textAlign: "center", fontFamily: "'Segoe UI', system-ui, sans-serif",
        }}>
          <Wrench size={64} aria-hidden="true" />
          <h1 style={{ margin: 0, fontSize: 28 }}>Wartungsmodus</h1>
          <p style={{ margin: 0, fontSize: 18, color: "#94a3b8", maxWidth: 520, whiteSpace: "pre-wrap" }}>{text}</p>
        </div>
      )}
    </div>
  );
}
