import React, { useEffect, useRef } from "react";
import { formatEuro } from "../lib/money";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useAuth } from "../AuthContext";
import { FieldLabel } from "./ui/field";
import { useConfirm } from "./ui/confirm";
import { IconButton } from "./ui/icon-button";
import { KeyRound, Nfc, Pencil, ReceiptText, Search, Trash2, UserRound, Wallet, X } from "lucide-react";
import { yupResolver } from "@hookform/resolvers/yup";
import * as yup from "yup";
import ToggleSwitch from "./ToggleSwitch";
import { Card } from "./ui/card";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { PageHeader } from "./ui/page-header";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";

const ROLES = ["Mitglied", "Verwalter", "Administrator"];
const PAGE_SIZE = 25;

const buildAddSchema = (requireMemberId = false) =>
  yup.object({
    username: yup.string().required("Benutzername ist erforderlich"),
    rfid: yup.string().nullable().transform(v => v === "" ? null : v),
    ext_memberid: requireMemberId
      ? yup.number().typeError("Mitgliedsnummer ist erforderlich").required("Mitgliedsnummer ist erforderlich")
      : yup.number().nullable().transform(v => (v === "" || isNaN(v) ? null : v)),
    role: yup.string().oneOf(ROLES).required(),
    email: yup.string().nullable().trim().email("Keine gültige E-Mail-Adresse").transform(v => v === "" ? null : v),
    pos_enabled: yup.boolean().default(true),
    admin_enabled: yup.boolean().default(false),
    password: yup.string().when("role", {
      is: (r) => r !== "Mitglied",
      then: (s) => s.min(6, "Mindestens 6 Zeichen").required("Passwort ist erforderlich"),
      otherwise: (s) => s.nullable().transform(v => v === "" ? null : v),
    }),
  }).required();

const buildEditSchema = () =>
  yup.object({
    username: yup.string().required("Benutzername ist erforderlich"),
    rfid: yup.string().nullable().transform(v => v === "" ? null : v),
    ext_memberid: yup.number().nullable().transform(v => isNaN(v) ? null : v),
    role: yup.string().oneOf(ROLES).required(),
    pos_enabled: yup.boolean().default(true),
    admin_enabled: yup.boolean().default(false),
    password: yup.string()
      .nullable()
      .transform(v => v === "" ? null : v)
      .test("min-if-provided", "Mindestens 6 Zeichen", v => !v || v.length >= 6),
    monthly_budget_limit: yup.number().nullable().transform(v => (v === "" || isNaN(v) ? null : v)),
    max_overdraft: yup.number().nullable().min(0, "Darf nicht negativ sein").transform(v => (v === "" || isNaN(v) ? null : v)),
  }).required();

