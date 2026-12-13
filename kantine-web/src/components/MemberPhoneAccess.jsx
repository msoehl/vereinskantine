/* Einstellungen: QR-Code für die Handy-Ansicht der Mitglieder (/konto) */
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { SectionCard } from "./ui/section-card";
import { useConfirm } from "./ui/confirm";
import { useAuth } from "../AuthContext";

/* Druckt ein Blatt mit großem QR-Code und kurzer Anleitung */
function printQr(image) {
  const win = window.open("", "_blank");
  if (!win) return;
  const doc = win.document;
  doc.title = "Aushang Mein Konto";
  doc.body.style.cssText = "font-family: sans-serif; text-align: center; padding: 30px";
  const add = (tag, text) => doc.body.appendChild(Object.assign(doc.createElement(tag), { textContent: text }));
  add("h1", "Dein Guthaben auf dem Handy");
  const img = add("img", "");
  img.style.cssText = "width: 11cm; max-width: 100%";
  add("p", "1. Ins Vereins-WLAN einwählen");
  add("p", "2. QR-Code mit der Handy-Kamera scannen");
  add("p", "3. Namen suchen und mit deinem Kassen-PIN anmelden");
  img.onload = () => win.print();
  img.src = image;
}

export default function MemberPhoneAccess({ showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [link, setLink] = useState(null);

  const load = async () => {
    try {
      const res = await authFetch(`/member-phone?origin=${encodeURIComponent(window.location.origin)}`);
      if (res.ok) setLink(await res.json());
    } catch {}
  };
  useEffect(() => { load(); }, []);

  const change = async (method) => {
    const res = await authFetch("/member-phone", { method });
    if (!res.ok) showToast("Das hat nicht geklappt.", "error");
    load();
  };

  const renew = async () => {
    if (await confirm({ title: "Neuen QR-Code erzeugen?", message: "Der ausgehängte QR-Code wird ungültig. Du musst den neuen ausdrucken.", confirmLabel: "Neu erzeugen" })) change("POST");
  };
  const remove = async () => {
    if (await confirm({ title: "Handy-Ansicht abschalten?", message: "Der ausgehängte QR-Code wird ungültig.", confirmLabel: "Abschalten", danger: true })) change("DELETE");
  };

  if (!link) return null;
  return (
    <SectionCard title="Handy-Ansicht für Mitglieder" description="Mitglieder sehen auf dem eigenen Handy Guthaben und Verlauf, melden falsche Buchungen, ändern ihren PIN und laden mit SumUp auf. Häng den QR-Code im Vereinsheim aus. Angemeldet wird mit dem Kassen-PIN, das Handy muss ins Vereins-WLAN.">
      {!link.active ? (
        <Button onClick={() => change("POST")}>QR-Code erzeugen</Button>
      ) : (
        <div className="flex flex-col items-start gap-3">
          {!link.reachable && <p role="alert" className="text-sm text-red-500 m-0">Der Rechner ist in keinem Netzwerk. Handys können ihn so nicht erreichen.</p>}
          <img src={link.qr_image} alt="QR-Code für die Handy-Ansicht" className="w-56 max-w-full rounded-lg bg-white" />
          <a href={link.url} target="_blank" rel="noreferrer" className="text-sm text-blue-600 dark:text-blue-400 underline break-all">{link.url}</a>
          <p className="text-xs text-slate-400 m-0 max-w-md">Die Adresse darf sich nicht ändern. Gib dem Raspberry Pi im Router eine feste IP-Adresse.</p>
          <div className="flex gap-2 flex-wrap">
            <Button size="sm" onClick={() => printQr(link.qr_image)}>Aushang drucken</Button>
            <Button variant="secondary" size="sm" onClick={renew}>Neuen QR-Code erzeugen</Button>
            <Button variant="ghost" size="sm" onClick={remove}>Abschalten</Button>
          </div>
        </div>
      )}
    </SectionCard>
  );
}
