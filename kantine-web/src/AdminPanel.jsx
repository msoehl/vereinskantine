import React, { Suspense, lazy, useEffect, useRef, useState, useCallback } from "react";
import { connectLive, useLive } from "./lib/live";
import { AuthContext } from "./AuthContext";
import { ConfirmProvider } from "./components/ui/confirm";
import {
  Activity, ArrowLeftRight, LayoutDashboard, LogOut, Menu, Moon, Package, Settings, Sun, Tags, Users, X,
  Fuel, Gift, PartyPopper, BookOpen,
} from "lucide-react";

function CountdownTimer({ loggedIn, onTimeout }) {
  const [seconds, setSeconds] = useState(10 * 60);
  const timeoutRef = useRef(null);
  const intervalRef = useRef(null);

  useEffect(() => {
    const currentUser = sessionStorage.getItem("currentUser");
    if (!loggedIn || !currentUser) return;
    const TIMEOUT_S = 10 * 60;

    const reset = () => {
      clearTimeout(timeoutRef.current);
      clearInterval(intervalRef.current);
      setSeconds(TIMEOUT_S);
      timeoutRef.current = setTimeout(onTimeout, TIMEOUT_S * 1000);
      intervalRef.current = setInterval(() => setSeconds(s => Math.max(0, s - 1)), 1000);
    };

    const events = ["mousemove", "keydown", "click", "scroll"];
    events.forEach(e => window.addEventListener(e, reset));
    reset();
    return () => {
      clearTimeout(timeoutRef.current);
      clearInterval(intervalRef.current);
      events.forEach(e => window.removeEventListener(e, reset));
    };
  }, [loggedIn, onTimeout]);

  if (!loggedIn) return null;
  return (
    <span className={[
      "hidden sm:inline-block text-xs font-mono px-2 py-1 rounded tabular-nums",
      seconds < 60
        ? "text-red-400 bg-red-500/15"
        : "text-slate-500 bg-white/5",
    ].join(" ")}>
      {String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}
// Ab dieser Breite steht die Navigation als Seitenleiste links
const SIDEBAR_QUERY = "(min-width: 1024px)";
function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

function NavBtn({ children, active, danger, mobile, onClick, className = "", ...rest }) {
  const [hovered, setHovered] = React.useState(false);
  const base = {
    background: active
      ? "rgba(255,255,255,0.12)"
      : hovered
        ? (danger ? "rgba(239,68,68,0.2)" : "rgba(255,255,255,0.07)")
        : "transparent",
    color: active
      ? "white"
      : hovered
        ? (danger ? "#fca5a5" : "white")
        : (danger ? "#f87171" : "#94a3b8"),
    border: "none",
    borderRadius: 6,
    padding: mobile ? "10px 16px" : "6px 12px",
    fontSize: 13,
    fontWeight: 500,
    cursor: "pointer",
    transition: "background 0.15s, color 0.15s",
    transform: "none",
    boxShadow: "none",
    textAlign: mobile ? "left" : "center",
    ...(mobile && { display: "block", width: "100%" }),
  };
  return (
    <button
      style={base}
      className={className}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...rest}
    >
      {children}
    </button>
  );
}

import Login from "./components/Login";
import SetupWizard from "./components/SetupWizard";
import DashboardView from "./components/DashboardView";
import ProductsView from "./components/ProductsView";
import TransactionsView from "./components/TransactionsView";
import TankstelleView from "./components/TankstelleView";
import GutscheineView from "./components/GutscheineView";
import EventsView from "./components/EventsView";
import UsersView from "./components/UsersView";
import SettingsView from "./components/SettingsView";
import CategoriesView from "./components/CategoriesView";
import StatusView from "./components/StatusView";
import TagesabschlussView from "./components/TagesabschlussView";
// Handbuch samt Markdown-Bibliothek erst laden, wenn es jemand öffnet
const HelpView = lazy(() => import("./components/HelpView"));
// Sichtbare Views pro Rolle
const VIEWS_BY_ROLE = {
  Administrator: ["dashboard", "products", "transactions", "users", "categories", "fuel", "vouchers", "events", "settings", "status", "help"],
  Verwalter:     ["dashboard", "products", "transactions", "users", "categories", "fuel", "vouchers", "events", "help"],
};

export default function AdminPanel() {
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [isDemo, setIsDemo] = useState(false);
  const [loggedIn, setLoggedIn] = useState(() => sessionStorage.getItem("loggedIn") === "true");
  const [view, setView] = useState(() => sessionStorage.getItem("lastView") || "dashboard");
  const userRole = sessionStorage.getItem("userRole") || "Verwalter";
  const allowedViews = VIEWS_BY_ROLE[userRole] ?? VIEWS_BY_ROLE["Verwalter"];

  useEffect(() => {
    sessionStorage.setItem("lastView", view);
  }, [view]);
  const [selectedMonth, setSelectedMonth] = useState(() => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;});
  const [useVereinsfl, setUseVereinsfl] = useState(() => { return localStorage.getItem("vereinsflEnabled") === "true";});

  const [useGuest, setUseGuest] = useState(() => { return localStorage.getItem("guestEnabled") === "true";});
  const [guestCashEnabled, setGuestCashEnabled] = useState(() => localStorage.getItem("guestCashEnabled") !== "false");
  const [guestMemberPriceEnabled, setGuestMemberPriceEnabled] = useState(false);
  const [rfidEnabled, setRfidEnabled] = useState(() => { return localStorage.getItem("rfidEnabled") !== "false"; });
  const [lockEnabled, setLockEnabled] = useState(false);
  const [lockPin, setLockPin] = useState(17);
  const [lockActiveHigh, setLockActiveHigh] = useState(true);
  const [clubName, setClubName] = useState(() => localStorage.getItem("clubName") || "Vereinskantine");
  const [stockEnabled, setStockEnabled] = useState(() => localStorage.getItem("stockEnabled") !== "false");
  const [balanceEnabled, setBalanceEnabled] = useState(() => localStorage.getItem("balanceEnabled") !== "false");
  const [leaderboardEnabled, setLeaderboardEnabled] = useState(() => localStorage.getItem("leaderboardEnabled") === "true");
  const [fuelEnabled, setFuelEnabled] = useState(() => localStorage.getItem("fuelEnabled") === "true");
  const [voucherEnabled, setVoucherEnabled] = useState(() => localStorage.getItem("voucherEnabled") === "true");
  const [eventEnabled, setEventEnabled] = useState(() => localStorage.getItem("eventEnabled") === "true");
  const [minBalance, setMinBalance] = useState(() => parseFloat(localStorage.getItem("minBalance") ?? "0"));
  const [screensaverIcon, setScreensaverIcon] = useState(() => localStorage.getItem("screensaverIcon") || "🍺");
  const [sumupEnabled, setSumupEnabled] = useState(() => localStorage.getItem("sumupEnabled") === "true");
  const [sumupTerminalEnabled, setSumupTerminalEnabled] = useState(() => localStorage.getItem("sumupTerminalEnabled") === "true");
  const [sumupCheckoutEnabled, setSumupCheckoutEnabled] = useState(() => localStorage.getItem("sumupCheckoutEnabled") === "true");
  const [products, setProducts] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [users, setUsers] = useState([]);
  const [editingProduct, setEditingProduct] = useState(null);
  const [editingUser, setEditingUser] = useState(null);
  const [sessionMsg, setSessionMsg] = useState("");
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const showToast = (message, type = "success") => {
    clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  };





  useEffect(() => {
    fetch("/setup/status")
      .then(r => r.json())
      .then(d => { if (d.setup_needed) setSetupNeeded(true); })
      .catch(() => {});
    fetch("/settings")
      .then(r => r.ok ? r.json() : null)
      .then(cfg => {
        if (!cfg) return;
        if (cfg.demo_mode) setIsDemo(true);
      })
      .catch(() => {});
  }, []);

  // Backend-Erreichbarkeit prüfen – bei Ausfall (z. B. Neustart, Update) Neustart-Bildschirm
  // statt Logout zeigen; die Sitzung übersteht den Neustart im Backend.
  const [backendDown, setBackendDown] = useState(false);
  useEffect(() => {
    if (!loggedIn) return;
    let timer;
    let down = false;
    let cancelled = false;
    const check = async () => {
      let ok = false;
      try { ok = (await fetch("/status", { cache: "no-store" })).ok; } catch {}
      if (cancelled) return;
      if (ok === down) { down = !ok; setBackendDown(down); }
      timer = setTimeout(check, down ? 2_000 : 5_000);
    };
    // Neustart aus der Oberfläche ausgelöst → sofort anzeigen; erste Prüfung erst,
    // wenn das Backend sich beendet hat (es wartet vor dem Exit 2 s)
    const onRestart = () => {
      down = true;
      setBackendDown(true);
      clearTimeout(timer);
      timer = setTimeout(check, 4_000);
    };
    window.addEventListener("kantine:backend-restart", onRestart);
    timer = setTimeout(check, 5_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("kantine:backend-restart", onRestart);
      setBackendDown(false);
    };
  }, [loggedIn]);


  const [darkMode, setDarkMode] = useState(() => {
    const isDark = localStorage.getItem("darkMode") === "true";
    document.body.classList.toggle("dark", isDark);
    return isDark;
  });

useEffect(() => {
  document.body.classList.toggle("dark", darkMode);
  localStorage.setItem("darkMode", darkMode);
}, [darkMode]);

const _saveSettings = (patch = {}) => {
  return authFetch("/settings", {
    method: "POST",
    body: JSON.stringify({
      vereinsflieger_enabled:      patch.vereinsflieger_enabled      ?? useVereinsfl,
      guest_enabled:    patch.guest_enabled     ?? useGuest,
      guest_cash_enabled: patch.guest_cash_enabled ?? guestCashEnabled,
      guest_member_price_enabled: patch.guest_member_price_enabled ?? guestMemberPriceEnabled,
      rfid_enabled:     patch.rfid_enabled      ?? rfidEnabled,
      lock_enabled:     patch.lock_enabled      ?? lockEnabled,
      lock_pin:         patch.lock_pin          ?? lockPin,
      lock_active_high: patch.lock_active_high  ?? lockActiveHigh,
      club_name:        patch.club_name         ?? clubName,
      stock_enabled:    patch.stock_enabled     ?? stockEnabled,
      balance_enabled:  patch.balance_enabled   ?? balanceEnabled,
      leaderboard_enabled:  patch.leaderboard_enabled   ?? leaderboardEnabled,
      min_balance:            patch.min_balance            ?? minBalance,
      screensaver_icon:       patch.screensaver_icon       ?? screensaverIcon,
      sumup_enabled:          patch.sumup_enabled          ?? sumupEnabled,
      sumup_terminal_enabled: patch.sumup_terminal_enabled ?? sumupTerminalEnabled,
      sumup_checkout_enabled: patch.sumup_checkout_enabled ?? sumupCheckoutEnabled,
      fuel_enabled:           patch.fuel_enabled           ?? fuelEnabled,
      voucher_enabled:        patch.voucher_enabled        ?? voucherEnabled,
      event_enabled:          patch.event_enabled          ?? eventEnabled,
    }),
  });
};

const toggleSetting = (key, value) => {
  const newValue = !value;
  if (key === "vereinsflieger_enabled") {
    setUseVereinsfl(newValue);
    localStorage.setItem("vereinsflEnabled", String(newValue));
  }
  if (key === "guest_enabled") {
    setUseGuest(newValue);
    localStorage.setItem("guestEnabled", String(newValue));
  }
  if (key === "guest_cash_enabled") {
    setGuestCashEnabled(newValue);
    localStorage.setItem("guestCashEnabled", String(newValue));
  }
  if (key === "guest_member_price_enabled") {
    setGuestMemberPriceEnabled(newValue);
  }
  if (key === "rfid_enabled") {
    setRfidEnabled(newValue);
    localStorage.setItem("rfidEnabled", String(newValue));
  }
  if (key === "lock_enabled") {
    setLockEnabled(newValue);
  }
  if (key === "stock_enabled") {
    setStockEnabled(newValue);
    localStorage.setItem("stockEnabled", String(newValue));
  }
  if (key === "balance_enabled") {
    setBalanceEnabled(newValue);
    localStorage.setItem("balanceEnabled", String(newValue));
  }
  if (key === "leaderboard_enabled") {
    setLeaderboardEnabled(newValue);
    localStorage.setItem("leaderboardEnabled", String(newValue));
  }
  if (key === "fuel_enabled") {
    setFuelEnabled(newValue);
    localStorage.setItem("fuelEnabled", String(newValue));
  }
  if (key === "voucher_enabled") {
    setVoucherEnabled(newValue);
    localStorage.setItem("voucherEnabled", String(newValue));
  }
  if (key === "event_enabled") {
    setEventEnabled(newValue);
    localStorage.setItem("eventEnabled", String(newValue));
  }
  if (key === "sumup_enabled") {
    setSumupEnabled(newValue);
    localStorage.setItem("sumupEnabled", String(newValue));
  }
  if (key === "sumup_terminal_enabled") {
    setSumupTerminalEnabled(newValue);
    localStorage.setItem("sumupTerminalEnabled", String(newValue));
  }
  if (key === "sumup_checkout_enabled") {
    setSumupCheckoutEnabled(newValue);
    localStorage.setItem("sumupCheckoutEnabled", String(newValue));
  }
  _saveSettings({ [key]: newValue });
};

const saveLockSettings = (pin, activeHigh) => {
  setLockPin(pin);
  setLockActiveHigh(activeHigh);
  _saveSettings({ lock_pin: pin, lock_active_high: activeHigh });
};


const saveMinBalance = (value) => {
  const num = parseFloat(value);
  if (isNaN(num)) return;
  setMinBalance(num);
  localStorage.setItem("minBalance", String(num));
  _saveSettings({ min_balance: num });
};

const saveScreensaverIcon = (icon) => {
  setScreensaverIcon(icon);
  localStorage.setItem("screensaverIcon", icon);
  _saveSettings({ screensaver_icon: icon });
};

  const adminHeaders = () => ({
    "Content-Type": "application/json",
    "X-Admin-User": sessionStorage.getItem("currentUser") || "",
    "Authorization": `Bearer ${sessionStorage.getItem("sessionToken") || ""}`,
  });

  const authFetch = async (url, options = {}) => {
    const baseHeaders = adminHeaders();
    // For FormData bodies, omit Content-Type so the browser can set the multipart boundary
    if (options.body instanceof FormData) delete baseHeaders["Content-Type"];
    const res = await fetch(url, { ...options, headers: { ...baseHeaders, ...(options.headers || {}) } });
    if (res.status === 401) {
      ["loggedIn", "currentUser", "userRole", "userId", "sessionToken"].forEach(k => sessionStorage.removeItem(k));
      setLoggedIn(false);
    }
    return res;
  };

  const doLogout = () => {
    const token = sessionStorage.getItem("sessionToken");
    if (token) fetch("/logout", { method: "POST", headers: { "Authorization": `Bearer ${token}` } }).catch(() => {});
    ["loggedIn", "currentUser", "userRole", "userId", "sessionToken"].forEach(k => sessionStorage.removeItem(k));
    setLoggedIn(false);
  };

  const importUsers = async () => {
    const res = await fetch("/import-users/vereinsflieger", { method: "POST", headers: adminHeaders() });
    if (res.ok) {
      const result = await res.json();
      const parts = [`${result.imported.length} neu`];
      if (result.updated?.length) parts.push(`${result.updated.length} aktualisiert`);
      if (result.deactivated?.length) parts.push(`${result.deactivated.length} ausgetreten und deaktiviert`);
      showToast(`Mitglieder abgeglichen: ${parts.join(", ")}.`);
      fetchUsers();
    } else {
      showToast("Fehler beim Import.", "error");
    }
  };

  const importUsersCSV = async (file, colVorname, colNachname, colRfid, colMitgliedsnr) => {
    const params = new URLSearchParams({ col_vorname: colVorname, col_nachname: colNachname });
    if (colRfid)        params.set("col_rfid", colRfid);
    if (colMitgliedsnr) params.set("col_mitgliedsnr", colMitgliedsnr);
    const formData = new FormData();
    formData.append("file", file);
    const res = await authFetch(`/import-users/csv?${params}`, {
      method: "POST",
      body: formData,
    });
    if (res.ok) {
      const result = await res.json();
      showToast(`${result.imported.length} Benutzer importiert, ${result.skipped} übersprungen.`);
      fetchUsers();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(`Fehler: ${err.detail || "CSV-Import fehlgeschlagen"}`, "error");
    }
  };

  const syncProducts = async () => {
    const res = await fetch("/sync/articles/vereinsflieger", { method: "POST", headers: adminHeaders() });
    if (res.ok) {
      const result = await res.json();
      showToast(result.message);
      fetchProducts();
    } else {
      showToast("Fehler beim Synchronisieren.", "error");
    }
  };

  const fetchProducts = async () => {
    try {
      const res = await fetch("/products");
      if (res.ok) setProducts(await res.json());
    } catch {}
  };

  const fetchTransactions = async (month = selectedMonth) => {
    try {
      const url = month ? `/transactions?month=${month}` : "/transactions";
      const res = await fetch(url, { headers: adminHeaders() });
      if (res.ok) setTransactions(await res.json());
    } catch {}
  };

const startEditProduct = (product) => {
  setEditingProduct(product);
};

const saveProductEdit = async (payload) => {
  if (!payload.name || payload.price == null || !payload.category) {
    showToast("Bitte Name, Preis und Kategorie ausfüllen.", "error");
    return;
  }
  const res = await fetch(`/products/${editingProduct.id}`, {
    method: "PUT",
    headers: adminHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    await showApiError(res, "Fehler beim Speichern des Produkts.");
    return;
  }
  setEditingProduct(null);
  fetchProducts();
};

  const deleteProduct = async (id) => {
    await fetch(`/products/${id}`, { method: "DELETE", headers: adminHeaders() });
    fetchProducts();
  };

  // Fehlermeldung des Backends (z. B. „Benutzername bereits vergeben“) als Toast anzeigen
  const showApiError = async (res, fallback) => {
    const err = await res.json().catch(() => ({}));
    showToast(typeof err.detail === "string" ? err.detail : fallback, "error");
  };

  const deleteUser = async (id) => {
    const res = await fetch(`/users/${id}`, { method: "DELETE", headers: adminHeaders() });
    if (!res.ok) await showApiError(res, "Benutzer konnte nicht gelöscht werden.");
    fetchUsers();
  };

  const resetUserPin = async (id) => {
    const user = users.find(u => u.id === id);
    const res = await fetch("/kasse/reset-pin", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ user_id: id }),
    });
    if (!res.ok) return showApiError(res, "PIN konnte nicht zurückgesetzt werden.");
    await fetchUsers();
    showToast(`PIN von „${user?.username}“ zurückgesetzt.`);
  };

  const fetchUsers = async () => {
    try {
      const res = await fetch("/users", { headers: adminHeaders() });
      if (res.ok) setUsers(await res.json());
    } catch {};
  };

