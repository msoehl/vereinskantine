import { useCallback, useEffect, useRef, useState } from "react";
import {
  Banknote, CircleCheck, CircleX, ClipboardList, CreditCard, Ellipsis, KeyRound,
  Lock, LockKeyhole, LockOpen, Moon, Nfc, Smartphone, Sun, User, X,
} from "lucide-react";
import { formatEuro } from "../lib/money";

function useWindowSize() {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const handler = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);
  return size;
}

function layoutVars(vw, vh) {
  const compact  = vw < 900;
  const compactH = vh < 520;
  const portrait = vh > vw;   // Tablet oder Handy hochkant
  const cartW    = Math.round(Math.max(portrait && vw >= 700 ? 250 : 200, Math.min(380, vw * 0.26)));
  const gridW    = vw - cartW;
  const pgCols   = gridW < 500 || (portrait && gridW < 700) ? 2 : gridW < 900 ? 3 : 4;
  return {
    headerH:    Math.round(Math.max(56, Math.min(64,  vh * 0.10))),
    tabsH:      Math.round(Math.max(52, Math.min(68,  vh * 0.12))),
    cartW,
    pgCols,
    productRowH:Math.round(Math.max(108, Math.min(128, vh * 0.22))),
    fontSm:     Math.max(13, Math.min(15, Math.round(vw * 0.015))),
    fontMd:     Math.max(15, Math.min(17, Math.round(vw * 0.018))),
    fontLg:     Math.max(17, Math.min(20, Math.round(vw * 0.021))),
    compact,
    compactH,
  };
}

/* ─── Wisch-Scroll ────────────────────────────────────────────────────────
   Der Touchscreen am Pi kommt in Chromium als Maus-Emulation an, Wischen
   scrollt dann nicht nativ. Maus-Drag wird daher selbst in Scroll umgesetzt;
   echte Touch-Events (pointerType "touch") scrollt der Browser selbst. */
function useDragScroll() {
  const ref = useRef(null);
  const drag = useRef(null);
  const suppressClick = useRef(false);

  const onPointerDown = e => {
    suppressClick.current = false;
    if (e.pointerType !== "mouse" || e.button !== 0 || !ref.current) return;
    drag.current = { id: e.pointerId, y: e.clientY, top: ref.current.scrollTop, moved: false };
  };
  const onPointerMove = e => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id || !ref.current) return;
    const dy = e.clientY - d.y;
    if (!d.moved) {
      if (Math.abs(dy) < 8) return;
      d.moved = true;
      ref.current.setPointerCapture?.(e.pointerId);
    }
    ref.current.scrollTop = d.top - dy;
  };
  const onPointerEnd = () => {
    if (drag.current?.moved) suppressClick.current = true;
    drag.current = null;
  };
  /* Nach einem Wisch darf kein Button unter dem Finger ausgelöst werden */
  const onClickCapture = e => {
    if (suppressClick.current) {
      e.stopPropagation();
      e.preventDefault();
      suppressClick.current = false;
    }
  };

  return {
    ref, onPointerDown, onPointerMove, onClickCapture,
    onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd,
  };
}

/* Schmale, zum Theme passende Scrollbar statt der Standard-Pfeilleiste */
function scrollStyle(T) {
  return {
    overflowY: "auto",
    overscrollBehavior: "contain",
    touchAction: "pan-y",
    "--scroll-thumb": T.modalBorder,
    "--scroll-thumb-hover": T.t4,
  };
}

/* ─── Bildschirmtastatur ──────────────────────────────────────────────────
   Onboard blendet sich bei Chromium nicht zuverlässig ein, darum eine
   eigene Tastatur für die Suchfelder. */
