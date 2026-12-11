import { useState, useEffect } from "react";
import ToggleSwitch from "./ToggleSwitch";
import UpdateSection from "./UpdateSection";
import { MailSettings, ReportSettings } from "./EmailSettings";
import { Button } from "./ui/button";
import { Modal, ModalBody } from "./ui/modal";
import { PageHeader } from "./ui/page-header";
import { Tabs } from "./ui/tabs";
import { useAuth } from "../AuthContext";
import { FieldLabel } from "./ui/field";
import { SectionCard } from "./ui/section-card";
import { useConfirm } from "./ui/confirm";
import { TriangleAlert } from "lucide-react";

const EMPTY_ENV = {
  VEREINSFLIEGER_USERNAME: "", VEREINSFLIEGER_PASSWORD: "", VEREINSFLIEGER_APPKEY: "",
  VEREINSFLIEGER_CID: "", VEREINSFLIEGER_ACC: "", VEREINSFLIEGER_SPHERE: "",
};

// Zugangsdaten kommen von /env nur maskiert ("***"); der Klartext wird erst beim Klick auf
// „Anzeigen“ geladen (Backend protokolliert das)
const MASKED = "***";
// Deutsche Namen für die Objektarten im Aktivitätsprotokoll
const ENTITY_LABELS = { user: "Benutzer", product: "Produkt", category: "Kategorie", transaction: "Transaktion", settings: "Einstellungen", aircraft: "Flugzeug", fuel_receipt: "Tankbeleg", voucher: "Gutschein" };
async function revealSecret(authFetch, key) {
  try {
    const res = await authFetch(`/env/reveal/${key}`);
    return res.ok ? (await res.json()).value : null;
  } catch {
    return null;
  }
}

// navigator.clipboard gibt es nur in sicheren Kontexten (HTTPS/localhost); sonst Fallback über execCommand.
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* Fallback unten */ }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { /* ignorieren */ }
  document.body.removeChild(ta);
  return ok;
}

