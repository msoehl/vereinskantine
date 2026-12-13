import { useEffect, useRef, useState } from "react";
import { Card } from "./ui/card";
import { PageHeader } from "./ui/page-header";
import { Button } from "./ui/button";
import { useAuth } from "../AuthContext";
import { FieldLabel } from "./ui/field";
import { useConfirm } from "./ui/confirm";
import { IconButton } from "./ui/icon-button";
import { GripVertical, Pencil, Tag, Trash2 } from "lucide-react";
import { useLive } from "../lib/live";

export default function CategoriesView() {
  const authFetch = useAuth();
  const [categories, setCategories] = useState([]);
  const [name, setName] = useState("");
  const [color, setColor] = useState("#3b82f6");
  const [error, setError] = useState("");
  const [editIdx, setEditIdx] = useState(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState("#3b82f6");
  const [editError, setEditError] = useState("");
  const dragIdx = useRef(null);
  const [dragOver, setDragOver] = useState(null);

  const fetchCategories = async () => {
    const res = await fetch("/categories");
    const data = await res.json();
    setCategories(data);
  };

  useEffect(() => { fetchCategories(); }, []);
  useLive(fetchCategories);

  const addCategory = async () => {
    setError("");
    if (!name.trim()) { setError("Bitte einen Namen eingeben."); return; }
    const res = await authFetch("/categories", {
      method: "POST",
      body: JSON.stringify({ name: name.trim(), color }),
    });
    if (res.ok) {
      setName("");
      setColor("#3b82f6");
      fetchCategories();
    } else {
      const err = await res.json();
      setError(err.detail || "Fehler beim Erstellen.");
    }
  };

  const confirm = useConfirm();

  const deleteCategory = async (catName) => {
    if (!(await confirm({
      title: `Kategorie „${catName}“ löschen?`,
      message: "Das lässt sich nicht rückgängig machen.",
      confirmLabel: "Kategorie löschen",
      danger: true,
    }))) return;
    await authFetch(`/categories/${encodeURIComponent(catName)}`, { method: "DELETE" });
    fetchCategories();
  };

  const startEdit = (cat, i) => {
    setEditIdx(i);
    setEditName(cat.name);
    setEditColor(cat.color);
    setEditError("");
  };

  const cancelEdit = () => { setEditIdx(null); setEditError(""); };

  const saveEdit = async (oldName) => {
    setEditError("");
    if (!editName.trim()) { setEditError("Name darf nicht leer sein."); return; }
    const res = await authFetch(`/categories/${encodeURIComponent(oldName)}`, {
      method: "PUT",
      body: JSON.stringify({ name: editName.trim(), color: editColor }),
    });
    if (res.ok) {
      setEditIdx(null);
      fetchCategories();
    } else {
      const err = await res.json();
      setEditError(err.detail || "Fehler beim Speichern.");
    }
  };

  const handleDragStart = (i) => { dragIdx.current = i; };
  const handleDragOver  = (e, i) => { e.preventDefault(); setDragOver(i); };
  const handleDragEnd   = () => { dragIdx.current = null; setDragOver(null); };

  const handleDrop = async (dropIdx) => {
    const from = dragIdx.current;
    dragIdx.current = null;
    setDragOver(null);
    if (from === null || from === dropIdx) return;
    const reordered = [...categories];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(dropIdx, 0, moved);
    setCategories(reordered);
    await authFetch("/categories/reorder", {
      method: "POST",
      body: JSON.stringify(reordered.map(c => c.name)),
    });
  };

  return (
    <>
    <PageHeader title="Kategorien" description="Kategorien erscheinen an der Kasse als Reiter. Die Reihenfolge änderst du am Computer, indem du eine Zeile mit der Maus ziehst." />
    <Card className="mb-6">

      <div className="p-4 sm:p-6">
        <div className="flex items-end gap-3 flex-wrap mb-2">
          <div className="flex-1" style={{ minWidth: 200 }}>
            <FieldLabel>Name</FieldLabel>
            <input
              placeholder="z. B. Getränke"
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => e.key === "Enter" && addCategory()}
              style={{ width: "100%", margin: 0 }}
            />
          </div>
          <div>
            <FieldLabel>Farbe</FieldLabel>
            <input
              type="color"
              aria-label="Farbe der neuen Kategorie"
              value={color}
              onChange={e => setColor(e.target.value)}
              style={{ width: 48, height: 40, padding: 2, border: "1px solid #cbd5e1", borderRadius: 8, cursor: "pointer", margin: 0 }}
            />
          </div>
          <Button onClick={addCategory}>Hinzufügen</Button>
        </div>
        {error && <p className="text-red-500 text-sm mb-3">{error}</p>}

        <div className="overflow-x-auto">
          <table className="table-cards cards-compact w-full" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th className="th-modern" style={{ width: 32 }}></th>
                <th className="th-modern">Name</th>
                <th className="th-modern">Vorschau</th>
                <th className="th-modern" style={{ textAlign: "right" }}>Aktionen</th>
              </tr>
            </thead>
            <tbody>
              {categories.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ border: "none", padding: 0 }}>
                    <div className="empty-state">
                      <Tag size={42} aria-hidden="true" className="empty-state-icon" />
                      <div className="empty-state-title">Noch keine Kategorien angelegt</div>
                      <div className="empty-state-hint">Lege oben deine erste Kategorie an.</div>
                    </div>
                  </td>
                </tr>
              )}
              {categories.map((cat, i) => (
                <tr
                  key={cat.name}
                  draggable={editIdx !== i}
                  onDragStart={() => editIdx !== i && handleDragStart(i)}
                  onDragOver={e => handleDragOver(e, i)}
                  onDrop={() => handleDrop(i)}
                  onDragEnd={handleDragEnd}
                  style={{
                    cursor: editIdx === i ? "default" : "grab",
                    opacity: dragIdx.current === i ? 0.4 : 1,
                    background: dragOver === i ? "rgba(59,130,246,0.08)" : undefined,
                    borderTop: dragOver === i ? "2px solid #3b82f6" : undefined,
                    transition: "background 0.1s",
                  }}
                >
                  <td data-label="" className="c-drag" style={{ textAlign: "center", color: "#94a3b8", fontSize: 16, userSelect: "none" }}><GripVertical size={16} aria-hidden="true" /></td>

                  {editIdx === i ? (
                    <>
                      <td data-label="Name" className="c-title" colSpan={2}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <input
                            value={editName}
                            onChange={e => setEditName(e.target.value)}
                            onKeyDown={e => { if (e.key === "Enter") saveEdit(cat.name); if (e.key === "Escape") cancelEdit(); }}
                            autoFocus
                            style={{ margin: 0, minWidth: 140, flex: 1 }}
                          />
                          <input
                            type="color"
                            aria-label="Farbe der Kategorie"
                            value={editColor}
                            onChange={e => setEditColor(e.target.value)}
                            style={{ width: 40, height: 36, padding: 2, border: "1px solid #cbd5e1", borderRadius: 8, cursor: "pointer", margin: 0 }}
                          />
                          {editError && <span style={{ color: "#f87171", fontSize: 12 }}>{editError}</span>}
                        </div>
                      </td>
                      <td className="c-end">
                        <div style={{ display: "flex", gap: 6 }}>
                          <Button size="xs" onClick={() => saveEdit(cat.name)}>Speichern</Button>
                          <Button variant="secondary" size="xs" onClick={cancelEdit}>Abbrechen</Button>
                        </div>
                      </td>
                    </>
                  ) : (
                    <>
                      <td data-label="Name" className="c-empty font-semibold text-sm">{cat.name}</td>
                      <td data-label="Vorschau" className="c-title">
                        <span style={{
                          display: "inline-block",
                          padding: "3px 12px",
                          borderRadius: 6,
                          backgroundColor: cat.color,
                          color: "#fff",
                          fontSize: 13,
                          fontWeight: 600,
                        }}>
                          {cat.name}
                        </span>
                      </td>
                      <td className="c-end">
                        <div className="flex justify-end gap-1">
                          <IconButton icon={Pencil} label={`${cat.name} bearbeiten`} onClick={() => startEdit(cat, i)} />
                          <IconButton icon={Trash2} danger label={`${cat.name} löschen`} onClick={() => deleteCategory(cat.name)} />
                        </div>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
    </>
  );
}