const KB_ROWS = [
  ["Q", "W", "E", "R", "T", "Z", "U", "I", "O", "P", "Ü"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L", "Ö", "Ä"],
  ["Y", "X", "C", "V", "B", "N", "M", "-", "⌫"],
];

function TouchKeyboard({ T, onKey, onBackspace, onClear, onClose }) {
  const keyH = Math.round(Math.max(34, Math.min(52, window.innerHeight * 0.11)));
  const keyStyle = {
    flex: 1, minWidth: 0, height: keyH, padding: 0,
    background: T.btnBg, border: `1px solid ${T.modalBorder}`, borderRadius: 8,
    color: T.t1, fontSize: Math.round(keyH * 0.42), fontWeight: 600, cursor: "pointer",
  };
  /* Fokus im Suchfeld behalten, damit eine echte Tastatur weiter funktioniert */
  const keep = e => e.preventDefault();

  return (
    <div style={{ width: "100%", flexShrink: 0, display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
      {KB_ROWS.map((row, i) => (
        <div key={i} style={{ display: "flex", gap: 4 }}>
          {row.map(k => k === "⌫" ? (
            <button key={k} onMouseDown={keep} onClick={onBackspace} style={{ ...keyStyle, flex: 2 }}>⌫</button>
          ) : (
            <button key={k} onMouseDown={keep} onClick={() => onKey(k.toLowerCase())} style={keyStyle}>{k}</button>
          ))}
        </div>
      ))}
      <div style={{ display: "flex", gap: 4 }}>
        <button onMouseDown={keep} onClick={onClear} style={{ ...keyStyle, flex: 2, fontSize: 14, color: T.t3 }}>Leeren</button>
        <button onMouseDown={keep} onClick={() => onKey(" ")} style={{ ...keyStyle, flex: 5 }}>␣</button>
        <button onMouseDown={keep} onClick={onClose} style={{ ...keyStyle, flex: 2, fontSize: 14 }}>Fertig</button>
      </div>
    </div>
  );
}

/* ─── Login states ────────────────────────────────────────────────────── */
// So lange gilt derselbe Kauf nach einem Fehler als neuer Versuch, danach als neuer Kauf
const RETRY_WINDOW_MS = 5 * 60_000;
// crypto.randomUUID gibt es nur über HTTPS, die Kasse läuft auch über HTTP im Heimnetz
const newClientId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");

const LS = { RFID: "rfid", MANUAL: "manual", PIN: "pin", GUEST_RFID: "guest_rfid", GUEST_MANUAL: "guest_manual", GUEST_PIN: "guest_pin", SPONSOR_RFID: "sponsor_rfid", SPONSOR_MANUAL: "sponsor_manual", SPONSOR_PIN: "sponsor_pin", DONE: "done", SUMUP_SELECT: "sumup_select", SUMUP_TERMINAL: "sumup_terminal", SUMUP_QR: "sumup_qr" };

/* ─── Themes ──────────────────────────────────────────────────────────── */
const THEMES = {
  dark: {
    bg:          "#0f172a",
    tabsBg:      "#0a1020",
    cartBg:      "#0d1829",
    cardBg:      "#111827",
    border:      "#1e3a5f",
    border2:     "#334155",
    t1:          "#f1f5f9",
    t2:          "#e2e8f0",
    t3:          "#94a3b8",
    t4:          "#8796ad",
    t5:          "#64748b",
    ok:          "#22c55e",
    danger:      "#f87171",
    warn:        "#facc15",
    link:        "#60a5fa",
    badgeBg:     "#162032",
    emptyBg:     "#1a2535",
    modalBg:     "#1e293b",
    modalBorder: "#475569",
    inputBg:     "#0f1e30",
    btnBg:       "#162032",
    btnHover:    "#1e3a5f",
    headerBg:    "#1e293b",
    headerBorder:"#334155",
    minusBg:     (active, color) => active ? hex2rgba(color, 0.25) : "#1a2a40",
    minusClr:    (active, color) => active ? color : "#64748b",
    qtyClr:      (active, color) => active ? color : "#475569",
  },
  light: {
    bg:          "#f0f4f8",
    tabsBg:      "#dde3ea",
    cartBg:      "#ffffff",
    cardBg:      "#ffffff",
    border:      "#cbd5e1",
    border2:     "#94a3b8",
    t1:          "#1e293b",
    t2:          "#334155",
    t3:          "#475569",
    t4:          "#556377",
    t5:          "#7c8a9e",
    ok:          "#166534",
    danger:      "#b91c1c",
    warn:        "#854d0e",
    link:        "#1d4ed8",
    badgeBg:     "#f1f5f9",
    emptyBg:     "#e2e8f0",
    modalBg:     "#ffffff",
    modalBorder: "#94a3b8",
    inputBg:     "#f8fafc",
    btnBg:       "#f8fafc",
    btnHover:    "#e2e8f0",
    headerBg:    "#ffffff",
    headerBorder:"#cbd5e1",
    minusBg:     (active, color) => active ? hex2rgba(color, 0.25) : "#e2e8f0",
    minusClr:    (active, color) => active ? color : "#64748b",
    qtyClr:      (active, color) => active ? color : "#64748b",
  },
};

const hex2rgba = (hex, a) => {
  const n = parseInt(hex.replace("#", ""), 16);
  return `rgba(${n >> 16},${(n >> 8) & 0xff},${n & 0xff},${a})`;
};

/* Textfarbe auf farbiger Fläche: Weiß oder Dunkel, je nachdem was mehr Kontrast hat */
const readableOn = hex => {
  const n = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 0xff, n & 0xff].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.0587 ? "#fff" : "#0f172a";
};

/* ═══════════════════════════════════════════════════════════════════════
   MAIN COMPONENT
═══════════════════════════════════════════════════════════════════════ */
export default function KasseView() {
  const { w: vw, h: vh } = useWindowSize();
  const cartScroll = useDragScroll();
  const L = layoutVars(vw, vh);

  /* data */
  const [users, setUsers]               = useState([]);
  const [categories, setCategories]     = useState([]);
  const [products, setProducts]         = useState({});
  const [settings, setSettings]         = useState({});
  const [activeCategory, setActiveCat]  = useState(null);
  const [freigetraenke, setFreigetraenke] = useState([]); // [{key, name, count}]
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsError, setProductsError]     = useState(false);
  const [userFavorites, setUserFavorites] = useState([]);
  const [budgetStatus, setBudgetStatus]   = useState(null); // {limit, spent, remaining}

  /* session */
  const [loginState, setLoginState]     = useState(LS.RFID);
  const [currentUser, setCurrentUser]   = useState(null);
  const [pinUser, setPinUser]           = useState(null); // User der gerade PIN eingibt
  const [loginViaRfid, setLoginViaRfid] = useState(false);
  const [showPinChange, setShowPinChange] = useState(false);
  const [guestAuthUser, setGuestAuthUser] = useState(null); // Mitglied das Gastverkauf autorisiert
  const [guestSponsor, setGuestSponsor]   = useState(null); // Mitglied das Mitgliederpreise für den Gast freigibt
  const [sumupCheckoutId, setSumupCheckoutId]     = useState(null);
  const [sumupCheckoutType, setSumupCheckoutType] = useState(null); // "terminal" | "web"
  const [sumupQrImage, setSumupQrImage]           = useState(null); // base64 data URL
  const [sumupError, setSumupError]               = useState("");
  const [topupOverlay, setTopupOverlay]           = useState(false);
  const [topupCheckoutId, setTopupCheckoutId]     = useState(null);
  const [topupQrImage, setTopupQrImage]           = useState(null);
  const [topupAmount, setTopupAmount]             = useState("");
  const [topupStatus, setTopupStatus]             = useState(null); // null | "loading" | "paid" | "error"
  const topupPollRef                              = useRef(null);
  const [cart, setCart]                 = useState({});
  const cartItemsCount = Object.keys(cart).length;
  /* Jugendschutz: muss vor dem Barcode-Effekt stehen, der guestAge als Abhängigkeit liest */
  const [guestAge, setGuestAge] = useState(0);      // bestätigtes Alter des Gastes
  const [ageAsk, setAgeAsk] = useState(null);       // Produkt, für das die Bestätigung aussteht
  const [showForOther, setShowForOther] = useState(false);

  /* history */
  const [showHistory, setShowHistory]   = useState(false);
  const [history, setHistory]           = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");

  /* transaction feedback */
  const [txStatus, setTxStatus] = useState(null); // null | "loading" | "success" | "error"
  const [txMessage, setTxMessage] = useState("");
  const [txData, setTxData] = useState(null); // { total, userName, items }

  /* barcode toast */
  const [barcodeToast, setBarcodeToast] = useState(null); // null | { text, ok }
  const barcodeToastTimer = useRef(null);

  /* welcome toast */
  const [welcomeUser, setWelcomeUser] = useState(null); // null | username string
  const welcomeTimer = useRef(null);

  /* leaderboard */
  const [leaderboard, setLeaderboard] = useState([]);
  const [lbPeriod, setLbPeriod]       = useState("month");  // "month" | "alltime"

  /* offline detection */
  const [isOffline, setIsOffline] = useState(false);

  /* theme */
  const [darkMode, setDarkMode] = useState(
    () => localStorage.getItem("darkMode") !== "false"  // default dark
  );

  useEffect(() => {
    const name = settings.club_name || localStorage.getItem("clubName") || "Vereinskantine";
    document.title = `${name} – Kasse`;
    return () => { document.title = name; };
  }, [settings.club_name]);

  useEffect(() => {
    localStorage.setItem("darkMode", String(darkMode));
  }, [darkMode]);

  const T = THEMES[darkMode ? "dark" : "light"];

  // freigetraenke ist [{key, name, count}] — daraus eine schnelle Lookup-Map bauen
  const poolMap = Object.fromEntries(freigetraenke.map(p => [p.key, p.count]));
  const getPoolCount = (product) => {
    if (!product?.is_freedrink) return 0;
    try {
      const ids = JSON.parse(product.freedrink_kast_ids || "[]");
      if (ids.length > 0) return ids.reduce((s, id) => s + (poolMap["kast_" + id] || 0), 0);
    } catch {}
    return 0;
  };


  /* Shared overlay styles (computed from theme + layout) */
  const S = {
    overlay: {
      position: "fixed", inset: 0,
      background: "rgba(2,6,23,0.88)",
      display: "flex", alignItems: "center", justifyContent: "center",
      zIndex: 200,
    },
    card: {
      background: T.modalBg,
      border: `1px solid ${T.modalBorder}`,
      borderRadius: 20,
      padding: L.compact ? "24px 20px" : "40px 44px",
      display: "flex", flexDirection: "column", alignItems: "center",
      width: L.compact ? "92vw" : 460, maxWidth: "92vw",
      maxHeight: "90vh",
    },
    ghost: {
      padding: `${L.compact ? 10 : 13}px 0`, border: `1px solid ${T.modalBorder}`, borderRadius: 10,
      background: "transparent", color: T.t3,
      fontWeight: 600, fontSize: L.fontMd, cursor: "pointer",
      width: "100%",
    },
  };

  const headerBtn = {
    background: "transparent", border: `1px solid ${T.border2}`, color: T.t2,
    padding: `0 ${L.compact ? 10 : 14}px`, minHeight: 44, borderRadius: 22,
    fontSize: L.fontSm, cursor: "pointer", flexShrink: 0,
    display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
  };
  const menuItem = {
    minHeight: 48, padding: "0 14px", border: "none", borderRadius: 8,
    background: "transparent", color: T.t1, fontSize: L.fontMd, cursor: "pointer",
    display: "flex", alignItems: "center", gap: 10, textAlign: "left",
  };
  const [menuOpen, setMenuOpen] = useState(false);
  /* Beim Benutzerwechsel (auch automatisches Abmelden) Menü schließen */
  useEffect(() => { setMenuOpen(false); }, [currentUser?.id]);

  /* UI feedback */
  const [rfidMsg, setRfidMsg]           = useState("Bitte RFID-Karte scannen");
  const [guestMsg, setGuestMsg]         = useState("Mitglied bitte RFID scannen");

  /* RFID */
  const rfidBuffer      = useRef("");
  const rfidHandler     = useRef(null);
  const rfidResetTimer  = useRef(null);

  /* Inactivity */
  const inactivityTimer    = useRef(null);
  const countdownInterval  = useRef(null);
  const INACTIVITY_MS      = 3 * 60 * 1000;
  const [posCountdown, setPosCountdown] = useState(INACTIVITY_MS / 1000);

  /* Screensaver */
  const SCREENSAVER_MS = 3 * 60 * 1000;
  const [showScreensaver, setShowScreensaver] = useState(false);
  const screensaverTimer = useRef(null);
  const resetScreensaver = useCallback(() => {
    if (screensaverTimer.current) clearTimeout(screensaverTimer.current);
    setShowScreensaver(false);
    screensaverTimer.current = setTimeout(() => setShowScreensaver(true), SCREENSAVER_MS);
  }, []);
  useEffect(() => {
    const events = ["click", "touchstart", "keydown", "mousemove"];
    events.forEach(e => window.addEventListener(e, resetScreensaver, { passive: true }));
    resetScreensaver();
    return () => {
      events.forEach(e => window.removeEventListener(e, resetScreensaver));
      if (screensaverTimer.current) clearTimeout(screensaverTimer.current);
    };
  }, [resetScreensaver]);

  /* Manual lock */
  const lockManuallyOpenRef = useRef(false);
  const [lockManuallyOpen, setLockManuallyOpen] = useState(false);

  /* Kasse-Token – aus localStorage geladen, fällt auf /settings zurück (für Admin-Sessions) */
  const kasseTokenRef = useRef(localStorage.getItem("kasse_token") || "");
  const kasseHeaders = () => ({ "X-Kasse-Token": kasseTokenRef.current });
  const [kasseTokenMissing, setKasseTokenMissing] = useState(!kasseTokenRef.current);
  const [kasseTokenInput, setKasseTokenInput] = useState("");
  const [kasseTokenError, setKasseTokenError] = useState("");
  const tokenRecoveringRef = useRef(false);

  /* Alle persönlichen Fenster schließen – sonst sieht der Nächste z. B. den Verlauf des Vorgängers */
  const closeUserOverlays = () => {
    clearInterval(topupPollRef.current);
    setTopupOverlay(false); setTopupCheckoutId(null); setTopupQrImage(null); setTopupAmount(""); setTopupStatus(null);
    setShowHistory(false); setShowForOther(false); setShowPinChange(false);
    setLoginViaRfid(false); setUserFavorites([]); setBudgetStatus(null);
  };

  const resetInactivity = useCallback(() => {
    if (inactivityTimer.current)   clearTimeout(inactivityTimer.current);
    if (countdownInterval.current) clearInterval(countdownInterval.current);
    setPosCountdown(INACTIVITY_MS / 1000);
    inactivityTimer.current = setTimeout(() => {
      if (lockManuallyOpenRef.current) return; // Verwalter hat Schloss manuell geöffnet
      setLoginState(prev => {
        if (prev === LS.DONE) {
          setCurrentUser(null); setCart({}); setPinUser(null); setGuestSponsor(null);
          closeUserOverlays();
          setRfidMsg("Bitte RFID-Karte scannen");
          fetch("/lock/close", { method: "POST", headers: kasseHeaders() }).catch(() => {});
          return LS.RFID;
        }
        return prev;
      });
    }, INACTIVITY_MS);
    countdownInterval.current = setInterval(() => {
      setPosCountdown(prev => Math.max(0, prev - 1));
    }, 1000);
  }, []);

  /* ── Loaders ──────────────────────────────────────────────────────── */
  /* Kiosk läuft auf localhost → Token automatisch abrufen (kein manuelles Eintippen).
     run-kiosk.sh übergibt dafür das lokale Kiosk-Geheimnis im URL-Fragment (#ks=…). */
  const kioskSecretRef = useRef(null);
  if (kioskSecretRef.current === null) {
    const m = window.location.hash.match(/(?:^#|&)ks=([^&]+)/);
    kioskSecretRef.current = m ? decodeURIComponent(m[1]) : (sessionStorage.getItem("kiosk_secret") || "");
    if (m) {
      sessionStorage.setItem("kiosk_secret", kioskSecretRef.current);
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }
  const fetchLocalKasseToken = async () => {
    if (!kioskSecretRef.current) return "";
    try {
      const lr = await fetch("/kasse-token-local", { headers: { "X-Kiosk-Secret": kioskSecretRef.current } });
      if (!lr.ok) return "";
      const { kasse_token } = await lr.json();
      return kasse_token || "";
    } catch {
      return "";
    }
  };

  /* Gespeicherter Token wird abgelehnt (z.B. settings.json neu erzeugt) → verwerfen und neu holen */
  const recoverKasseToken = async () => {
    if (tokenRecoveringRef.current) return;
    tokenRecoveringRef.current = true;
    const rejected = kasseTokenRef.current;
    localStorage.removeItem("kasse_token");
    kasseTokenRef.current = "";
    const fresh = await fetchLocalKasseToken();
    tokenRecoveringRef.current = false;
    if (fresh && fresh !== rejected) {
      kasseTokenRef.current = fresh;
      localStorage.setItem("kasse_token", fresh);
      setKasseTokenMissing(false);
      setKasseTokenError("");
      loadUsers();
    } else {
      if (rejected) setKasseTokenError("Der gespeicherte Kassen-Token ist ungültig. Bitte neu eingeben.");
      setKasseTokenMissing(true);
    }
  };

  const loadUsers = async () => {
    try {
      const r = await fetch("/users", { headers: kasseHeaders() });
      if (r.ok) setUsers((await r.json()).sort((a, b) =>
        a.username.localeCompare(b.username, "de", { sensitivity: "base", numeric: true })));
      else if (r.status === 401) recoverKasseToken();
    } catch {}
  };

  const loadSettings = async () => {
    try {
      const r = await fetch("/settings");
      if (r.ok) {
        const data = await r.json();
        if (data.kasse_token) {
          kasseTokenRef.current = data.kasse_token;
          localStorage.setItem("kasse_token", data.kasse_token);
          setKasseTokenMissing(false);
        } else {
          const stored = localStorage.getItem("kasse_token") || "";
          if (stored) {
            kasseTokenRef.current = stored;
            setKasseTokenMissing(false);
          } else {
            const local = await fetchLocalKasseToken();
            if (local) {
              kasseTokenRef.current = local;
              localStorage.setItem("kasse_token", local);
              setKasseTokenMissing(false);
            } else {
              setKasseTokenMissing(true);
            }
          }
        }
        setSettings(data);
      }
    } catch {}
  };

  const loadFreigetraenke = async () => {
    try { const r = await fetch("/freigetraenke"); if (r.ok) setFreigetraenke(await r.json()); } catch {}
  };

  const loadProducts = async () => {
    setProductsLoading(true);
    setProductsError(false);
    try {
      const [pr, cr] = await Promise.all([fetch("/products"), fetch("/categories")]);
      if (!pr.ok || !cr.ok) { setProductsError(true); return; }
      const prods = await pr.json();
      const cats  = await cr.json();
      const grouped = {};
      cats.forEach(c => { grouped[c.name] = []; });
      prods.forEach(p => {
        if (!grouped[p.category]) grouped[p.category] = [];
        grouped[p.category].push(p);
      });
      setCategories(cats);
      setProducts(grouped);
      setActiveCat(prev => prev || cats[0]?.name || null);
      setProductsError(false);
    } catch {
      setProductsError(true);
    } finally {
      setProductsLoading(false);
    }
  };

  const loadLeaderboard = async (period = lbPeriod) => {
    try {
      const r = await fetch(`/leaderboard?period=${period}&metric=count&limit=10`);
      if (r.ok) setLeaderboard(await r.json());
      else setLeaderboard([]);
    } catch { setLeaderboard([]); }
  };

  const sendHeartbeat = () => {
    const headers = kasseHeaders();
    if (!headers["X-Kasse-Token"]) return; // Token noch nicht geladen
    fetch("/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ name: "KasseWeb" }),
    }).catch(() => {});
  };

  // Ref hält immer die aktuellsten Loader-Funktionen für den WS-Handler
  const loadersRef = useRef({});
  const lbParamsRef = useRef({ period: lbPeriod });
  useEffect(() => {
    loadersRef.current = { loadUsers, loadProducts, loadSettings, loadFreigetraenke };
  });
  useEffect(() => {
    lbParamsRef.current = { period: lbPeriod };
  }, [lbPeriod]);

  const refreshAll = async () => {
    await Promise.all([loadUsers(), loadProducts(), loadSettings(), loadFreigetraenke()]);
  };

  // Leaderboard neu laden wenn Periode oder Metrik wechselt
  useEffect(() => {
    if (settings.leaderboard_enabled) loadLeaderboard(lbPeriod);
  }, [lbPeriod, settings.leaderboard_enabled]);

  /* ── Initial load + intervals ─────────────────────────────────────── */
  useEffect(() => {
    // loadSettings zuerst, damit kasseTokenRef vor allen auth-pflichtigen Calls gesetzt ist
    loadSettings().then(() => {
      fetch("/create_guest", { method: "POST", headers: kasseHeaders() }).catch(() => {});
      loadUsers(); loadProducts(); loadFreigetraenke();
    });
    sendHeartbeat();
    const checkOnline = async () => {
      try {
        const r = await fetch("/status");
        setIsOffline(!r.ok);
      } catch {
        setIsOffline(true);
      }
    };
    checkOnline();
    const t1 = setInterval(loadUsers,        20_000);
    const t2 = setInterval(loadProducts,    120_000);
    const t3 = setInterval(loadFreigetraenke, 15_000);
    const t4 = setInterval(sendHeartbeat,    60_000);
    const t5 = setInterval(checkOnline,      15_000);
    const t6 = setInterval(() => {
      loadLeaderboard(lbParamsRef.current.period);
    }, 120_000);
    return () => {
      clearInterval(t1); clearInterval(t2); clearInterval(t3); clearInterval(t4); clearInterval(t5); clearInterval(t6);
      if (inactivityTimer.current)   clearTimeout(inactivityTimer.current);
      if (countdownInterval.current) clearInterval(countdownInterval.current);
    };
  }, []);

  /* ── Reload-Signal: BroadcastChannel (selbes Gerät) +
        Backend-Polling (geräteübergreifend, z.B. Raspberry Pi) ──────── */
  useEffect(() => {
    // BroadcastChannel für den Fall dass Admin und Kasse im selben Browser laufen
    const bc = new BroadcastChannel("kantine");
    bc.onmessage = (e) => {
      if (e.data === "reload-kasse") window.location.reload();
    };

    // Backend-Polling: funktioniert auch auf anderen Geräten
    let lastTs = null;
    const checkReload = async () => {
      try {
        const res = await fetch("/kasse/reload-signal");
        if (!res.ok) return;
        const { ts } = await res.json();
        if (lastTs === null) {
          lastTs = ts; // Initialer Wert — nicht neu laden
        } else if (ts > lastTs) {
          window.location.reload();
        }
      } catch {}
    };
    checkReload();
    const pollInterval = setInterval(checkReload, 5000);

    return () => { bc.close(); clearInterval(pollInterval); };
  }, []);

  /* ── WebSocket: Echtzeit-Updates vom Backend ──────────────────────── */
  useEffect(() => {
    let ws = null;
    let reconnectTimer = null;
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${location.host}/ws`);

      ws.onmessage = ({ data }) => {
        const { loadUsers, loadProducts, loadSettings, loadFreigetraenke } = loadersRef.current;
        if      (data === "products_changed")     loadProducts();
        else if (data === "users_changed")        loadUsers();
        else if (data === "settings_changed")     loadSettings();
        else if (data === "freigetraenke_changed") loadFreigetraenke();
        else if (data === "reload")               window.location.reload();
      };

      ws.onclose = () => {
        if (!unmounted) reconnectTimer = setTimeout(connect, 3000);
      };
    };

    connect();
    return () => {
      unmounted = true;
      clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  /* ── Inactivity listeners ─────────────────────────────────────────── */
  useEffect(() => {
    const events = ["pointerdown", "keydown"];
    events.forEach(e => window.addEventListener(e, resetInactivity));
    resetInactivity();
    return () => events.forEach(e => window.removeEventListener(e, resetInactivity));
  }, [resetInactivity]);

  /* ── RFID global key listener ─────────────────────────────────────── */
  const lastScannedCode = useRef("");
  const lastScannedAt   = useRef(0);
  const SCAN_COOLDOWN_MS = 2000;

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Enter") {
        clearTimeout(rfidResetTimer.current);
        const code = rfidBuffer.current.trim();
        rfidBuffer.current = "";
        // Das Enter am Ende eines Scans darf nicht den zuletzt angetippten Knopf auslösen
        // (sonst landet dessen Produkt ein zweites Mal im Warenkorb)
        if (code.length >= 4) e.preventDefault();
        if (!code || !rfidHandler.current) return;
        const now = Date.now();
        if (code === lastScannedCode.current && now - lastScannedAt.current < SCAN_COOLDOWN_MS) return;
        lastScannedCode.current = code;
        lastScannedAt.current = now;
        rfidHandler.current(code);
      } else if (e.key.length === 1) {
        rfidBuffer.current += e.key;
        clearTimeout(rfidResetTimer.current);
        rfidResetTimer.current = setTimeout(() => { rfidBuffer.current = ""; }, 200);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const setHandler = useCallback((fn) => { rfidHandler.current = fn; }, []);

  /* ── Admin-Capture: separater Listener, unabhängig von Login-Logik ────── */
  useEffect(() => {
    let buf = "";
    let timer = null;
    const onKey = (e) => {
      if (e.key === "Enter") {
        clearTimeout(timer);
        const code = buf.trim();
        buf = "";
        if (!code) return;
        // EAN = 8, 12 oder 13 Ziffern; alles andere (z.B. 10 Ziffern) = RFID
        const headers = { "Content-Type": "application/json", ...kasseHeaders() };
        if (/^\d{8}$|^\d{12,13}$/.test(code)) {
          fetch("/ean/submit",  { method: "POST", headers, body: JSON.stringify({ code }) }).catch(() => {});
        } else {
          fetch("/rfid/submit", { method: "POST", headers, body: JSON.stringify({ code }) }).catch(() => {});
        }
      } else if (e.key.length === 1) {
        buf += e.key;
        clearTimeout(timer);
        timer = setTimeout(() => { buf = ""; }, 300);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); clearTimeout(timer); };
  }, []);

  const showBarcodeToast = useCallback((text, ok) => {
    if (barcodeToastTimer.current) clearTimeout(barcodeToastTimer.current);
    setBarcodeToast({ text, ok });
    barcodeToastTimer.current = setTimeout(() => setBarcodeToast(null), 2000);
  }, []);

  /* ── RFID handler (login + guest) + Barcode (POS aktiv) ─────────── */
  useEffect(() => {
    const EAN_RE  = /^\d{8}$|^\d{12,13}$/;  // EAN-8, UPC-A, EAN-13

    const loginByCode = (code, onSuccess, onFail) => {
      if (EAN_RE.test(code)) { onFail("Barcode statt RFID – bitte Karte scannen"); return; }
      const user = users.find(u => String(u.rfid) === String(code));
      if (user) { onSuccess(user); } else { onFail("Unbekannte RFID"); }
    };

    if (loginState === LS.RFID) {
      setHandler((code) => {
        loginByCode(code,
          (user) => {
            if (user.pos_enabled === false) {
              setRfidMsg("Kasse für diesen Benutzer deaktiviert");
              setTimeout(() => setRfidMsg("Bitte RFID-Karte scannen"), 2500);
              return;
            }
            if (!user.kassen_pin_set) {
              setLoginViaRfid(true);
              setPinUser(user);
              setLoginState(LS.PIN);
            } else {
              setLoginViaRfid(true);
              doLogin(user);
            }
          },
          (msg) => {
            setRfidMsg(`${msg} – bitte erneut scannen`);
            setTimeout(() => setRfidMsg("Bitte RFID-Karte scannen"), 2500);
          }
        );
      });
    } else if (loginState === LS.GUEST_RFID) {
      setHandler((code) => {
        loginByCode(code,
          (user) => completeTransaction(`Kantinenkauf: Gastverkauf – Barzahlung (autorisiert durch ${user.username}) ${nowTime()}`, null, { payment: "bar" }),
          (msg) => {
            setGuestMsg(`${msg} – bitte erneut scannen`);
            setTimeout(() => setGuestMsg("Mitglied bitte RFID scannen"), 2500);
          }
        );
      });
    } else if (loginState === LS.SPONSOR_RFID) {
      setHandler((code) => {
        loginByCode(code,
          (user) => {
            if (user.pos_enabled === false) {
              setGuestMsg("Kasse für diesen Benutzer deaktiviert – bitte erneut scannen");
              setTimeout(() => setGuestMsg("Mitglied bitte RFID scannen"), 2500);
              return;
            }
            applySponsor(user);
          },
          (msg) => {
            setGuestMsg(`${msg} – bitte erneut scannen`);
            setTimeout(() => setGuestMsg("Mitglied bitte RFID scannen"), 2500);
          }
        );
      });
    } else if (loginState === LS.DONE) {
      setHandler((code) => {
        if (!EAN_RE.test(code)) {
          showBarcodeToast("RFID-Karte statt Barcode", false);
          return;
        }
        const allProducts = Object.values(products).flat();
        const found = allProducts.find(p => p.ean && String(p.ean) === String(code));
        if (!found) {
          showBarcodeToast(`EAN ${code} – Produkt nicht gefunden`, false);
          return;
        }
        if (addToCart(found, 1)) showBarcodeToast(found.name, true);
      });
    } else {
      setHandler(null);
    }
  }, [loginState, users, products, currentUser, guestSponsor, freigetraenke, guestAge]);

  /* ── SumUp: buchen und abbrechen ──────────────────────────────────── */
  const openQrRef = useRef(null); // QR-Zahlung, die noch bezahlt werden kann
  const openSales = useRef(new Map()); // unbestätigte Buchungen → Nummer für den neuen Versuch

  // Gebucht hat der Server selbst; die Kasse zeigt nur noch den Erfolg. Kein Rückgängig: nur über SumUp
  const showSumupBooked = async () => {
    setSumupCheckoutId(null);
    setLoginState(LS.DONE);
    await loadFreigetraenke();
    setTxMessage("");
    setTxData({ total, userName: currentUser?.username || "", items: [...cartItems], id: null });
    setTxStatus("success");
  };

  const sumupStatus = async (id) => {
    const res = await fetch(`/transaction/checkout/${encodeURIComponent(id)}/status`, { headers: kasseHeaders() });
    return res.ok ? (await res.json()).status : null;
  };

  const deactivateQr = async (id) => {
    try {
      const res = await fetch(`/sumup/checkout/${encodeURIComponent(id)}/deactivate`, { method: "POST", headers: kasseHeaders() });
      return res.ok ? await res.json() : { open: true };
    } catch {
      return { open: true };
    }
  };

  // Abbrechen sperrt den QR-Code bei SumUp. Hat der Gast schon bezahlt, wird stattdessen gebucht.
  const cancelQr = async (note = "") => {
    const id = openQrRef.current;
    openQrRef.current = null;
    setSumupCheckoutId(null);
    const result = id ? await deactivateQr(id) : {};
    if (result.paid) {
      if (await sumupStatus(id).catch(() => null) === "PAID") { showSumupBooked(); return; }
      setSumupError("Der Gast hat bezahlt. Die Buchung wird automatisch nachgeholt – bitte nicht erneut kassieren.");
    } else {
      setSumupError(result.open
        ? "Der QR-Code ließ sich nicht sperren. Bezahlt der Gast noch, wird das automatisch gebucht."
        : note);
    }
    setLoginState(LS.SUMUP_SELECT);
  };

  // Verlässt die Kasse die QR-Anzeige auf anderem Weg (z. B. Abmeldung), den Code trotzdem sperren
  useEffect(() => {
    if (loginState === LS.SUMUP_QR || !openQrRef.current) return;
    deactivateQr(openQrRef.current);
    openQrRef.current = null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginState]);

  /* ── SumUp polling ────────────────────────────────────────────────── */
  useEffect(() => {
    if (!sumupCheckoutId) return;
    if (loginState !== LS.SUMUP_TERMINAL && loginState !== LS.SUMUP_QR) return;

    const startTime = Date.now();
    const TIMEOUT_MS = 120_000;

    const interval = setInterval(async () => {
      if (Date.now() - startTime > TIMEOUT_MS) {
        clearInterval(interval);
        if (sumupCheckoutType === "web") { cancelQr("Zahlung abgelaufen."); return; }
        setSumupCheckoutId(null);
        setSumupError("Zahlung abgelaufen.");
        setLoginState(LS.SUMUP_SELECT);
        fetch("/sumup/terminal/terminate", { method: "POST", headers: kasseHeaders() }).catch(() => {});
        return;
      }
      try {
        const status = await sumupStatus(sumupCheckoutId);
        if (!status) return;
        // Wird der QR-Code gerade abgebrochen, entscheidet cancelQr über die Buchung
        if (sumupCheckoutType === "web" && openQrRef.current !== sumupCheckoutId) return;
        if (status === "PAID") {
          clearInterval(interval);
          openQrRef.current = null;
          showSumupBooked();
        } else if (status === "FAILED" || status === "EXPIRED") {
          clearInterval(interval);
          openQrRef.current = null;
          setSumupCheckoutId(null);
          setSumupError(status === "EXPIRED" ? "Zahlung abgelaufen." : "Zahlung fehlgeschlagen.");
          setLoginState(LS.SUMUP_SELECT);
        }
      } catch { /* Netzwerkfehler – nächster Versuch in 2,5 s */ }
    }, 2500);

    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sumupCheckoutId, loginState]);

  /* ── Session ──────────────────────────────────────────────────────── */
  const doLogin = (user) => {
    setCurrentUser(user); setCart({}); setGuestSponsor(null); setLoginState(LS.DONE);
    fetch("/lock/open", { method: "POST", headers: kasseHeaders() }).catch(() => {});
    if (welcomeTimer.current) clearTimeout(welcomeTimer.current);
    setWelcomeUser(user.username);
    welcomeTimer.current = setTimeout(() => setWelcomeUser(null), 2500);
    if (user.username !== "Gästeverkauf") {
      Promise.all([
        fetch(`/users/${user.id}/favorites`, { headers: kasseHeaders() }).then(r => r.json()),
        fetch(`/users/${user.id}/budget-status`, { headers: kasseHeaders() }).then(r => r.json()),
      ]).then(([favs, budget]) => {
        setUserFavorites(favs || []);
        setBudgetStatus(budget?.limit != null ? budget : null);
      }).catch(() => { setUserFavorites([]); setBudgetStatus(null); });
    } else {
      setUserFavorites([]);
      setBudgetStatus(null);
    }
  };

  const doLogout = useCallback(() => {
    lockManuallyOpenRef.current = false;
    setLockManuallyOpen(false);
    setCurrentUser(null); setCart({}); setPinUser(null); setGuestSponsor(null);
    closeUserOverlays();
    setLoginState(LS.RFID); setRfidMsg("Bitte RFID-Karte scannen");
    setTxStatus(null); setTxData(null); setTxMessage("");
    fetch("/lock/close", { method: "POST", headers: kasseHeaders() }).catch(() => {});
  }, []); // alle Deps sind stabile Refs oder React-State-Setter

  const openLockManually = () => {
    lockManuallyOpenRef.current = true;
    setLockManuallyOpen(true);
    if (inactivityTimer.current) clearTimeout(inactivityTimer.current);
    if (countdownInterval.current) clearInterval(countdownInterval.current);
    fetch("/lock/open", { method: "POST", headers: kasseHeaders() }).catch(() => {});
  };

  const closeLockManually = () => {
    lockManuallyOpenRef.current = false;
    setLockManuallyOpen(false);
    fetch("/lock/close", { method: "POST", headers: kasseHeaders() }).catch(() => {});
    resetInactivity();
  };

  const setGuest = () => {
    const g = users.find(u => u.username === "Gästeverkauf");
    if (g) doLogin(g);
  };

  /* ── Cart ─────────────────────────────────────────────────────────── */
  const isGuest = currentUser?.username === "Gästeverkauf";

  // guest_only: price===0 and guest_price is set (no explicit DB flag needed)
  const isGuestOnly = p => p.price === 0 && p.guest_price != null;

  // Gastpreis gilt im Gästeverkauf – außer ein Mitglied hat Mitgliederpreise freigegeben
  // (reine Gastprodukte behalten auch dann ihren Gastpreis)
  const withEffectivePrice = (product, sponsor = guestSponsor) =>
    isGuest && product.guest_price != null && (!sponsor || isGuestOnly(product))
      ? { ...product, price: product.guest_price }
      : product;

  const sponsorNote = () => guestSponsor ? ` – Mitgliederpreis (freigegeben von ${guestSponsor.username})` : "";

  const applySponsor = (user) => {
    const all = Object.values(products).flat();
    setGuestSponsor(user);
    setCart(prev => Object.fromEntries(Object.entries(prev).map(([id, entry]) => {
      const original = all.find(p => String(p.id) === String(id)) || entry.product;
      return [id, { ...entry, product: withEffectivePrice(original, user) }];
    })));
    setLoginState(LS.DONE);
  };

  const removeSponsor = () => {
    const all = Object.values(products).flat();
    setGuestSponsor(null);
    // Produkte ohne Gastpreis sind Gästen nicht freigegeben – fliegen aus dem Warenkorb
    setCart(prev => Object.fromEntries(Object.entries(prev).flatMap(([id, entry]) => {
      const original = all.find(p => String(p.id) === String(id)) || entry.product;
      if (original.guest_price == null) return [];
      return [[id, { ...entry, product: withEffectivePrice(original, null) }]];
    })));
  };

  const startSponsorAuth = () => {
    if (settings.rfid_enabled !== false) {
      setGuestMsg("Mitglied bitte RFID scannen");
      setLoginState(LS.SPONSOR_RFID);
    } else {
      setLoginState(LS.SPONSOR_MANUAL);
    }
  };

  // Jugendschutz: Mitglieder mit Geburtsdatum werden geprüft, Gäste bestätigen ihr Alter selbst
  useEffect(() => { setGuestAge(0); setAgeAsk(null); }, [currentUser?.id, cartItemsCount === 0]);

  const addToCart = (product, delta = 1, confirmedAge = guestAge) => {
    const minAge = delta > 0 ? product.min_age || 0 : 0;
    if (isGuest && minAge > confirmedAge) { setAgeAsk(product); return false; }
    if (!isGuest && minAge && currentUser?.age != null && currentUser.age < minAge) {
      showBarcodeToast(`${product.name}: erst ab ${minAge} Jahren`, false);
      return false;
    }
    setCart(prev => {
      const effectiveProd = withEffectivePrice(product);

      const current = prev[product.id] || { product: effectiveProd, qty: 0, freeQty: 0 };
      const newQty = current.qty + delta;

      if (newQty <= 0) {
        const n = { ...prev }; delete n[product.id]; return n;
      }

      let newFreeQty = current.freeQty;

      if (delta > 0 && !isGuest && product.is_freedrink) {
        // Bereits im Warenkorb reservierte Freigetränke aus denselben Pools
        const parseIds = (p) => { try { return JSON.parse(p.freedrink_kast_ids || "[]"); } catch { return []; } };
        const productIds = parseIds(product);
        const usedFree = Object.values(prev)
          .filter(({ product: p }) => {
            if (!p.is_freedrink) return false;
            const pIds = parseIds(p);
            return pIds.some(id => productIds.includes(id));
          })
          .reduce((sum, { freeQty: fq = 0 }) => sum + fq, 0);
        const poolCount = getPoolCount(product);
        const remainingFree = Math.max(0, poolCount - usedFree);
        newFreeQty = current.freeQty + Math.min(delta, remainingFree);
      } else if (delta < 0) {
        // When removing: always remove paid units first, then free
        newFreeQty = Math.min(current.freeQty, newQty);
      }

      return { ...prev, [product.id]: { product: effectiveProd, qty: newQty, freeQty: newFreeQty } };
    });
  };

  const clearCart = () => setCart({});

  const cartItems = Object.values(cart);
  const total = cartItems.reduce((s, { product, qty, freeQty = 0 }) =>
    s + product.price * (qty - freeQty), 0);

  /* ── Transaction ──────────────────────────────────────────────────── */
  const finish = () => {
    if (!cartItems.length) return;
    if (currentUser?.username === "Gästeverkauf") {
      const cashEnabled = settings.guest_cash_enabled !== false;
      if (settings.sumup_enabled && (settings.sumup_terminal_enabled || settings.sumup_checkout_enabled)) {
        setSumupError("");
        setSumupCheckoutId(null);
        setSumupQrImage(null);
        setLoginState(LS.SUMUP_SELECT);
      } else if (!cashEnabled) {
        setTxMessage("Für den Gästeverkauf ist keine Zahlungsart aktiviert – bitte in den Einstellungen freischalten.");
        setTxStatus("error");
      } else if (guestSponsor) {
        completeSponsoredCash();
      } else if (settings.rfid_enabled !== false) {
        setGuestMsg("Mitglied bitte RFID scannen");
        setLoginState(LS.GUEST_RFID);
      } else {
        setLoginState(LS.GUEST_MANUAL);
      }
    } else {
      completeTransaction(`Kantinenkauf: ${nowTime()}`);
    }
  };

  // Freigebendes Mitglied bestätigt zugleich die Barzahlung – kein zweiter Scan
  const completeSponsoredCash = () =>
    completeTransaction(`Kantinenkauf: Gastverkauf – Barzahlung zum Mitgliederpreis (freigegeben und autorisiert durch ${guestSponsor.username}) ${nowTime()}`, null, { payment: "bar" });

  const startSumupPayment = async (type) => {
    setSumupError("");
    setSumupCheckoutId(null);
    setSumupQrImage(null);
    setSumupCheckoutType(type);
    setLoginState(type === "terminal" ? LS.SUMUP_TERMINAL : LS.SUMUP_QR);
    try {
      const paymentLabel = type === "terminal" ? "SumUp Terminal" : "SumUp QR-Code";
      const comment = `Kantinenkauf: Gastverkauf – Kartenzahlung (${paymentLabel})${sponsorNote()} ${nowTime()}`;
      // Der Warenkorb geht vor dem Bezahlen an den Server, damit er auch ohne die Kasse gebucht wird
      const res = await fetch("/transaction/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...kasseHeaders() },
        body: JSON.stringify({ type, sale: saleBody(currentUser, comment, { payment: "karte" }) }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setSumupError(err.detail || "SumUp-Fehler – bitte erneut versuchen.");
        return;
      }
      const data = await res.json();
      if (type === "web") { setSumupQrImage(data.qr_image || null); openQrRef.current = data.checkout_id; }
      setSumupCheckoutId(data.checkout_id);
    } catch {
      setSumupError("Netzwerkfehler – bitte erneut versuchen.");
    }
  };

  const nowTime = () => new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  // meta: { payment: "bar" | "karte", kind: "fuer_andere" } – wird an der Buchung gespeichert
  const saleBody = (recipient, comment, meta) => ({
    user_id: recipient.id,
    total,
    items: cartItems.flatMap(({ product, qty, freeQty = 0 }) => {
      const paidQty = qty - freeQty;
      const result = [];
      if (freeQty > 0) result.push({ product_id: product.id, product_name: product.name, price: 0, amount: freeQty });
      if (paidQty > 0) result.push({ product_id: product.id, product_name: product.name, price: product.price, amount: paidQty });
      return result;
    }),
    comment,
    payment: meta.payment ?? null,
    kind: meta.kind ?? null,
    member_price_by: recipient.username === "Gästeverkauf" && guestSponsor ? guestSponsor.id : null,
  });

  const completeTransaction = async (comment = "", targetUser = null, meta = {}) => {
    const recipient = targetUser || currentUser;
    const capturedTotal = total;
    const capturedUserName = recipient?.username || "";
    const capturedItems = [...cartItems];
    let transactionId = null;

    setTxStatus("loading");
    setTxMessage("");
    const body = saleBody(recipient, comment, meta);
    // Derselbe Kauf behält bei einem neuen Versuch seine Nummer: Ging nur die Antwort verloren, bucht der Server nicht doppelt
    const saleKey = JSON.stringify([body.user_id, body.total, body.items, body.payment, body.kind]);
    let attempt = openSales.current.get(saleKey);
    if (!attempt || Date.now() - attempt.since > RETRY_WINDOW_MS) {
      attempt = { id: newClientId(), since: Date.now() };
      openSales.current.set(saleKey, attempt);
    }
    try {
      const res = await fetch("/transaction", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...kasseHeaders() },
        body: JSON.stringify({ ...body, client_id: attempt.id }),
      });
      if (!res.ok) {
        let msg = "Buchung fehlgeschlagen – bitte erneut versuchen.";
        try { const err = await res.json(); if (err?.detail) msg = err.detail; } catch {}
        setTxMessage(msg);
        setTxStatus("error");
        if (loginState === LS.GUEST_RFID || loginState === LS.GUEST_PIN) setLoginState(LS.DONE);
        return;
      }
      transactionId = (await res.json().catch(() => ({}))).transaction_id ?? null;
      openSales.current.delete(saleKey);
    } catch {
      setTxMessage("Keine Antwort vom Server. Bitte erneut bestätigen – es wird nicht doppelt gebucht.");
      setTxStatus("error");
      if (loginState === LS.GUEST_RFID || loginState === LS.GUEST_PIN) setLoginState(LS.DONE);
      return;
    }
    await loadFreigetraenke();
    setTxData({ total: capturedTotal, userName: capturedUserName, items: capturedItems, id: transactionId });
    setTxStatus("success");
  };

  /* Nimmt die eben gebuchte Buchung zurück; der Warenkorb bleibt, damit man sich korrigieren kann */
  const undoTransaction = async () => {
    const id = txData?.id;
    if (!id) return "Nichts zum Zurücknehmen.";
    try {
      const res = await fetch(`/transaction/${id}/undo`, { method: "POST", headers: kasseHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return err.detail || "Rückgängig hat nicht geklappt.";
      }
    } catch {
      return "Keine Verbindung – Rückgängig hat nicht geklappt.";
    }
    await loadFreigetraenke();
    setTxStatus(null); setTxData(null); setTxMessage("");
    return null;
  };

  const finishForOther = (recipient) => {
    setShowForOther(false);
    completeTransaction(`Kantinenkauf: Gekauft von ${currentUser.username} ${nowTime()}`, recipient, { kind: "fuer_andere" });
  };

  /* ── History ──────────────────────────────────────────────────────── */
  const openHistory = async () => {
    if (!currentUser) return;
    setShowHistory(true);
    setHistoryLoading(true);
    setHistory([]);
    setHistoryError("");
    const url = `/users/${currentUser.id}/transactions`;
    try {
      const r = await fetch(url, { headers: kasseHeaders() });
      const text = await r.text();
      if (r.ok) {
        try {
          const data = JSON.parse(text);
          setHistory(Array.isArray(data) ? data : []);
        } catch {
          setHistoryError("Der Verlauf konnte nicht geladen werden.");
        }
      } else {
        setHistoryError(`Der Verlauf konnte nicht geladen werden (Fehler ${r.status}).`);
      }
    } catch (e) {
      setHistoryError("Keine Verbindung zum Server. Versuch es noch einmal.");
    }
    setHistoryLoading(false);
  };

  /* ── Derived ──────────────────────────────────────────────────────── */
  // Categories visible for current user: guests see cats with guest_price products,
  // members see cats that have at least one non-guest-only product.
  // Gast mit Mitgliederpreis-Freigabe sieht alles (Mitglieder- und Gastprodukte).
  const isProdVisible = p => isGuest ? (!!guestSponsor || p.guest_price != null) : !isGuestOnly(p);
  const visibleCategories = categories.filter(cat => (products[cat.name] || []).some(isProdVisible));

  const activeCat = visibleCategories.find(c => c.name === activeCategory)
    || visibleCategories.find(c => c.name === categories.find(c2 => c2.name === activeCategory)?.name)
    || visibleCategories[0];
  const catColor  = activeCat?.color || "#f59e0b";
  const favIds    = new Set(userFavorites.map(f => f.id));
  const catProds  = [...(products[activeCat?.name || ""] || [])].sort((a, b) => {
    const aFav = favIds.has(a.id) ? 0 : 1;
    const bFav = favIds.has(b.id) ? 0 : 1;
    return aFav - bFav;
  });

  // Auto-switch active category when it becomes invisible for current user
  useEffect(() => {
    if (activeCat && activeCategory !== activeCat.name) {
      setActiveCat(activeCat.name);
    }
  }, [isGuest, !!guestSponsor, activeCat?.name]);

  /* ── Pagination ───────────────────────────────────────────────────── */
  const [activePage, setActivePage] = useState(0);
  useEffect(() => { setActivePage(0); }, [activeCategory]);

  const pgGap     = L.compact ? 6 : 8;
  const pgPad     = L.compact ? 6 : 10;
  const hasFreedrinksPool = !isGuest && freigetraenke.some(p => p.count > 0);
  const bannerH   = hasFreedrinksPool ? 34 : 0;
  const filteredProds = catProds.filter(isProdVisible);
  /* Bei wenigen Produkten breitere Karten: höchstens zwei Spalten */
  const pgCols    = filteredProds.length <= 4 ? Math.min(2, L.pgCols) : L.pgCols;
  const rowsFor   = h => Math.max(1, Math.floor((h - pgPad * 2 + pgGap) / (L.productRowH + pgGap)));
  const freeH     = vh - L.headerH - L.tabsH - bannerH;
  /* Die Seitenleiste braucht nur Platz, wenn ohne sie nicht alles passt */
  const needsNav  = filteredProds.length > rowsFor(freeH) * pgCols;
  const pgNavH    = needsNav ? 60 : 0;
  const pgGridH   = freeH - pgNavH;
  const pgRows    = rowsFor(pgGridH);
  const perPage   = pgRows * pgCols;
  const totalPages    = Math.max(1, Math.ceil(filteredProds.length / perPage));
  const pagedProds    = filteredProds.slice(activePage * perPage, (activePage + 1) * perPage);
  /* Freien Platz auf die Zeilen verteilen, nach oben begrenzt. Beim Blättern bleibt die Höhe gleich. */
  const usedRows  = needsNav ? pgRows : Math.max(2, Math.ceil(filteredProds.length / pgCols));
  const rowH      = Math.max(L.productRowH, Math.min(210, Math.floor((pgGridH - pgPad * 2 - (usedRows - 1) * pgGap) / usedRows)));
  const cardL     = { ...L, productRowH: rowH };

  /* ═══════════════════════════════════════════════════════════════════
     RENDER
  ═══════════════════════════════════════════════════════════════════ */
  if (kasseTokenMissing) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100dvh", background: "#0f172a" }}>
        <div style={{ background: "#1e293b", borderRadius: 16, padding: 40, maxWidth: 420, width: "100%", boxShadow: "0 8px 32px rgba(0,0,0,0.5)" }}>
          <h2 style={{ color: "#f1f5f9", margin: "0 0 8px", fontSize: 20, fontWeight: 700 }}>Kiosk einrichten</h2>
          <p style={{ color: "#94a3b8", margin: "0 0 24px", fontSize: 14 }}>
            Gib den Kassen-Token ein, um diese Kasse zu aktivieren. Du findest ihn im Admin-Bereich unter Einstellungen → Geräte.
          </p>
          {kasseTokenError && (
            <p style={{ color: "#f87171", margin: "-12px 0 16px", fontSize: 13 }}>{kasseTokenError}</p>
          )}
          <input
            type="password"
            placeholder="Kassen-Token einfügen…"
            value={kasseTokenInput}
            onChange={e => setKasseTokenInput(e.target.value)}
            style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid #334155", background: "#0f172a", color: "#f1f5f9", fontSize: 14, marginBottom: 12, boxSizing: "border-box" }}
            autoFocus
          />
          <button
            onClick={() => {
              const t = kasseTokenInput.trim();
              if (!t) return;
              kasseTokenRef.current = t;
              localStorage.setItem("kasse_token", t);
              setKasseTokenMissing(false);
              setKasseTokenError("");
              setKasseTokenInput("");
              loadUsers(); // prüft den Token – bei 401 erscheint die Eingabe erneut mit Hinweis
            }}
            style={{ width: "100%", padding: "10px 0", borderRadius: 8, background: "#3b82f6", color: "#fff", fontWeight: 700, fontSize: 15, border: "none", cursor: "pointer" }}
          >
            Aktivieren
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
    {showScreensaver && (
      <Screensaver icon={settings.screensaver_icon || "🍺"} onWake={() => { setShowScreensaver(false); resetScreensaver(); }} />
    )}
    <div style={{
      width: "100%", height: "100dvh", overflow: "hidden",
      background: T.bg, color: T.t1,
      display: "flex", flexDirection: "column",
      fontFamily: "'Segoe UI', system-ui, sans-serif",
      userSelect: "none",
      transition: "background 0.2s, color 0.2s",
    }}>

      {/* ── Header ──────────────────────────────────────────────────── */}
      <div style={{
        height: L.headerH, flexShrink: 0,
        background: T.headerBg, borderBottom: `1px solid ${T.headerBorder}`,
        display: "flex", alignItems: "center",
        padding: `0 ${L.compact ? 10 : 20}px`, gap: L.compact ? 6 : 10,
        transition: "background 0.2s, border-color 0.2s",
        overflow: "hidden",
      }}>
        <img src="/logo-icon.svg" alt="Logo" style={{ height: L.headerH - 18, width: L.headerH - 18, borderRadius: 8, flexShrink: 0 }} />
        <span style={{ fontSize: L.fontLg, fontWeight: 800, letterSpacing: -0.5, color: T.t1, flexShrink: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {settings.club_name || localStorage.getItem("clubName") || "Vereinskantine"}
        </span>
        <div style={{ flex: 1 }} />
        {currentUser && (
          <>
            <span style={{
                background: T.badgeBg, padding: `0 ${L.compact ? 8 : 14}px`,
                borderRadius: 22, fontSize: L.fontSm, color: T.t2,
                border: `1px solid ${T.border}`,
                minHeight: 44, minWidth: 0, gap: 6,
                display: "inline-flex", alignItems: "center",
              }}
            >
              <User size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{currentUser.username}</span>
            </span>
            <button onClick={openHistory} style={headerBtn}>
              Verlauf
            </button>
            {(currentUser.role === "Verwalter" || currentUser.role === "Administrator") && (
              <button
                onClick={lockManuallyOpen ? closeLockManually : openLockManually}
                aria-label={lockManuallyOpen ? "Schloss schließen" : "Schloss öffnen"}
                style={{
                  ...headerBtn,
                  background: lockManuallyOpen ? "rgba(239,68,68,0.15)" : "rgba(34,197,94,0.12)",
                  border: `1px solid ${lockManuallyOpen ? T.danger : T.ok}`,
                  color: lockManuallyOpen ? T.danger : T.ok,
                }}
              >
                {lockManuallyOpen ? <LockOpen size={18} aria-hidden="true" /> : <Lock size={18} aria-hidden="true" />}
                {!L.compact && (lockManuallyOpen ? "Schloss schließen" : "Schloss öffnen")}
              </button>
            )}
            {!lockManuallyOpen && (
              <span style={{
                fontSize: L.fontSm, padding: `0 8px`,
                minHeight: 44,
                borderRadius: 22, background: T.badgeBg,
                border: `1px solid ${T.border}`,
                color: posCountdown < 60 ? T.danger : T.t4,
                fontVariantNumeric: "tabular-nums", flexShrink: 0,
                display: "inline-flex", alignItems: "center",
              }}>
                {String(Math.floor(posCountdown / 60)).padStart(2, "0")}:{String(posCountdown % 60).padStart(2, "0")}
              </span>
            )}
            <button onClick={() => { setMenuOpen(false); doLogout(); }} style={headerBtn}>
              Abmelden
            </button>
          </>
        )}
        {/* ── Menü für seltene Aktionen ── */}
        <button
          onClick={() => setMenuOpen(o => !o)}
          aria-label="Weitere Aktionen"
          aria-expanded={menuOpen}
          style={{ ...headerBtn, width: 44, padding: 0 }}
        >
          <Ellipsis size={22} aria-hidden="true" />
        </button>
        {menuOpen && (
          <>
            <div onClick={() => setMenuOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 150 }} />
            <div style={{
              position: "fixed", top: L.headerH + 4, right: 8, zIndex: 151, minWidth: 230,
              background: T.modalBg, border: `1px solid ${T.modalBorder}`, borderRadius: 12,
              padding: 6, display: "flex", flexDirection: "column", gap: 4,
              boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
            }}>
              {currentUser?.kassen_pin_set && (
                <button onClick={() => { setMenuOpen(false); setShowPinChange(true); }} style={menuItem}>
                  <KeyRound size={20} aria-hidden="true" /> PIN ändern
                </button>
              )}
              <button onClick={() => { setMenuOpen(false); setDarkMode(d => !d); }} style={menuItem}>
                {darkMode ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
                {darkMode ? "Heller Modus" : "Dunkler Modus"}
              </button>
            </div>
          </>
        )}
        {!L.compact && (
          <span style={{ fontSize: 10, color: T.t4, opacity: 0.4, whiteSpace: "nowrap", flexShrink: 0 }}>
            Powered by VereinsKantine
          </span>
        )}
      </div>

      {/* ── Offline-Banner ──────────────────────────────────────────── */}
      {isOffline && (
        <div style={{
          background: "#7f1d1d", color: "#fca5a5",
          textAlign: "center", padding: "6px 16px",
          fontSize: 13, fontWeight: 600, flexShrink: 0,
        }}>
          Keine Verbindung zum Server – Buchungen werden nicht gespeichert!
        </div>
      )}

      {/* ── Barcode Toast ───────────────────────────────────────────── */}
      {barcodeToast && (
        <div style={{
          position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)",
          background: barcodeToast.ok ? "#166534" : "#7f1d1d",
          color: barcodeToast.ok ? "#86efac" : "#fca5a5",
          border: `1px solid ${barcodeToast.ok ? "#22c55e" : "#ef4444"}`,
          borderRadius: 10, padding: "10px 22px",
          fontSize: 15, fontWeight: 600,
          zIndex: 400, boxShadow: "0 4px 20px rgba(0,0,0,0.4)",
          animation: "tx-card-in 0.2s ease",
          whiteSpace: "nowrap",
        }}>
          {barcodeToast.ok ? "✓ " : "✕ "}{barcodeToast.text}
        </div>
      )}

      {/* ── Willkommens-Toast ────────────────────────────────────────── */}
      {welcomeUser && (
        <div style={{
          position: "fixed", top: 24, left: "50%", transform: "translateX(-50%)",
          background: "rgba(30,41,59,0.96)",
          color: "#f1f5f9",
          border: "1px solid rgba(59,130,246,0.4)",
          borderRadius: 12, padding: "14px 28px",
          fontSize: 17, fontWeight: 700,
          zIndex: 400, boxShadow: "0 4px 24px rgba(0,0,0,0.5)",
          animation: "tx-card-in 0.25s ease",
          whiteSpace: "nowrap",
          display: "flex", alignItems: "center", gap: 10,
        }}>
          <span style={{ fontSize: 22 }}>👋</span>
          <span>Willkommen, <span style={{ color: "#60a5fa" }}>{welcomeUser}</span>!</span>
        </div>
      )}

      {/* ── Body ────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>

        {/* LEFT: categories + product grid */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>

          {/* Category tabs */}
          <div style={{
            height: L.tabsH, flexShrink: 0,
            display: "flex", gap: 6, padding: `6px ${L.compact ? 8 : 12}px`,
            background: T.tabsBg,
          }}>
            {visibleCategories.map(cat => {
              const active = cat.name === (activeCat?.name || activeCategory);
              return (
                <button
                  key={cat.name}
                  onClick={() => setActiveCat(cat.name)}
                  style={{
                    flex: 1, border: "none", borderRadius: 8,
                    background: active ? cat.color : hex2rgba(cat.color, 0.18),
                    color: active ? readableOn(cat.color) : T.t1,
                    fontWeight: 700, fontSize: L.fontMd, cursor: "pointer",
                    transition: "all 0.15s",
                    boxShadow: active ? `0 0 0 2px ${cat.color}` : `inset 0 -4px 0 ${cat.color}`,
                    display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                  }}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>

          {/* Freigetränke-Banner */}
          {hasFreedrinksPool && (
            <div style={{
              height: bannerH, flexShrink: 0,
              display: "flex", alignItems: "center", gap: 8,
              padding: `0 ${L.compact ? 8 : 12}px`,
              background: "rgba(251,191,36,0.10)",
              borderBottom: "1px solid rgba(251,191,36,0.20)",
              overflow: "hidden",
            }}>
              <span style={{ fontSize: L.fontSm, color: T.warn, fontWeight: 700, whiteSpace: "nowrap" }}>🍺 Freigetränke:</span>
              {freigetraenke.map(p => (
                <span key={p.key} style={{
                  fontSize: L.fontSm, fontWeight: 700, whiteSpace: "nowrap",
                  background: p.count > 0 ? "rgba(251,191,36,0.18)" : "rgba(100,116,139,0.15)",
                  color: p.count > 0 ? T.warn : T.t4,
                  padding: "2px 10px", borderRadius: 20,
                }}>
                  {p.name} × {p.count}
                </span>
              ))}
            </div>
          )}

          {/* Product grid */}
          <div style={{
            height: pgGridH, flexShrink: 0,
            padding: `${pgPad}px`, overflow: "hidden",
            display: "grid", gridTemplateColumns: `repeat(${pgCols}, minmax(0, 1fr))`,
            gridAutoRows: rowH, gap: pgGap, alignContent: "start",
          }}>
            {productsLoading && (
              <div style={{ gridColumn: `1 / -1`, display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "#64748b", fontSize: 14 }}>
                Produkte werden geladen…
              </div>
            )}
            {!productsLoading && productsError && (
              <div style={{ gridColumn: `1 / -1`, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: 10 }}>
                <span style={{ fontSize: 14, color: "#ef4444" }}>Produkte konnten nicht geladen werden.</span>
                <button onClick={loadProducts} style={{ padding: "6px 16px", borderRadius: 8, background: "#3b82f6", color: "#fff", border: "none", fontSize: 13, cursor: "pointer" }}>
                  Erneut versuchen
                </button>
              </div>
            )}
            {!productsLoading && !productsError && pagedProds.map(prod => {
              const poolCount = getPoolCount(prod);
              const isFree = !isGuest && prod.is_freedrink && poolCount > 0;
              const qty = cart[prod.id]?.qty || 0;
              const outOfStock = prod.stock != null && prod.stock === 0;
              return (
                <ProductCard
                  key={prod.id}
                  product={prod}
                  qty={qty}
                  color={catColor}
                  isFree={isFree}
                  isGuest={isGuest}
                  memberPrice={!!guestSponsor}
                  isFavorite={!isGuest && favIds.has(prod.id)}
                  T={T} L={cardL}
                  onAdd={outOfStock ? undefined : () => addToCart(prod, 1)}
                  onRemove={() => addToCart(prod, -1)}
                  outOfStock={outOfStock}
                />
              );
            })}
            {!productsLoading && !productsError && filteredProds.length === 0 && (
              <div style={{ gridColumn: "1 / -1", color: T.t4, textAlign: "center", marginTop: 40, fontSize: 15 }}>
                Keine Produkte in dieser Kategorie
              </div>
            )}
          </div>

          {/* Page navigation */}
          {needsNav && <div style={{
            height: pgNavH, flexShrink: 0,
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: `0 ${pgPad}px`,
            borderTop: `1px solid ${totalPages > 1 ? T.border : "transparent"}`,
            background: T.tabsBg,
          }}>
            <button
              onClick={() => setActivePage(p => Math.max(0, p - 1))}
              disabled={activePage === 0}
              style={{
                width: 52, height: 52, border: "none", borderRadius: 10,
                background: activePage === 0 || totalPages <= 1 ? "transparent" : T.btnBg,
                color: activePage === 0 || totalPages <= 1 ? T.t5 : T.t2,
                fontSize: 28, cursor: activePage === 0 || totalPages <= 1 ? "default" : "pointer",
                display: "flex", alignItems: "center", justifyContent: "center",
              }}
            >‹</button>

            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {totalPages > 1 && (totalPages <= 7
                ? Array.from({ length: totalPages }, (_, i) => (
                    <button key={i} onClick={() => setActivePage(i)} aria-label={`Seite ${i + 1}`}
                      style={{ height: 44, minWidth: 32, padding: "0 4px", border: "none", background: "transparent",
                        display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                      <span style={{
                        width: i === activePage ? 24 : 10, height: 10, borderRadius: 5, transition: "all 0.2s",
                        background: i === activePage ? catColor : T.border2,
                      }} />
                    </button>
                  ))
                : <span style={{ fontSize: 13, color: T.t3, fontVariantNumeric: "tabular-nums" }}>
                    {activePage + 1} / {totalPages}
                  </span>
              )}
            </div>

            <button
              onClick={() => setActivePage(p => Math.min(totalPages - 1, p + 1))}
              disabled={activePage >= totalPages - 1}
              style={{
                width: 52, height: 52, border: "none", borderRadius: 10,
                background: activePage >= totalPages - 1 || totalPages <= 1 ? "transparent" : T.btnBg,
                color: activePage >= totalPages - 1 || totalPages <= 1 ? T.t5 : T.t2,
                fontSize: 28, cursor: activePage >= totalPages - 1 || totalPages <= 1 ? "default" : "pointer",
                display: "flex", alignItems: "center", justifyContent: "center",
              }}
            >›</button>
          </div>}
        </div>

        {/* RIGHT: cart */}
        <div style={{
          width: L.cartW, flexShrink: 0,
          display: "flex", flexDirection: "column",
          background: T.cartBg, borderLeft: `1px solid ${T.border}`,
          transition: "background 0.2s",
        }}>
          {/* Cart header */}
          <div style={{ padding: L.compactH ? "7px 12px 6px" : "14px 16px 12px", borderBottom: `1px solid ${T.border}` }}>
            <div style={{ fontWeight: 700, fontSize: L.compactH ? 15 : 17, color: T.t2 }}>Warenkorb</div>
            {currentUser && !L.compactH && (
              <div style={{ color: T.t4, fontSize: 13, marginTop: 2 }}>
                {currentUser.username}
              </div>
            )}
          </div>

          {/* Cart items */}
          <div {...cartScroll} style={{ ...scrollStyle(T), flex: 1, padding: "6px 0" }}>
            {cartItems.length === 0 ? (
              <div style={{ color: T.t4, fontSize: 15, textAlign: "center", marginTop: 24 }}>
                Leer
              </div>
            ) : (
              cartItems.map(({ product, qty, freeQty = 0 }) => {
                const paidQty = qty - freeQty;
                const lineTotal = product.price * paidQty;
                return (
                  <div key={product.id} style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    padding: L.compactH ? "5px 10px" : "8px 16px", borderBottom: `1px solid ${T.border}`, fontSize: L.compactH ? 14 : 15,
                  }}>
                    <div>
                      <div style={{ color: T.t2, fontWeight: 500 }}>{product.name}</div>
                      <div style={{ color: T.t4, fontSize: L.compactH ? 13 : 14 }}>
                        {freeQty > 0 && paidQty > 0 ? (
                          <>
                            <span style={{ color: T.ok, fontWeight: 700 }}>×{freeQty} FREI 🍺</span>
                            {" + "}
                            <span>×{paidQty} · {formatEuro(product.price)}</span>
                          </>
                        ) : freeQty > 0 ? (
                          <>×{qty} · <span style={{ color: T.ok, fontWeight: 700 }}>FREI 🍺</span></>
                        ) : (
                          `×${qty} · ${formatEuro(product.price)}`
                        )}
                      </div>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: L.compactH ? 14 : 16, color: paidQty === 0 ? T.ok : T.t2, whiteSpace: "nowrap", paddingLeft: 8 }}>
                      {formatEuro(lineTotal)}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Guthaben-Anzeige */}
          {settings.balance_enabled && currentUser && !isGuest && currentUser.balance !== undefined && currentUser.balance !== null && (
            <div style={{
              padding: L.compactH ? "4px 10px" : "8px 16px", borderTop: `1px solid ${T.border}`,
              display: "flex", flexWrap: "wrap", gap: "2px 8px", justifyContent: "space-between", alignItems: "center",
              background: currentUser.balance < 0 ? "rgba(220,38,38,0.08)" : "rgba(22,163,74,0.08)",
            }}>
              <span style={{ color: currentUser.balance < 0 ? T.danger : T.ok, fontSize: L.compactH ? 13 : 15, fontWeight: 600 }}>Guthaben</span>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
                <span style={{ fontWeight: 700, fontSize: L.compactH ? 15 : 17, color: currentUser.balance < 0 ? T.danger : T.ok, whiteSpace: "nowrap" }}>
                  {formatEuro(currentUser.balance)}
                </span>
                {settings.sumup_enabled && (
                  <button
                    type="button"
                    onClick={() => { setTopupAmount(""); setTopupQrImage(null); setTopupCheckoutId(null); setTopupStatus(null); setTopupOverlay(true); }}
                    style={{
                      fontSize: 13, padding: "0 10px", minHeight: 44, borderRadius: 8,
                      background: "rgba(99,102,241,0.15)", border: "1px solid rgba(99,102,241,0.4)",
                      color: T.link, cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap",
                    }}
                  >+ Aufladen</button>
                )}
              </div>
            </div>
          )}

          {/* Warnung: Warenkorb überschreitet Guthaben */}
          {settings.balance_enabled && currentUser && !isGuest && currentUser.balance !== undefined && currentUser.balance !== null && (() => {
            const cartTotal = Object.values(cart).reduce((s, e) => s + e.product.price * e.qty, 0);
            if (cartTotal === 0 || cartTotal <= (currentUser.balance || 0)) return null;
            const deficit = cartTotal - (currentUser.balance || 0);
            return (
              <div style={{
                padding: L.compactH ? "4px 10px" : "8px 16px", borderTop: `1px solid ${T.border}`,
                display: "flex", justifyContent: "space-between", alignItems: "center",
                background: "rgba(234,179,8,0.10)",
              }}>
                <span style={{ color: T.warn, fontSize: L.compactH ? 13 : 15, fontWeight: 600 }}>⚠ Überziehung</span>
                <span style={{ fontWeight: 700, fontSize: L.compactH ? 15 : 17, color: T.warn }}>
                  {formatEuro(-deficit)}
                </span>
              </div>
            );
          })()}

          {/* Budget-Limit-Anzeige (nur wenn Guthaben aktiv und Warenkorb Budget überschreitet) */}
          {settings.balance_enabled && currentUser && !isGuest && budgetStatus && (() => {
            const cartTotal = Object.values(cart).reduce((s, e) => s + e.product.price * e.qty, 0);
            const warn = budgetStatus.remaining - cartTotal < 0;
            if (!warn) return null;
            return (
              <div style={{
                padding: L.compactH ? "4px 10px" : "8px 16px", borderTop: `1px solid ${T.border}`,
                display: "flex", justifyContent: "space-between", alignItems: "center",
                background: "rgba(220,38,38,0.08)",
              }}>
                <span style={{ color: T.danger, fontSize: L.compactH ? 13 : 15, fontWeight: 600 }}>Budget</span>
                <span style={{ fontWeight: 700, fontSize: L.compactH ? 13 : 15, color: T.danger }}>
                  {formatEuro(budgetStatus.remaining)} / {formatEuro(budgetStatus.limit)}
                </span>
              </div>
            );
          })()}

          {/* Gästeverkauf zu Mitgliederpreisen */}
          {isGuest && guestSponsor && (
            <div style={{
              padding: L.compactH ? "4px 10px" : "8px 16px", borderTop: `1px solid ${T.border}`,
              display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8,
              background: "rgba(59,130,246,0.10)",
            }}>
              <span style={{ color: T.link, fontSize: L.compactH ? 13 : 15, fontWeight: 600, lineHeight: 1.25, minWidth: 0, overflowWrap: "anywhere" }}>
                Mitgliederpreis – freigegeben von {guestSponsor.username}
              </span>
              <button
                type="button"
                onClick={removeSponsor}
                title="Freigabe aufheben"
                aria-label="Freigabe aufheben"
                style={{ flexShrink: 0, width: 44, height: 44, border: "none", background: "transparent", color: T.link, cursor: "pointer", padding: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
              ><X size={20} aria-hidden="true" /></button>
            </div>
          )}

          {/* Total */}
          <div style={{
            padding: L.compactH ? "6px 10px" : "12px 16px", borderTop: `1px solid ${T.border}`,
            display: "flex", justifyContent: "space-between", alignItems: "baseline",
          }}>
            <span style={{ color: T.t3, fontSize: L.compactH ? 14 : 16 }}>Gesamt</span>
            <span style={{ fontWeight: 800, fontSize: L.compactH ? 20 : 26, color: T.ok, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
              {formatEuro(total)}
            </span>
          </div>

          {/* Action buttons */}
          <div style={{ padding: L.compactH ? "0 8px 8px" : "0 12px 14px", display: "flex", flexDirection: "column", gap: L.compactH ? 5 : 8, flexShrink: 0 }}>
            {currentUser && !isGuest && cartItems.length > 0 && (
              <button
                onClick={() => setShowForOther(true)}
                style={{
                  height: 44, flexShrink: 0, padding: "0 8px", border: `1px solid ${T.link}`, borderRadius: 8,
                  background: "transparent", color: T.link,
                  fontWeight: 600, fontSize: L.compactH ? 13 : 15, cursor: "pointer",
                  whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                }}
              >
                Für andere kaufen
              </button>
            )}
            {isGuest && !guestSponsor && settings.guest_member_price_enabled && (
              <button
                onClick={startSponsorAuth}
                style={{
                  height: 44, flexShrink: 0, padding: "0 8px", border: `1px solid ${T.link}`, borderRadius: 8,
                  background: "transparent", color: T.link,
                  fontWeight: 600, fontSize: L.compactH ? 13 : 15, cursor: "pointer",
                  whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                }}
              >
                Zu Mitgliederpreisen
              </button>
            )}
            <button
              onClick={clearCart}
              disabled={cartItems.length === 0}
              style={{
                height: L.compactH ? 44 : 48, flexShrink: 0, padding: "0 8px", border: `1px solid ${T.border}`, borderRadius: L.compactH ? 8 : 10,
                background: "transparent",
                color: cartItems.length > 0 ? T.danger : T.t5,
                fontWeight: 700, fontSize: L.compactH ? 14 : 15,
                cursor: cartItems.length > 0 ? "pointer" : "default",
                transition: "all 0.15s",
              }}
            >
              Warenkorb leeren
            </button>
            <button
              onClick={finish}
              disabled={cartItems.length === 0}
              style={{
                height: L.compactH ? 52 : 62, flexShrink: 0, border: "none", borderRadius: L.compactH ? 8 : 10,
                background: cartItems.length > 0
                  ? "#15803d"
                  : T.emptyBg,
                color: cartItems.length > 0 ? "#fff" : T.t5,
                fontWeight: 800, fontSize: L.compactH ? 17 : 20,
                cursor: cartItems.length > 0 ? "pointer" : "default",
                transition: "all 0.15s", letterSpacing: 0.3,
              }}
            >
              {cartItems.length > 0 ? "✓ Bezahlen" : "Bezahlen"}
            </button>
          </div>
        </div>
      </div>

      {/* ── Overlays ────────────────────────────────────────────────── */}
      {loginState === LS.RFID && (
        <LoginOverlay
          S={S} T={T} L={L}
          message={rfidMsg}
          rfidEnabled={settings.rfid_enabled !== false}
          guestEnabled={!!settings.guest_enabled}
          clubName={settings.club_name}
          onManual={() => setLoginState(LS.MANUAL)}
          onGuest={setGuest}
          leaderboard={settings.leaderboard_enabled ? leaderboard : null}
          lbPeriod={lbPeriod}
          onLbPeriod={setLbPeriod}
        />
      )}
      {loginState === LS.MANUAL && (
        <ManualSelectOverlay
          S={S} T={T} L={L}
          users={users}
          onSelect={(u) => { setPinUser(u); setLoginState(LS.PIN); }}
          onBack={() => setLoginState(LS.RFID)}
          showBack={true}
        />
      )}
      {loginState === LS.PIN && pinUser && (
        <PinOverlay
          S={S} T={T} L={L}
          user={pinUser}
          kasseToken={kasseTokenRef.current}
          onSuccess={() => { loadUsers(); doLogin(pinUser); setPinUser(null); }}
          onBack={() => { setPinUser(null); setLoginViaRfid(false); setLoginState(loginViaRfid ? LS.RFID : LS.MANUAL); }}
        />
      )}
      {showPinChange && currentUser && (
        <PinChangeOverlay
          S={S} T={T} L={L}
          user={currentUser}
          kasseToken={kasseTokenRef.current}
          onSuccess={() => setShowPinChange(false)}
          onBack={() => setShowPinChange(false)}
        />
      )}
      {showForOther && (
        <ForOtherOverlay
          S={S} T={T} L={L}
          users={users}
          currentUser={currentUser}
          onSelect={finishForOther}
          onBack={() => setShowForOther(false)}
        />
      )}
      {loginState === LS.GUEST_RFID && (
        <GuestRfidOverlay
          S={S} T={T} L={L}
          message={guestMsg}
          onCancel={() => setLoginState(LS.DONE)}
        />
      )}
      {loginState === LS.SPONSOR_RFID && (
        <GuestRfidOverlay
          S={S} T={T} L={L}
          title="Mitgliederpreis freigeben"
          message={guestMsg}
          onManual={() => setLoginState(LS.SPONSOR_MANUAL)}
          onCancel={() => setLoginState(LS.DONE)}
        />
      )}
      {loginState === LS.SPONSOR_MANUAL && (
        <ManualSelectOverlay
          S={S} T={T} L={L}
          users={users}
          onSelect={(u) => { setGuestAuthUser(u); setLoginState(LS.SPONSOR_PIN); }}
          onBack={() => setLoginState(LS.DONE)}
          showBack={true}
        />
      )}
      {loginState === LS.SPONSOR_PIN && guestAuthUser && (
        <PinOverlay
          S={S} T={T} L={L}
          user={guestAuthUser}
          kasseToken={kasseTokenRef.current}
          onSuccess={() => {
            loadUsers();
            applySponsor(guestAuthUser);
            setGuestAuthUser(null);
          }}
          onBack={() => { setGuestAuthUser(null); setLoginState(LS.SPONSOR_MANUAL); }}
        />
      )}
      {loginState === LS.GUEST_MANUAL && (
        <ManualSelectOverlay
          S={S}
          T={T}
          users={users}
          onSelect={(u) => { setGuestAuthUser(u); setLoginState(LS.GUEST_PIN); }}
          onBack={() => setLoginState(LS.DONE)}
          showBack={true}
        />
      )}
      {loginState === LS.GUEST_PIN && guestAuthUser && (
        <PinOverlay
          S={S} T={T} L={L}
          user={guestAuthUser}
          kasseToken={kasseTokenRef.current}
          onSuccess={() => {
            loadUsers();
            completeTransaction(`Kantinenkauf: Gastverkauf – Barzahlung (autorisiert durch ${guestAuthUser.username}) ${nowTime()}`, null, { payment: "bar" });
            setGuestAuthUser(null);
          }}
          onBack={() => { setGuestAuthUser(null); setLoginState(LS.GUEST_MANUAL); }}
        />
      )}
      {loginState === LS.SUMUP_SELECT && (
        <SumupSelectOverlay
          S={S} T={T} L={L}
          total={total}
          terminalEnabled={!!settings.sumup_terminal_enabled}
          checkoutEnabled={!!settings.sumup_checkout_enabled}
          cashEnabled={settings.guest_cash_enabled !== false}
          rfidEnabled={settings.rfid_enabled !== false}
          error={sumupError}
          onMemberAuth={() => {
            if (guestSponsor) {
              completeSponsoredCash();
            } else if (settings.rfid_enabled !== false) {
              setGuestMsg("Mitglied bitte RFID scannen");
              setLoginState(LS.GUEST_RFID);
            } else {
              setLoginState(LS.GUEST_MANUAL);
            }
          }}
          onTerminal={() => startSumupPayment("terminal")}
          onQr={() => startSumupPayment("web")}
          onCancel={() => setLoginState(LS.DONE)}
        />
      )}
      {loginState === LS.SUMUP_TERMINAL && (
        <SumupTerminalOverlay
          S={S} T={T} L={L}
          total={total}
          loading={!sumupCheckoutId}
          error={sumupError}
          onCancel={() => {
            fetch("/sumup/terminal/terminate", { method: "POST", headers: kasseHeaders() }).catch(() => {});
            setSumupCheckoutId(null); setSumupError(""); setLoginState(LS.SUMUP_SELECT);
          }}
        />
      )}
      {loginState === LS.SUMUP_QR && (
        <SumupQrOverlay
          S={S} T={T} L={L}
          total={total}
          qrImage={sumupQrImage}
          error={sumupError}
          onCancel={() => cancelQr()}
        />
      )}
      {topupOverlay && (
        <TopupOverlay
          S={S} T={T} L={L}
          user={currentUser}
          amount={topupAmount}
          onAmountChange={setTopupAmount}
          qrImage={topupQrImage}
          status={topupStatus}
          onStart={async () => {
            const amt = parseFloat(topupAmount);
            if (!amt || amt < 1) return;
            setTopupStatus("loading");
            let d;
            try {
              const r = await fetch("/sumup/topup/create", {
                method: "POST",
                headers: { ...kasseHeaders(), "Content-Type": "application/json" },
                body: JSON.stringify({ amount: amt, user_id: currentUser.id }),
              });
              if (!r.ok) { setTopupStatus("error"); return; }
              d = await r.json();
            } catch { setTopupStatus("error"); return; }
            setTopupCheckoutId(d.checkout_id);
            setTopupQrImage(d.qr_image);
            setTopupStatus(null);
            topupPollRef.current = setInterval(async () => {
              try {
                const sr = await fetch(`/sumup/topup/${d.checkout_id}/status`, { headers: kasseHeaders() });
                if (!sr.ok) return;
                const sd = await sr.json();
                if (sd.status === "PAID") {
                  clearInterval(topupPollRef.current);
                  setTopupStatus("paid");
                  loadUsers();
                } else if (sd.status === "FAILED" || sd.status === "EXPIRED") {
                  clearInterval(topupPollRef.current);
                  setTopupStatus("error");
                }
              } catch {}
            }, 2000);
          }}
          onClose={() => {
            clearInterval(topupPollRef.current);
            setTopupOverlay(false);
            setTopupCheckoutId(null);
            setTopupQrImage(null);
            setTopupAmount("");
            setTopupStatus(null);
          }}
        />
      )}
      {ageAsk && (
        <div role="dialog" aria-modal="true" aria-label="Altersbestätigung" style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: T.cartBg, color: T.t2, border: `1px solid ${T.border}`, borderRadius: 16, padding: 24, maxWidth: 420, textAlign: "center" }}>
            <p style={{ fontSize: 22, fontWeight: 700, margin: "0 0 8px" }}>{ageAsk.name}: ab {ageAsk.min_age} Jahren</p>
            <p style={{ fontSize: 17, margin: "0 0 20px" }}>Bist du mindestens {ageAsk.min_age} Jahre alt?</p>
            <div style={{ display: "flex", gap: 12 }}>
              <button type="button" onClick={() => setAgeAsk(null)} style={{ flex: 1, minHeight: 56, borderRadius: 10, border: `1px solid ${T.border}`, background: "transparent", color: T.t2, fontSize: 18, cursor: "pointer" }}>Nein</button>
              <button type="button" onClick={() => { setGuestAge(ageAsk.min_age); addToCart(ageAsk, 1, ageAsk.min_age); setAgeAsk(null); }} style={{ flex: 1, minHeight: 56, borderRadius: 10, border: "none", background: "#16a34a", color: "#fff", fontSize: 18, fontWeight: 700, cursor: "pointer" }}>Ja</button>
            </div>
          </div>
        </div>
      )}
      {txStatus && (
        <TxFeedbackOverlay
          status={txStatus}
          message={txMessage}
          total={txData?.total}
          userName={txData?.userName}
          items={txData?.items}
          onUndo={txData?.id ? undoTransaction : null}
          onRetry={() => setTxStatus(null)}
          onDismiss={doLogout}
        />
      )}
      {showHistory && (
        <HistoryOverlay
          S={S} T={T} L={L}
          history={history}
          loading={historyLoading}
          error={historyError}
          onClose={() => setShowHistory(false)}
        />
      )}
    </div>
    </>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   SCREENSAVER
═══════════════════════════════════════════════════════════════════════ */
const SCREENSAVER_ICON_COUNT = 10;

function Screensaver({ onWake, icon = "🍺" }) {
  const [time, setTime] = useState(new Date());
  const iconsData = useRef(
    Array.from({ length: SCREENSAVER_ICON_COUNT }, () => ({
      x: Math.random() * (window.innerWidth - 80),
      y: Math.random() * (window.innerHeight - 80),
      dx: (Math.random() > 0.5 ? 1 : -1) * (0.6 + Math.random() * 1.0),
      dy: (Math.random() > 0.5 ? 1 : -1) * (0.6 + Math.random() * 1.0),
      size: 32 + Math.floor(Math.random() * 36),
      opacity: 0.25 + Math.random() * 0.45,
    }))
  );
  const iconEls = useRef([]);

  useEffect(() => {
    const clock = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(clock);
  }, []);

  useEffect(() => {
    let raf;
    const tick = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      iconsData.current.forEach((icon, i) => {
        icon.x += icon.dx;
        icon.y += icon.dy;
        if (icon.x <= 0)              { icon.x = 0;              icon.dx =  Math.abs(icon.dx); }
        if (icon.x >= vw - icon.size) { icon.x = vw - icon.size; icon.dx = -Math.abs(icon.dx); }
        if (icon.y <= 0)              { icon.y = 0;              icon.dy =  Math.abs(icon.dy); }
        if (icon.y >= vh - icon.size) { icon.y = vh - icon.size; icon.dy = -Math.abs(icon.dy); }
        const el = iconEls.current[i];
        if (el) el.style.transform = `translate(${icon.x}px, ${icon.y}px)`;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const h = String(time.getHours()).padStart(2, "0");
  const m = String(time.getMinutes()).padStart(2, "0");
  const s = String(time.getSeconds()).padStart(2, "0");
  const dateStr = time.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });

  return (
    <div
      onClick={e => { e.stopPropagation(); onWake(); }}
      onTouchStart={e => { e.stopPropagation(); onWake(); }}
      style={{ position: "fixed", inset: 0, zIndex: 500, background: "#020617", overflow: "hidden", cursor: "none", userSelect: "none" }}
    >
      {iconsData.current.map((d, i) => (
        <div key={i} ref={el => { iconEls.current[i] = el; }}
          style={{ position: "absolute", top: 0, left: 0, fontSize: d.size, opacity: d.opacity, transform: `translate(${d.x}px, ${d.y}px)`, pointerEvents: "none", lineHeight: 1 }}
        >{icon}</div>
      ))}
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
        <div style={{ fontSize: "clamp(56px, 18vw, 128px)", fontWeight: 800, color: "#f1f5f9", letterSpacing: "-0.03em", fontVariantNumeric: "tabular-nums", textShadow: "0 0 80px rgba(59,130,246,0.5)", lineHeight: 1 }}>
          {h}:{m}
        </div>
        <div style={{ fontSize: "clamp(18px, 4vw, 36px)", fontWeight: 300, color: "#94a3b8", fontVariantNumeric: "tabular-nums", marginTop: 8 }}>:{s}</div>
        <div style={{ fontSize: "clamp(12px, 2.5vw, 18px)", color: "#94a3b8", marginTop: 16, fontWeight: 500 }}>{dateStr}</div>
      </div>
      <div style={{ position: "absolute", bottom: 16, right: 20, pointerEvents: "none", opacity: 0.18 }}>
        <span style={{ fontSize: 13, color: "#f1f5f9", fontWeight: 500, letterSpacing: "0.02em" }}>Powered by VereinsKantine</span>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   TRANSACTION FEEDBACK OVERLAY
═══════════════════════════════════════════════════════════════════════ */
const TX_DISMISS_MS = 5000;

function TxFeedbackOverlay({ status, message, total, userName, items, onUndo, onRetry, onDismiss }) {
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState("");

  useEffect(() => {
    if (status !== "success" || undoing) return;
    const t = setTimeout(onDismiss, TX_DISMISS_MS);
    return () => clearTimeout(t);
  }, [status, onDismiss, undoing]);

  const undo = async () => {
    setUndoing(true);
    setUndoError("");
    const problem = await onUndo();
    if (problem) { setUndoing(false); setUndoError(problem); }
  };

  const overlayBg =
    status === "success" ? "rgba(0,18,6,0.96)" :
    status === "error"   ? "rgba(18,0,0,0.96)" :
                           "rgba(2,6,23,0.92)";

  return (
    <div style={{
      position: "fixed", inset: 0,
      background: overlayBg,
      display: "flex", alignItems: "center", justifyContent: "center",
      zIndex: 300,
      animation: "tx-overlay-in 0.22s ease",
    }}>
      <div style={{
        display: "flex", flexDirection: "column", alignItems: "center",
        animation: "tx-card-in 0.38s cubic-bezier(0.34,1.56,0.64,1)",
        textAlign: "center",
        padding: "0 32px",
        maxWidth: 400, width: "100%",
      }}>

        {/* ── LOADING ── */}
        {status === "loading" && (
          <>
            <div style={{
              width: 80, height: 80, borderRadius: "50%",
              border: "4px solid rgba(59,130,246,0.2)",
              borderTop: "4px solid #3b82f6",
              animation: "spin 0.85s linear infinite",
              marginBottom: 28,
            }} />
            <p style={{ color: "#94a3b8", fontSize: 18, margin: 0, fontWeight: 500, letterSpacing: 0.2 }}>
              Buchung wird verarbeitet…
            </p>
          </>
        )}

        {/* ── SUCCESS ── */}
        {status === "success" && (
          <>
            <div style={{
              width: 100, height: 100, borderRadius: "50%",
              background: "rgba(34,197,94,0.12)",
              border: "3px solid #22c55e",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 48, lineHeight: 1, color: "#22c55e",
              marginBottom: 28,
              animation: "tx-icon-pop 0.48s cubic-bezier(0.34,1.56,0.64,1)",
              boxShadow: "0 0 40px rgba(34,197,94,0.2)",
            }}>✓</div>

            <h2 style={{ color: "#f1f5f9", fontSize: 26, fontWeight: 800, margin: "0 0 6px", letterSpacing: -0.5 }}>
              Buchung erfolgreich!
            </h2>

            <div style={{ color: "#22c55e", fontSize: 44, fontWeight: 900, margin: "0 0 6px", letterSpacing: -1 }}>
              {formatEuro(total)}
            </div>

            <p style={{ color: "#94a3b8", fontSize: 16, margin: "0 0 20px", fontWeight: 500 }}>
              {userName}
            </p>

            {/* Mini-Quittung */}
            {items && items.length > 0 && (
              <div style={{
                width: "100%", background: "rgba(255,255,255,0.04)",
                border: "1px solid rgba(34,197,94,0.15)",
                borderRadius: 12, padding: "10px 16px",
                marginBottom: 24,
                display: "flex", flexDirection: "column", gap: 4,
              }}>
                {items.slice(0, 4).map(({ product, qty }, i) => (
                  <div key={product.id} style={{
                    display: "flex", justifyContent: "space-between",
                    fontSize: 15, color: "#94a3b8",
                    animation: `tx-item-in 0.25s ease ${i * 60}ms both`,
                  }}>
                    <span style={{ color: "#e2e8f0" }}>
                      {qty > 1 && <span style={{ color: "#94a3b8", marginRight: 4 }}>×{qty}</span>}
                      {product.name}
                    </span>
                    <span style={{ color: product.price === 0 ? "#4ade80" : "#cbd5e1", fontWeight: 600 }}>
                      {product.price === 0 ? "FREI" : formatEuro(product.price * qty)}
                    </span>
                  </div>
                ))}
                {items.length > 4 && (
                  <div style={{ fontSize: 13, color: "#94a3b8", textAlign: "center", marginTop: 2 }}>
                    +{items.length - 4} weitere
                  </div>
                )}
              </div>
            )}

            {/* Progress bar */}
            <div style={{
              width: 180, height: 3, borderRadius: 99,
              background: "rgba(34,197,94,0.15)", overflow: "hidden",
            }}>
              <div style={{
                height: "100%", background: "#22c55e", borderRadius: 99,
                animation: `tx-progress-drain ${TX_DISMISS_MS}ms linear forwards`,
              }} />
            </div>

            {onUndo && (
              <button
                type="button"
                onClick={undo}
                disabled={undoing}
                style={{
                  marginTop: 22, minHeight: 56, padding: "0 28px", borderRadius: 12,
                  background: "transparent", border: "1.5px solid rgba(148,163,184,0.5)", color: "#e2e8f0",
                  fontSize: 17, fontWeight: 600, cursor: undoing ? "wait" : "pointer",
                }}
              >
                {undoing ? "Wird zurückgenommen…" : "Rückgängig"}
              </button>
            )}
            {undoError && <p role="alert" style={{ color: "#fca5a5", fontSize: 14, margin: "10px 0 0" }}>{undoError}</p>}
          </>
        )}

        {/* ── ERROR ── */}
        {status === "error" && (
          <>
            <div style={{
              width: 90, height: 90, borderRadius: "50%",
              background: "rgba(239,68,68,0.1)",
              border: "3px solid #ef4444",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 40, lineHeight: 1, color: "#ef4444",
              marginBottom: 24,
              animation: "tx-icon-pop 0.42s cubic-bezier(0.34,1.56,0.64,1)",
              boxShadow: "0 0 36px rgba(239,68,68,0.15)",
            }}>✕</div>

            <h2 style={{ color: "#f1f5f9", fontSize: 22, fontWeight: 700, margin: "0 0 10px" }}>
              Buchung fehlgeschlagen
            </h2>
            <p style={{ color: "#cbd5e1", fontSize: 16, margin: "0 0 32px", lineHeight: 1.6, maxWidth: 300 }}>
              {message}
            </p>

            <div style={{ display: "flex", gap: 10, width: "100%" }}>
              <button
                onClick={onRetry}
                style={{
                  flex: 1, height: 52, borderRadius: 12,
                  background: "linear-gradient(135deg,#ef4444,#dc2626)",
                  border: "none", color: "#fff",
                  fontWeight: 700, fontSize: 15, cursor: "pointer", lineHeight: 1.2,
                  boxShadow: "0 4px 16px rgba(239,68,68,0.3)",
                }}
              >
                Zurück zum Warenkorb
              </button>
              <button
                onClick={onDismiss}
                style={{
                  flex: 1, height: 52, borderRadius: 12,
                  background: "transparent", border: "1px solid #475569",
                  color: "#cbd5e1", fontWeight: 600, fontSize: 15, cursor: "pointer",
                }}
              >
                Abmelden
              </button>
            </div>
          </>
        )}

      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   PRODUCT CARD
═══════════════════════════════════════════════════════════════════════ */
function ProductCard({ product, qty, color, isFree, isGuest, memberPrice, isFavorite, T, L, onAdd, onRemove, outOfStock }) {
  const active = qty > 0;
  const displayColor = isFree ? "#22c55e" : color;
  const rowH = L?.productRowH ?? 106;
  const btnSize = Math.round(Math.max(44, Math.min(60, rowH * 0.36)));
  const btnFontSize = Math.round(btnSize * 0.48);
  const cardPad = rowH < 116 ? 8 : 10;
  const nameFontSize = Math.max(15, Math.min(24, Math.round(rowH * 0.135)));
  const priceFontSize = Math.max(14, Math.min(19, Math.round(rowH * 0.115)));
  const hasBg = !!product.image_url;

  // Textfarben: bei Hintergrundbild immer hell, sonst Theme-abhängig
  const nameColor = hasBg ? "#f1f5f9" : T.t2;
  const priceColor = hasBg ? "rgba(255,255,255,0.80)" : T.t3;
  const strikeColor = hasBg ? "rgba(255,255,255,0.45)" : T.t4;

  return (
    /* Die ganze Karte legt in den Warenkorb. Tastatur und Screenreader nutzen den Plus-Button. */
    <div onClick={onAdd} style={{
      cursor: onAdd ? "pointer" : "default",
      position: "relative",
      border: `1.5px solid ${outOfStock ? "#ef444440" : active ? displayColor : isFree ? "rgba(34,197,94,0.4)" : T.border}`,
      borderRadius: 12,
      display: "flex", flexDirection: "column",
      padding: `${cardPad}px 12px`, transition: "all 0.15s",
      opacity: outOfStock ? 0.5 : 1,
      overflow: "hidden",
      background: hasBg ? "transparent" : outOfStock ? T.cardBg : active ? hex2rgba(displayColor, 0.12) : T.cardBg,
    }}>

      {/* Hintergrundbild + Gradient-Overlay */}
      {hasBg && (
        <>
          <div style={{
            position: "absolute", inset: 0,
            backgroundImage: `url(${product.image_url})`,
            backgroundSize: "contain", backgroundPosition: "center", backgroundRepeat: "no-repeat",
            opacity: 0.55,
          }} />
          <div style={{
            position: "absolute", inset: 0,
            background: active
              ? `linear-gradient(135deg, ${hex2rgba(displayColor, 0.45)} 0%, rgba(0,0,0,0.45) 100%)`
              : "linear-gradient(135deg, rgba(0,0,0,0.20) 0%, rgba(0,0,0,0.45) 100%)",
          }} />
        </>
      )}

      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", justifyContent: "flex-start" }}>
        <div style={{
          fontWeight: 700, fontSize: nameFontSize, color: nameColor,
          whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
          display: "flex", alignItems: "center", gap: 4,
          textShadow: hasBg ? "0 1px 3px rgba(0,0,0,0.6)" : "none",
        }}>
          {isFavorite && <span style={{ color: "#fbbf24", fontSize: nameFontSize - 2, flexShrink: 0 }}>★</span>}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{product.name}</span>
          {product.min_age > 0 && <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 700, border: "1px solid currentColor", borderRadius: 6, padding: "0 5px", marginLeft: 6 }}>ab {product.min_age}</span>}
        </div>
        <div style={{ fontSize: priceFontSize, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textShadow: hasBg ? "0 1px 3px rgba(0,0,0,0.6)" : "none" }}>
          {isFree ? (
            <>
              <span style={{ color: strikeColor, textDecoration: "line-through", marginRight: 6 }}>{formatEuro(product.price)}</span>
              <span style={{ background: "#14532d", color: "#4ade80", fontSize: priceFontSize - 1, fontWeight: 800, padding: "1px 5px", borderRadius: 6 }}>FREI 🍺</span>
            </>
          ) : isGuest && product.guest_price != null && (!memberPrice || product.price === 0) ? (
            <span style={{ color: priceColor }}>{formatEuro(product.guest_price)}</span>
          ) : (
            <span style={{ color: priceColor }}>
              {formatEuro(product.price)}
              {product.is_kast && <span style={{ color: hasBg ? "#fbbf24" : T.warn, marginLeft: 5, fontSize: priceFontSize - 1 }}>🍺 +{product.kast_drinks}</span>}
            </span>
          )}
        </div>
      </div>

      <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 6, marginTop: 6, flexShrink: 0 }}>
        <button
          onClick={e => { e.stopPropagation(); onRemove(); }}
          aria-label={`${product.name} entfernen`}
          style={{
            width: btnSize, height: btnSize, border: "none",
            background: hasBg ? "rgba(0,0,0,0.35)" : T.minusBg(active, displayColor),
            color: hasBg ? (active ? displayColor : "rgba(255,255,255,0.7)") : T.minusClr(active, displayColor),
            borderRadius: 8, fontSize: btnFontSize, cursor: "pointer",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontWeight: 700, transition: "all 0.1s", flexShrink: 0,
            backdropFilter: hasBg ? "blur(4px)" : "none",
          }}
        >−</button>
        <div style={{ flex: 1 }} />
        <div style={{ position: "relative", flexShrink: 0 }}>
          <button
            onClick={e => { e.stopPropagation(); onAdd?.(); }}
            aria-label={`${product.name} hinzufügen`}
            disabled={!onAdd}
            style={{
              width: btnSize, height: btnSize, border: "none",
              background: onAdd ? displayColor : (hasBg ? "rgba(0,0,0,0.35)" : "#94a3b8"), color: onAdd ? readableOn(displayColor) : "#fff",
              borderRadius: 8, fontSize: btnFontSize, cursor: onAdd ? "pointer" : "not-allowed",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontWeight: 700, transition: "all 0.1s",
              backdropFilter: hasBg ? "blur(4px)" : "none",
            }}
          >+</button>
          {active && (
            <span style={{
              position: "absolute", top: -7, right: -7,
              background: "#fff", color: "#0f172a",
              fontSize: 13, fontWeight: 800,
              width: 22, height: 22, borderRadius: "50%",
              display: "flex", alignItems: "center", justifyContent: "center",
              boxShadow: "0 1px 4px rgba(0,0,0,0.4)",
              pointerEvents: "none",
            }}>{qty}</span>
          )}
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   LOGIN OVERLAY
═══════════════════════════════════════════════════════════════════════ */
const LB_MEDALS = ["🥇", "🥈", "🥉"];
const LB_TITLES = ["Kantinenkönig", "Vizemeister", "Bronzemedaillist"];

const LB_COLORS = ["#f59e0b", "#94a3b8", "#b45309"];

function LeaderboardStrip({ T, entries, period, onPeriod }) {
  if (!entries || entries.length === 0) return null;

  const btnStyle = (active) => ({
    padding: "0 12px", minHeight: 40, borderRadius: 8, border: "none", cursor: "pointer",
    fontWeight: 600, fontSize: 13,
    background: active ? "#3b82f6" : "rgba(255,255,255,0.08)",
    color: active ? "#fff" : T.t4,
    transition: "all 0.15s",
  });

  return (
    <div style={{
      position: "absolute", bottom: 0, left: 0, right: 0,
      borderTop: `1px solid ${T.modalBorder}`,
      background: T.headerBg,
      padding: "12px 32px",
      display: "flex", alignItems: "center", gap: 20,
    }}>
      {/* Label + Toggle */}
      <div style={{ flexShrink: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: T.t3 }}>
          🏆 Bestenliste
        </span>
        <div style={{ display: "flex", gap: 3 }}>
          <button style={btnStyle(period === "month")}   onClick={() => onPeriod("month")}>Monat</button>
          <button style={btnStyle(period === "alltime")} onClick={() => onPeriod("alltime")}>Allzeit</button>
        </div>
      </div>

      <div style={{ width: 1, height: 36, background: T.modalBorder, flexShrink: 0 }} />

      {/* Entries */}
      <div style={{ display: "flex", gap: 12, overflowX: "auto", flex: 1, alignItems: "center" }}>
        {entries.map((entry, i) => {
          const isTop3 = i < 3;
          return (
            <div key={entry.username} style={{
              display: "flex", alignItems: "center", gap: 6,
              padding: "5px 12px", borderRadius: 8, flexShrink: 0,
              background: isTop3 ? `rgba(${["251,191,36","148,163,184","205,127,50"][i]},0.10)` : "transparent",
              border: `1px solid ${isTop3 ? `rgba(${["251,191,36","148,163,184","205,127,50"][i]},0.25)` : "transparent"}`,
            }}>
              <span style={{ fontSize: isTop3 ? 16 : 12, lineHeight: 1 }}>
                {isTop3 ? LB_MEDALS[i] : `#${i + 1}`}
              </span>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: T.t1, whiteSpace: "nowrap" }}>
                  {entry.username}
                </div>
                {isTop3 && (
                  <div style={{ fontSize: 9, fontWeight: 600, color: LB_COLORS[i] }}>
                    {LB_TITLES[i]}
                  </div>
                )}
              </div>
              <span style={{ fontSize: 13, fontWeight: 800, color: isTop3 ? LB_COLORS[i] : T.t3, marginLeft: 2 }}>
                {entry.count}×
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function fullScreenStyle(S, T) {
  return { ...S.overlay, background: T.bg, flexDirection: "column", padding: 16 };
}

function LoginOverlay({ S, T, L, message, rfidEnabled, guestEnabled, clubName, onManual, onGuest,
                        leaderboard, lbPeriod, onLbPeriod }) {
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const isError = message !== "Bitte RFID-Karte scannen";
  const showLb = leaderboard && leaderboard.length > 0;
  const compact = L?.compact;

  const inner = (
    <>
      <img src="/logo-icon.svg" alt="Logo" style={{ height: compact ? 48 : 72, width: compact ? 48 : 72, borderRadius: compact ? 12 : 16, marginBottom: compact ? 8 : 12 }} />
      <h1 style={{ margin: "0 0 4px", fontSize: compact ? L.fontLg : 24, fontWeight: 800, color: T.t1, textAlign: "center" }}>
        {clubName || localStorage.getItem("clubName") || "Vereinskantine"}
      </h1>
      {rfidEnabled ? (
        <>
          <p style={{ color: isError ? "#ef4444" : T.t4, fontSize: compact ? L.fontSm : 15, margin: `0 0 ${compact ? 16 : 28}px`, transition: "color 0.3s", textAlign: "center" }}>
            {message}
          </p>
          <div style={{
            width: compact ? 56 : 72, height: compact ? 56 : 72, borderRadius: "50%",
            border: `3px solid ${isError ? "#ef4444" : "#3b82f6"}`,
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: compact ? 24 : 30, marginBottom: compact ? 20 : 32,
            animation: "kasse-pulse 1.8s ease-in-out infinite",
            transition: "border-color 0.3s",
          }}><Nfc size={compact ? 28 : 36} color={T.t2} aria-hidden="true" /></div>
        </>
      ) : (
        <p style={{ color: T.t4, fontSize: compact ? L.fontSm : 15, margin: `0 0 ${compact ? 28 : 40}px`, textAlign: "center" }}>
          Bitte mit PIN anmelden
        </p>
      )}
      <div style={{ display: "flex", gap: 12, width: "100%", maxWidth: 520 }}>
        <button onClick={onManual} style={rfidEnabled
          ? { ...S.ghost, flex: 1, color: T.t1, minHeight: 56 }
          : { ...S.ghost, flex: 1, background: "#1d4ed8", border: "1px solid #1d4ed8", color: "#fff", fontWeight: 700, minHeight: 56 }}>Mit PIN anmelden</button>
        {guestEnabled && (
          <button onClick={onGuest} style={{ ...S.ghost, flex: 1, color: T.t1, minHeight: 56 }}>Gästeverkauf</button>
        )}
      </div>
      <div style={{ marginTop: compact ? 16 : 24, fontSize: 11, color: T.t4, opacity: 0.45, textAlign: "center" }}>
        Powered by VereinsKantine
      </div>
    </>
  );

  if (compact) {
    return (
      <div ref={ref} tabIndex={-1} style={{ ...fullScreenStyle(S, T), alignItems: "center", justifyContent: "center", outline: "none", paddingBottom: showLb ? 80 : 20 }}>
        {inner}
        {showLb && <LeaderboardStrip T={T} entries={leaderboard} period={lbPeriod} onPeriod={onLbPeriod} />}
      </div>
    );
  }

  return (
    <div ref={ref} tabIndex={-1} style={{ ...S.overlay, outline: "none", flexDirection: "column", alignItems: "center", justifyContent: "center", paddingBottom: showLb ? 80 : 0 }}>
      <div style={S.card}>{inner}</div>
      {showLb && <LeaderboardStrip T={T} entries={leaderboard} period={lbPeriod} onPeriod={onLbPeriod} />}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   MANUAL SELECT OVERLAY
═══════════════════════════════════════════════════════════════════════ */
/* Gemeinsame Benutzerliste mit Suche, Bildschirmtastatur und Wisch-Scroll */
function UserPicker({ S, T, L, users, title, subtitle, autoFocus, onSelect, footer }) {
  const [search, setSearch] = useState("");
  const [kbOpen, setKbOpen] = useState(false);
  const dragScroll = useDragScroll();
  const filtered = users.filter(u => u.username.toLowerCase().includes(search.toLowerCase()));
  const compact = L?.compact;

  /* Bei neuer Suche wieder oben anfangen */
  useEffect(() => {
    if (dragScroll.ref.current) dragScroll.ref.current.scrollTop = 0;
  }, [search]);

  const userBtnStyle = {
    padding: compact ? "14px 16px" : "13px 16px",
    border: `1px solid ${T.border}`,
    borderRadius: 10, background: T.btnBg,
    color: T.t2, fontWeight: 600, fontSize: compact ? L.fontMd : 15,
    cursor: "pointer", textAlign: "left", transition: "background 0.1s",
    width: "100%", flexShrink: 0, userSelect: "none",
  };

  return (
    <>
      {/* Bei offener Tastatur zählt jeder Pixel für die Liste */}
      {!kbOpen && (
        <h2 style={{ margin: subtitle ? "0 0 4px" : "0 0 12px", fontSize: compact ? L.fontLg : 20, fontWeight: 700, color: T.t2, alignSelf: "flex-start" }}>
          {title}
        </h2>
      )}
      {!kbOpen && subtitle}
      <input
        placeholder="Suchen …"
        value={search}
        inputMode="none"
        autoFocus={autoFocus}
        onChange={e => setSearch(e.target.value)}
        /* Erst beim Klick öffnen: bei pointerdown rutscht die Liste unter den Finger
           und das Loslassen wählt auf Touch-Geräten einen Benutzer aus */
        onClick={() => setKbOpen(true)}
        style={{
          width: "100%", padding: "10px 14px", flexShrink: 0,
          background: T.inputBg, border: `1px solid ${kbOpen ? T.t4 : T.modalBorder}`,
          borderRadius: 8, color: T.t2, fontSize: compact ? L.fontMd : 15,
          marginBottom: 10, outline: "none",
        }}
      />
      <div {...dragScroll} style={{ ...scrollStyle(T), width: "100%", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        {filtered.map(u => (
          <button key={u.id} onClick={() => onSelect(u)} style={userBtnStyle}
            onMouseEnter={e => e.currentTarget.style.background = T.btnHover}
            onMouseLeave={e => e.currentTarget.style.background = T.btnBg}
          >{u.username}</button>
        ))}
        {filtered.length === 0 && (
          <div style={{ color: T.t4, textAlign: "center", fontSize: 14, padding: 20 }}>Keine Benutzer gefunden</div>
        )}
      </div>
      {kbOpen ? (
        <TouchKeyboard
          T={T}
          onKey={k => setSearch(s => s + k)}
          onBackspace={() => setSearch(s => s.slice(0, -1))}
          onClear={() => setSearch("")}
          onClose={() => setKbOpen(false)}
        />
      ) : footer}
    </>
  );
}

function ManualSelectOverlay({ S, T, L, users, onSelect, onBack, showBack = true }) {
  const compact = L?.compact;
  const content = (
    <UserPicker
      S={S} T={T} L={L}
      title="Benutzer auswählen"
      users={users.filter(u => u.username !== "Gästeverkauf" && u.pos_enabled !== false)}
      onSelect={onSelect}
      footer={showBack && <button onClick={onBack} style={{ ...S.ghost, marginTop: 12, flexShrink: 0 }}>← Zurück</button>}
    />
  );

  if (compact) {
    return (
      <div style={{ ...fullScreenStyle(S, T), justifyContent: "flex-start" }}>
        {content}
      </div>
    );
  }

  return (
    <div style={S.overlay}>
      <div style={{ ...S.card, width: 500, maxHeight: "82vh", padding: "28px 28px" }}>{content}</div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   PIN OVERLAY
═══════════════════════════════════════════════════════════════════════ */
// Unterhalb dieser Höhe (z. B. 7"-Display mit 1024×600) rückt der PIN-Dialog zusammen
const PIN_SHORT_H = 700;

function numpadStyle(T, L) {
  const vh = window.innerHeight;
  // Abgezogen wird alles um das Tastenfeld herum (Titel, Punkte, Zurück-Knopf, Ränder)
  const btnH = L?.compact
    ? Math.max(44, Math.min(96, Math.floor((vh - 260) / 4.5)))   // hochkant am Tablet nicht in die Länge ziehen
    : Math.max(44, Math.min(58, (vh * 0.9 - (vh < PIN_SHORT_H ? 250 : 360)) / 4));
  const fontSize = L?.compact
    ? Math.max(20, Math.min(32, btnH * 0.45))
    : Math.max(16, Math.min(22, btnH * 0.38));
  const gap = L?.compact ? 8 : 10;
  const btnStyle = {
    height: btnH, fontSize, fontWeight: 700,
    // das globale Button-Padding würde die Ziffern in niedrigen Tasten nach unten schieben
    padding: 0, lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center",
    background: T.btnBg, border: `1px solid ${T.modalBorder}`,
    borderRadius: 12, color: T.t1, cursor: "pointer", minWidth: 0,
  };
  return {
    btn: btnStyle,
    del: { ...btnStyle, color: "#ef4444", fontSize: Math.max(18, fontSize * 0.9) },
    grid: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)",
            gap, width: L?.compact ? "min(240px, calc(100vw - 32px))" : "100%", marginBottom: gap },
  };
}

function PinOverlay({ S, T, L, user, kasseToken, onSuccess, onBack }) {
  const PIN_LEN = 4;
  const [pin, setPin]         = useState("");
  const [confirm, setConfirm] = useState("");

  const initialPhase = user.kassen_pin_set ? "enter" : "set";
  const [phase, setPhase]     = useState(initialPhase);
  const [error, setError]     = useState("");

  const handleDigit = (d) => {
    setError("");
    if (phase === "set") {
      const next = (pin + d).slice(0, PIN_LEN);
      setPin(next);
      if (next.length === PIN_LEN) setPhase("confirm");
    } else if (phase === "confirm") {
      const next = (confirm + d).slice(0, PIN_LEN);
      setConfirm(next);
      if (next.length === PIN_LEN) {
        if (next === pin) {
          fetch("/kasse/set-pin", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Kasse-Token": kasseToken || "" },
            body: JSON.stringify({ user_id: user.id, pin: next }),
          }).then(r => {
            if (r.ok) onSuccess();
            else setError("PIN konnte nicht gespeichert werden.");
          }).catch(() => setError("Netzwerkfehler."));
        } else {
          setError("PINs stimmen nicht überein. Versuch es noch einmal.");
          setPin(""); setConfirm(""); setPhase("set");
        }
      }
    } else {
      const next = (pin + d).slice(0, PIN_LEN);
      setPin(next);
      if (next.length === PIN_LEN) {
        fetch("/kasse/verify-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kasse-Token": kasseToken || "" },
          body: JSON.stringify({ user_id: user.id, pin: next }),
        }).then(r => {
          if (r.ok) onSuccess();
          else { setError("Falscher PIN."); setPin(""); }
        }).catch(() => { setError("Netzwerkfehler."); setPin(""); });
      }
    }
  };

  const handleDelete = () => {
    setError("");
    if (phase === "confirm") setConfirm(c => c.slice(0, -1));
    else setPin(p => p.slice(0, -1));
  };

  const currentLen = phase === "confirm" ? confirm.length : pin.length;

  const title = phase === "set"
    ? "PIN festlegen"
    : phase === "confirm"
    ? "PIN bestätigen"
    : "PIN eingeben";

  const subtitle = phase === "set"
    ? "Wähle einen 4-stelligen PIN für die Kasse"
    : phase === "confirm"
    ? "PIN zur Bestätigung wiederholen"
    : `Willkommen, ${user.username}`;

  const NP = numpadStyle(T, L);
  const dotSize = L?.compact ? 16 : 18;
  const compact = L?.compact;
  const short = window.innerHeight < PIN_SHORT_H;

  const pinDots = (
    <div style={{ display: "flex", gap: compact ? 12 : 14, marginBottom: compact || short ? 12 : 28 }}>
      {Array.from({ length: PIN_LEN }).map((_, i) => (
        <div key={i} style={{
          width: dotSize, height: dotSize, borderRadius: "50%",
          background: i < currentLen ? "#3b82f6" : "transparent",
          border: `2px solid ${i < currentLen ? "#3b82f6" : "#475569"}`,
          transition: "all 0.1s",
        }} />
      ))}
    </div>
  );

  const numpad = (
    <div style={NP.grid}>
      {[1,2,3,4,5,6,7,8,9].map(d => (
        <button key={d} onClick={() => handleDigit(String(d))} style={NP.btn}>{d}</button>
      ))}
      <div />
      <button onClick={() => handleDigit("0")} style={NP.btn}>0</button>
      <button onClick={handleDelete} style={NP.del}>⌫</button>
    </div>
  );

  if (compact) {
    return (
      <div style={{ ...S.overlay, background: T.bg, flexDirection: "column", justifyContent: "center", gap: window.innerHeight > 700 ? 40 : 8, padding: "12px 16px" }}>
        <div style={{ textAlign: "center" }}>
          <LockKeyhole size={24} color={T.t3} aria-hidden="true" style={{ display: "block", margin: "0 auto 4px" }} />
          <h2 style={{ margin: "0 0 2px", fontSize: L.fontLg, fontWeight: 800, color: T.t1 }}>{title}</h2>
          <p style={{ margin: 0, fontSize: L.fontSm, color: error ? "#ef4444" : T.t4 }}>{error || subtitle}</p>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 0 }}>
          {pinDots}
          {numpad}
          <button onClick={onBack} style={{ ...S.ghost, marginTop: 8 }}>← Zurück</button>
        </div>
      </div>
    );
  }

  return (
    <div style={S.overlay}>
      <div style={{ ...S.card, width: 340, ...(short && { padding: "16px 28px", maxHeight: "96vh", overflowY: "auto" }) }}>
        {!short && <LockKeyhole size={40} color={T.t3} aria-hidden="true" style={{ marginBottom: 8, flexShrink: 0 }} />}
        <h2 style={{ margin: "0 0 4px", fontSize: 20, fontWeight: 700, color: T.t1 }}>{title}</h2>
        <p style={{ margin: short ? "0 0 12px" : "0 0 24px", fontSize: 14, color: error ? "#ef4444" : T.t4, textAlign: "center" }}>
          {error || subtitle}
        </p>
        {pinDots}
        {numpad}
        <button onClick={onBack} style={{ ...S.ghost }}>← Zurück</button>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   FOR OTHER OVERLAY
═══════════════════════════════════════════════════════════════════════ */
/* ═══════════════════════════════════════════════════════════════════════
   PIN CHANGE OVERLAY
═══════════════════════════════════════════════════════════════════════ */
function PinChangeOverlay({ S, T, L, user, kasseToken, onSuccess, onBack }) {
  const PIN_LEN = 4;
  const [phase, setPhase] = useState("current"); // "current"|"new"|"confirm"
  const [current, setCurrent] = useState("");
  const [newPin, setNewPin]   = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError]     = useState("");
  const [success, setSuccess] = useState(false);

  const handleDigit = (d) => {
    setError("");
    if (phase === "current") {
      const next = (current + d).slice(0, PIN_LEN);
      setCurrent(next);
      if (next.length === PIN_LEN) setPhase("new");
    } else if (phase === "new") {
      const next = (newPin + d).slice(0, PIN_LEN);
      setNewPin(next);
      if (next.length === PIN_LEN) setPhase("confirm");
    } else {
      const next = (confirm + d).slice(0, PIN_LEN);
      setConfirm(next);
      if (next.length === PIN_LEN) {
        if (next !== newPin) {
          setError("PINs stimmen nicht überein.");
          setNewPin(""); setConfirm(""); setPhase("new");
          return;
        }
        fetch("/kasse/change-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kasse-Token": kasseToken || "" },
          body: JSON.stringify({ user_id: user.id, current_pin: current, new_pin: next }),
        }).then(r => {
          if (r.ok) { setSuccess(true); setTimeout(onSuccess, 2200); }
          else r.json().then(e => { setError(e.detail || "Fehler."); setCurrent(""); setNewPin(""); setConfirm(""); setPhase("current"); });
        }).catch(() => { setError("Netzwerkfehler."); setCurrent(""); setNewPin(""); setConfirm(""); setPhase("current"); });
      }
    }
  };

  const handleDelete = () => {
    setError("");
    if (phase === "current") setCurrent(c => c.slice(0, -1));
    else if (phase === "new") setNewPin(p => p.slice(0, -1));
    else setConfirm(c => c.slice(0, -1));
  };

  const currentLen = phase === "current" ? current.length : phase === "new" ? newPin.length : confirm.length;
  const title    = phase === "current" ? "Aktuellen PIN eingeben" : phase === "new" ? "Neuen PIN wählen" : "Neuen PIN bestätigen";
  const subtitle = phase === "current" ? "Zur Sicherheit zuerst den alten PIN eingeben" : phase === "new" ? "Wähle einen neuen 4-stelligen PIN" : "Neuen PIN zur Bestätigung wiederholen";

  const NP = numpadStyle(T, L);
  const compact = L?.compact;
  const dotSize = compact ? 16 : 18;
  const short = window.innerHeight < PIN_SHORT_H;

  const pinDots = (
    <div style={{ display: "flex", gap: compact ? 12 : 14, marginBottom: compact || short ? 12 : 28 }}>
      {Array.from({ length: PIN_LEN }).map((_, i) => (
        <div key={i} style={{
          width: dotSize, height: dotSize, borderRadius: "50%",
          background: i < currentLen ? "#3b82f6" : "transparent",
          border: `2px solid ${i < currentLen ? "#3b82f6" : "#475569"}`,
          transition: "all 0.1s",
        }} />
      ))}
    </div>
  );

  if (success) {
    return (
      <div style={{
        position: "fixed", inset: 0, zIndex: 300,
        background: "rgba(0,18,6,0.96)",
        display: "flex", alignItems: "center", justifyContent: "center",
        animation: "tx-overlay-in 0.22s ease",
      }}>
        <div style={{
          display: "flex", flexDirection: "column", alignItems: "center",
          textAlign: "center", padding: "0 32px",
          animation: "tx-card-in 0.38s cubic-bezier(0.34,1.56,0.64,1)",
        }}>
          <div style={{
            width: 100, height: 100, borderRadius: "50%",
            background: "rgba(34,197,94,0.12)", border: "3px solid #22c55e",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 48, color: "#22c55e", marginBottom: 28,
            animation: "tx-icon-pop 0.48s cubic-bezier(0.34,1.56,0.64,1)",
            boxShadow: "0 0 40px rgba(34,197,94,0.2)",
          }}>✓</div>
          <h2 style={{ color: "#f1f5f9", fontSize: 26, fontWeight: 800, margin: "0 0 8px", letterSpacing: -0.5 }}>PIN geändert!</h2>
          <p style={{ color: "#475569", fontSize: 15, margin: "0 0 28px", fontWeight: 500 }}>Dein neuer PIN ist aktiv.</p>
          <div style={{ width: 180, height: 3, borderRadius: 99, background: "rgba(34,197,94,0.15)", overflow: "hidden" }}>
            <div style={{ height: "100%", background: "#22c55e", borderRadius: 99, animation: "tx-progress-drain 2200ms linear forwards" }} />
          </div>
        </div>
      </div>
    );
  }

  if (compact) {
    return (
      <div style={{ ...S.overlay, background: T.bg, flexDirection: "column", justifyContent: "center", gap: window.innerHeight > 700 ? 40 : 8, padding: "12px 16px" }}>
        <div style={{ textAlign: "center" }}>
          <KeyRound size={24} color={T.t3} aria-hidden="true" style={{ display: "block", margin: "0 auto 4px" }} />
          <h2 style={{ margin: "0 0 2px", fontSize: L.fontLg, fontWeight: 800, color: T.t1 }}>{title}</h2>
          <p style={{ margin: 0, fontSize: L.fontSm, color: error ? "#ef4444" : T.t4 }}>{error || subtitle}</p>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          {pinDots}
          <div style={NP.grid}>
            {[1,2,3,4,5,6,7,8,9].map(d => (
              <button key={d} onClick={() => handleDigit(String(d))} style={NP.btn}>{d}</button>
            ))}
            <div />
            <button onClick={() => handleDigit("0")} style={NP.btn}>0</button>
            <button onClick={handleDelete} style={NP.del}>⌫</button>
          </div>
          <button onClick={onBack} style={{ ...S.ghost, marginTop: 8 }}>Abbrechen</button>
        </div>
      </div>
    );
  }

  return (
    <div style={S.overlay}>
      <div style={{ ...S.card, width: 340, ...(short && { padding: "16px 28px", maxHeight: "96vh", overflowY: "auto" }) }}>
        {!short && <KeyRound size={40} color={T.t3} aria-hidden="true" style={{ marginBottom: 8, flexShrink: 0 }} />}
        <h2 style={{ margin: "0 0 4px", fontSize: 20, fontWeight: 700, color: T.t1 }}>{title}</h2>
        <p style={{ margin: short ? "0 0 12px" : "0 0 24px", fontSize: 14, color: error ? "#ef4444" : T.t4, textAlign: "center" }}>
          {error || subtitle}
        </p>
        {pinDots}
        <div style={NP.grid}>
          {[1,2,3,4,5,6,7,8,9].map(d => (
            <button key={d} onClick={() => handleDigit(String(d))} style={NP.btn}>{d}</button>
          ))}
          <div />
          <button onClick={() => handleDigit("0")} style={NP.btn}>0</button>
          <button onClick={handleDelete} style={NP.del}>⌫</button>
        </div>
        <button onClick={onBack} style={{ ...S.ghost }}>Abbrechen</button>
      </div>
    </div>
  );
}

function ForOtherOverlay({ S, T, L, users, currentUser, onSelect, onBack }) {
  const compact = L?.compact;
  const content = (
    <UserPicker
      S={S} T={T} L={L}
      title="Für wen kaufen?"
      subtitle={!compact && <p style={{ margin: "0 0 14px", fontSize: 13, color: T.t4, alignSelf: "flex-start" }}>Transaktion wird unter dem gewählten Mitglied verbucht.<br />Im Kaufprotokoll wird vermerkt, wer den Kauf ausgelöst hat.</p>}
      autoFocus
      users={users.filter(u => u.username !== "Gästeverkauf" && u.pos_enabled !== false && u.id !== currentUser?.id)}
      onSelect={onSelect}
      footer={<button onClick={onBack} style={{ ...S.ghost, marginTop: 12, flexShrink: 0 }}>← Abbrechen</button>}
    />
  );
  return compact
    ? <div style={{ ...fullScreenStyle(S, T), justifyContent: "flex-start" }}>{content}</div>
    : <div style={S.overlay}><div style={{ ...S.card, width: 500, maxHeight: "82vh", padding: "28px 28px" }}>{content}</div></div>;
}

/* ═══════════════════════════════════════════════════════════════════════
   GUEST RFID OVERLAY
═══════════════════════════════════════════════════════════════════════ */
function GuestRfidOverlay({ S, T, L, title = "Gastverkauf autorisieren", message, onManual, onCancel }) {
  const isError = message !== "Mitglied bitte RFID scannen";
  const compact = L?.compact;
  const containerStyle = compact ? { ...fullScreenStyle(S, T), alignItems: "center", justifyContent: "center" } : S.overlay;
  const inner = compact ? null : S.card;
  const content = (
    <>
      <Nfc size={compact ? 36 : 44} color={T.t3} aria-hidden="true" style={{ marginBottom: 8, flexShrink: 0 }} />
      <h2 style={{ margin: "0 0 6px", fontSize: compact ? L.fontLg : 20, color: T.t1, textAlign: "center" }}>{title}</h2>
      <p style={{ color: isError ? "#ef4444" : T.t4, fontSize: compact ? L.fontSm : 15, marginBottom: compact ? 20 : 28, textAlign: "center" }}>{message}</p>
      <div style={{
        width: compact ? 56 : 64, height: compact ? 56 : 64, borderRadius: "50%",
        border: `3px solid ${isError ? "#ef4444" : "#f59e0b"}`,
        display: "flex", alignItems: "center", justifyContent: "center",
        fontSize: compact ? 24 : 28, marginBottom: compact ? 24 : 32,
        animation: "kasse-pulse 1.8s ease-in-out infinite",
      }}><Nfc size={compact ? 28 : 32} color={T.t2} aria-hidden="true" /></div>
      {onManual && <button onClick={onManual} style={{ ...S.ghost, marginBottom: 8 }}>Ohne Karte – mit PIN</button>}
      <button onClick={onCancel} style={S.ghost}>Abbrechen</button>
    </>
  );
  return compact
    ? <div style={containerStyle}>{content}</div>
    : <div style={containerStyle}><div style={inner}>{content}</div></div>;
}

/* ═══════════════════════════════════════════════════════════════════════
   SUMUP OVERLAYS
═══════════════════════════════════════════════════════════════════════ */
function SumupSelectOverlay({ S, T, L, total, terminalEnabled, checkoutEnabled, cashEnabled, error, onMemberAuth, onTerminal, onQr, onCancel }) {
  const compact = L?.compact;
  const tiny = window.innerHeight < 440; // drei Zahlungsarten müssen ohne Scrollen passen
  const optBtn = (onClick, border, bg, color, Icon, title, sub) => (
    <button onClick={onClick} style={{ padding: tiny ? "8px 16px" : compact ? "14px 16px" : "12px 16px", borderRadius: 12, border, background: bg, color, cursor: "pointer", textAlign: "left", width: "100%" }}>
      <div style={{ fontWeight: 700, fontSize: compact ? L.fontMd : 16, display: "flex", alignItems: "center", gap: 8 }}><Icon size={20} aria-hidden="true" />{title}</div>
      <div style={{ fontSize: compact ? L.fontSm - 1 : 12, opacity: 0.75, marginTop: 2 }}>{sub}</div>
    </button>
  );
  const containerStyle = compact ? { ...fullScreenStyle(S, T), justifyContent: "center", gap: tiny ? 6 : 12 } : S.overlay;
  const content = (
    <>
      {!tiny && <CreditCard size={36} color={T.t3} aria-hidden="true" style={{ alignSelf: "center", flexShrink: 0 }} />}
      <div style={{ fontSize: compact ? L.fontLg : 20, fontWeight: 700, color: T.t1, textAlign: "center" }}>Zahlungsart wählen</div>
      <div style={{ fontSize: compact ? 22 : 26, fontWeight: 800, color: "#22c55e", textAlign: "center" }}>
        {formatEuro(total)}
      </div>
      {error && <div style={{ color: "#ef4444", fontSize: compact ? L.fontSm : 14, textAlign: "center" }}>{error}</div>}
      <div style={{ display: "flex", flexDirection: "column", gap: tiny ? 6 : 10, width: "100%", flexShrink: 0 }}>
        {terminalEnabled && optBtn(onTerminal, "2px solid #3b82f6", "rgba(59,130,246,0.12)", T.link, CreditCard, "Kartenzahlung – Terminal", "Karte oder Smartphone ans SumUp-Lesegerät halten")}
        {checkoutEnabled && optBtn(onQr, "2px solid #8b5cf6", "rgba(139,92,246,0.12)", T.t1, Smartphone, "Kartenzahlung – QR-Code", "Gast zahlt per Smartphone über SumUp-Link")}
        {cashEnabled && optBtn(onMemberAuth, `1px solid ${T.modalBorder}`, T.btnBg, T.t2, Banknote, "Barzahlung", "Mitglied bestätigt per RFID oder PIN, dass Gast bar bezahlt hat")}
        <button onClick={onCancel} style={S.ghost}>Abbrechen</button>
      </div>
    </>
  );
  return compact
    ? <div style={containerStyle}>{content}</div>
    : <div style={S.overlay}><div style={{ ...S.card, gap: 14 }}>{content}</div></div>;
}

function SumupTerminalOverlay({ S, T, L, total, loading, error, onCancel }) {
  const compact = L?.compact;
  const containerStyle = compact ? { ...fullScreenStyle(S, T), alignItems: "center", justifyContent: "center", gap: 16 } : S.overlay;
  const content = (
    <>
      <CreditCard size={compact ? 44 : 52} color={T.t3} aria-hidden="true" style={{ flexShrink: 0 }} />
      <div style={{ fontSize: compact ? L?.fontLg : 20, fontWeight: 700, color: T.t1 }}>Bitte am Terminal zahlen</div>
      <div style={{ fontSize: compact ? 26 : 28, fontWeight: 800, color: "#22c55e" }}>{formatEuro(total)}</div>
      {loading && !error && <div style={{ fontSize: compact ? L?.fontSm : 14, color: T.t4 }}>Terminal wird vorbereitet…</div>}
      {!loading && !error && (
        <>
          <div style={{ fontSize: compact ? L?.fontSm : 14, color: T.t3, textAlign: "center" }}>Karte oder Smartphone ans Terminal halten.</div>
          <div style={{ display: "flex", gap: 6 }}>
            {[0, 1, 2].map(i => <div key={i} style={{ width: 9, height: 9, borderRadius: "50%", background: "#3b82f6", animation: `kasse-pulse ${1.2 + i * 0.2}s ease-in-out infinite` }} />)}
          </div>
        </>
      )}
      {error && <div style={{ color: "#ef4444", fontSize: compact ? L?.fontSm : 14, textAlign: "center" }}>{error}</div>}
      <button onClick={onCancel} style={S.ghost}>Abbrechen</button>
    </>
  );
  return compact
    ? <div style={containerStyle}>{content}</div>
    : <div style={S.overlay}><div style={{ ...S.card, gap: 18 }}>{content}</div></div>;
}

function TopupOverlay({ S, T, L, user, amount, onAmountChange, qrImage, status, onStart, onClose }) {
  const compact  = L?.compact;
  const qrSize   = compact ? Math.max(120, Math.min(window.innerWidth - 64, window.innerHeight - 310)) : 200;
  const containerStyle = compact ? { ...fullScreenStyle(S, T), alignItems: "center", justifyContent: "center", gap: window.innerHeight < 440 ? 8 : 16 } : S.overlay;
  const AMOUNTS  = [5, 10, 20, 50];
  const showForm = !qrImage && status !== "paid";
  const content  = (
    <>
      <div style={{ fontSize: compact ? L?.fontLg : 20, fontWeight: 700, color: T.t1 }}>Guthaben aufladen</div>
      <div style={{ fontSize: compact ? L?.fontSm : 13, color: T.t3 }}>{user?.username}</div>
      {status === "paid" ? (
        <>
          <CircleCheck size={48} color={T.ok} aria-hidden="true" />
          <div style={{ fontSize: compact ? L?.fontMd : 16, fontWeight: 700, color: "#22c55e" }}>
            +{formatEuro(amount)} gutgeschrieben
          </div>
          <button type="button" onClick={onClose} style={{ ...S.ghost, marginTop: 8 }}>Schließen</button>
        </>
      ) : status === "error" ? (
        <>
          <CircleX size={40} color={T.danger} aria-hidden="true" />
          <div style={{ fontSize: compact ? L?.fontSm : 14, color: "#ef4444" }}>Zahlung fehlgeschlagen oder abgebrochen.</div>
          <button type="button" onClick={onClose} style={S.ghost}>Schließen</button>
        </>
      ) : showForm ? (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
            {AMOUNTS.map(a => (
              <button key={a} type="button" onClick={() => onAmountChange(String(a))} style={{
                padding: "8px 18px", borderRadius: 8, fontWeight: 700, fontSize: compact ? L?.fontMd : 15, cursor: "pointer",
                background: amount === String(a) ? "#4f46e5" : T.btnBg,
                border: `1px solid ${amount === String(a) ? "#4f46e5" : T.border}`,
                color: amount === String(a) ? "#fff" : T.t2,
              }}>{a} €</button>
            ))}
          </div>
          <input
            type="number" min="1" max="500" step="0.50" value={amount}
            onChange={e => onAmountChange(e.target.value)}
            placeholder="Eigener Betrag (€)"
            style={{
              padding: "10px 14px", borderRadius: 8, fontSize: compact ? L?.fontMd : 15,
              background: T.inputBg, border: `1px solid ${T.border}`, color: T.t1,
              width: 180, textAlign: "center",
            }}
          />
          <button type="button" onClick={onStart}
            disabled={status === "loading" || !parseFloat(amount) || parseFloat(amount) < 1}
            style={{
              padding: "10px 28px", borderRadius: 8, fontWeight: 700, fontSize: compact ? L?.fontMd : 15,
              background: "#4f46e5", border: "none", color: "#fff", cursor: "pointer",
              opacity: (status === "loading" || !parseFloat(amount) || parseFloat(amount) < 1) ? 0.5 : 1,
            }}
          >{status === "loading" ? "Wird erstellt…" : "Zahlung starten"}</button>
          <button type="button" onClick={onClose} style={S.ghost}>Abbrechen</button>
        </>
      ) : (
        <>
          <div style={{ fontSize: compact ? 22 : 28, fontWeight: 800, color: "#22c55e" }}>
            {formatEuro(amount)}
          </div>
          {qrImage
            ? <img src={qrImage} alt="SumUp QR" style={{ width: qrSize, height: qrSize, borderRadius: 12, border: "4px solid #fff" }} />
            : <div style={{ width: qrSize, height: qrSize, borderRadius: 12, background: T.emptyBg, display: "flex", alignItems: "center", justifyContent: "center", color: T.t4, fontSize: 14 }}>Wird geladen…</div>
          }
          <div style={{ fontSize: compact ? L?.fontSm : 13, color: T.t3, textAlign: "center", maxWidth: 280 }}>
            QR-Code mit der Bank-App scannen und Zahlung abschließen.<br />Das Guthaben wird automatisch gutgeschrieben.
          </div>
          <button type="button" onClick={onClose} style={S.ghost}>Abbrechen</button>
        </>
      )}
    </>
  );
  return compact
    ? <div style={containerStyle}>{content}</div>
    : <div style={S.overlay}><div style={{ ...S.card, gap: 16 }}>{content}</div></div>;
}

function SumupQrOverlay({ S, T, L, total, qrImage, error, onCancel }) {
  const compact = L?.compact;
  const qrSize = compact ? Math.max(120, Math.min(window.innerWidth - 64, window.innerHeight - 310)) : 200;
  const containerStyle = compact ? { ...fullScreenStyle(S, T), alignItems: "center", justifyContent: "center", gap: 12 } : S.overlay;
  const content = (
    <>
      <div style={{ fontSize: compact ? L?.fontLg : 20, fontWeight: 700, color: T.t1 }}>QR-Code scannen & zahlen</div>
      <div style={{ fontSize: compact ? 22 : 28, fontWeight: 800, color: "#22c55e" }}>{formatEuro(total)}</div>
      {qrImage
        ? <img src={qrImage} alt="SumUp Zahlung" style={{ width: qrSize, height: qrSize, borderRadius: 12, border: "4px solid #fff" }} />
        : <div style={{ width: qrSize, height: qrSize, borderRadius: 12, background: T.emptyBg, display: "flex", alignItems: "center", justifyContent: "center", color: T.t4, fontSize: 14 }}>Wird geladen…</div>
      }
      <div style={{ fontSize: compact ? L?.fontSm : 13, color: T.t3, textAlign: "center", maxWidth: 280 }}>
        Mit der SumUp-App oder Bank-App scannen.<br />Warten bis die Zahlung bestätigt wurde.
      </div>
      {error && <div style={{ color: "#ef4444", fontSize: compact ? L?.fontSm : 14, textAlign: "center" }}>{error}</div>}
      <button onClick={onCancel} style={S.ghost}>Abbrechen</button>
    </>
  );
  return compact
    ? <div style={containerStyle}>{content}</div>
    : <div style={S.overlay}><div style={{ ...S.card, gap: 16 }}>{content}</div></div>;
}

/* ═══════════════════════════════════════════════════════════════════════
   HISTORY OVERLAY
═══════════════════════════════════════════════════════════════════════ */
function HistoryOverlay({ S, T, L, history, loading, error, onClose }) {
  const compact = L?.compact;
  const dragScroll = useDragScroll();
  const containerStyle = compact
    ? { ...fullScreenStyle(S, T), justifyContent: "flex-start" }
    : S.overlay;
  return (
    <div style={containerStyle} onClick={compact ? undefined : onClose}>
      <div
        style={{
          ...(compact ? {} : S.card),
          width: compact ? "100%" : 520,
          flex: compact ? 1 : undefined,
          maxHeight: compact ? "100%" : "82vh",
          padding: compact ? "0" : "24px 24px",
          overflow: "hidden",
          display: "flex", flexDirection: "column", alignItems: "stretch",
        }}
        onClick={e => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexShrink: 0 }}>
          <h2 style={{ margin: 0, fontSize: compact ? L.fontLg : 18, fontWeight: 700, color: T.t2, display: "flex", alignItems: "center", gap: 8 }}>
            <ClipboardList size={20} aria-hidden="true" /> Letzte Transaktionen
          </h2>
          <button
            onClick={onClose}
            style={{
              background: "transparent", border: `1px solid ${T.modalBorder}`,
              color: T.t2, padding: "0 14px", minHeight: 44,
              display: "inline-flex", alignItems: "center", gap: 6,
              borderRadius: 8, fontSize: compact ? L.fontSm : 14, cursor: "pointer",
            }}
          >
            <X size={16} aria-hidden="true" /> Schließen
          </button>
        </div>

        {loading ? (
          <div style={{ color: T.t3, textAlign: "center", padding: 40 }}>Laden…</div>
        ) : error ? (
          <div style={{ color: "#ef4444", textAlign: "center", padding: 40 }}>
            {error}
          </div>
        ) : history.length === 0 ? (
          <div style={{ color: T.t4, textAlign: "center", padding: 40 }}>
            Noch keine Transaktionen.
          </div>
        ) : (
          <div {...dragScroll} style={{ ...scrollStyle(T), flex: 1 }}>
            {history.map(t => (
              <div key={t.id} style={{ borderBottom: `1px solid ${T.border}`, padding: "10px 4px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ color: T.t3, fontSize: 14 }}>
                    {new Date(t.timestamp).toLocaleString("de-DE")}
                  </span>
                  <span style={{ fontWeight: 700, fontSize: 16, color: T.ok }}>
                    {formatEuro(t.total)}
                  </span>
                </div>
                <div style={{ fontSize: 15, color: T.t3 }}>
                  {t.items.map((item, i) => (
                    <span key={i}>
                      {item.product_name}
                      {item.amount > 1 && ` ×${item.amount}`}
                      {item.price === 0 && (
                        <span style={{ color: T.ok, marginLeft: 4, fontSize: 13, fontWeight: 700 }}>FREI</span>
                      )}
                      {i < t.items.length - 1 && ", "}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