function EvSection() {
  const authFetch = useAuth();
  const [evKey, setEvKey]       = useState("");
  const [showEvKey, setShowEvKey] = useState(false);
  const [evMsg, setEvMsg]       = useState("");
  const [evMsgOk, setEvMsgOk]   = useState(false);
  const [evTestMsg, setEvTestMsg] = useState("");
  const [evTestOk, setEvTestOk]   = useState(false);

  useEffect(() => {
    authFetch("/env")
      .then(r => r.json())
      .then(data => { if (data.EV_API_KEY) setEvKey(data.EV_API_KEY); })
      .catch(() => {});
  }, []);

  const saveEvKey = async () => {
    try {
      const res = await authFetch("/env", {
        method: "POST",
        body: JSON.stringify({ EV_API_KEY: evKey }),
      });
      setEvMsgOk(res.ok);
      setEvMsg(res.ok ? "API-Key gespeichert." : "Fehler beim Speichern.");
    } catch {
      setEvMsgOk(false);
      setEvMsg("Verbindungsfehler.");
    }
    setTimeout(() => setEvMsg(""), 4000);
  };

  const testEvConnection = async () => {
    setEvTestMsg("Teste Verbindung…");
    setEvTestOk(false);
    try {
      const res = await authFetch("/ev/test");
      const data = await res.json();
      setEvTestOk(res.ok);
      setEvTestMsg(res.ok ? `Verbindung OK${data.name ? ` – ${data.name}` : ""}` : `Fehler: ${data.detail || "Unbekannt"}`);
    } catch {
      setEvTestOk(false);
      setEvTestMsg("Verbindungsfehler");
    }
    setTimeout(() => setEvTestMsg(""), 6000);
  };

  return (
    <div style={{ maxWidth: 420 }}>
      <FieldLabel>API-Key</FieldLabel>
      <div className="flex items-center gap-2 mb-1">
        <input type={showEvKey ? "text" : "password"} placeholder="easyVerein API-Key" value={evKey}
          onChange={e => setEvKey(e.target.value)} style={{ margin: 0, flex: 1, fontFamily: "monospace", fontSize: 13 }} />
        <Button type="button" variant="secondary" size="sm" onClick={async () => {
          if (!showEvKey && evKey === MASKED) {
            const v = await revealSecret(authFetch, "EV_API_KEY");
            if (v != null) setEvKey(v);
          }
          setShowEvKey(v => !v);
        }}>
          {showEvKey ? "Verbergen" : "Anzeigen"}
        </Button>
      </div>
      <p className="text-xs text-slate-400 mb-3">Verwaltung → Einstellungen → API → API-Key generieren</p>
      <div className="flex items-center gap-2 flex-wrap">
        <Button type="button" size="sm" onClick={saveEvKey}>Speichern</Button>
        <Button type="button" variant="secondary" size="sm" onClick={testEvConnection}>Verbindung testen</Button>
        {evMsg && <span className={`text-sm ${evMsgOk ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{evMsg}</span>}
        {evTestMsg && <span className={`text-sm ${evTestOk ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{evTestMsg}</span>}
      </div>
    </div>
  );
}

function MinBalanceSetting({ minBalance, saveMinBalance }) {
  const [local, setLocal] = useState(String(minBalance ?? 0));

  useEffect(() => { setLocal(String(minBalance ?? 0)); }, [minBalance]);

  const handleBlur = () => {
    const num = parseFloat(local.replace(",", "."));
    if (!isNaN(num)) saveMinBalance(num);
    else setLocal(String(minBalance ?? 0));
  };

  return (
    <div className="flex items-center gap-3">
      <label className="text-sm text-slate-500 dark:text-slate-400 whitespace-nowrap">Mindestguthaben (€)</label>
      <input
        type="number"
        step="0.50"
        value={local}
        onChange={e => setLocal(e.target.value)}
        onBlur={handleBlur}
        style={{ width: 90, margin: 0 }}
      />
    </div>
  );
}

export default function SettingsView({
  showToast,
  isDemo,
  useVereinsfl,
  useEV,
  useGuest,
  fuelEnabled,
  voucherEnabled,
  guestCashEnabled,
  guestMemberPriceEnabled,
  rfidEnabled,
  toggleSetting,
  lockEnabled,
  lockPin,
  lockActiveHigh,
  saveLockSettings,
  stockEnabled,
  balanceEnabled,
  minBalance,
  saveMinBalance,
  screensaverIcon,
  saveScreensaverIcon,
  leaderboardEnabled,
  clubName,
  saveClubName,
  sumupEnabled,
  sumupTerminalEnabled,
  sumupCheckoutEnabled,
}) {
  const [mailVersion, setMailVersion] = useState(0); // lädt den Monatsbericht nach dem Speichern der Mail-Daten neu
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [tab, setTab] = useState(() => sessionStorage.getItem("settingsTab") || "allgemein");
  useEffect(() => { sessionStorage.setItem("settingsTab", tab); }, [tab]);
  const [logoMsg, setLogoMsg] = useState("");
  const [backupMsg, setBackupMsg] = useState("");

  // ── Aktivitätsprotokoll ──
  const [showLog, setShowLog] = useState(false);
  const [logs, setLogs] = useState([]);

  useEffect(() => {
    if (!showLog) return;
    const fetchLogs = async () => {
      try {
        const res = await authFetch("/logs?limit=100");
        if (res.ok) setLogs(await res.json());
      } catch {}
    };
    fetchLogs();
    const interval = setInterval(fetchLogs, 5000);
    return () => clearInterval(interval);
  }, [showLog]);

  const formatTime = (ts) => {
    try {
      return new Date(ts).toLocaleString("de-DE", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      });
    } catch { return ts; }
  };

  const getActivityColor = (type) => {
    switch (type) {
      case "add":    return "border-l-green-500 bg-green-50 dark:bg-green-950/30";
      case "edit":   return "border-l-blue-500 bg-blue-50 dark:bg-blue-950/30";
      case "delete": return "border-l-red-500 bg-red-50 dark:bg-red-950/30";
      case "import": return "border-l-purple-500 bg-purple-50 dark:bg-purple-950/30";
      case "export_error": return "border-l-orange-500 bg-orange-50 dark:bg-orange-950/30";
      default:       return "border-l-gray-500 bg-gray-50 dark:bg-slate-800/50";
    }
  };

  const getActivityIcon = (type) => {
    switch (type) {
      case "add":    return "+";
      case "edit":   return "~";
      case "delete": return "–";
      case "import": return "↓";
      case "export_error": return "!";
      default:       return "·";
    }
  };

  // ── Kassen-Token ──
  const [kasseToken, setKasseToken] = useState("");
  const [kasseTokenCopied, setKasseTokenCopied] = useState(false);
  const [kasseTokenVisible, setKasseTokenVisible] = useState(false);
  const kasseAlreadyConfigured = !!localStorage.getItem("kasse_token");

  useEffect(() => {
    authFetch("/admin/kasse-token")
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.kasse_token) setKasseToken(data.kasse_token); })
      .catch(() => {});
  }, []);

  const rotateKasseToken = async () => {
    if (!(await confirm({
      title: "Kassen-Token erneuern?",
      message: "Der alte Token wird sofort ungültig. Der lokale Kiosk holt sich den neuen automatisch, alle anderen Geräte mit dem alten Token musst du neu einrichten.",
      confirmLabel: "Token erneuern",
      danger: true,
    }))) return;
    const res = await authFetch("/admin/kasse-token/rotate", { method: "POST" }).catch(() => null);
    if (res?.ok) {
      const data = await res.json();
      setKasseToken(data.kasse_token);
      setKasseTokenVisible(true);
    }
  };

  const copyKasseToken = () => {
    copyText(kasseToken).then(ok => {
      if (!ok) return;
      setKasseTokenCopied(true);
      setTimeout(() => setKasseTokenCopied(false), 2000);
    });
  };

  // ── Weitere Terminals (zusätzliche Kassen-Tokens) ──
  const [terminalTokens, setTerminalTokens] = useState([]);
  const [newTerminalName, setNewTerminalName] = useState("");
  const [newTerminalToken, setNewTerminalToken] = useState(null); // { name, kasse_token } – nur einmal sichtbar
  const [newTerminalCopied, setNewTerminalCopied] = useState(false);
  const [terminalMsg, setTerminalMsg] = useState("");

  const loadTerminalTokens = () => {
    authFetch("/admin/kasse-tokens")
      .then(r => r.ok ? r.json() : [])
      .then(data => setTerminalTokens(Array.isArray(data) ? data : []))
      .catch(() => {});
  };

  useEffect(() => { loadTerminalTokens(); }, []);

  const createTerminalToken = async () => {
    const name = newTerminalName.trim();
    if (!name) return;
    try {
      const res = await authFetch("/admin/kasse-tokens", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTerminalMsg(`Fehler: ${data.detail || "Token konnte nicht erstellt werden."}`);
        setTimeout(() => setTerminalMsg(""), 4000);
        return;
      }
      setNewTerminalToken(data);
      setNewTerminalName("");
      setNewTerminalCopied(false);
      loadTerminalTokens();
    } catch {
      setTerminalMsg("Fehler: Verbindungsfehler.");
      setTimeout(() => setTerminalMsg(""), 4000);
    }
  };

  const copyNewTerminalToken = () => {
    copyText(newTerminalToken.kasse_token).then(ok => {
      if (!ok) return;
      setNewTerminalCopied(true);
      setTimeout(() => setNewTerminalCopied(false), 2000);
    });
  };

  const revokeTerminalToken = async (t) => {
    if (!(await confirm({
      title: `Token für „${t.name}“ widerrufen?`,
      message: "Das Gerät kann danach nicht mehr kassieren.",
      confirmLabel: "Widerrufen",
      danger: true,
    }))) return;
    const res = await authFetch(`/admin/kasse-tokens/${t.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) {
      setTerminalMsg("Fehler: Token konnte nicht widerrufen werden.");
      setTimeout(() => setTerminalMsg(""), 4000);
    }
    if (newTerminalToken?.id === t.id) setNewTerminalToken(null);
    loadTerminalTokens();
  };

  // ── Vereinsname ──
  const [editClubName, setEditClubName] = useState(clubName || "");
  const [clubNameMsg, setClubNameMsg] = useState("");

  useEffect(() => { setEditClubName(clubName || ""); }, [clubName]);

  const CLUB_NAME_MAX = 17;

  const handleSaveClubName = async () => {
    const trimmed = editClubName.trim();
    if (!trimmed) { setClubNameMsg("Name darf nicht leer sein."); setTimeout(() => setClubNameMsg(""), 3000); return; }
    if (trimmed.length > CLUB_NAME_MAX) { setClubNameMsg(`Maximal ${CLUB_NAME_MAX} Zeichen erlaubt.`); setTimeout(() => setClubNameMsg(""), 3000); return; }
    try {
      const r = await saveClubName(trimmed);
      setClubNameMsg(r?.ok ? "Gespeichert." : "Fehler beim Speichern.");
    } catch {
      setClubNameMsg("Fehler beim Speichern.");
    }
    setTimeout(() => setClubNameMsg(""), 3000);
  };

  // ── Schloss (GPIO) ──
  const [editPin, setEditPin] = useState(lockPin ?? 17);
  const [editActiveHigh, setEditActiveHigh] = useState(lockActiveHigh ?? true);
  const [lockMsg, setLockMsg] = useState("");
  const [lockMsgOk, setLockMsgOk] = useState(true);

  useEffect(() => { setEditPin(lockPin); }, [lockPin]);
  useEffect(() => { setEditActiveHigh(lockActiveHigh); }, [lockActiveHigh]);

  const handleSaveLock = () => {
    const pin = parseInt(editPin, 10);
    if (!pin || pin < 1 || pin > 27) {
      setLockMsg("Ungültiger GPIO-Pin (1–27).");
      setLockMsgOk(false);
      setTimeout(() => setLockMsg(""), 3000);
      return;
    }
    saveLockSettings(pin, editActiveHigh);
    setLockMsg("Gespeichert.");
    setLockMsgOk(true);
    setTimeout(() => setLockMsg(""), 3000);
  };

  const isDirty = editClubName.trim() !== (clubName || "").trim()
    || String(editPin) !== String(lockPin ?? 17)
    || editActiveHigh !== (lockActiveHigh ?? true);

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  const testLock = async (action) => {
    await authFetch(`/lock/${action}`, { method: "POST" }).catch(() => {});
  };

  // ── Vereinsflieger ──
  const [vereinsflConfig, setVereinsflConfig] = useState(EMPTY_ENV);
  const [envMessage, setEnvMessage] = useState("");
  const [envSuccess, setEnvSuccess] = useState(false);
  const [showVflPassword, setShowVflPassword] = useState(false);
  const [vereinsflTestMsg, setVereinsflTestMsg] = useState("");
  const [vereinsflTestOk, setVereinsflTestOk]   = useState(false);

  useEffect(() => {
    authFetch("/env")
      .then(r => r.json())
      .then(data => setVereinsflConfig(prev => ({ ...prev, ...data })))
      .catch(() => {});
  }, []);

  const testVflConnection = async () => {
    setVereinsflTestMsg("Teste Verbindung…");
    setVereinsflTestOk(false);
    try {
      const res = await authFetch("/vereinsflieger/test");
      const data = await res.json();
      setVereinsflTestOk(res.ok);
      setVereinsflTestMsg(res.ok ? "Verbindung OK" : `Fehler: ${data.detail || "Unbekannt"}`);
    } catch {
      setVereinsflTestOk(false);
      setVereinsflTestMsg("Verbindungsfehler");
    }
    setTimeout(() => setVereinsflTestMsg(""), 6000);
  };

  const saveEnvConfig = async () => {
    setEnvMessage("");
    try {
      const res = await authFetch("/env", {
        method: "POST",
        body: JSON.stringify(vereinsflConfig),
      });
      setEnvMessage(res.ok ? "Zugangsdaten gespeichert." : "Fehler beim Speichern.");
      setEnvSuccess(res.ok);
    } catch {
      setEnvMessage("Verbindungsfehler.");
      setEnvSuccess(false);
    }
    setTimeout(() => setEnvMessage(""), 4000);
  };

  const vereinsflFields = [
    { key: "VEREINSFLIEGER_USERNAME", label: "Benutzername",    placeholder: "vereinsflieger@beispiel.de",             type: "text",
      hint: "E-Mail-Adresse des Vereinsflieger-Accounts" },
    { key: "VEREINSFLIEGER_PASSWORD", label: "Passwort",         placeholder: "Passwort",                               type: "password",
      hint: "Passwort des Vereinsflieger-Accounts" },
    { key: "VEREINSFLIEGER_APPKEY",   label: "App-Key",          placeholder: "32-stelliger App-Key",                   type: "password",
      hint: "Mein Profil → API-Zugang → App-Key (32 Zeichen)" },
    { key: "VEREINSFLIEGER_CID",      label: "Vereins-ID",       placeholder: "z. B. 10001",                             type: "text",
      hint: "Vereinsflieger → Administration → Vereinsdaten" },
    { key: "VEREINSFLIEGER_ACC",      label: "Sachkonto",        placeholder: "Kontonummer",                            type: "text",
      hint: "Artikelkonto für Kantinenbuchungen (Administration → Finanzen → Sachkonten)" },
    { key: "VEREINSFLIEGER_SPHERE",   label: "Geschäftsbereich", placeholder: "z. B. 1",                                type: "text",
      hint: "Sphere-ID, meist 1 (Administration → Finanzen → Geschäftsbereiche)" },
  ];

  // ── SumUp ──
  const EMPTY_SUMUP = { SUMUP_API_KEY: "", SUMUP_MERCHANT_CODE: "", SUMUP_TERMINAL_ID: "" };
  const [sumupConfig, setSumupConfig] = useState(EMPTY_SUMUP);
  const [sumupEnvMsg, setSumupEnvMsg] = useState("");
  const [sumupEnvOk, setSumupEnvOk]   = useState(false);
  const [showSumupKey, setShowSumupKey] = useState(false);
  const [sumupTestMsg, setSumupTestMsg] = useState("");
  const [sumupTestOk, setSumupTestOk]   = useState(false);

  useEffect(() => {
    authFetch("/env")
      .then(r => r.json())
      .then(data => setSumupConfig(prev => ({ ...prev, ...Object.fromEntries(Object.entries(data).filter(([k]) => k.startsWith("SUMUP_"))) })))
      .catch(() => {});
  }, []);

  const testSumupConnection = async () => {
    setSumupTestMsg("Teste Verbindung…");
    setSumupTestOk(false);
    try {
      const res = await authFetch("/sumup/test");
      const data = await res.json();
      if (res.ok) {
        setSumupTestOk(true);
        setSumupTestMsg(`Verbindung OK – ${data.email || data.merchant_code || "Konto erkannt"}`);
      } else {
        setSumupTestOk(false);
        setSumupTestMsg(`Fehler: ${data.detail || "Unbekannt"}`);
      }
    } catch {
      setSumupTestOk(false);
      setSumupTestMsg("Verbindungsfehler");
    }
    setTimeout(() => setSumupTestMsg(""), 6000);
  };

  const saveSumupConfig = async () => {
    setSumupEnvMsg("");
    try {
      const res = await authFetch("/env", {
        method: "POST",
        body: JSON.stringify(sumupConfig),
      });
      setSumupEnvOk(res.ok);
      setSumupEnvMsg(res.ok ? "Zugangsdaten gespeichert." : "Fehler beim Speichern.");
    } catch {
      setSumupEnvOk(false);
      setSumupEnvMsg("Verbindungsfehler.");
    }
    setTimeout(() => setSumupEnvMsg(""), 4000);
  };

  const sumupFields = [
    { key: "SUMUP_API_KEY",       label: "API-Key",       placeholder: "sup_sk_…",              type: showSumupKey ? "text" : "password" },
    { key: "SUMUP_MERCHANT_CODE", label: "Händlercode (Merchant Code)", placeholder: "z. B. MC0X1234X",        type: "text" },
    { key: "SUMUP_TERMINAL_ID",   label: "Terminal-ID",   placeholder: "Seriennummer des Solo",  type: "text" },
  ];

  return (
    <div>
      <PageHeader title="Einstellungen" />

      {isDirty && (
        <div style={{
          marginBottom: 16, padding: "10px 16px", borderRadius: 8,
          background: "rgba(234,179,8,0.12)", border: "1px solid rgba(234,179,8,0.4)",
          color: "var(--warn-text)", fontSize: 14, fontWeight: 500,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          <TriangleAlert size={16} aria-hidden="true" />
          <span>Du hast ungespeicherte Änderungen. Vergiss nicht, auf „Speichern“ zu klicken.</span>
        </div>
      )}

      <Tabs label="Bereiche der Einstellungen" value={tab} onChange={setTab}
        tabs={[["allgemein", "Allgemein"], ["kasse", "Kasse"], ["geraete", "Geräte"], ["integrationen", "Integrationen"], ["system", "System"]]} />

      {/* Inaktive Bereiche bleiben eingehängt, damit Eingaben beim Wechseln erhalten bleiben */}
      <div role="tabpanel" id="panel-allgemein" aria-labelledby="tab-allgemein" hidden={tab !== "allgemein"}>
      {/* ── Allgemein ── */}
      <SectionCard title="Allgemein">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))", gap: 24 }}>
          {/* Vereinsname + Kassen-Token gestapelt links */}
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div>
              <FieldLabel>Vereinsname</FieldLabel>
              <div className="flex items-center gap-2">
                <input type="text" value={editClubName} onChange={e => setEditClubName(e.target.value)}
                  placeholder="z. B. SC Musterhausen" maxLength={CLUB_NAME_MAX} style={{ margin: 0, flex: 1 }} />
                <Button type="button" size="sm" onClick={handleSaveClubName}>Speichern</Button>
              </div>
              {clubNameMsg && <span className={`text-sm mt-1 block ${clubNameMsg.startsWith("Fehler") ? "text-red-500" : "text-green-600 dark:text-green-400"}`}>{clubNameMsg}</span>}
              <p className="text-xs text-slate-400 mt-1">Erscheint in der Kopfzeile und im Browser-Tab.</p>
            </div>

          </div>
          <div>
            <FieldLabel>Bildschirmschoner-Symbol</FieldLabel>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {["🍺", "☕", "🥤", "🍕", "🎯", "⚽", "🏆", "🎮", "🍻", "🥨", "✈️"].map(emoji => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`Bildschirmschoner-Symbol ${emoji}`}
                  aria-pressed={screensaverIcon === emoji}
                  onClick={() => saveScreensaverIcon(emoji)}
                  style={{
                    fontSize: 26, padding: "6px 10px", borderRadius: 8, cursor: "pointer",
                    border: screensaverIcon === emoji ? "2px solid #3b82f6" : "2px solid transparent",
                    background: screensaverIcon === emoji ? "rgba(59,130,246,0.1)" : "#f1f5f9",
                    transition: "border-color 0.15s",
                    transform: "none", boxShadow: "none",
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-400 mt-2">Wird auf dem Kassenbildschirm als Bildschirmschoner angezeigt.</p>
          </div>

          {/* Logo */}
          <div>
            <FieldLabel>Logo</FieldLabel>
            <div className="flex items-center gap-3">
              <img src="/logo-icon.svg" alt="Logo" id="settings-logo-preview" style={{ height: 52, width: 52, borderRadius: 10, border: "2px solid #e2e8f0", objectFit: "contain" }} />
              <div>
                <input type="file" accept=".svg,.png,.jpg,.jpeg" style={{ display: "none" }} id="logo-upload-input"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]; if (!file) return;
                    setLogoMsg("");
                    const formData = new FormData(); formData.append("file", file);
                    const res = await authFetch("/admin/logo", { method: "POST", body: formData });
                    if (res.ok) {
                      const preview = document.getElementById("settings-logo-preview");
                      if (preview) preview.src = "/logo-icon.svg?t=" + Date.now();
                      document.querySelectorAll('img[src*="logo-icon.svg"]').forEach(img => { img.src = "/logo-icon.svg?t=" + Date.now(); });
                    } else { setLogoMsg("Das Logo konnte nicht hochgeladen werden."); }
                    e.target.value = "";
                  }}
                />
                <Button type="button" variant="secondary" size="sm" onClick={() => document.getElementById("logo-upload-input").click()}>
                  Logo hochladen
                </Button>
                <p className="text-xs text-slate-400 mt-1">SVG, PNG oder JPG</p>
                {logoMsg && <p role="alert" className="text-sm text-red-500 mt-1">{logoMsg}</p>}
              </div>
            </div>
          </div>
        </div>
      </SectionCard>

      </div>

      <div role="tabpanel" id="panel-kasse" aria-labelledby="tab-kasse" hidden={tab !== "kasse"}>
      {/* ── Funktionen ── */}
      <SectionCard title="Funktionen" description="Schalte ein, was dein Verein braucht.">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: "8px 24px" }}>
          <ToggleSwitch checked={rfidEnabled} onChange={() => toggleSetting("rfid_enabled", rfidEnabled)}>
            Anmeldung per RFID-Karte (ausgeschaltet: nur PIN)
          </ToggleSwitch>
          <ToggleSwitch checked={useGuest} onChange={() => toggleSetting("guest_enabled", useGuest)}>
            Gästeverkauf
          </ToggleSwitch>
          <ToggleSwitch checked={!!stockEnabled} onChange={() => toggleSetting("stock_enabled", stockEnabled)}>
            Lagerbestand verfolgen
          </ToggleSwitch>
          <ToggleSwitch checked={!!balanceEnabled} onChange={() => toggleSetting("balance_enabled", balanceEnabled)}>
            Guthaben-System
          </ToggleSwitch>
          <ToggleSwitch checked={!!leaderboardEnabled} onChange={() => toggleSetting("leaderboard_enabled", leaderboardEnabled)}>
            Bestenliste (wird auf dem Kassenbildschirm angezeigt)
          </ToggleSwitch>
          <ToggleSwitch checked={!!fuelEnabled} onChange={() => toggleSetting("fuel_enabled", fuelEnabled)}>
            Tankstelle für Flugzeuge (Terminal unter /tank)
          </ToggleSwitch>
          <ToggleSwitch checked={!!voucherEnabled} onChange={() => toggleSetting("voucher_enabled", voucherEnabled)}>
            Gutscheinverkauf (Terminal unter /gutschein)
          </ToggleSwitch>
        </div>
      </SectionCard>

      {/* ── Gästeverkauf: Zahlungsarten ── */}
      {(useGuest || (voucherEnabled && sumupEnabled)) && (
        <SectionCard title={useGuest ? "Gästeverkauf – Zahlungsarten" : "Kartenzahlung"}
          description={useGuest
            ? "Lege fest, welche Zahlungsarten an der Kasse beim Gästeverkauf angeboten werden. Die Karten-Zahlarten gelten auch für Gutscheine."
            : "Lege fest, wie Gutscheine mit Karte bezahlt werden können."}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {useGuest && (
              <ToggleSwitch checked={!!guestCashEnabled} onChange={() => toggleSetting("guest_cash_enabled", guestCashEnabled)}>
                Barzahlung (Mitglied bestätigt per RFID oder PIN)
              </ToggleSwitch>
            )}
            {sumupEnabled && (
              <>
                <ToggleSwitch checked={!!sumupTerminalEnabled} onChange={() => toggleSetting("sumup_terminal_enabled", sumupTerminalEnabled)}>
                  Kartenzahlung – SumUp-Terminal (physisches Lesegerät)
                </ToggleSwitch>
                <ToggleSwitch checked={!!sumupCheckoutEnabled} onChange={() => toggleSetting("sumup_checkout_enabled", sumupCheckoutEnabled)}>
                  Kartenzahlung – QR-Code (Smartphone)
                </ToggleSwitch>
              </>
            )}
          </div>
          {useGuest && !guestCashEnabled && !(sumupEnabled && (sumupTerminalEnabled || sumupCheckoutEnabled)) && (
            <p className="text-sm text-red-500 mt-3 mb-0">
              Keine Zahlungsart aktiv – Gästeverkäufe können an der Kasse nicht abgeschlossen werden.
            </p>
          )}
          {useGuest && (
            <div style={{ marginTop: 16 }}>
              <ToggleSwitch checked={!!guestMemberPriceEnabled} onChange={() => toggleSetting("guest_member_price_enabled", guestMemberPriceEnabled)}>
                Mitgliederpreise für Gäste (Mitglied gibt per RFID oder PIN frei)
              </ToggleSwitch>
            </div>
          )}
        </SectionCard>
      )}

      {/* ── Guthaben ── */}
      {balanceEnabled && (
        <SectionCard title="Guthaben-System" description="Einstellungen für das Prepaid-Guthaben der Mitglieder.">
          <MinBalanceSetting minBalance={minBalance} saveMinBalance={saveMinBalance} />
        </SectionCard>
      )}

      {/* ── Kühlschrankschloss ── */}
      {(
        <SectionCard title="Türschloss / Kühlschrankschloss"
          description="Steuert ein elektrisches Schloss (Relais) am Raspberry Pi. Das Schloss öffnet beim Einloggen und schließt automatisch nach der Buchung.">
          <div style={{ maxWidth: 440 }}>
            <div style={{ marginBottom: 12 }}>
              <ToggleSwitch checked={lockEnabled} onChange={() => toggleSetting("lock_enabled", lockEnabled)}>
                Schloss aktivieren
              </ToggleSwitch>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8, marginBottom: 12 }}>
              <div>
                <FieldLabel>BCM GPIO-Pin</FieldLabel>
                <input type="number" min="1" max="27" value={editPin} onChange={e => setEditPin(e.target.value)} style={{ margin: 0, width: "100%", height: 44 }} />
              </div>
              <div>
                <FieldLabel>Relais-Typ</FieldLabel>
                <select value={editActiveHigh ? "high" : "low"} onChange={e => setEditActiveHigh(e.target.value === "high")} style={{ margin: 0, width: "100%", height: 44 }}>
                  <option value="high">Normal-Open (öffnet bei Strom)</option>
                  <option value="low">Normal-Closed (schließt bei Strom)</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:flex-wrap">
              <Button type="button" size="sm" className="col-span-2" onClick={handleSaveLock}>Einstellungen speichern</Button>
              {lockEnabled && (
                <>
                  <Button type="button" variant="success" size="sm" onClick={() => testLock("open")}>Test öffnen</Button>
                  <Button type="button" variant="danger" size="sm" onClick={() => testLock("close")}>Test schließen</Button>
                </>
              )}
            </div>
            {lockMsg && <span className={`text-sm mt-2 block ${lockMsgOk ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{lockMsg}</span>}
          </div>
        </SectionCard>
      )}

      </div>

      <div role="tabpanel" id="panel-geraete" aria-labelledby="tab-geraete" hidden={tab !== "geraete"}>
      {/* ── Kassen-Geräte ── */}
      <SectionCard title="Kassen-Geräte" description="Jede Kasse braucht einen Token, um buchen zu dürfen.">
        <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 520 }}>
            <div>
              <FieldLabel>Kassen-Token</FieldLabel>
              {kasseTokenVisible ? (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={kasseToken}
                    style={{ margin: 0, flex: 1, fontFamily: "monospace", fontSize: 12 }}
                  />
                  <Button type="button" size="sm" variant="secondary" onClick={copyKasseToken}>
                    {kasseTokenCopied ? "Kopiert!" : "Kopieren"}
                  </Button>
                  <Button type="button" size="sm" variant="secondary" onClick={() => setKasseTokenVisible(false)}>
                    Ausblenden
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" variant="secondary" onClick={() => setKasseTokenVisible(true)}>
                    Token anzeigen
                  </Button>
                  <Button type="button" size="sm" variant="secondary" onClick={rotateKasseToken}>
                    Token erneuern
                  </Button>
                </div>
              )}
              <p className="text-xs text-slate-400 mt-1">
                {kasseAlreadyConfigured
                  ? "Dieser Browser ist bereits als Kiosk aktiviert."
                  : "Zusätzliche Kassen, zum Beispiel ein Tablet, brauchen ihn einmalig."}
              </p>
            </div>

            <div>
              <FieldLabel>Weitere Geräte</FieldLabel>
              {terminalTokens.length > 0 && (
                <ul style={{ listStyle: "none", padding: 0, margin: "0 0 8px 0", display: "flex", flexDirection: "column", gap: 6 }}>
                  {terminalTokens.map(t => (
                    <li key={t.id} className="flex items-center gap-2">
                      <span style={{ flex: 1 }}>
                        {t.name}
                        <span className="text-xs text-slate-400" style={{ marginLeft: 8, fontFamily: "monospace" }}>…{t.token_hint}</span>
                      </span>
                      <Button type="button" size="sm" variant="danger" onClick={() => revokeTerminalToken(t)}>
                        Widerrufen
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newTerminalName}
                  onChange={e => setNewTerminalName(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); createTerminalToken(); } }}
                  placeholder="z. B. Tablet Theke"
                  maxLength={40}
                  style={{ margin: 0, flex: 1 }}
                />
                <Button type="button" size="sm" onClick={createTerminalToken} disabled={!newTerminalName.trim()}>
                  Token erstellen
                </Button>
              </div>
              {newTerminalToken && (
                <div style={{ marginTop: 8 }}>
                  <p className="text-xs text-amber-600 mb-1">
                    Token für „{newTerminalToken.name}“. Er wird nur jetzt angezeigt. Gib ihn am neuen Gerät ein.
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={newTerminalToken.kasse_token}
                      style={{ margin: 0, flex: 1, fontFamily: "monospace", fontSize: 12 }}
                    />
                    <Button type="button" size="sm" variant="secondary" onClick={copyNewTerminalToken}>
                      {newTerminalCopied ? "Kopiert!" : "Kopieren"}
                    </Button>
                    <Button type="button" size="sm" variant="secondary" onClick={() => setNewTerminalToken(null)}>
                      Fertig
                    </Button>
                  </div>
                </div>
              )}
              {terminalMsg && <span className="text-sm mt-1 block text-red-500">{terminalMsg}</span>}
              <p className="text-xs text-slate-400 mt-1">
                Jedes weitere Gerät bekommt einen eigenen Token, den du einzeln widerrufen kannst.
              </p>
            </div>
        </div>
      </SectionCard>

      </div>

      <div role="tabpanel" id="panel-integrationen" aria-labelledby="tab-integrationen" hidden={tab !== "integrationen"}>
      {/* ── Integrationen ── */}
      <SectionCard title="Integrationen" description="Verbinde VereinsKantine mit externen Diensten.">
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <ToggleSwitch checked={useVereinsfl} onChange={() => toggleSetting("vereinsflieger_enabled", useVereinsfl)}>
              Vereinsflieger
            </ToggleSwitch>
            {!isDemo && (
              <ToggleSwitch checked={!!useEV} onChange={() => toggleSetting("ev_enabled", useEV)}>
                easyVerein
              </ToggleSwitch>
            )}
            <ToggleSwitch checked={!!sumupEnabled} onChange={() => toggleSetting("sumup_enabled", sumupEnabled)}>
              SumUp-Kartenzahlung
            </ToggleSwitch>
          </div>
      </SectionCard>

      {/* ── Vereinsflieger Zugangsdaten ── */}
      {useVereinsfl && (
        <SectionCard title="Vereinsflieger-Zugangsdaten"
          description={<>Alle Werte findest du im <a href="https://www.vereinsflieger.de" target="_blank" rel="noreferrer" className="text-blue-500 hover:underline">Vereinsflieger-Portal</a> unter <strong>Mein Profil → API-Zugang</strong>.</>}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, maxWidth: 560 }}>
            {vereinsflFields.map(f => (
              <div key={f.key}>
                <FieldLabel>{f.label}</FieldLabel>
                <div className="flex items-center gap-1">
                  <input
                    type={f.type === "password" && !showVflPassword ? "password" : "text"}
                    placeholder={f.placeholder}
                    value={vereinsflConfig[f.key] || ""}
                    onChange={e => setVereinsflConfig(prev => ({ ...prev, [f.key]: e.target.value }))}
                    style={{ margin: 0, width: "100%" }}
                  />
                  {f.type === "password" && (
                    <Button type="button" variant="ghost" size="sm" onClick={async () => {
                      if (!showVflPassword) {
                        // Ein gemeinsamer Schalter für Passwort und App-Key → beide nachladen
                        for (const k of ["VEREINSFLIEGER_PASSWORD", "VEREINSFLIEGER_APPKEY"]) {
                          if (vereinsflConfig[k] !== MASKED) continue;
                          const v = await revealSecret(authFetch, k);
                          if (v != null) setVereinsflConfig(prev => ({ ...prev, [k]: v }));
                        }
                      }
                      setShowVflPassword(v => !v);
                    }}>
                      {showVflPassword ? "Verbergen" : "Anzeigen"}
                    </Button>
                  )}
                </div>
                {f.hint && <p className="text-xs text-slate-400 mt-1">{f.hint}</p>}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 flex-wrap mt-4">
            <Button type="button" size="sm" onClick={saveEnvConfig}>Speichern</Button>
            <Button type="button" variant="secondary" size="sm" onClick={testVflConnection}>Verbindung testen</Button>
            {envMessage && <span className={`text-sm ${envSuccess ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{envMessage}</span>}
            {vereinsflTestMsg && <span className={`text-sm ${vereinsflTestOk ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{vereinsflTestMsg}</span>}
          </div>
        </SectionCard>
      )}

      {/* ── easyVerein ── */}
      {!isDemo && useEV && (
        <SectionCard title="easyVerein-Zugangsdaten"
          description={<>API-Key aus dem easyVerein-Portal. Zu finden unter <strong>Verwaltung → Einstellungen → API</strong>.</>}>
          <EvSection />
        </SectionCard>
      )}

      {/* ── SumUp ── */}
      {sumupEnabled && (
        <SectionCard title="SumUp-Kartenzahlung"
          description="Gäste zahlen per Karte am SumUp-Terminal oder per QR-Code. Welche Zahlungsarten die Kasse anbietet, legst du unter Kasse → Gästeverkauf fest.">
          <div style={{ maxWidth: 420 }}>
            <FieldLabel>Zugangsdaten (SumUp API)</FieldLabel>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
              {sumupFields.map(({ key, label, placeholder, type }) => (
                <div key={key}>
                  <FieldLabel>{label}</FieldLabel>
                  <div className="flex items-center gap-2">
                    <input type={type} value={sumupConfig[key] || ""} onChange={e => setSumupConfig(prev => ({ ...prev, [key]: e.target.value }))}
                      placeholder={placeholder} style={{ margin: 0, flex: 1 }} />
                    {key === "SUMUP_API_KEY" && (
                      <Button type="button" variant="ghost" size="sm" onClick={async () => {
                        if (!showSumupKey && sumupConfig.SUMUP_API_KEY === MASKED) {
                          const v = await revealSecret(authFetch, "SUMUP_API_KEY");
                          if (v != null) setSumupConfig(prev => ({ ...prev, SUMUP_API_KEY: v }));
                        }
                        setShowSumupKey(v => !v);
                      }}>
                        {showSumupKey ? "Verbergen" : "Anzeigen"}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2 flex-wrap mt-3">
              <Button type="button" size="sm" onClick={saveSumupConfig}>Speichern</Button>
              <Button type="button" variant="secondary" size="sm" onClick={testSumupConnection}>Verbindung testen</Button>
              {sumupEnvMsg && <span className={`text-sm ${sumupEnvOk ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{sumupEnvMsg}</span>}
              {sumupTestMsg && <span className={`text-sm ${sumupTestOk ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>{sumupTestMsg}</span>}
            </div>
          </div>
        </SectionCard>
      )}

      {!isDemo && <MailSettings showToast={showToast} onSaved={() => setMailVersion((n) => n + 1)} />}
      {!isDemo && <ReportSettings showToast={showToast} refresh={mailVersion} />}

      </div>

      <div role="tabpanel" id="panel-system" aria-labelledby="tab-system" hidden={tab !== "system"}>
      {/* ── Datenbank-Backup ── */}
      <SectionCard title="Datenbank-Backup" description="Lädt die gesamte Datenbank als Datei herunter. Damit kannst du sie später wiederherstellen.">
        <Button type="button" variant="secondary" size="sm" onClick={async () => {
          const res = await authFetch("/admin/backup");
          if (!res.ok) { setBackupMsg("Das Backup ist fehlgeschlagen. Versuch es noch einmal."); return; }
          setBackupMsg("");
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `kantine_backup_${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.db`;
          a.click();
          URL.revokeObjectURL(url);
        }}>
          Backup herunterladen
        </Button>
        {backupMsg && <p role="alert" className="text-sm text-red-500 mt-2 mb-0">{backupMsg}</p>}
      </SectionCard>

      {/* ── Updates ── */}
      <UpdateSection />

      {/* ── Protokoll ── */}
      <SectionCard title="Protokoll" description="Hier siehst du Käufe, Änderungen an Benutzern und Importe.">
        <Button type="button" variant="secondary" size="sm" onClick={() => setShowLog(true)}>
          Aktivitätsprotokoll öffnen
        </Button>
      </SectionCard>

      </div>

      {/* ── Log-Modal ── */}
      {showLog && (
        <Modal title="Aktivitätsprotokoll" onClose={() => setShowLog(false)} width={720}>
          <ModalBody>
            <div className="log-list">
              {logs.length === 0 ? (
                <div className="text-slate-500 p-4 text-center text-sm">Keine Aktivitäten vorhanden.</div>
              ) : logs.map((log) => (
                <div key={log.id} className={`p-3 rounded-lg border-l-4 ${getActivityColor(log.action_type)}`}>
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-mono">{getActivityIcon(log.action_type)}</span>
                        <div>
                          <p className="font-semibold text-sm text-slate-800 dark:text-slate-200 m-0">{log.description}</p>
                          <p className="text-xs text-slate-500 m-0">
                            {ENTITY_LABELS[log.entity_type] || log.entity_type}{log.entity_name && ` "${log.entity_name}"`}
                            {log.user && <span style={{ marginLeft: 8, opacity: 0.7 }}>· {log.user}</span>}
                          </p>
                        </div>
                      </div>
                    </div>
                    <div className="text-xs text-slate-400 whitespace-nowrap ml-2">{formatTime(log.timestamp)}</div>
                  </div>
                </div>
              ))}
            </div>
          </ModalBody>
        </Modal>
      )}
    </div>
  );
}
