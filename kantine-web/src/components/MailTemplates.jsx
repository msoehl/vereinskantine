import { useEffect, useRef, useState } from "react";
import { useAuth } from "../AuthContext";
import { SectionCard } from "./ui/section-card";
import { Button } from "./ui/button";
import { FieldLabel } from "./ui/field";
import { Tabs } from "./ui/tabs";
import { useConfirm } from "./ui/confirm";
import { apiError } from "./ui/list-helpers";
import ToggleSwitch from "./ToggleSwitch";

/* ── E-Mail-Vorlagen und Aussehen ───────────────────────────────────── */

export default function MailTemplates({ showToast }) {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [data, setData] = useState(null);
  const [key, setKey] = useState("lowbalance");
  const [draft, setDraft] = useState({}); // je Vorlage: { subject, body }
  const [design, setDesign] = useState(null);
  const [preview, setPreview] = useState(null);
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef(null);

  // Nach dem Speichern oder Zurücksetzen kommt der neue Stand vom Server. Was in anderen Feldern
  // noch ungespeichert getippt ist, bleibt stehen.
  const takeTemplate = (d, name) => {
    setData(d);
    const t = d.templates.find((x) => x.key === name);
    setDraft((cur) => ({ ...cur, [name]: { subject: t.subject, body: t.body } }));
  };

  useEffect(() => {
    authFetch("/mail-templates").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d) return;
      setData(d);
      setDraft(Object.fromEntries(d.templates.map((t) => [t.key, { subject: t.subject, body: t.body }])));
      setDesign(d.design);
    }).catch(() => {});
  }, []);

  const current = data?.templates.find((t) => t.key === key);
  const text = draft[key] || { subject: "", body: "" };

  // Vorschau nach kurzer Tipppause neu holen
  useEffect(() => {
    if (!current || !design) return undefined;
    const timer = setTimeout(async () => {
      const res = await authFetch(`/mail-templates/${key}/preview`, { method: "POST", body: JSON.stringify({ ...text, design }) });
      setPreview(res.ok ? await res.json() : { error: await apiError(res, "Vorschau nicht möglich.") });
    }, 350);
    return () => clearTimeout(timer);
  }, [key, text.subject, text.body, JSON.stringify(design)]);

  if (!data || !design) return null;

  const changed = text.subject !== current.subject || text.body !== current.body;
  const designChanged = JSON.stringify(design) !== JSON.stringify(data.design);

  const setText = (patch) => setDraft((d) => ({ ...d, [key]: { ...d[key], ...patch } }));

  const insert = (name) => {
    const area = bodyRef.current;
    const token = `{${name}}`;
    if (!area) { setText({ body: text.body + token }); return; }
    const { selectionStart: a, selectionEnd: b } = area;
    setText({ body: text.body.slice(0, a) + token + text.body.slice(b) });
    requestAnimationFrame(() => { area.focus(); area.setSelectionRange(a + token.length, a + token.length); });
  };

  const request = async (path, options, ok) => {
    setBusy(true);
    try {
      const res = await authFetch(path, options);
      if (!res.ok) { showToast(await apiError(res, "Das hat nicht geklappt."), "error"); return null; }
      const d = await res.json();
      if (ok) showToast(ok);
      return d;
    } finally {
      setBusy(false);
    }
  };

  const saveTemplate = async () => {
    const d = await request(`/mail-templates/${key}`, { method: "PUT", body: JSON.stringify(text) }, "Vorlage gespeichert.");
    if (!d) return;
    takeTemplate(d, key);
    if (d.unknown?.length) showToast(`Unbekannter Platzhalter: ${d.unknown.map((n) => `{${n}}`).join(", ")}. Er bleibt im Text stehen.`, "error");
  };

  const resetTemplate = async () => {
    if (!(await confirm({ title: "Auf Standard zurücksetzen?", message: `Deine Fassung der Vorlage „${current.label}“ geht verloren.`, confirmLabel: "Zurücksetzen", danger: true }))) return;
    const d = await request(`/mail-templates/${key}`, { method: "DELETE" }, "Standard wiederhergestellt.");
    if (d) takeTemplate(d, key);
  };

  const saveDesign = async () => {
    const d = await request("/mail-design", { method: "PUT", body: JSON.stringify(design) }, "Aussehen gespeichert.");
    if (!d) return;
    setData(d);
    setDesign(d.design);
  };

  const uploadLogo = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    const d = await request("/mail-design/logo", { method: "POST", body: form }, "Logo gespeichert.");
    if (d) setData(d);
  };

  const removeLogo = async () => {
    const d = await request("/mail-design/logo", { method: "DELETE" }, "Logo entfernt.");
    if (d) setData(d);
  };

  const sendTest = async () => {
    const d = await request(`/mail-templates/${key}/test`, { method: "POST", body: JSON.stringify({ ...text, to: testTo }) });
    if (d) showToast(`Testmail an ${d.sent_to} verschickt.`);
  };

  return (
    <SectionCard title="E-Mail-Vorlagen" description="Wortlaut und Aussehen der automatischen Mails. Beispieldaten ersetzen die Platzhalter in der Vorschau.">
      <div className="flex flex-col gap-6">
        <div className="max-w-xl flex flex-col gap-3">
          <ToggleSwitch checked={!!design.enabled} onChange={() => setDesign({ ...design, enabled: !design.enabled })}>
            Mails mit Kopfzeile, Farbe und Logo gestalten
          </ToggleSwitch>
          <p className="text-xs text-slate-400 m-0 -mt-2">Aus: Die Mails gehen als reiner Text raus. An: als HTML, mit der Text-Fassung als Ersatz.</p>
          {design.enabled && (
            <>
              <div className="flex items-end gap-3 flex-wrap">
                <div>
                  <FieldLabel>Farbe der Kopfzeile</FieldLabel>
                  <div className="flex items-center gap-2">
                    <input type="color" aria-label="Farbe der Kopfzeile" style={{ width: 48, height: 40, padding: 2, margin: 0 }} value={design.color} onChange={(e) => setDesign({ ...design, color: e.target.value })} />
                    <input aria-label="Farbwert" maxLength={7} style={{ width: 100, margin: 0 }} value={design.color} onChange={(e) => setDesign({ ...design, color: e.target.value })} />
                  </div>
                </div>
                <div className="flex-1" style={{ minWidth: 180 }}>
                  <FieldLabel>Text in der Kopfzeile</FieldLabel>
                  <input aria-label="Text in der Kopfzeile" maxLength={60} placeholder={data.club || "Name des Vereins"} style={{ width: "100%", margin: 0 }} value={design.header} onChange={(e) => setDesign({ ...design, header: e.target.value })} />
                </div>
              </div>
              <div>
                <FieldLabel>Fußzeile (z. B. Adresse des Vereins)</FieldLabel>
                <textarea aria-label="Fußzeile" rows={3} maxLength={300} style={{ width: "100%", margin: 0 }} value={design.footer} onChange={(e) => setDesign({ ...design, footer: e.target.value })} />
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <label className="inline-block">
                  <input type="file" accept="image/png,image/jpeg" aria-label="Logo hochladen" className="hidden" onChange={(e) => { uploadLogo(e.target.files?.[0]); e.target.value = ""; }} />
                  <span className="inline-flex items-center justify-center h-9 px-3 rounded-md text-sm font-medium cursor-pointer border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">
                    {data.own_logo ? "Logo ersetzen" : "Logo hochladen"}
                  </span>
                </label>
                {data.own_logo && <Button variant="ghost" size="sm" onClick={removeLogo}>Logo entfernen</Button>}
                <span className="text-xs text-slate-400">
                  {data.own_logo ? "PNG oder JPG, wird auf höchstens 400 × 160 Pixel verkleinert."
                    : data.logo ? "Ohne eigenes Logo steht das Vereinslogo aus den Einstellungen in der Kopfzeile."
                    : data.club_logo_svg_only ? "Das Vereinslogo ist eine SVG-Datei. Die zeigen viele Mailprogramme nicht an. Lade ein PNG oder JPG hoch."
                    : "PNG oder JPG."}
                </span>
              </div>
            </>
          )}
          <div>
            <Button size="sm" disabled={busy || !designChanged} onClick={saveDesign}>Aussehen speichern</Button>
          </div>
        </div>

        <div>
          <Tabs label="E-Mail-Vorlagen" tabs={data.templates.map((t) => [t.key, t.label])} value={key} onChange={setKey} idPrefix="mailtpl" />
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0 mb-3">{current.description}{current.custom ? " Eigene Fassung." : " Standardtext."}</p>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="flex flex-col gap-3 min-w-0">
              <div>
                <FieldLabel>Betreff</FieldLabel>
                <input aria-label="Betreff" maxLength={150} style={{ width: "100%", margin: 0 }} value={text.subject} onChange={(e) => setText({ subject: e.target.value })} />
              </div>
              <div>
                <FieldLabel>Text</FieldLabel>
                <textarea ref={bodyRef} aria-label="Text der E-Mail" rows={12} maxLength={5000} style={{ width: "100%", margin: 0, fontFamily: "inherit" }} value={text.body} onChange={(e) => setText({ body: e.target.value })} />
              </div>
              <div>
                <FieldLabel>Platzhalter einfügen</FieldLabel>
                <div className="flex gap-2 flex-wrap">
                  {current.placeholders.map((p) => (
                    <Button key={p.name} type="button" variant="secondary" size="sm" title={p.description} onClick={() => insert(p.name)}>{`{${p.name}}`}</Button>
                  ))}
                </div>
                <p className="text-xs text-slate-400 mt-1 mb-0">{current.placeholders.map((p) => `{${p.name}} ${p.description}`).join(" · ")}</p>
              </div>
              <div className="flex gap-2 flex-wrap">
                <Button disabled={busy || !changed} onClick={saveTemplate}>Vorlage speichern</Button>
                <Button variant="secondary" disabled={busy || !current.custom} onClick={resetTemplate}>Auf Standard</Button>
              </div>
              <div>
                <FieldLabel>Testmail mit Beispieldaten</FieldLabel>
                <div className="flex gap-2 flex-wrap">
                  <input type="email" aria-label="Testmail an" placeholder="deine@adresse.de" style={{ margin: 0, flex: 1, minWidth: 180 }} value={testTo} onChange={(e) => setTestTo(e.target.value)} />
                  <Button variant="secondary" disabled={busy || !testTo.trim()} onClick={sendTest}>Senden</Button>
                </div>
              </div>
            </div>
            <div className="min-w-0">
              <FieldLabel>Vorschau</FieldLabel>
              {preview?.error ? <p role="alert" className="text-sm text-red-500 m-0">{preview.error}</p> : preview && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-white">
                  <div className="px-3 py-2 text-sm border-b border-slate-200 text-slate-700 bg-slate-50 break-words"><strong>Betreff:</strong> {preview.subject}</div>
                  {preview.html
                    ? <iframe title="Vorschau der E-Mail" sandbox="" srcDoc={preview.html} style={{ width: "100%", height: 460, border: 0, background: "#fff" }} />
                    : <pre className="m-0 p-3 text-sm text-slate-800 whitespace-pre-wrap break-words" style={{ background: "#fff", fontFamily: "inherit", maxHeight: 460, overflow: "auto" }}>{preview.text}</pre>}
                </div>
              )}
              {preview?.unknown?.length > 0 && (
                <p role="status" className="text-sm mt-2 mb-0" style={{ color: "var(--warn-text)" }}>
                  Unbekannter Platzhalter: {preview.unknown.map((n) => `{${n}}`).join(", ")}. Er bleibt im Text stehen.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </SectionCard>
  );
}
