/* QR-Code-Knopf mit Live-Scanner: Die Kamera öffnet sich und erkennt den Code von selbst.
   Geht das nicht (Seite über http im WLAN, Kamera gesperrt), öffnet der Knopf stattdessen die Kamera-App
   für ein Foto, das dann ausgewertet wird. */
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { readQrCode } from "../lib/qr";

// getUserMedia gibt es nur über https oder localhost – im Vereins-WLAN läuft die Seite meist über http
const canScanLive = () => !!(window.isSecureContext && navigator.mediaDevices?.getUserMedia);

function LiveScanner({ onText, onClose, onFailed }) {
  const videoRef = useRef(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  useEffect(() => {
    let stopped = false;
    let stream = null;
    let frame = 0;

    (async () => {
      try {
        const { default: jsQR } = await import("jsqr");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        const video = videoRef.current;
        video.srcObject = stream;
        await video.play();
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true });
        const tick = () => {
          if (stopped) return;
          if (video.readyState >= 2 && video.videoWidth) {
            const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.round(video.videoWidth * scale);
            canvas.height = Math.round(video.videoHeight * scale);
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            const found = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
            if (found?.data) { onTextRef.current(found.data); return; }
          }
          frame = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        if (!stopped) onFailed();
      }
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onFailed]);

  return (
    <div role="dialog" aria-modal="true" aria-label="QR-Code scannen" style={{ position: "fixed", inset: 0, zIndex: 1000, background: "#000", display: "flex", flexDirection: "column" }}>
      <video ref={videoRef} playsInline muted style={{ flex: 1, minHeight: 0, width: "100%", objectFit: "cover" }} />
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
        <div style={{ width: "62vmin", height: "62vmin", border: "3px solid rgba(255,255,255,.9)", borderRadius: 20, boxShadow: "0 0 0 100vmax rgba(0,0,0,.45)" }} />
      </div>
      <p style={{ position: "absolute", left: 0, right: 0, bottom: 96, margin: 0, textAlign: "center", color: "#fff", fontSize: 16 }}>QR-Code in den Rahmen halten</p>
      <button type="button" aria-label="Abbrechen" onClick={onClose}
        style={{ position: "absolute", top: "max(12px, env(safe-area-inset-top))", right: 12, width: 48, height: 48, padding: 0, borderRadius: 24, border: 0, background: "rgba(0,0,0,.55)", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <X size={26} aria-hidden="true" />
      </button>
    </div>
  );
}

export default function QrScan({ onText, onError, disabled, className, style, children }) {
  const [live, setLive] = useState(false);
  const fileRef = useRef(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const openPhoto = () => fileRef.current?.click();
  const start = () => (canScanLive() ? setLive(true) : openPhoto());
  const failed = useRef(() => { setLive(false); openPhoto(); }).current; // Kamera gesperrt: Foto statt Live-Bild

  const photo = async (file) => {
    if (!file) return;
    const text = (await readQrCode(file).catch(() => "")).trim();
    if (text) onText(text);
    else onError?.("Kein QR-Code erkannt. Bitte noch einmal fotografieren.");
  };

  return (
    <>
      <button type="button" disabled={disabled} className={className} style={style} onClick={start}>{children}</button>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden
        onChange={(e) => { photo(e.target.files?.[0]); e.target.value = ""; }} />
      {live && <LiveScanner onText={(t) => { setLive(false); onTextRef.current(t); }} onClose={() => setLive(false)} onFailed={failed} />}
    </>
  );
}
