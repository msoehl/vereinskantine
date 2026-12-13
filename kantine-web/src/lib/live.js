import { useEffect, useRef } from "react";

const EVENT = "kantine-data-changed";

/* Eine Verbindung für die ganze Verwaltung. Mehrere Meldungen kurz nacheinander (z. B. beim Import)
   lösen nur ein Neuladen aus. Gibt die Funktion zum Trennen zurück. */
export function connectLive() {
  let socket, retry, pending, closed = false, wasConnected = false;
  const announce = () => {
    pending ||= setTimeout(() => { pending = null; window.dispatchEvent(new Event(EVENT)); }, 500);
  };
  const open = () => {
    socket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
    // Nach einer Unterbrechung könnte etwas verpasst worden sein
    socket.onopen = () => { if (wasConnected) announce(); wasConnected = true; };
    socket.onmessage = ({ data }) => { if (data === "data_changed") announce(); };
    socket.onclose = () => { if (!closed) retry = setTimeout(open, 3000); };
  };
  open();
  return () => { closed = true; clearTimeout(retry); clearTimeout(pending); socket.close(); };
}

// Ruft `reload` auf, wenn sich Daten geändert haben
export function useLive(reload) {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    const run = () => latest.current();
    window.addEventListener(EVENT, run);
    return () => window.removeEventListener(EVENT, run);
  }, []);
}