function RoleFields({ control, register, errors, prefix = "", isEdit = false, isAdministrator = true }) {
  const role = useWatch({ control, name: prefix + "role", defaultValue: "Mitglied" });
  const isMitglied = role === "Mitglied";

  return (
    <>
      {isAdministrator && <div>
        <FieldLabel>Rolle</FieldLabel>
        <select {...register(prefix + "role")} style={{ width: "100%", margin: 0 }}>
          {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>}

      {!isMitglied && (
        <div>
          <FieldLabel>{isEdit ? "Neues Passwort (optional, mindestens 6 Zeichen)" : "Passwort (mindestens 6 Zeichen)"}</FieldLabel>
          <input {...register(prefix + "password")} type="password" style={{ width: "100%", margin: 0 }} />
          {errors[prefix + "password"] && (
            <span className="text-red-500 text-xs mt-1 block">{errors[prefix + "password"]?.message}</span>
          )}
        </div>
      )}

      <div className="flex gap-4 flex-wrap">
        <Controller
          control={control}
          name={prefix + "pos_enabled"}
          render={({ field }) => (
            <ToggleSwitch checked={!!field.value} onChange={field.onChange} onBlur={field.onBlur} ref={field.ref}>Kasse aktiv</ToggleSwitch>
          )}
        />
        {!isMitglied && (
          <Controller
            control={control}
            name={prefix + "admin_enabled"}
            render={({ field }) => (
              <ToggleSwitch checked={!!field.value} onChange={field.onChange} onBlur={field.onBlur} ref={field.ref}>Admin-Zugang</ToggleSwitch>
            )}
          />
        )}
      </div>
    </>
  );
}

function useRfidCapture() {
  const authFetch = useAuth();
  const [captureState, setCaptureState] = React.useState(null);
  const [captureTarget, setCaptureTarget] = React.useState(null);
  const pollRef = React.useRef(null);

  const stopPolling = React.useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const start = React.useCallback(async (target) => {
    setCaptureTarget(target);
    setCaptureState("waiting");
    await authFetch("/rfid/start-capture", { method: "POST" });
    pollRef.current = setInterval(async () => {
      const res = await authFetch("/rfid/capture-poll");
      if (!res.ok) { stopPolling(); setCaptureState("timeout"); return; }
      const data = await res.json();
      if (data.result) {
        stopPolling();
        setCaptureState({ result: data.result, target });
      } else if (!data.active) {
        stopPolling();
        setCaptureState("timeout");
      }
    }, 1500);
  }, [authFetch, stopPolling]);

  const cancel = React.useCallback(async () => {
    stopPolling();
    setCaptureState(null);
    authFetch("/rfid/cancel-capture", { method: "POST" }).catch(() => {});
  }, [authFetch, stopPolling]);

  return { captureState, captureTarget, start, cancel, setCaptureState };
}

const roleBadgeVariant = (role) => {
  if (role === "Administrator") return "destructive";
  if (role === "Verwalter") return "blue";
  return "default";
};

export default function UsersView({ isAdministrator,
  useVereinsfl,
  importUsers,
  importUsersCSV,
  users,
  addUser,
  startEditUser,
  deleteUser,
  editingUser,
  saveUserEdit,
  setEditingUser,
  resetUserPin,
  onBalanceChange,
  balanceEnabled,
  loadUsers,
}) {
  const authFetch = useAuth();
  const [showAddForm, setShowAddForm] = React.useState(false);
  const [showCsvDialog, setShowCsvDialog] = React.useState(false);
  const [kontoauszugUser, setKontoauszugUser] = React.useState(null);
  const [kontoauszugMonth, setKontoauszugMonth] = React.useState(() => {
    const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,"0")}`;
  });
  const [kontoauszugData, setKontoauszugData] = React.useState(null);
  const [kontoauszugLoading, setKontoauszugLoading] = React.useState(false);

  const openKontoauszug = async (user, month) => {
    setKontoauszugLoading(true);
    setKontoauszugData(null);
    try {
      const res = await authFetch(`/users/${user.id}/kontoauszug?month=${month}`);
      if (res.ok) setKontoauszugData(await res.json());
    } catch {}
    setKontoauszugLoading(false);
  };

  const exportKontoauszug = (user, month) => {
    authFetch(`/users/${user.id}/kontoauszug/export?month=${month}`)
      .then(r => r.blob().then(blob => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = `kontoauszug_${user.username}_${month}.xlsx`;
        a.click(); URL.revokeObjectURL(url);
      })).catch(() => {});
  };
  const confirm = useConfirm();

  const askDelete = async (u) => {
    if (await confirm({
      title: `„${u.username}“ löschen?`,
      message: "Das lässt sich nicht rückgängig machen.",
      confirmLabel: "Benutzer löschen",
      danger: true,
    })) deleteUser(u.id);
  };

  const askResetPin = async (u) => {
    if (await confirm({
      title: `PIN von „${u.username}“ zurücksetzen?`,
      message: "Bei der nächsten Anmeldung an der Kasse wird eine neue PIN festgelegt.",
      confirmLabel: "PIN zurücksetzen",
    })) resetUserPin?.(u.id);
  };
  const [csvFile, setCsvFile] = React.useState(null);
  const [csvCols, setCsvCols] = React.useState({ vorname: "Vorname", nachname: "Nachname", rfid: "", mitgliedsnr: "" });
  const [balanceUser, setBalanceUser] = React.useState(null);
  const [balanceInput, setBalanceInput] = React.useState("");
  const { captureState, start: startCapture, cancel: cancelCapture, setCaptureState } = useRfidCapture();

  const [searchQuery, setSearchQuery] = React.useState("");
  const [page, setPage] = React.useState(1);
  useEffect(() => { setPage(1); }, [searchQuery]);

  const q = searchQuery.trim().toLowerCase();
  const sorted = [...users].sort((a, b) =>
    a.username.localeCompare(b.username, "de", { sensitivity: "base", numeric: true }));
  const displayed = q
    ? sorted.filter(u =>
        u.username.toLowerCase().includes(q) ||
        (u.rfid && u.rfid.toLowerCase().includes(q)) ||
        (u.ext_memberid != null && String(u.ext_memberid).includes(q)) ||
        (u.role || "Mitglied").toLowerCase().includes(q))
    : sorted;
  const totalPages = Math.max(1, Math.ceil(displayed.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = displayed.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const needsMemberId = !!useVereinsfl;

  const {
    register, handleSubmit, control,
    formState: { errors }, reset, setValue,
  } = useForm({ resolver: yupResolver(buildAddSchema(needsMemberId)), defaultValues: { role: "Mitglied", pos_enabled: true, admin_enabled: false } });

  const {
    register: registerEdit, handleSubmit: handleEditSubmit, control: controlEdit,
    formState: { errors: editErrors }, reset: resetEdit, setValue: setValueEdit,
  } = useForm({ resolver: yupResolver(buildEditSchema()) });

  useEffect(() => {
    if (captureState && typeof captureState === "object" && captureState.result) {
      if (captureState.target === "add") setValue("rfid", captureState.result);
      else setValueEdit("rfid", captureState.result);
      setCaptureState(null);
    }
  }, [captureState]); // eslint-disable-line

  const onSubmit = (data) => {
    addUser({
      username: data.username,
      rfid: data.rfid || null,
      ext_memberid: data.ext_memberid,
      email: data.email || null,
      birthdate: data.birthdate || null,
      password: data.password || null,
      role: data.role,
      pos_enabled: data.pos_enabled,
      admin_enabled: data.role !== "Mitglied" ? data.admin_enabled : false,
    });
    reset({ role: "Mitglied", pos_enabled: true, admin_enabled: false });
  };

  const onEditSubmit = (data) => {
    const payload = {
      username: data.username,
      rfid: data.rfid || null,
      ext_memberid: data.ext_memberid,
      role: data.role,
      pos_enabled: data.pos_enabled,
      admin_enabled: data.role !== "Mitglied" ? data.admin_enabled : false,
      monthly_budget_limit: data.monthly_budget_limit != null && data.monthly_budget_limit !== "" ? parseFloat(data.monthly_budget_limit) : null,
      max_overdraft: data.max_overdraft != null && data.max_overdraft !== "" ? parseFloat(data.max_overdraft) : null,
    };
    if (data.role !== "Mitglied" && data.password && data.password.trim() !== "") {
      payload.password = data.password;
    }
    // erst mitschicken, wenn geladen – sonst würde ein schnelles Speichern die Adresse löschen
    if (mail && data.username !== "admin" && data.username !== "Gästeverkauf") Object.assign(payload, mail);
    saveUserEdit(payload);
  };

  // Verwalter pflegen nur Mitglieder, das prüft auch der Server
  const canManage = (u) => isAdministrator || ((u.role || "Mitglied") === "Mitglied" && u.username !== "Gästeverkauf");

  const [mail, setMail] = React.useState(null);
  useEffect(() => {
    setMail(null);
    if (!editingUser) return;
    let current = true;
    authFetch("/users/mail").then(r => (r.ok ? r.json() : null)).then(all => {
      if (current && all?.[editingUser.id]) setMail(all[editingUser.id]);
    }).catch(() => {});
    return () => { current = false; };
  }, [editingUser?.id]);

  useEffect(() => {
    if (editingUser) {
      resetEdit({
        username: editingUser.username,
        rfid: editingUser.rfid || "",
        ext_memberid: editingUser.ext_memberid || "",
        role: editingUser.role || "Mitglied",
        pos_enabled: editingUser.pos_enabled ?? true,
        admin_enabled: editingUser.admin_enabled ?? false,
        password: "",
        monthly_budget_limit: editingUser.monthly_budget_limit ?? "",
        max_overdraft: editingUser.max_overdraft ?? "",
      });
    }
  }, [editingUser, resetEdit]);

  return (
    <>
      {/* ── Add-Form ── */}
      <PageHeader title="Benutzer" actions={<>
            <Button
              variant={showAddForm ? "secondary" : "primary"}
              size="sm"
              onClick={() => setShowAddForm(v => !v)}
            >
              {showAddForm ? "Schließen" : "+ Neuer Benutzer"}
            </Button>
            {useVereinsfl && <Button variant="secondary" size="sm" onClick={importUsers}>Vereinsflieger importieren</Button>}
            <Button variant="secondary" size="sm" onClick={() => setShowCsvDialog(true)}>CSV importieren</Button>
          </>} />

      <Card className="mb-6">

        <div className={`collapsible-form${showAddForm ? " open" : ""}`}>
          <div className="collapsible-form-inner">
            <form className="p-4 sm:p-6 grid grid-cols-1 sm:grid-cols-2 gap-3 border-b border-slate-200 dark:border-slate-800" onSubmit={handleSubmit(onSubmit)}>
              <div>
                <FieldLabel>Benutzername</FieldLabel>
                <input {...register("username")} style={{ width: "100%", margin: 0 }} />
                {errors.username && <span className="text-red-500 text-xs">{errors.username.message}</span>}
              </div>
              <div>
                <FieldLabel>RFID (optional)</FieldLabel>
                <div className="flex gap-2">
                  <input {...register("rfid")} style={{ flex: 1, margin: 0 }} />
                  <Button type="button" variant="secondary" size="sm" onClick={() => startCapture("add")}><Nfc size={14} aria-hidden="true" /> Einlesen</Button>
                </div>
              </div>
              {needsMemberId && (
                <div className="sm:col-span-2">
                  <FieldLabel>Mitgliedsnummer *</FieldLabel>
                  <input {...register("ext_memberid")} style={{ width: "100%", margin: 0 }} />
                  {errors.ext_memberid && <span className="text-red-500 text-xs">{errors.ext_memberid.message}</span>}
                </div>
              )}
              <div>
                <FieldLabel>Geburtsdatum (für den Jugendschutz)</FieldLabel>
                <input {...register("birthdate")} type="date" aria-label="Geburtsdatum" style={{ width: "100%", margin: 0 }} />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel>E-Mail (optional)</FieldLabel>
                <input {...register("email")} type="text" inputMode="email" aria-label="E-Mail" style={{ width: "100%", margin: 0 }} />
                {errors.email && <span className="text-red-500 text-xs">{errors.email.message}</span>}
              </div>
              <RoleFields isAdministrator={isAdministrator} control={control} register={register} errors={errors} />
              <div className="sm:col-span-2 pt-2">
                <Button type="submit" variant="primary">Benutzer hinzufügen</Button>
              </div>
            </form>
          </div>
        </div>

        {/* ── Tabelle ── */}
        {users.length > 0 && (
          <div className="flex items-center gap-2 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
            <input
              type="text"
              placeholder="Suche nach Name, RFID, Mitgliedsnummer oder Rolle …"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              style={{ flex: 1, maxWidth: 420, margin: 0 }}
            />
            {searchQuery && (
              <IconButton icon={X} label="Suche leeren" onClick={() => setSearchQuery("")} />
            )}
            <span className="text-xs text-slate-400 ml-auto">
              {q ? `${displayed.length} von ${users.length}` : users.length} Benutzer
            </span>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="table-cards cards-compact w-full" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th className="th-modern">Name</th>
                <th className="th-modern">Rolle</th>
                {balanceEnabled && <th className="th-modern">Guthaben</th>}
                <th className="th-modern">PIN</th>
                <th className="th-modern" style={{ textAlign: "right" }}>Aktionen</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ border: "none", padding: 0 }}>
                    <div className="empty-state">
                      <UserRound size={42} aria-hidden="true" className="empty-state-icon" />
                      <div className="empty-state-title">Noch keine Benutzer angelegt</div>
                      <div className="empty-state-hint">Klicke auf „Neuer Benutzer“ oder importiere eine CSV-Datei.</div>
                    </div>
                  </td>
                </tr>
              )}
              {users.length > 0 && displayed.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ border: "none", padding: 0 }}>
                    <div className="empty-state">
                      <Search size={42} aria-hidden="true" className="empty-state-icon" />
                      <div className="empty-state-title">Keine Benutzer gefunden</div>
                      <div className="empty-state-hint">Prüfe den Suchbegriff.</div>
                    </div>
                  </td>
                </tr>
              )}
              {paginated.map(u => (
                <tr key={u.id}>
                  <td data-label="Name" className="c-title">
                    <div className="font-medium text-sm">{u.username}</div>
                    {u.rfid && <div className="text-xs text-slate-400 font-mono mt-0.5">{u.rfid}</div>}
                  </td>
                  <td data-label="Rolle">
                    <Badge variant={roleBadgeVariant(u.role)}>{u.role || "Mitglied"}</Badge>
                  </td>
                  {balanceEnabled && (
                    <td data-label="Guthaben">
                      {u.pos_enabled && u.username !== "Gästeverkauf" ? (
                        <div className="flex items-center gap-2">
                          <span style={{ fontWeight: 600, color: (u.balance || 0) >= 0 ? "#16a34a" : "#dc2626", minWidth: 52 }}>
                            {formatEuro(u.balance)}
                          </span>
                          <IconButton icon={Wallet} label={`Guthaben von ${u.username} ändern`} onClick={() => { setBalanceUser(u); setBalanceInput(""); }} />
                        </div>
                      ) : (
                        <span className="text-slate-400 text-sm">–</span>
                      )}
                    </td>
                  )}
                  <td data-label="PIN" className={`text-sm text-slate-500 dark:text-slate-400 ${u.kassen_pin_set ? "" : "c-empty"}`}>
                    {u.kassen_pin_set ? "Festgelegt" : "–"}
                  </td>
                  <td className="c-end">
                    <div className="flex items-center justify-end gap-1">
                      {canManage(u) && <IconButton icon={Pencil} label={`${u.username} bearbeiten`} onClick={() => startEditUser(u)} />}
                      {balanceEnabled && u.username !== "Gästeverkauf" && u.pos_enabled && (
                        <IconButton icon={ReceiptText} label={`Kontoauszug von ${u.username}`} onClick={() => { setKontoauszugUser(u); openKontoauszug(u, kontoauszugMonth); }} />
                      )}
                      {canManage(u) && u.kassen_pin_set && (
                        <IconButton icon={KeyRound} label={`PIN von ${u.username} zurücksetzen`} onClick={() => askResetPin(u)} />
                      )}
                      {canManage(u) && u.username !== "admin" && u.username !== "Gästeverkauf" && (
                        <IconButton icon={Trash2} danger label={`${u.username} löschen`} onClick={() => askDelete(u)} />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "12px 16px", borderTop: "1px solid var(--border-default)" }}>
            <button className="month-nav-arrow" aria-label="Vorherige Seite" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={safePage <= 1}>‹</button>
            <span style={{ fontSize: 13, color: "#64748b" }}>
              Seite {safePage} von {totalPages} &nbsp;·&nbsp; {displayed.length} Einträge
            </span>
            <button className="month-nav-arrow" aria-label="Nächste Seite" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={safePage >= totalPages}>›</button>
          </div>
        )}
      </Card>

      {/* ── CSV-Import-Dialog ── */}
      {showCsvDialog && (
        <Modal title="CSV-Import" onClose={() => { setShowCsvDialog(false); setCsvFile(null); }} width={480}>
          <ModalBody>
            <p className="text-sm text-slate-500 dark:text-slate-400" style={{ marginBottom: 12 }}>
              Lade eine CSV-Datei mit Mitgliederdaten hoch. Komma oder Semikolon werden automatisch erkannt.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8, marginBottom: 12 }}>
              {[
                { key: "vorname",     label: "Spalte Vorname *",         placeholder: "Vorname" },
                { key: "nachname",    label: "Spalte Nachname *",        placeholder: "Nachname" },
                { key: "rfid",        label: "Spalte RFID (optional)",   placeholder: "RFID" },
                { key: "mitgliedsnr", label: "Spalte Mitgliedsnr. (optional)", placeholder: "Mitgliedsnummer" },
              ].map(f => (
                <div key={f.key}>
                  <FieldLabel>{f.label}</FieldLabel>
                  <input
                    type="text"
                    value={csvCols[f.key]}
                    onChange={e => setCsvCols(prev => ({ ...prev, [f.key]: e.target.value }))}
                    placeholder={f.placeholder}
                    style={{ margin: 0, width: "100%" }}
                  />
                </div>
              ))}
            </div>
            <input
              type="file"
              accept=".csv,.txt"
              onChange={e => setCsvFile(e.target.files?.[0] || null)}
              style={{ marginBottom: 16 }}
            />

          </ModalBody>
            <ModalFooter>
                <Button type="button" variant="secondary" onClick={() => { setShowCsvDialog(false); setCsvFile(null); }}>
                  Abbrechen
                </Button>
                <Button
                  type="button"
                  disabled={!csvFile || !csvCols.vorname || !csvCols.nachname}
                  onClick={() => {
                    if (!csvFile) return;
                    importUsersCSV(csvFile, csvCols.vorname, csvCols.nachname, csvCols.rfid, csvCols.mitgliedsnr);
                    setShowCsvDialog(false);
                    setCsvFile(null);
                  }}
                >
                  Importieren
                </Button>
            </ModalFooter>
        </Modal>
      )}

      {/* ── Guthaben-Modal ── */}
      {balanceEnabled && balanceUser && (
        <Modal title={`Guthaben: ${balanceUser.username}`} onClose={() => setBalanceUser(null)} width={400}>
          <ModalBody>
            <p className="text-sm text-slate-500 dark:text-slate-400" style={{ marginBottom: 8 }}>
              Aktuelles Guthaben: <strong>{formatEuro(balanceUser.balance)}</strong>
            </p>
            <p className="text-xs text-slate-400" style={{ marginBottom: 16 }}>
              Ein positiver Betrag lädt auf, ein negativer bucht ab.
            </p>
            <form id="balance-form" onSubmit={async e => {
              e.preventDefault();
              const amount = parseFloat(balanceInput);
              if (isNaN(amount) || amount === 0) return;
              await onBalanceChange(balanceUser.id, amount);
              setBalanceUser(null);
            }}>
              <FieldLabel>Betrag in €</FieldLabel>
              <input
                type="number"
                step="0.01"
                placeholder="z. B. 10.00 oder -5.00"
                value={balanceInput}
                onChange={e => setBalanceInput(e.target.value)}
                aria-label="Betrag in Euro"
                style={{ width: "100%", margin: 0 }}
              />
            </form>
          </ModalBody>
            <ModalFooter>
              <Button type="button" variant="secondary" onClick={() => setBalanceUser(null)}>Abbrechen</Button>
              <Button type="submit" form="balance-form">Speichern</Button>
            </ModalFooter>
        </Modal>
      )}

      {/* ── Benutzer-Bearbeiten-Modal ── */}
      {editingUser && (
        <Modal title={`${editingUser.username} bearbeiten`} onClose={() => setEditingUser(null)} width={500}>
          <form onSubmit={handleEditSubmit(onEditSubmit)} className="modal-form">
            <ModalBody>
              <div style={{ display: "grid", gap: 12 }}>
                {editingUser.username === "admin" ? (
                  <div>
                    <FieldLabel>Neues Passwort (mindestens 6 Zeichen)</FieldLabel>
                    <input {...registerEdit("password")} type="password" style={{ width: "100%", margin: 0 }} />
                    {editErrors.password && <span className="text-red-500 text-xs">{editErrors.password.message}</span>}
                  </div>
                ) : editingUser.username === "Gästeverkauf" ? (
                  useVereinsfl && (
                    <div>
                      <FieldLabel>Vereinsflieger-Mitgliedsnummer für Gastbuchungen</FieldLabel>
                      <input {...registerEdit("ext_memberid")} style={{ width: "100%", margin: 0 }} />
                    </div>
                  )
                ) : (
                  <>
                    <div>
                      <FieldLabel>Benutzername</FieldLabel>
                      <input {...registerEdit("username")} style={{ width: "100%", margin: 0 }} />
                      {editErrors.username && <span className="text-red-500 text-xs">{editErrors.username.message}</span>}
                    </div>
                    <div>
                      <FieldLabel>RFID (optional)</FieldLabel>
                      <div className="flex gap-2">
                        <input {...registerEdit("rfid")} style={{ flex: 1, margin: 0 }} />
                        <Button type="button" variant="secondary" size="sm" onClick={() => startCapture("edit")}>
                          <Nfc size={14} aria-hidden="true" /> Einlesen
                        </Button>
                      </div>
                    </div>
                    {useVereinsfl && (
                      <div>
                        <FieldLabel>Mitgliedsnummer</FieldLabel>
                        <input {...registerEdit("ext_memberid")} style={{ width: "100%", margin: 0 }} />
                        {editErrors.ext_memberid && <span className="text-red-500 text-xs">{editErrors.ext_memberid.message}</span>}
                      </div>
                    )}
                    {mail && (
                      <div>
                        <FieldLabel>Geburtsdatum (für den Jugendschutz)</FieldLabel>
                        <input type="date" aria-label="Geburtsdatum" style={{ width: "100%", margin: 0 }} value={mail.birthdate}
                          onChange={e => setMail({ ...mail, birthdate: e.target.value })} />
                      </div>
                    )}
                    {mail && (
                      <div>
                        <FieldLabel>E-Mail (optional)</FieldLabel>
                        <input type="email" aria-label="E-Mail" style={{ width: "100%", margin: 0 }} value={mail.email}
                          onChange={e => setMail({ ...mail, email: e.target.value })} />
                        {mail.email && (
                          <div className="flex flex-col gap-2 mt-2">
                            {balanceEnabled && <ToggleSwitch checked={mail.mail_lowbalance} onChange={() => setMail({ ...mail, mail_lowbalance: !mail.mail_lowbalance })}>Warnung bei knappem Guthaben</ToggleSwitch>}
                            <ToggleSwitch checked={mail.mail_statement} onChange={() => setMail({ ...mail, mail_statement: !mail.mail_statement })}>Monatlicher Kontoauszug</ToggleSwitch>
                          </div>
                        )}
                      </div>
                    )}
                    <RoleFields isAdministrator={isAdministrator} control={controlEdit} register={registerEdit} errors={editErrors} prefix="" isEdit />
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8 }}>
                      <div>
                        <FieldLabel>Monatsbudget in € (optional)</FieldLabel>
                        <input
                          {...registerEdit("monthly_budget_limit")}
                          type="number" min="0" step="0.01"
                          placeholder="z. B. 50.00"
                          style={{ width: "100%", margin: 0 }}
                        />
                      </div>
                      {balanceEnabled && (
                        <div>
                          <FieldLabel>Maximales Minus-Guthaben in € (optional)</FieldLabel>
                          <input
                            {...registerEdit("max_overdraft")}
                            type="number" min="0" step="0.01"
                            placeholder="z. B. 10.00"
                            style={{ width: "100%", margin: 0 }}
                          />
                          {editErrors.max_overdraft && (
                            <span className="text-red-500 text-xs">{editErrors.max_overdraft.message}</span>
                          )}
                          <p className="text-xs text-slate-400 mt-1">
                            Gilt nur für diesen Benutzer
                          </p>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </ModalBody>
            <ModalFooter>
              <Button type="button" variant="secondary" onClick={() => setEditingUser(null)}>Abbrechen</Button>
              <Button type="submit">Speichern</Button>
            </ModalFooter>
          </form>
        </Modal>
      )}

      {/* ── RFID Scan – Warten ── */}
      {captureState === "waiting" && (
        <Modal title="RFID-Karte einlesen" onClose={cancelCapture} width={400}>
          <div className="modal-body flex flex-col items-center gap-4 text-center">
            <Nfc size={48} aria-hidden="true" className="text-blue-500" />
            <p style={{ fontSize: 15, margin: 0 }}>
              Halte die RFID-Karte jetzt an den Leser der <strong>Kasse</strong>.
            </p>
            <p className="text-xs text-slate-400" style={{ margin: 0 }}>Das Feld füllt sich automatisch. Nach 90 Sekunden wird abgebrochen.</p>
          </div>
            <ModalFooter>
              <Button variant="secondary" onClick={cancelCapture}>Abbrechen</Button>
            </ModalFooter>
        </Modal>
      )}

      {/* ── Kontoauszug ── */}
      {kontoauszugUser && (
        <Modal title={`Kontoauszug: ${kontoauszugUser.username}`} onClose={() => { setKontoauszugUser(null); setKontoauszugData(null); }} width={700}>
          <ModalBody>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
              <input type="month" value={kontoauszugMonth}
                onChange={e => { setKontoauszugMonth(e.target.value); openKontoauszug(kontoauszugUser, e.target.value); }}
                style={{ margin: 0 }} />
              <Button size="sm" variant="secondary" onClick={() => exportKontoauszug(kontoauszugUser, kontoauszugMonth)}>Excel exportieren</Button>
            </div>
            {kontoauszugLoading && <p style={{ color: "#94a3b8", fontSize: 13 }}>Laden…</p>}
            {kontoauszugData && (
              <>
                <div style={{ display: "flex", gap: 20, marginBottom: 14, flexWrap: "wrap", fontSize: 13 }}>
                  <span>Ausgaben: <strong style={{ color: "#dc2626" }}>{formatEuro(kontoauszugData.total_spent)}</strong></span>
                  <span>Aktuelles Guthaben: <strong style={{ color: "#16a34a" }}>{formatEuro(kontoauszugData.current_balance)}</strong></span>
                </div>
                {kontoauszugData.transactions.length === 0 ? (
                  <p style={{ color: "#64748b", fontSize: 13 }}>Keine Transaktionen in diesem Monat.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="modal-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                      <thead>
                        <tr>
                          {["Datum", "Artikel", "Betrag", "Guthaben"].map((h, i) => (
                            <th key={h} style={{ textAlign: i > 1 ? "right" : "left", padding: "4px 8px", borderBottom: "1px solid var(--border-default)", color: "#94a3b8", fontWeight: 500, fontSize: 11 }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {kontoauszugData.transactions.map(tx => (
                          <tr key={tx.id}>
                            <td style={{ padding: "5px 8px", borderBottom: "1px solid var(--border-subtle)", whiteSpace: "nowrap" }}>{new Date(tx.timestamp).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
                            <td style={{ padding: "5px 8px", borderBottom: "1px solid var(--border-subtle)", color: "#94a3b8" }}>{tx.items || tx.comment || "–"}</td>
                            <td style={{ padding: "5px 8px", borderBottom: "1px solid var(--border-subtle)", textAlign: "right", color: tx.total > 0 ? "#dc2626" : "#16a34a", fontWeight: 600 }}>{tx.total > 0 ? "−" : "+"}{formatEuro(Math.abs(tx.total))}</td>
                            <td style={{ padding: "5px 8px", borderBottom: "1px solid var(--border-subtle)", textAlign: "right", color: tx.balance_after >= 0 ? "#16a34a" : "#dc2626" }}>{formatEuro(tx.balance_after)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </ModalBody>
        </Modal>
      )}

      {/* ── RFID: keine Karte ── */}
      {captureState === "timeout" && (
        <Modal title="RFID-Karte einlesen" onClose={() => setCaptureState(null)} width={400}>
          <ModalBody>
            <p role="alert" className="text-red-500 text-sm m-0">Keine Karte erkannt. Versuch es noch einmal.</p>
          </ModalBody>
            <ModalFooter>
              <Button variant="secondary" onClick={() => setCaptureState(null)}>Schließen</Button>
            </ModalFooter>
        </Modal>
      )}
    </>
  );
}
