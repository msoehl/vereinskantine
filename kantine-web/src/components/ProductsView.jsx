import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatEuro } from "../lib/money";
import { useForm, Controller } from "react-hook-form";
import { useAuth } from "../AuthContext";
import { FieldLabel } from "./ui/field";
import { useConfirm } from "./ui/confirm";
import { IconButton } from "./ui/icon-button";
import { ArrowDown, ArrowUp, CircleCheck, Copy, GripVertical, Image, Package, Pencil, Search, Trash2 } from "lucide-react";
import { yupResolver } from "@hookform/resolvers/yup";
import * as yup from "yup";
import ToggleSwitch from "./ToggleSwitch";
import { Card } from "./ui/card";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { PageHeader } from "./ui/page-header";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { printEanSheet } from "../lib/ean";
import ImageCropDialog from "./ImageCropDialog";
import BulkEditDialog from "./BulkEditDialog";
import ArticleImportDialog from "./ArticleImportDialog";
import InventurDialog from "./InventurDialog";
import { isLow, printShoppingList } from "../lib/printLists";

function BarcodeIcon({ size = 20, color = "currentColor" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 5v4M3 15v4M7 5v14M10 5v14M14 5v14M17 5v14M21 5v4M21 15v4"/>
    </svg>
  );
}

