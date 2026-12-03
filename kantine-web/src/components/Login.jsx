import { useState, useEffect } from "react";
import { Button } from "./ui/button";

export default function Login({ setLoggedIn, setView, message, onMessageDismiss, isDemo }) {
  const [loginUser, setLoginUser] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [error, setError] = useState("");
  const [appName, setAppName] = useState(localStorage.getItem("clubName") || "Vereinskantine");

  useEffect(() => {
    fetch("/settings")
      .then(r => r.ok ? r.json() : null)
      .then(cfg => { if (cfg?.club_name) { setAppName(cfg.club_name); document.title = cfg.club_name; } })
      .catch(() => {});
  }, []);

  const handleLogin = async () => {
    if (!loginUser || !loginPass) {
      setError("Bitte Benutzername und Passwort eingeben.");
      return;
    }
    try {
      const res = await fetch("/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });

      if (res.ok) {
        const data = await res.json();
        loginSuccess(data.username, data.role, data.user_id, data.token);
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (res.status === 429 || res.status === 403) {
        setError(data.detail || "Kein Zugang zum Admin-Panel.");
      } else {
        setError("Falscher Benutzername oder Passwort.");
      }
    } catch {
      setError("Server nicht erreichbar.");
    }
  };

  const loginSuccess = (username, role, userId, token) => {
    sessionStorage.setItem("loggedIn", "true");
    sessionStorage.setItem("currentUser", username);
    sessionStorage.setItem("userRole", role);
    sessionStorage.setItem("userId", String(userId));
    sessionStorage.setItem("loginTimestamp", Date.now());
    sessionStorage.setItem("sessionToken", token);
    setLoggedIn(true);
    setView("dashboard");
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") handleLogin();
  };

  return (
    <div className="login-container">
      <div className="login-card">
        {isDemo && (
          <div
            onClick={() => { setLoginUser("admin"); setLoginPass("admin1234"); }}
            className="demo-banner"
          >
            Demo-Modus · Zugangsdaten: <code>admin</code> / <code>admin1234</code>
            <span className="demo-banner-hint">→ zum Einfügen klicken</span>
          </div>
        )}
        <div className="grid gap-4 p-4">
          <div style={{ display: "flex", justifyContent: "center", marginBottom: 8 }}>
            <img src="/logo-icon.svg" alt={appName} style={{ height: 72, width: 72, borderRadius: 16 }} />
          </div>
          <h1 className="text-2xl font-bold">{appName}</h1>
          {message && (
            <div className="session-message" onClick={onMessageDismiss}>
              {message}
            </div>
          )}

          <input
            placeholder="Benutzername"
            value={loginUser}
            onChange={e => setLoginUser(e.target.value)}
            onKeyDown={handleKeyDown}
            autoFocus
          />

          <input
            type="password"
            placeholder="Passwort"
            value={loginPass}
            onChange={e => setLoginPass(e.target.value)}
            onKeyDown={handleKeyDown}
          />

          <Button onClick={handleLogin} className="w-full" style={{ padding: 12, fontSize: 16, fontWeight: 600, borderRadius: 8 }}>Anmelden</Button>
          {error && <div className="text-red-500">{error}</div>}
        </div>
      </div>
    </div>
  );
}