const filteredTransactions = transactions;

const exportTransactions = async () => {
  if (!Array.isArray(filteredTransactions) || filteredTransactions.length === 0) return;

  const { default: ExcelJS } = await import("exceljs");
  const fmtEur = (n) => parseFloat(n.toFixed(2));

  // Extract authorizing member name from Gastverkauf comment
  const extractGastAuthor = (comment) => {
    const m = comment?.match(/^Kantinenkauf: Gastverkauf autorisiert durch (.+?) \d{2}:\d{2}:\d{2}$/);
    return m ? m[1] : null;
  };

  const getProductCategory = (name) => {
    const p = products.find(p => p.name === name);
    return p?.category || "";
  };

  const getUserBalance = (username) => {
    const u = users.find(u => u.username === username);
    if (!u || !u.pos_enabled) return null;
    return u.balance ?? 0;
  };

  const getTxTypLabel = (t) => {
    if (t.comment?.startsWith("Kantinenkauf: Gastverkauf")) return "Gastverkauf";
    if (t.comment?.startsWith("Kantinenkauf: Gekauft von")) return "Für ein anderes Mitglied";
    if (t.total === 0 && t.items?.some(i => i.price === 0)) return "Freigetränk";
    return "Mitgliedskauf";
  };

  const now        = new Date();
  const exportDate = now.toLocaleDateString("de-DE");
  const exportTime = now.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const monthLabel = selectedMonth
    ? new Date(selectedMonth + "-01").toLocaleString("de-DE", { month: "long", year: "numeric" })
    : "Alle Monate";

  // ── Daten aufbauen ────────────────────────────────────────────────────
  let totalRevenue   = 0;
  let totalItems     = 0;
  let freidrinkCount = 0;
  const txRows     = [];
  const productMap = {};
  const memberMap  = {};

  filteredTransactions.forEach(t => {
    const date    = new Date(t.timestamp);
    const dateStr = date.toLocaleDateString("de-DE");
    const timeStr = date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const comment = t.comment || "";
    const typ     = getTxTypLabel(t);

    // For Gastverkauf: show the authorizing member, not the "Gästeverkauf" system account
    const rawUser = getUsernameById(t.user_id);
    const user = typ === "Gastverkauf"
      ? (extractGastAuthor(comment) || rawUser)
      : rawUser;

    totalRevenue += t.total;
    if (typ === "Freigetränk") freidrinkCount++;

    if (!memberMap[user]) memberMap[user] = { umsatz: 0, txCount: 0, gastUmsatz: 0, gastCount: 0 };
    if (typ === "Gastverkauf") {
      memberMap[user].gastUmsatz += t.total;
      memberMap[user].gastCount  += 1;
    } else if (typ !== "Freigetränk") {
      memberMap[user].umsatz  += t.total;
      memberMap[user].txCount += 1;
    }

    if (!t.items || t.items.length === 0) {
      txRows.push([t.id, typ, dateStr, timeStr, user, "", "", "", "", fmtEur(t.total), comment]);
    } else {
      t.items.forEach((item, idx) => {
        const amt    = item.amount ?? 1;
        const isFree = item.price === 0;
        const productLabel = isFree ? `${item.product_name} (Freigetränk)` : item.product_name;

        if (!isFree) {
          totalItems += amt;
          if (!productMap[item.product_name])
            productMap[item.product_name] = {
              menge: 0, umsatz: 0, einzelpreis: item.price,
              category: getProductCategory(item.product_name),
            };
          productMap[item.product_name].menge  += amt;
          productMap[item.product_name].umsatz += item.price * amt;
        }

        txRows.push([
          idx === 0 ? t.id    : "",
          idx === 0 ? typ     : "",
          idx === 0 ? dateStr : "",
          idx === 0 ? timeStr : "",
          idx === 0 ? user    : "",
          productLabel,
          amt,
          fmtEur(item.price),
          fmtEur(item.price * amt),
          idx === 0 ? fmtEur(t.total) : "",
          idx === 0 ? comment : "",
        ]);
      });
    }
  });

  // Sort by category first, then by quantity descending
  const productEntries   = Object.entries(productMap).sort((a, b) => {
    const catCmp = (a[1].category || "").localeCompare(b[1].category || "", "de");
    return catCmp !== 0 ? catCmp : b[1].menge - a[1].menge;
  });
  const memberEntries    = Object.entries(memberMap).filter(([, s]) => s.umsatz > 0).sort((a, b) => b[1].umsatz - a[1].umsatz);
  const gastEntries      = Object.entries(memberMap).filter(([, s]) => s.gastUmsatz > 0).sort((a, b) => b[1].gastUmsatz - a[1].gastUmsatz);
  const totalGastRevenue = gastEntries.reduce((sum, [, s]) => sum + s.gastUmsatz, 0);

  // ── Styles ────────────────────────────────────────────────────────────
  const fill   = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
  const border = () => ({
    top:    { style: "thin", color: { argb: "FFCCCCCC" } },
    left:   { style: "thin", color: { argb: "FFCCCCCC" } },
    bottom: { style: "thin", color: { argb: "FFCCCCCC" } },
    right:  { style: "thin", color: { argb: "FFCCCCCC" } },
  });
  const eurFmt = '#,##0.00 "€"';

  const NCOLS = 11;

  // ── Workbook & Worksheet ──────────────────────────────────────────────
  const wb = new ExcelJS.Workbook();
  wb.creator = "Vereinskantine";
  const ws = wb.addWorksheet("Transaktionen");

  // Spaltenbreiten (Minimum, werden später aus Content angepasst)
  ws.columns = [
    { width: 8  }, { width: 14 }, { width: 12 }, { width: 10 }, { width: 22 },
    { width: 28 }, { width: 8  }, { width: 16 }, { width: 16 }, { width: 20 }, { width: 45 },
  ];

  // ── Hilfsfunktionen ───────────────────────────────────────────────────
  const trackWidth = (colIdx, value) => {
    const len = String(value ?? "").length + 2;
    if (len > (ws.columns[colIdx]?.width ?? 0))
      ws.getColumn(colIdx + 1).width = Math.min(len, 60);
  };

  const styleCell = (cell, opts = {}) => {
    if (opts.fillColor) cell.fill = fill(opts.fillColor);
    if (opts.bold || opts.color || opts.size)
      cell.font = { bold: opts.bold, color: opts.color ? { argb: opts.color } : undefined, size: opts.size };
    if (opts.border) cell.border = border();
    if (opts.align)  cell.alignment = { horizontal: opts.align, vertical: "middle" };
    if (opts.numFmt) cell.numFmt = opts.numFmt;
  };

  const styleAllCells = (row, opts, upTo = NCOLS) => {
    for (let c = 1; c <= upTo; c++) styleCell(row.getCell(c), opts);
  };

  // ── Titel-Zeile ───────────────────────────────────────────────────────
  const titleRow = ws.addRow(["Vereinskantine – Transaktionsexport"]);
  titleRow.height = 30;
  ws.mergeCells(titleRow.number, 1, titleRow.number, NCOLS);
  styleCell(titleRow.getCell(1), {
    fillColor: "FF1E3A5F", bold: true, color: "FFFFFFFF", size: 14, align: "left",
  });
  titleRow.getCell(1).alignment = { horizontal: "left", vertical: "middle", indent: 1 };

  // ── Meta-Zeilen ───────────────────────────────────────────────────────
  const addMetaRow = (label, value) => {
    const row = ws.addRow([label, value]);
    styleAllCells(row, { fillColor: "FFF5F5F5" });
    styleCell(row.getCell(1), { fillColor: "FFF5F5F5", color: "FF555555" });
    styleCell(row.getCell(2), { fillColor: "FFF5F5F5", bold: true, color: "FF333333" });
    trackWidth(0, label);
    trackWidth(1, value);
  };
  addMetaRow("Monat:", monthLabel);
  addMetaRow("Exportiert am:", `${exportDate}, ${exportTime}`);
  ws.addRow([]);

  // ── Transaktions-Header ───────────────────────────────────────────────
  const TX_COLS = ["Tx-ID", "Typ", "Datum", "Uhrzeit", "Benutzer",
                   "Produkt", "Menge", "Einzelpreis (€)", "Artikelsumme (€)",
                   "Transaktionssumme (€)", "Kommentar"];
  const hdrRow = ws.addRow(TX_COLS);
  hdrRow.height = 20;
  styleAllCells(hdrRow, { fillColor: "FF2E75B6", bold: true, color: "FFFFFFFF", border: true, align: "center" });
  TX_COLS.forEach((h, i) => trackWidth(i, h));

  // Zeilen einfrieren bis inkl. Header
  ws.views = [{ state: "frozen", ySplit: hdrRow.number }];

  // ── Transaktionsdaten ─────────────────────────────────────────────────
  txRows.forEach((r, idx) => {
    const row = ws.addRow(r);
    const altBg = idx % 2 === 1 ? "FFF0F7FF" : "FFFFFFFF";
    styleAllCells(row, { fillColor: altBg, border: true });
    r.forEach((v, c) => trackWidth(c, v));
    // Währungsspalten (H=8, I=9, J=10): rechtsbündig + Zahlenformat
    [8, 9, 10].forEach(c => {
      const cell = row.getCell(c);
      if (typeof cell.value === "number") {
        cell.numFmt = eurFmt;
        cell.alignment = { horizontal: "right" };
      }
    });
    // Menge (G=7): rechtsbündig
    row.getCell(7).alignment = { horizontal: "right" };
  });

  // ── Sektion-Helper ────────────────────────────────────────────────────
  const addSection = (title, subHeaders, rows, currencyCols = []) => {
    ws.addRow([]);

    // Sektions-Titel (merged über alle Spalten)
    const secRow = ws.addRow([title]);
    secRow.height = 18;
    ws.mergeCells(secRow.number, 1, secRow.number, NCOLS);
    styleCell(secRow.getCell(1), { fillColor: "FFD6E4F0", bold: true, color: "FF1E3A5F", size: 11 });
    secRow.getCell(1).alignment = { horizontal: "left", vertical: "middle", indent: 1 };

    // Unter-Header
    const shRow = ws.addRow(subHeaders);
    subHeaders.forEach((h, i) => {
      styleCell(shRow.getCell(i + 1), { fillColor: "FFBDD7EE", bold: true, color: "FF1E3A5F", border: true, align: "center" });
      trackWidth(i, h);
    });

    // Daten
    rows.forEach((r, i) => {
      const row = ws.addRow(r);
      const altBg = i % 2 === 1 ? "FFF0F7FF" : "FFFFFFFF";
      r.forEach((v, c) => {
        const cell = row.getCell(c + 1);
        cell.fill = fill(altBg);
        cell.border = border();
        trackWidth(c, v);
        if (currencyCols.includes(c + 1) && typeof v === "number") {
          cell.numFmt = eurFmt;
          cell.alignment = { horizontal: "right" };
        }
      });
    });
  };

  // ── Bestandsübersicht ─────────────────────────────────────────────────
  addSection(
    "Bestandsübersicht",
    ["Kategorie", "Produkt", "Verkaufte Menge", "Einzelpreis (€)", "Gesamtumsatz (€)"],
    productEntries.map(([name, s]) => [s.category || "–", name, s.menge, fmtEur(s.einzelpreis), fmtEur(s.umsatz)]),
    [4, 5],
  );

  // ── Mitglieder-Umsätze ────────────────────────────────────────────────
  addSection(
    "Mitglieder-Umsätze",
    ["Mitglied", "Eigener Umsatz (€)", "Eigene Transaktionen", "Guthaben (€)"],
    memberEntries.map(([name, s]) => {
      const bal = getUserBalance(name);
      return [name, fmtEur(s.umsatz), s.txCount, bal !== null ? fmtEur(bal) : "–"];
    }),
    [2, 4],
  );

  // ── Gastverkauf-Umsätze ───────────────────────────────────────────────
  if (gastEntries.length > 0) {
    addSection(
      "Gastverkauf-Umsätze",
      ["Autorisiert von", "Gastverkauf-Umsatz (€)", "Gastverkauf-Transaktionen"],
      gastEntries.map(([name, s]) => [name, fmtEur(s.gastUmsatz), s.gastCount]),
      [2],
    );
  }

  // ── Zusammenfassung ───────────────────────────────────────────────────
  ws.addRow([]);
  const sumTitleRow = ws.addRow(["Zusammenfassung"]);
  sumTitleRow.height = 18;
  ws.mergeCells(sumTitleRow.number, 1, sumTitleRow.number, NCOLS);
  styleCell(sumTitleRow.getCell(1), { fillColor: "FFD6E4F0", bold: true, color: "FF1E3A5F", size: 11 });
  sumTitleRow.getCell(1).alignment = { horizontal: "left", vertical: "middle", indent: 1 };

  const addSummaryRow = (label, value, isCurrency = false) => {
    const row = ws.addRow([label, value]);
    styleCell(row.getCell(1), { bold: true, color: "FF333333" });
    if (isCurrency && typeof value === "number") {
      row.getCell(2).numFmt = eurFmt;
      row.getCell(2).alignment = { horizontal: "right" };
    }
    trackWidth(0, label);
    trackWidth(1, isCurrency ? `${value.toFixed(2)} €` : String(value));
  };

  addSummaryRow("Gesamtumsatz:",                        fmtEur(totalRevenue), true);
  addSummaryRow("  davon Mitglieder-Umsatz:",           fmtEur(totalRevenue - totalGastRevenue), true);
  addSummaryRow("  davon Gastverkauf-Umsatz:",          fmtEur(totalGastRevenue), true);
  addSummaryRow("Anzahl Transaktionen:",                filteredTransactions.length);
  if (freidrinkCount > 0)
    addSummaryRow("  davon Freigetränke:",              freidrinkCount);
  addSummaryRow("Artikel verkauft (gesamt):",           totalItems);
  addSummaryRow("Verschiedene Produkte:",               productEntries.length);
  addSummaryRow("Aktive Mitglieder:",                   memberEntries.length);
  if (gastEntries.length > 0)
    addSummaryRow("Mitglieder mit Gastverkäufen:",      gastEntries.length);

  // ── Download ──────────────────────────────────────────────────────────
  const buffer = await wb.xlsx.writeBuffer();
  const blob   = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url    = URL.createObjectURL(blob);
  const link   = document.createElement("a");
  link.href    = url;
  link.download = `transaktionen_${selectedMonth || "gesamt"}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

const startEditUser = (user) => {
  setEditingUser(user);
};

const saveUserEdit = async (payload) => {
  if (!payload.username) {
    showToast("Bitte Benutzername eingeben.", "error");
    return;
  }

  const res = await fetch(`/users/${editingUser.id}`, {
    method: "PUT",
    headers: adminHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    await showApiError(res, "Fehler beim Speichern des Benutzers.");
    return;
  }
  setEditingUser(null);
  fetchUsers();
};


const addProduct = async (payload) => {
  if (!payload.name || payload.price == null || !payload.category) {
    showToast("Bitte Name, Preis und Kategorie ausfüllen.", "error");
    return;
  }

  const res = await fetch("/products", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    await showApiError(res, "Fehler beim Speichern des Produkts.");
    return;
  }

  fetchProducts();
};

  const addUser = async (payload) => {
    if (!payload.username) {
      showToast("Bitte Benutzername eingeben.", "error");
      return;
    }
    if (payload.role !== "Mitglied" && !payload.password) {
      showToast("Verwalter und Administratoren benötigen ein Passwort.", "error");
      return;
    }

    const res = await fetch("/users", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      await showApiError(res, "Fehler beim Anlegen des Benutzers.");
      return;
    }

    fetchUsers();
  };

  const getUsernameById = (id) => {
    const user = users.find(u => u.id === id);
    if (user) return user.username;
    // Gelöschter Benutzer: Name aus der Buchung (zum Buchungszeitpunkt gespeichert)
    const tx = transactions.find(t => t.user_id === id && t.username);
    return tx ? tx.username : `#${id}`;
  };

  // Änderungen von Kasse, Terminals und anderen Geräten ohne Neuladen der Seite zeigen
  useEffect(() => (loggedIn ? connectLive() : undefined), [loggedIn]);
  useLive(() => {
    if (!loggedIn) return;
    if (view === "products")      fetchProducts();
    if (view === "transactions")  fetchTransactions(selectedMonth);
    if (view === "users")         fetchUsers();
  });

  // Refresh data whenever the user switches to a view
  useEffect(() => {
    if (!loggedIn) return;
    if (view === "products")      fetchProducts();
    if (view === "transactions")  fetchTransactions(selectedMonth);
    if (view === "users")         fetchUsers();
  }, [view]);

  useEffect(() => {
    if (loggedIn && view === "transactions") fetchTransactions(selectedMonth);
  }, [selectedMonth]);

  useEffect(() => {
    if (loggedIn) {
      fetchProducts();
      fetchTransactions(selectedMonth);
      fetchUsers();
      // Einstellungen vom Server lesen (nicht überschreiben)
      fetch("/settings")
        .then(r => r.ok ? r.json() : null)
        .then(cfg => {
          if (!cfg) return;
          setUseVereinsfl(!!cfg.vereinsflieger_enabled);
          setUseGuest(!!cfg.guest_enabled);
          setFuelEnabled(!!cfg.fuel_enabled);
          setVoucherEnabled(!!cfg.voucher_enabled);
          localStorage.setItem("fuelEnabled", String(!!cfg.fuel_enabled));
          localStorage.setItem("voucherEnabled", String(!!cfg.voucher_enabled));
          setEventEnabled(!!cfg.event_enabled);
          localStorage.setItem("eventEnabled", String(!!cfg.event_enabled));
          localStorage.setItem("vereinsflEnabled",   String(!!cfg.vereinsflieger_enabled));
          localStorage.setItem("guestEnabled", String(!!cfg.guest_enabled));
          const guestCash = cfg.guest_cash_enabled !== false;
          setGuestCashEnabled(guestCash);
          localStorage.setItem("guestCashEnabled", String(guestCash));
          setGuestMemberPriceEnabled(!!cfg.guest_member_price_enabled);
          setSumupEnabled(!!cfg.sumup_enabled);
          setSumupTerminalEnabled(!!cfg.sumup_terminal_enabled);
          setSumupCheckoutEnabled(!!cfg.sumup_checkout_enabled);
          localStorage.setItem("sumupEnabled",         String(!!cfg.sumup_enabled));
          localStorage.setItem("sumupTerminalEnabled", String(!!cfg.sumup_terminal_enabled));
          localStorage.setItem("sumupCheckoutEnabled", String(!!cfg.sumup_checkout_enabled));
          setLockEnabled(!!cfg.lock_enabled);
          if (cfg.lock_pin)         setLockPin(Number(cfg.lock_pin));
          if (cfg.lock_active_high !== undefined) setLockActiveHigh(!!cfg.lock_active_high);
          const rfid = cfg.rfid_enabled !== false;
          setRfidEnabled(rfid);
          localStorage.setItem("rfidEnabled", String(rfid));
          if (cfg.club_name) {
            setClubName(cfg.club_name);
            localStorage.setItem("clubName", cfg.club_name);
            document.title = cfg.club_name;
          }
          if (cfg.stock_enabled !== undefined) {
            setStockEnabled(!!cfg.stock_enabled);
            localStorage.setItem("stockEnabled", String(!!cfg.stock_enabled));
          }
          if (cfg.balance_enabled !== undefined) {
            setBalanceEnabled(!!cfg.balance_enabled);
            localStorage.setItem("balanceEnabled", String(!!cfg.balance_enabled));
          }
          if (cfg.min_balance !== undefined) {
            setMinBalance(Number(cfg.min_balance));
            localStorage.setItem("minBalance", String(cfg.min_balance));
          }
          if (cfg.screensaver_icon) {
            setScreensaverIcon(cfg.screensaver_icon);
            localStorage.setItem("screensaverIcon", cfg.screensaver_icon);
          }
          if (cfg.demo_mode) setIsDemo(true);
        })
        .catch(() => {});
    }
  }, [loggedIn]);

  const onIdleTimeout = () => { doLogout(); setSessionMsg("Du wurdest abgemeldet, weil länger nichts passiert ist."); };

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const hasSidebar = useMediaQuery(SIDEBAR_QUERY);

  const navigate = useCallback((v) => {
    setView(v);
    setMobileMenuOpen(false);
  }, []);

  const NAV_ITEMS = [
    { id: "dashboard",       label: "Dashboard", icon: LayoutDashboard },
    { id: "transactions",    label: "Transaktionen", icon: ArrowLeftRight },
    { id: "users",           label: "Benutzer", icon: Users },
    { id: "products",        label: "Produkte", icon: Package },
    { id: "categories",      label: "Kategorien", icon: Tags },
    ...(fuelEnabled ? [{ id: "fuel", label: "Tankstelle", icon: Fuel }] : []),
    ...(voucherEnabled ? [{ id: "vouchers", label: "Gutscheine", icon: Gift }] : []),
    ...(eventEnabled ? [{ id: "events", label: "Feste", icon: PartyPopper }] : []),
    { id: "status",          label: "Status", icon: Activity },
    { id: "settings",        label: "Einstellungen", icon: Settings },
    { id: "help",            label: "Hilfe", icon: BookOpen },
  ].filter(item => allowedViews.includes(item.id));

  if (setupNeeded) return <SetupWizard onComplete={() => {
    ["loggedIn", "currentUser", "userRole", "userId", "sessionToken"].forEach(k => sessionStorage.removeItem(k));
    setLoggedIn(false);
    setSetupNeeded(false);
  }} />;
  if (!loggedIn) return <Login setLoggedIn={setLoggedIn} setView={setView} message={sessionMsg} onMessageDismiss={() => setSessionMsg("")} isDemo={isDemo} />;

  return (
    <AuthContext.Provider value={authFetch}>
    <ConfirmProvider>
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 flex items-stretch">

      {/* Seitenleiste. Nur eine der beiden Navigationen ist eingehängt, sonst liefe der Abmelde-Timer doppelt */}
      {hasSidebar && (
        <aside className="sticky top-0 h-screen w-56 shrink-0 flex flex-col border-r border-slate-800" style={{ background: darkMode ? "#020617" : "#0f172a" }}>
          <div className="flex items-center gap-2 px-4 h-16 shrink-0">
            <img src="/logo-icon.svg" alt="Logo" style={{ height: 32, width: 32, borderRadius: 8 }} />
            <span className="text-sm font-semibold text-white truncate">{clubName}</span>
          </div>
          <nav aria-label="Hauptnavigation" className="flex-1 overflow-y-auto px-2 flex flex-col gap-1">
            {NAV_ITEMS.map(item => (
              <NavBtn key={item.id} active={view === item.id} onClick={() => navigate(item.id)} mobile aria-current={view === item.id ? "page" : undefined}>
                <span className="flex items-center gap-3"><item.icon size={18} aria-hidden="true" />{item.label}</span>
              </NavBtn>
            ))}
          </nav>
          <div className="p-2 border-t border-slate-800 flex flex-col gap-1">
            <NavBtn onClick={() => setDarkMode(d => !d)} mobile>
              <span className="flex items-center gap-3">
                {darkMode ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
                {darkMode ? "Heller Modus" : "Dunkler Modus"}
              </span>
            </NavBtn>
            <NavBtn onClick={doLogout} danger mobile>
              <span className="flex items-center gap-3"><LogOut size={18} aria-hidden="true" />Abmelden</span>
            </NavBtn>
            <div className="flex items-center gap-2 px-4 pt-1 text-xs text-slate-500">
              Automatisch abmelden in <CountdownTimer loggedIn={loggedIn} onTimeout={onIdleTimeout} />
            </div>
          </div>
        </aside>
      )}

      <div className="flex-1 min-w-0">

      {/* Demo-Banner */}
      {isDemo && (
        <div className="bg-amber-400 text-amber-950 text-center text-xs font-semibold py-1.5 px-4">
          Demo-Modus · Daten werden regelmäßig zurückgesetzt · Login:{" "}
          <code className="bg-black/10 px-1 rounded">admin</code> /{" "}
          <code className="bg-black/10 px-1 rounded">admin1234</code>
        </div>
      )}

      {/* Obere Leiste auf schmalen Bildschirmen */}
      {!hasSidebar && <header style={{ background: darkMode ? "#020617" : "#0f172a", borderBottom: "1px solid #1e293b", position: "sticky", top: 0, zIndex: 50 }}>
        <div style={{ maxWidth: 1280, margin: "0 auto" }} className="px-4 sm:px-6">
          <div style={{ display: "flex", alignItems: "center", height: 56, gap: 16 }}>

            {/* Brand */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              <img src="/logo-icon.svg" alt="Logo" style={{ height: 28, width: "auto", borderRadius: 6 }} />
              <span style={{ fontWeight: 600, color: "white", fontSize: 14 }}>{clubName}</span>
            </div>

            {/* Right side */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
              <NavBtn onClick={() => setDarkMode(d => !d)} title={darkMode ? "Heller Modus" : "Dunkler Modus"} aria-label={darkMode ? "Heller Modus" : "Dunkler Modus"}>
                {darkMode ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
              </NavBtn>
              <CountdownTimer loggedIn={loggedIn} onTimeout={onIdleTimeout} />
              <NavBtn onClick={() => setMobileMenuOpen(o => !o)} aria-label="Menü" aria-expanded={mobileMenuOpen}>
                {mobileMenuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
              </NavBtn>
            </div>
          </div>

          {/* Mobile Dropdown */}
          {mobileMenuOpen && (
            <div style={{ borderTop: "1px solid #1e293b", paddingBottom: 12, paddingTop: 8, maxHeight: "calc(100dvh - 96px)", overflowY: "auto" }}>
              {NAV_ITEMS.map(item => (
                <NavBtn key={item.id} active={view === item.id} onClick={() => navigate(item.id)} mobile>
                  <span className="flex items-center gap-3"><item.icon size={18} aria-hidden="true" />{item.label}</span>
                </NavBtn>
              ))}
              <div style={{ borderTop: "1px solid #1e293b", marginTop: 8, paddingTop: 8 }}>
                <NavBtn onClick={doLogout} danger mobile>Abmelden</NavBtn>
              </div>
            </div>
          )}
        </div>
      </header>}

      {/* Content */}
      <main className="max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6">

      {view === "dashboard" && <DashboardView onOpenProduct={(product) => { setView("products"); setEditingProduct(product); }} />}

      {view === "settings" && (
        <SettingsView
          showToast={showToast}
          useVereinsfl={useVereinsfl}
          useGuest={useGuest}
          guestCashEnabled={guestCashEnabled}
          guestMemberPriceEnabled={guestMemberPriceEnabled}
          rfidEnabled={rfidEnabled}
          toggleSetting={toggleSetting}
          lockEnabled={lockEnabled}
          lockPin={lockPin}
          lockActiveHigh={lockActiveHigh}
          saveLockSettings={saveLockSettings}
          stockEnabled={stockEnabled}
          balanceEnabled={balanceEnabled}
          minBalance={minBalance}
          saveMinBalance={saveMinBalance}
          screensaverIcon={screensaverIcon}
          saveScreensaverIcon={saveScreensaverIcon}
          leaderboardEnabled={leaderboardEnabled}
          fuelEnabled={fuelEnabled}
          voucherEnabled={voucherEnabled}
          eventEnabled={eventEnabled}
          clubName={clubName}
          sumupEnabled={sumupEnabled}
          sumupTerminalEnabled={sumupTerminalEnabled}
          sumupCheckoutEnabled={sumupCheckoutEnabled}
          isDemo={isDemo}
          saveClubName={(name) => {
            return _saveSettings({ club_name: name }).then(r => {
              if (r.ok) {
                setClubName(name);
                localStorage.setItem("clubName", name);
                document.title = name;
              }
              return r;
            });
          }}
        />
      )}

      {view === "products" && (
        <ProductsView
          useVereinsfl={useVereinsfl}
          useGuest={useGuest}
          stockEnabled={stockEnabled}
          products={products}
          addProduct={addProduct}
          startEditProduct={startEditProduct}
          deleteProduct={deleteProduct}
          editingProduct={editingProduct}
          saveProductEdit={saveProductEdit}
          setEditingProduct={setEditingProduct}
          syncProducts={syncProducts}
          showToast={showToast}
        />
      )}
      {view === "transactions" && (
        <>
          <TransactionsView
            filteredTransactions={filteredTransactions}
            exportTransactions={exportTransactions}
            selectedMonth={selectedMonth}
            setSelectedMonth={setSelectedMonth}
            getUsernameById={getUsernameById}
            fetchTransactions={fetchTransactions}
            useVereinsfl={useVereinsfl}
            isDemo={isDemo}
            showToast={showToast}
          />
        </>
      )}

      {view === "users" && (
        <UsersView
          isAdministrator={userRole === "Administrator"}
          useVereinsfl={useVereinsfl}
          balanceEnabled={balanceEnabled}
          importUsers={importUsers}
          importUsersCSV={importUsersCSV}
          users={users}
          addUser={addUser}
          startEditUser={startEditUser}
          deleteUser={deleteUser}
          editingUser={editingUser}
          saveUserEdit={saveUserEdit}
          setEditingUser={setEditingUser}
          resetUserPin={resetUserPin}
          loadUsers={fetchUsers}
          onBalanceChange={async (userId, amount) => {
            const res = await fetch(`/users/${userId}/balance`, {
              method: "POST",
              headers: adminHeaders(),
              body: JSON.stringify({ amount }),
            });
            if (res.ok) {
              showToast(`Guthaben aktualisiert`);
              fetchUsers();
            } else {
              showToast("Fehler beim Aktualisieren des Guthabens.", "error");
            }
          }}
        />
      )}

      {view === "categories" && (
        <CategoriesView />
      )}

      {view === "fuel" && fuelEnabled && (
        <TankstelleView isAdministrator={userRole === "Administrator"} vereinsflieger={useVereinsfl} showToast={showToast} />
      )}

      {view === "vouchers" && voucherEnabled && (
        <GutscheineView isAdministrator={userRole === "Administrator"} vereinsflieger={useVereinsfl} showToast={showToast} />
      )}

      {view === "events" && eventEnabled && (
        <EventsView showToast={showToast} />
      )}

      {view === "status" && (
        <StatusView />
      )}

      {view === "help" && (
        <Suspense fallback={<p className="text-sm text-slate-500">Handbuch wird geladen…</p>}>
          <HelpView />
        </Suspense>
      )}

      </main>

      </div>

      {backendDown && (
        <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-slate-950/90 backdrop-blur-sm text-center px-6">
          <div className="h-10 w-10 rounded-full border-4 border-slate-600 border-t-white animate-spin" />
          <div className="text-lg font-semibold text-white">
            Server wird neu gestartet…
          </div>
          <div className="text-sm text-slate-400 max-w-sm">
            Die Verbindung wird automatisch wiederhergestellt. Du bleibst angemeldet.
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.type}`} onClick={() => setToast(null)}>
          <span className="toast-icon">
            {toast.type === "success" ? "✓" : toast.type === "error" ? "✕" : "ℹ"}
          </span>
          <span>{toast.message}</span>
          <span className="toast-close">✕</span>
        </div>
      )}
    </div>
    </ConfirmProvider>
    </AuthContext.Provider>
  );
}