function ProductImageUpload({ productId, currentImageUrl, onUploaded }) {
  const authFetch = useAuth();
  const [preview, setPreview] = useState(currentImageUrl || null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => { setPreview(currentImageUrl || null); }, [currentImageUrl]);

  const [pending, setPending] = useState(null); // gewähltes Bild, wartet auf den Ausschnitt

  const handleFile = async (file) => {
    if (!file) return;
    setError(null);
    setUploading(true);
    const form = new FormData();
    form.append("file", file);
    const res = await authFetch(`/products/${productId}/image`, {
      method: "POST",
      body: form,
    });
    setUploading(false);
    if (res.ok) {
      const data = await res.json();
      setPreview(data.image_url + "?t=" + Date.now());
      onUploaded(data.image_url);
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.detail || "Upload fehlgeschlagen");
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const handleRemove = async () => {
    await authFetch(`/products/${productId}/image`, {
      method: "DELETE",
    });
    setPreview(null);
    onUploaded(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div className="flex items-center gap-3">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={e => { const f = e.target.files[0]; if (f) setPending(f); e.target.value = ""; }}
        disabled={uploading}
      />
      {pending && createPortal(
        <ImageCropDialog
          file={pending}
          onCancel={() => setPending(null)}
          onConfirm={(cropped) => { setPending(null); handleFile(cropped); }}
        />,
        document.body,
      )}
      {preview ? (
        <img
          src={preview}
          alt="Produktbild"
          style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 8, border: "1px solid #e2e8f0", cursor: "pointer", flexShrink: 0 }}
          onClick={() => inputRef.current?.click()}
          title="Bild ändern"
        />
      ) : (
        <div
          onClick={() => inputRef.current?.click()}
          style={{ width: 64, height: 64, borderRadius: 8, border: "2px dashed #cbd5e1", display: "flex", alignItems: "center", justifyContent: "center", color: "#94a3b8", fontSize: 22, cursor: "pointer", flexShrink: 0 }}
          title="Bild hochladen"
        >
          <Image size={22} aria-hidden="true" />
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <Button type="button" variant="secondary" size="sm" onClick={() => inputRef.current?.click()} disabled={uploading}>
          {uploading ? "Lädt hoch…" : preview ? "Bild ändern" : "Bild hochladen"}
        </Button>
        {preview && (
          <Button type="button" variant="ghost" size="xs" onClick={handleRemove} style={{ color: "#ef4444" }}>
            Bild entfernen
          </Button>
        )}
        {error && <span className="text-xs text-red-500">{error}</span>}
      </div>
    </div>
  );
}

// Multi-Select für Kasten-Produkte: value = JSON-String "[1,3]", onChange = (jsonStr) => void
function KastMultiSelect({ kastProducts, value, onChange, label }) {
  const selected = React.useMemo(() => { try { return JSON.parse(value || "[]"); } catch { return []; } }, [value]);
  const toggle = (id) => {
    const next = selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id];
    onChange(next.length ? JSON.stringify(next) : "");
  };
  return (
    <div>
      <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">{label}</label>
      {kastProducts.length === 0 ? (
        <p className="text-xs text-slate-400">Keine Kasten-Produkte vorhanden</p>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {kastProducts.map(p => {
            const active = selected.includes(p.id);
            return (
              <button key={p.id} type="button" onClick={() => toggle(p.id)} style={{
                padding: "4px 12px", borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: "pointer",
                border: `1.5px solid ${active ? "#3b82f6" : "#334155"}`,
                background: active ? "rgba(59,130,246,0.18)" : "transparent",
                color: active ? "#60a5fa" : "#94a3b8",
                transform: "none", boxShadow: "none",
              }}>{p.name}</button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// React 18 reicht ref nur über forwardRef durch; ohne bekommt register() das Feld nie zu sehen
const AgeSelect = React.forwardRef((props, ref) => (
  <select ref={ref} aria-label="Jugendschutz" style={{ width: "100%", margin: 0 }} {...props}>
    <option value={0}>Ohne Altersgrenze</option>
    <option value={16}>Ab 16 Jahren</option>
    <option value={18}>Ab 18 Jahren</option>
  </select>
));

const sortBtn = { background: "none", border: "none", padding: 0, margin: 0, font: "inherit", color: "inherit", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, boxShadow: "none", transform: "none", minHeight: 0 };

const addSchema = yup.object({
  name: yup.string().required("Name ist erforderlich"),
  price: yup.number().typeError("Preis muss eine Zahl sein").min(0, "Preis darf nicht negativ sein").required(),
  guest_price: yup.number().typeError("Gastpreis muss eine Zahl sein").min(0).nullable().transform(v => (isNaN(v) ? null : v)),
  vereinsflieger_articleid: yup.string().nullable(),
  ean: yup.string().nullable(),
  salestax: yup.number().min(0).max(100).required(),
  category: yup.string().required("Kategorie ist erforderlich"),
  is_kast: yup.boolean().default(false),
  kast_drinks: yup.number().integer().min(1).default(24),
  is_freedrink: yup.boolean().default(false),
  freedrink_kast_ids: yup.string().nullable(),
  min_age: yup.number().default(0),
}).required();

const editSchema = yup.object({
  name: yup.string().required("Name ist erforderlich"),
  price: yup.number().typeError("Preis muss eine Zahl sein").min(0, "Preis darf nicht negativ sein").required(),
  guest_price: yup.number().typeError("Gastpreis muss eine Zahl sein").min(0).nullable().transform(v => (isNaN(v) ? null : v)),
  vereinsflieger_articleid: yup.string().nullable(),
  ean: yup.string().nullable(),
  salestax: yup.number().min(0).max(100).required(),
  category: yup.string().required("Kategorie ist erforderlich"),
  is_kast: yup.boolean().default(false),
  kast_drinks: yup.number().integer().min(1).default(24),
  is_freedrink: yup.boolean().default(false),
  freedrink_kast_ids: yup.string().nullable(),
  min_age: yup.number().default(0),
}).required();

export default function ProductsView({
  useVereinsfl,
  useGuest,
  stockEnabled,
  products = [],
  addProduct,
  startEditProduct,
  deleteProduct,
  editingProduct,
  saveProductEdit,
  setEditingProduct,
  onArticlesImported,
  showToast,
  editName, editPrice, editCategory, editVflArticleId, editSalestax,
  setEditName, setEditPrice, setEditCategory, setEditVflArticleId, setEditSalestax,
}) {
  const authFetch = useAuth();
  const [categories, setCategories] = useState([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const confirm = useConfirm();
  const askDelete = async (prod) => {
    if (await confirm({
      title: `„${prod.name}“ löschen?`,
      message: "Das Produkt verschwindet von der Kasse. Das lässt sich nicht rückgängig machen.",
      confirmLabel: "Produkt löschen",
      danger: true,
    })) deleteProduct(prod.id);
  };
  const [localProducts, setLocalProducts] = useState(products);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState({ key: null, dir: 1 }); // key: name | price | stock
  const [selected, setSelected] = useState(() => new Set());
  const [showBulk, setShowBulk] = useState(false);
  const [showInventur, setShowInventur] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const kastProducts = products.filter(p => p.is_kast);
  const [editImageUrl, setEditImageUrl] = useState(null);
  const dragIdx = useRef(null);
  const [dragOver, setDragOver] = useState(null);
  const [barcodeScanTarget, setBarcodeScanTarget] = useState(null);
  const [barcodeScanned, setBarcodeScanned] = useState("");
  const barcodePollRef = useRef(null);

  const stopBarcodePoll = useCallback(() => {
    if (barcodePollRef.current) { clearInterval(barcodePollRef.current); barcodePollRef.current = null; }
  }, []);

  const startScan = useCallback(async (target) => {
    setBarcodeScanned("");
    setBarcodeScanTarget(target);
    await authFetch("/ean/start-capture", { method: "POST" });
    barcodePollRef.current = setInterval(async () => {
      const res = await authFetch("/ean/capture-poll").catch(() => null);
      if (!res || !res.ok) { stopBarcodePoll(); setBarcodeScanTarget(null); return; }
      const data = await res.json();
      if (data.result) {
        stopBarcodePoll();
        setBarcodeScanned(data.result);
        setTimeout(() => {
          if (target === "add") setAddValue("ean", data.result);
          else setValue("ean", data.result);
          setBarcodeScanTarget(null);
          setBarcodeScanned("");
        }, 700);
      } else if (!data.active) {
        stopBarcodePoll();
        setBarcodeScanTarget(null);
      }
    }, 1500);
  }, [authFetch, stopBarcodePoll]);

  useEffect(() => { setLocalProducts(products); }, [products]);

  const reorderable = !query.trim() && !sort.key;   // mit Suche oder Sortierung wäre die Reihenfolge nicht die gespeicherte
  const handleDragStart = (e, catName, i) => {
    dragIdx.current = { catName, i };
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(i)); // Firefox startet das Ziehen sonst nicht
  };
  const handleDragOver  = (e, catName, i) => { e.preventDefault(); setDragOver({ catName, i }); };
  const handleDragEnd   = () => { dragIdx.current = null; setDragOver(null); };
  /* Verschiebt ein Produkt innerhalb seiner Kategorie und speichert die Reihenfolge */
  const moveWithinCategory = async (cat, fromIdx, toIdx) => {
    if (fromIdx === toIdx) return;
    const catProds = localProducts.filter(p => p.category === cat);
    if (toIdx < 0 || toIdx >= catProds.length) return;
    const [moved] = catProds.splice(fromIdx, 1);
    catProds.splice(toIdx, 0, moved);
    // rebuild full list: replace this category's products in-place, preserve others
    let catIdx = 0;
    const reordered = localProducts.map(p => p.category === cat ? catProds[catIdx++] : p);
    setLocalProducts(reordered);
    const res = await authFetch("/products/reorder", {
      method: "POST",
      body: JSON.stringify(reordered.map(p => p.id)),
    });
    if (!res.ok) {
      setLocalProducts(localProducts);
      showToast("Die Reihenfolge konnte nicht gespeichert werden.", "error");
    }
  };
  const handleDrop = async (dropCat, dropIdx) => {
    const from = dragIdx.current;
    dragIdx.current = null;
    setDragOver(null);
    if (!from || from.catName !== dropCat) return;
    await moveWithinCategory(dropCat, from.i, dropIdx);
  };

  useEffect(() => {
    fetch("/categories").then(r => r.json()).then(setCategories).catch(() => {});
  }, []);

  const { register: registerEdit, handleSubmit: handleEditSubmit, formState: { errors: editErrors }, watch: watchEdit, setValue, control: controlEdit } = useForm({
    resolver: yupResolver(editSchema),
    defaultValues: editingProduct ? {
      name: editingProduct.name,
      price: editingProduct.price,
      vereinsflieger_articleid: editingProduct.vereinsflieger_articleid || "",
      salestax: editingProduct.salestax || 0,
      category: editingProduct.category,
      is_kast: editingProduct.is_kast || false,
      kast_drinks: editingProduct.kast_drinks || 24,
      is_freedrink: editingProduct.is_freedrink || false,
      min_age: editingProduct.min_age || 0,
    } : {},
  });

  const { register: registerAdd, handleSubmit: handleAddSubmit, formState: { errors: addErrors }, reset, watch: watchAdd, control: controlAdd, setValue: setAddValue } = useForm({
    resolver: yupResolver(addSchema),
    defaultValues: { is_kast: false, kast_drinks: 24, salestax: 7, is_freedrink: false },
  });

  const addIsKast       = watchAdd("is_kast");
  const addIsFreedink   = watchAdd("is_freedrink");
  const editIsKast      = watchEdit("is_kast");
  const editIsFreedink  = watchEdit("is_freedrink");

  const onSubmit = (data) => {
    addProduct({
      name: data.name,
      price: data.price,
      guest_price: data.guest_price ?? null,
      category: data.category,
      vereinsflieger_articleid: data.vereinsflieger_articleid || "",
      salestax: data.salestax,
      is_kast: data.is_kast || false,
      kast_drinks: data.kast_drinks || 24,
      is_freedrink: data.is_freedrink || false,
      ean: data.ean || null,
      stock: data.stock != null && data.stock !== "" ? parseInt(data.stock, 10) : null,
      min_stock: data.min_stock != null && data.min_stock !== "" ? parseInt(data.min_stock, 10) : null,
      freedrink_kast_ids: data.freedrink_kast_ids || null,
      min_age: Number(data.min_age) || 0,
    });
    reset();
  };

  const onEditSubmit = (data) => {
    saveProductEdit({
      name: data.name,
      price: data.price,
      guest_price: data.guest_price ?? null,
      category: data.category,
      vereinsflieger_articleid: data.vereinsflieger_articleid || "",
      salestax: data.salestax,
      is_kast: data.is_kast || false,
      kast_drinks: data.kast_drinks || 24,
      is_freedrink: data.is_freedrink || false,
      ean: data.ean || null,
      stock: data.stock != null && data.stock !== "" ? parseInt(data.stock, 10) : null,
      min_stock: data.min_stock != null && data.min_stock !== "" ? parseInt(data.min_stock, 10) : null,
      freedrink_kast_ids: data.freedrink_kast_ids || null,
      min_age: Number(data.min_age) || 0,
    });
  };

  useEffect(() => {
    if (editingProduct) {
      setValue("name", editingProduct.name);
      setValue("price", editingProduct.price);
      setValue("vereinsflieger_articleid", editingProduct.vereinsflieger_articleid || "");
      setValue("salestax", editingProduct.salestax || 0);
      setValue("category", editingProduct.category);
      setValue("is_kast", editingProduct.is_kast || false);
      setValue("kast_drinks", editingProduct.kast_drinks || 24);
      setValue("is_freedrink", editingProduct.is_freedrink || false);
      setValue("guest_price", editingProduct.guest_price ?? "");
      setValue("ean", editingProduct.ean || "");
      setValue("min_age", editingProduct.min_age || 0);
      setValue("stock", editingProduct.stock ?? "");
      setValue("min_stock", editingProduct.min_stock ?? "");
      setValue("freedrink_kast_ids", editingProduct.freedrink_kast_ids || "");
      setEditImageUrl(editingProduct.image_url || null);
    }
  }, [editingProduct, setValue]);

  const stockColor = (prod) => {
    if (prod.stock == null) return undefined;
    if (prod.stock === 0) return "#ef4444";
    if (isLow(prod))      return "#f59e0b";
    return "#64748b";
  };

  /* Produkte ohne EAN bekommen einen eigenen Code, danach wird das Blatt gedruckt */
  const printCodes = async () => {
    try {
      const made = await authFetch("/products/generate-eans", { method: "POST" });
      if (!made.ok) throw new Error();
      const list = await (await authFetch("/products")).json();
      if (!printEanSheet(categories, list)) {
        showToast("Das Druckfenster wurde blockiert. Bitte Pop-ups für diese Seite erlauben.", "error");
      }
    } catch {
      showToast("Die Strichcodes konnten nicht erstellt werden.", "error");
    }
  };

  const printList = () => {
    const result = printShoppingList(categories, localProducts);
    if (result === "empty") showToast("Kein Produkt liegt unter dem Mindestbestand.");
    else if (result === "blocked") showToast("Das Druckfenster wurde blockiert. Bitte Pop-ups für diese Seite erlauben.", "error");
  };

  const toggleSort = (key) => setSort(prev => (prev.key !== key ? { key, dir: 1 } : prev.dir === 1 ? { key, dir: -1 } : { key: null, dir: 1 }));
  const sortMark = (key) => (sort.key === key ? (sort.dir === 1 ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />) : null);
  const ariaSort = (key) => (sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none");

  const needle = query.trim().toLowerCase();
  const matchesQuery = (p) => !needle || [p.name, p.category, p.ean, p.vereinsflieger_articleid]
    .some(v => v && String(v).toLowerCase().includes(needle));
  const sortValue = { name: p => p.name.toLowerCase(), price: p => p.price, stock: p => (p.stock == null ? -1 : p.stock) };
  const arrange = (list) => {
    const found = list.filter(matchesQuery);
    if (!sort.key) return found;
    const get = sortValue[sort.key];
    return [...found].sort((a, b) => (get(a) < get(b) ? -1 : get(a) > get(b) ? 1 : 0) * sort.dir);
  };
  const visibleIds = arrange(localProducts).map(p => p.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selected.has(id));
  // Kopie: das Formular für neue Produkte mit den Werten füllen. EAN, Bestand und Vereinsflieger-ID bleiben leer, die gehören dem Original.
  const duplicateProduct = (prod) => {
    reset({
      name: `${prod.name} (Kopie)`,
      price: prod.price,
      guest_price: prod.guest_price ?? undefined,
      category: prod.category,
      salestax: prod.salestax ?? 7,
      is_kast: prod.is_kast || false,
      kast_drinks: prod.kast_drinks || 24,
      is_freedrink: prod.is_freedrink || false,
      min_age: prod.min_age || 0,
      min_stock: prod.min_stock ?? undefined,
      vereinsflieger_articleid: "",
      ean: "",
    });
    setShowAddForm(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
    showToast?.(`„${prod.name}“ kopiert: Namen anpassen und speichern`);
  };

  const toggleOne = (id) => setSelected(prev => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const toggleAllVisible = () => setSelected(prev => {
    const next = new Set(prev);
    allVisibleSelected ? visibleIds.forEach(id => next.delete(id)) : visibleIds.forEach(id => next.add(id));
    return next;
  });
  const selectedProducts = localProducts.filter(p => selected.has(p.id));

  return (
    <>
      {/* ── Add-Form ── */}
      <PageHeader title="Produkte" actions={<>
            <Button
              variant={showAddForm ? "secondary" : "primary"}
              size="sm"
              onClick={() => setShowAddForm(v => !v)}
            >
              {showAddForm ? "Schließen" : "+ Neues Produkt"}
            </Button>
            {useVereinsfl && (
              <Button variant="secondary" size="sm" onClick={() => setShowImport(true)}>Artikel aus Vereinsflieger laden</Button>
            )}
            <Button variant="secondary" size="sm" onClick={printCodes}>Strichcodes drucken</Button>
            {stockEnabled && <Button variant="secondary" size="sm" onClick={() => setShowInventur(true)}>Inventur</Button>}
            {stockEnabled && <Button variant="secondary" size="sm" onClick={printList}>Einkaufsliste</Button>}
          </>} />

      <Card className="mb-6 overflow-hidden">

        <div className={`collapsible-form${showAddForm ? " open" : ""}`}>
          <div className="collapsible-form-inner">
            <form className="p-4 sm:p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 border-b border-slate-200 dark:border-slate-800" onSubmit={handleAddSubmit(onSubmit)}>
              <div>
                <FieldLabel>Produktname</FieldLabel>
                <input {...registerAdd("name")} style={{ width: "100%", margin: 0 }} />
                {addErrors.name && <span className="text-red-500 text-xs">{addErrors.name.message}</span>}
              </div>
              {useVereinsfl && (
                <div>
                  <FieldLabel>Vereinsflieger-Artikel-ID</FieldLabel>
                  <input {...registerAdd("vereinsflieger_articleid")} style={{ width: "100%", margin: 0 }} />
                </div>
              )}
              <div>
                <FieldLabel>EAN / Barcode (optional)</FieldLabel>
                <div className="flex gap-2">
                  <input {...registerAdd("ean")} placeholder="z. B. 4006381333931" style={{ flex: 1, minWidth: 0, margin: 0 }} />
                  <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => startScan("add")}>
                    <BarcodeIcon size={14} /> Scannen
                  </Button>
                </div>
              </div>
              <div>
                <FieldLabel>Preis € (Mitglied)</FieldLabel>
                <input type="number" step="0.01" min="0" {...registerAdd("price")} style={{ width: "100%", margin: 0 }} />
                {addErrors.price && <span className="text-red-500 text-xs">{addErrors.price.message}</span>}
              </div>
              {useGuest && (
                <div>
                  <FieldLabel>Gastpreis €</FieldLabel>
                  <input type="number" step="0.01" min="0" {...registerAdd("guest_price")} style={{ width: "100%", margin: 0 }} />
                </div>
              )}
              <div>
                <FieldLabel>MwSt. (%)</FieldLabel>
                <input type="number" step="0.1" {...registerAdd("salestax")} style={{ width: "100%", margin: 0 }} />
              </div>
              <div>
                <FieldLabel>Jugendschutz</FieldLabel>
                <AgeSelect {...registerAdd("min_age")} />
              </div>
              <div>
                <FieldLabel>Kategorie</FieldLabel>
                <select {...registerAdd("category")} style={{ width: "100%", margin: 0 }}>
                  <option value="">Kategorie wählen</option>
                  {categories.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                </select>
                {addErrors.category && <span className="text-red-500 text-xs">{addErrors.category.message}</span>}
              </div>
              <div className="flex flex-col gap-3 pt-1">
                <div>
                  <Controller control={controlAdd} name="is_kast" render={({ field }) => (
                    <ToggleSwitch checked={!!field.value} onChange={field.onChange} onBlur={field.onBlur} ref={field.ref}>
                      Kasten-Produkt
                    </ToggleSwitch>
                  )} />
                  <p className="text-xs text-slate-400 mt-1" style={{ marginLeft: 54 }}>
                    Jeder Kauf füllt den Freigetränke-Pool auf
                  </p>
                  {addIsKast && (
                    <div className="mt-2 space-y-2">
                      <div>
                        <FieldLabel>Freigetränke pro Kasten-Kauf</FieldLabel>
                        <input type="number" min="1" {...registerAdd("kast_drinks")} placeholder="z. B. 24" style={{ width: "100%", margin: 0 }} />
                      </div>
                      <div>
                        <p className="text-xs text-slate-400 mt-1">Dieser Kasten füllt automatisch seinen eigenen Pool. Du musst nichts verknüpfen.</p>
                      </div>
                    </div>
                  )}
                </div>
                <div>
                  <Controller control={controlAdd} name="is_freedrink" render={({ field }) => (
                    <ToggleSwitch checked={!!field.value} onChange={field.onChange} onBlur={field.onBlur} ref={field.ref}>
                      Freigetränk
                    </ToggleSwitch>
                  )} />
                  <p className="text-xs text-slate-400 mt-1" style={{ marginLeft: 54 }}>
                    Wird kostenlos abgegeben, solange Freigetränke verfügbar sind
                  </p>
                  {addIsFreedink && (
                    <div className="mt-2">
                      <Controller control={controlAdd} name="freedrink_kast_ids" render={({ field }) => (
                        <KastMultiSelect kastProducts={kastProducts} value={field.value} onChange={field.onChange}
                          label="Aus Kasten-Pool(s) abziehen" />
                      )} />
                    </div>
                  )}
                </div>
              </div>
              {stockEnabled && (
                <div>
                  <FieldLabel>Lagerbestand (optional)</FieldLabel>
                  <input type="number" min="0" {...registerAdd("stock")} style={{ width: "100%", margin: 0 }} placeholder="optional" />
                </div>
              )}
              {stockEnabled && (
                <div>
                  <FieldLabel>Mindestbestand (optional)</FieldLabel>
                  <input type="number" min="0" {...registerAdd("min_stock")} style={{ width: "100%", margin: 0 }} placeholder="Standard: 5" />
                </div>
              )}
              <div className="sm:col-span-2 lg:col-span-3 pt-2">
                <Button type="submit">Produkt hinzufügen</Button>
              </div>
            </form>
          </div>
        </div>

        {/* ── Suche und Sammelbearbeitung ── */}
        {localProducts.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 p-3 sm:px-4 border-b border-slate-200 dark:border-slate-800">
            <div style={{ position: "relative", flex: "1 1 220px", maxWidth: 360 }}>
              <Search size={15} aria-hidden="true" style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "#94a3b8", pointerEvents: "none" }} />
              <input
                type="search" value={query} onChange={e => setQuery(e.target.value)}
                placeholder="Suchen nach Name, Kategorie oder EAN"
                aria-label="Produkte suchen" style={{ width: "100%", margin: 0, paddingLeft: 32 }}
              />
            </div>
            {selected.size > 0 ? (
              <>
                <span className="text-sm font-medium">{selected.size} ausgewählt</span>
                <Button size="sm" onClick={() => setShowBulk(true)}>Gemeinsam ändern</Button>
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Auswahl aufheben</Button>
              </>
            ) : (
              <span className="text-xs text-slate-400">
                {reorderable ? "Zeilen ziehen ändert die Reihenfolge an der Kasse." : "Bei Suche oder Sortierung ist das Ziehen ausgeschaltet."}
              </span>
            )}
          </div>
        )}

        {/* ── Tabelle ── */}
        <div className="overflow-x-auto">
          {localProducts.length === 0 ? (
            <div className="empty-state">
              <Package size={42} aria-hidden="true" className="empty-state-icon" />
              <div className="empty-state-title">Noch keine Produkte angelegt</div>
              <div className="empty-state-hint">Klicke auf „Neues Produkt“, um loszulegen.</div>
            </div>
          ) : (() => {
            const catOrder = categories.map(c => c.name);
            const catMeta  = Object.fromEntries(categories.map(c => [c.name, c]));
            const grouped  = catOrder
              .map(catName => ({ catName, prods: arrange(localProducts.filter(p => p.category === catName)) }))
              .filter(g => g.prods.length > 0);
            const uncategorized = arrange(localProducts.filter(p => !catOrder.includes(p.category)));
            if (uncategorized.length > 0) grouped.push({ catName: null, prods: uncategorized });
            if (grouped.length === 0) {
              return (
                <div className="empty-state">
                  <Search size={36} aria-hidden="true" className="empty-state-icon" />
                  <div className="empty-state-title">Nichts gefunden</div>
                  <div className="empty-state-hint">Zu „{query}“ passt kein Produkt.</div>
                </div>
              );
            }
            return (
              <table className="table-cards cards-compact w-full" style={{ minWidth: 400, margin: 0 }}>
                <thead>
                  <tr>
                    <th className="th-modern" style={{ width: 34 }}>
                      <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} aria-label="Alle angezeigten Produkte auswählen" style={{ width: 16, height: 16, margin: 0 }} />
                    </th>
                    <th className="th-modern" style={{ width: 28 }}></th>
                    <th className="th-modern" style={{ width: 48 }}>Bild</th>
                    <th className="th-modern" aria-sort={ariaSort("name")}><button type="button" className="sort-head" onClick={() => toggleSort("name")} style={sortBtn}>Name {sortMark("name")}</button></th>
                    <th className="th-modern" aria-sort={ariaSort("price")}><button type="button" className="sort-head" onClick={() => toggleSort("price")} style={sortBtn}>Preis {sortMark("price")}</button></th>
                    {stockEnabled && <th className="th-modern" aria-sort={ariaSort("stock")}><button type="button" className="sort-head" onClick={() => toggleSort("stock")} style={sortBtn}>Bestand {sortMark("stock")}</button></th>}
                    <th className="th-modern" style={{ textAlign: "right" }}>Aktionen</th>
                  </tr>
                </thead>
                <tbody>
                  {grouped.map(({ catName, prods }) => (
                    <React.Fragment key={catName ?? "__none__"}>
                      <tr className="c-group">
                        <td colSpan={stockEnabled ? 7 : 6} style={{
                          background: catMeta[catName]?.color ?? "#64748b",
                          color: "#fff",
                          fontSize: 13,
                          fontWeight: 700,
                          padding: "5px 16px",
                          border: "none",
                        }}>
                          {catName ?? "Ohne Kategorie"}
                        </td>
                      </tr>
                      {prods.map((prod, i) => (
                        <tr
                          key={prod.id}
                          draggable={reorderable}
                          onDragStart={e => handleDragStart(e, catName, i)}
                          onDragOver={e => handleDragOver(e, catName, i)}
                          onDrop={() => handleDrop(catName, i)}
                          onDragEnd={handleDragEnd}
                          style={{
                            cursor: reorderable ? "grab" : "default",
                            opacity: dragIdx.current?.catName === catName && dragIdx.current?.i === i ? 0.4 : 1,
                            background: dragOver?.catName === catName && dragOver?.i === i ? "rgba(59,130,246,0.08)" : undefined,
                            borderTop: dragOver?.catName === catName && dragOver?.i === i ? "2px solid #3b82f6" : undefined,
                            transition: "background 0.1s",
                          }}
                        >
                          <td data-label="" className="c-check" style={{ textAlign: "center", padding: "8px 4px" }}>
                            <input type="checkbox" checked={selected.has(prod.id)} onChange={() => toggleOne(prod.id)} aria-label={`${prod.name} auswählen`} style={{ width: 16, height: 16, margin: 0 }} />
                          </td>
                          <td data-label="" className="c-drag" style={{ textAlign: "center", color: "#94a3b8", fontSize: 16, userSelect: "none", padding: "8px 4px" }}><GripVertical size={16} aria-hidden="true" style={{ opacity: reorderable ? 1 : 0.25 }} /></td>
                          <td data-label="" className={prod.image_url ? "c-img" : "c-empty"} style={{ textAlign: "center", padding: 6 }}>
                            {prod.image_url
                              ? <img src={prod.image_url} alt="" style={{ width: 36, height: 36, objectFit: "cover", borderRadius: 6 }} />
                              : <span style={{ color: "#cbd5e1" }}>—</span>}
                          </td>
                          <td data-label="Name" className="c-title">
                            <div className="font-medium text-sm">{prod.name}</div>
                            <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-2">
                              {prod.is_freedrink && <Badge variant="success" className="text-xs">Freigetränk</Badge>}
                              {prod.min_age > 0 && <Badge variant="default" className="text-xs">ab {prod.min_age}</Badge>}
                              {prod.is_kast && <span>Kasten ×{prod.kast_drinks}</span>}
                              {useGuest && prod.price === 0 && prod.guest_price != null && <Badge variant="blue" className="text-xs">Nur Gäste</Badge>}
                            </div>
                          </td>
                          <td data-label="Preis" className="text-sm whitespace-nowrap">
                            <div>{formatEuro(prod.price)}</div>
                            {useGuest && prod.guest_price != null && (
                              <div className="text-xs text-slate-400">Gast: {formatEuro(prod.guest_price)}</div>
                            )}
                          </td>
                          {stockEnabled && (
                            <td data-label="Bestand" className="text-sm font-medium" style={{ color: stockColor(prod) }}>
                              {prod.stock != null ? prod.stock : "–"}
                            </td>
                          )}
                          <td className="c-end">
                            <div className="flex items-center justify-end gap-1">
                              {reorderable && catName != null && (
                                <>
                                  <IconButton icon={ArrowUp} label={`${prod.name} nach oben`} disabled={i === 0} onClick={() => moveWithinCategory(catName, i, i - 1)} />
                                  <IconButton icon={ArrowDown} label={`${prod.name} nach unten`} disabled={i === prods.length - 1} onClick={() => moveWithinCategory(catName, i, i + 1)} />
                                </>
                              )}
                              <IconButton icon={Copy} label={`${prod.name} kopieren`} onClick={() => duplicateProduct(prod)} />
                              <IconButton icon={Pencil} label={`${prod.name} bearbeiten`} onClick={() => startEditProduct(prod)} />
                              <IconButton icon={Trash2} danger label={`${prod.name} löschen`} onClick={() => askDelete(prod)} />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            );
          })()}
        </div>
      </Card>

      {showBulk && (
        <BulkEditDialog
          products={selectedProducts}
          categories={categories}
          useGuest={useGuest}
          stockEnabled={stockEnabled}
          onClose={() => setShowBulk(false)}
          onDone={(changed) => { setShowBulk(false); setSelected(new Set()); showToast(`${changed} Produkt${changed === 1 ? "" : "e"} geändert.`); }}
        />
      )}
      {showImport && (
        <ArticleImportDialog
          onClose={() => setShowImport(false)}
          onDone={(message) => { setShowImport(false); onArticlesImported(message); }}
        />
      )}
      {showInventur && (
        <InventurDialog
          products={localProducts}
          categories={categories}
          onClose={() => setShowInventur(false)}
          onSaved={(r) => { setShowInventur(false); showToast(`Inventur gespeichert: ${r.counted} Produkte gezählt, ${r.changed} mit neuem Bestand.`); }}
        />
      )}

      {/* ── Bearbeiten-Modal ── */}
      {editingProduct && (
        <Modal title="Produkt bearbeiten" onClose={() => setEditingProduct(null)} width={500}>
          <form onSubmit={handleEditSubmit(onEditSubmit)} className="modal-form">
            <ModalBody>
              <div style={{ display: "grid", gap: 12 }}>
                <div>
                  <FieldLabel>Produktname</FieldLabel>
                  <input {...registerEdit("name")} style={{ width: "100%", margin: 0 }} />
                  {editErrors.name && <span className="text-red-500 text-xs">{editErrors.name.message}</span>}
                </div>
                {useVereinsfl && (
                  <div>
                    <FieldLabel>Vereinsflieger-Artikel-ID</FieldLabel>
                    <input {...registerEdit("vereinsflieger_articleid")} style={{ width: "100%", margin: 0 }} />
                  </div>
                )}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
                  <div>
                    <FieldLabel>Preis € (Mitglied)</FieldLabel>
                    <input {...registerEdit("price")} type="number" step="0.01" style={{ width: "100%", margin: 0 }} />
                    {editErrors.price && <span className="text-red-500 text-xs">{editErrors.price.message}</span>}
                  </div>
                  {useGuest && (
                    <div>
                      <FieldLabel>Gastpreis €</FieldLabel>
                      <input {...registerEdit("guest_price")} type="number" step="0.01" min="0" style={{ width: "100%", margin: 0 }} />
                    </div>
                  )}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
                  <div>
                    <FieldLabel>MwSt. (%)</FieldLabel>
                    <input {...registerEdit("salestax")} type="number" step="0.1" min="0" max="100" style={{ width: "100%", margin: 0 }} />
                  </div>
                  <div>
                    <FieldLabel>Jugendschutz</FieldLabel>
                    <AgeSelect {...registerEdit("min_age")} />
                  </div>
                  <div>
                    <FieldLabel>Kategorie</FieldLabel>
                    <select {...registerEdit("category")} style={{ width: "100%", margin: 0 }}>
                      <option value="">Kategorie wählen</option>
                      {categories.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    </select>
                    {editErrors.category && <span className="text-red-500 text-xs">{editErrors.category.message}</span>}
                  </div>
                </div>
                <div>
                  <FieldLabel>EAN / Barcode (optional)</FieldLabel>
                  <div className="flex gap-2">
                    <input {...registerEdit("ean")} placeholder="z. B. 4006381333931" style={{ flex: 1, minWidth: 0, margin: 0 }} />
                    <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => startScan("edit")}>
                      <BarcodeIcon size={14} /> Scannen
                    </Button>
                  </div>
                </div>
                <div className="space-y-3">
                  <div>
                    <Controller control={controlEdit} name="is_kast" render={({ field }) => (
                      <ToggleSwitch checked={!!field.value} onChange={field.onChange} onBlur={field.onBlur} ref={field.ref}>
                        Kasten-Produkt
                      </ToggleSwitch>
                    )} />
                    <p className="text-xs text-slate-400 mt-1" style={{ marginLeft: 54 }}>
                      Jeder Kauf füllt den Freigetränke-Pool auf
                    </p>
                    {editIsKast && (
                      <div className="mt-2">
                        <FieldLabel>Freigetränke pro Kasten-Kauf</FieldLabel>
                        <input {...registerEdit("kast_drinks")} type="number" min="1" placeholder="z. B. 24" style={{ width: "100%", margin: 0 }} />
                      </div>
                    )}
                  </div>
                  <div>
                    <Controller control={controlEdit} name="is_freedrink" render={({ field }) => (
                      <ToggleSwitch checked={!!field.value} onChange={field.onChange} onBlur={field.onBlur} ref={field.ref}>
                        Freigetränk
                      </ToggleSwitch>
                    )} />
                    <p className="text-xs text-slate-400 mt-1" style={{ marginLeft: 54 }}>
                      Wird kostenlos abgegeben, solange Freigetränke verfügbar sind
                    </p>
                    {editIsFreedink && (
                      <div className="mt-2">
                        <Controller control={controlEdit} name="freedrink_kast_ids" render={({ field }) => (
                          <KastMultiSelect kastProducts={kastProducts} value={field.value} onChange={field.onChange}
                            label="Aus Kasten-Pool(s) abziehen" />
                        )} />
                      </div>
                    )}
                  </div>
                </div>
                {stockEnabled && (
                  <div>
                    <FieldLabel>Lagerbestand (optional)</FieldLabel>
                    <input {...registerEdit("stock")} type="number" min="0" placeholder="optional" style={{ width: "100%", margin: 0 }} />
                  </div>
                )}
                {stockEnabled && (
                  <div>
                    <FieldLabel>Mindestbestand (optional)</FieldLabel>
                    <input {...registerEdit("min_stock")} type="number" min="0" placeholder="Standard: 5" style={{ width: "100%", margin: 0 }} />
                  </div>
                )}
                <div>
                  <FieldLabel>Produktbild</FieldLabel>
                  <ProductImageUpload
                    productId={editingProduct.id}
                    currentImageUrl={editImageUrl}
                    onUploaded={url => setEditImageUrl(url)}
                  />
                </div>
              </div>
            </ModalBody>
            <ModalFooter>
              <Button type="button" variant="secondary" onClick={() => setEditingProduct(null)}>Abbrechen</Button>
              <Button type="submit">Speichern</Button>
            </ModalFooter>
          </form>
        </Modal>
      )}

      {/* ── Barcode-Scan-Modal ── */}
      {barcodeScanTarget && (
        <BarcodeScanModal
          scanned={barcodeScanned}
          onCancel={() => {
            stopBarcodePoll();
            authFetch("/ean/cancel-capture", { method: "POST" }).catch(() => {});
            setBarcodeScanTarget(null);
          }}
        />
      )}
    </>
  );
}

function BarcodeScanModal({ scanned, onCancel }) {
  return (
    <Modal title="Barcode scannen" onClose={onCancel} width={400} zIndex={10000}>
      <ModalBody className="flex flex-col items-center gap-3 text-center">
        {scanned ? (
          <>
            <CircleCheck size={48} aria-hidden="true" className="text-green-600 dark:text-green-400" />
            <p role="status" className="m-0 text-lg font-bold tracking-wide text-slate-900 dark:text-slate-50">{scanned}</p>
          </>
        ) : (
          <>
            <span className="text-blue-500 animate-pulse"><BarcodeIcon size={48} /></span>
            <p className="m-0 text-sm text-slate-600 dark:text-slate-300">Scanne den Barcode jetzt. Der Code wird automatisch übernommen.</p>
          </>
        )}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onCancel}>Abbrechen</Button>
      </ModalFooter>
    </Modal>
  );
}
