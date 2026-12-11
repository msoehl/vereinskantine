import { useMemo, useRef } from "react";
import { marked } from "marked";
import handbook from "../../../docs/HANDBUCH.md?raw";
import { PageHeader } from "./ui/page-header";
import { Card } from "./ui/card";

// Die Bilder des Handbuchs liegen neben ihm in docs/
const IMAGES = import.meta.glob("../../../docs/screenshot-*.png", { eager: true, query: "?url", import: "default" });

/* Das Handbuch wird mit der Software gebaut und ist kein Nutzerinhalt, daher als HTML einsetzbar. */
function render() {
  const chapters = [];
  const html = marked
    .parse(handbook.replace(/^# .*\n/, ""))
    .replace(/<h2>(.*?)<\/h2>/g, (_, title) => {
      const id = `kapitel-${chapters.length + 1}`;
      chapters.push({ id, title });
      return `<h2 id="${id}">${title}</h2>`;
    })
    .replace(/<img src="([^"]+)"/g, (_, file) => `<img src="${IMAGES[`../../../docs/${file}`] || file}"`)
    .replace(/<table>/g, '<div class="handbuch-table"><table>')
    .replace(/<\/table>/g, "</table></div>")
    .replace(/<a href="http/g, '<a target="_blank" rel="noreferrer" href="http');
  return { html, chapters };
}

export default function HelpView() {
  const { html, chapters } = useMemo(render, []);
  const top = useRef(null);
  const jump = id => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });

  return (
    <div ref={top} className="max-w-3xl">
      <PageHeader title="Hilfe" description="Das Handbuch zu VereinsKantine." />
      <Card className="mb-4">
        <nav aria-label="Inhaltsverzeichnis" className="p-4 sm:p-6 grid sm:grid-cols-2 gap-x-6">
          {chapters.map(c => (
            <button key={c.id} type="button" className="handbuch-link" onClick={() => jump(c.id)}
              dangerouslySetInnerHTML={{ __html: c.title }} />
          ))}
        </nav>
      </Card>
      <Card>
        <article className="handbuch p-4 sm:p-8" dangerouslySetInnerHTML={{ __html: html }} />
      </Card>
      <button type="button" className="handbuch-link mt-4" onClick={() => top.current?.scrollIntoView({ behavior: "smooth" })}>
        Nach oben
      </button>
    </div>
  );
}
