import { useState } from "react";

const STEPS = ["Vereinsname", "Passwort", "Fertig"];

function Progress({ step }) {
  return (
    <div className="flex items-center justify-center mb-8">
      {STEPS.map((label, i) => {
        const num    = i + 1;
        const done   = step > num;
        const active = step === num;
        return (
          <div key={num} className="flex items-center">
            <div className="flex flex-col items-center gap-1.5">
              <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-semibold transition-all
                ${done   ? "bg-emerald-500 text-white"
                : active ? "bg-blue-500 text-white ring-4 ring-blue-500/30"
                :          "bg-slate-700 text-slate-400"}`}>
                {done ? (
                  <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 00-1.414 0L8 12.586 4.707 9.293a1 1 0 00-1.414 1.414l4 4a1 1 0 001.414 0l8-8a1 1 0 000-1.414z" clipRule="evenodd"/>
                  </svg>
                ) : num}
              </div>
              <span className={`text-xs font-medium whitespace-nowrap
                ${done ? "text-emerald-400" : active ? "text-blue-400" : "text-slate-500"}`}>
                {label}
              </span>
            </div>
            {i < STEPS.length - 1 && (
              <div className={`w-16 h-px mb-5 mx-1 transition-all ${step > num ? "bg-emerald-500" : "bg-slate-700"}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}

const inputCls = "w-full rounded-xl px-4 py-3 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent";
const inputStyle = { backgroundColor: "#0f172a", border: "1px solid #334155", color: "#f1f5f9" };

export default function SetupWizard({ onComplete }) {
  const [step, setStep]         = useState(1);
  const [clubName, setClubName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm]   = useState("");
  const [error, setError]       = useState("");
  const [loading, setLoading]   = useState(false);
  const [localIp, setLocalIp]   = useState(null);

  const handleStep1Next = () => {
    setError("");
    if (!clubName.trim()) { setError("Bitte einen Vereinsnamen eingeben."); return; }
    setStep(2);
  };

  const handleSubmit = async () => {
    setError("");
    if (password.length < 6) { setError("Passwort muss mindestens 6 Zeichen haben."); return; }
    if (password !== confirm)  { setError("Passwörter stimmen nicht überein."); return; }
    setLoading(true);
    try {
      const res = await fetch("/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ club_name: clubName.trim(), password }),
      });
      if (res.ok) {
        const data = await res.json();
        setLocalIp(data.local_ip || "localhost");
        setStep(3);
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.detail || "Einrichtung fehlgeschlagen.");
      }
    } catch {
      setError("Server nicht erreichbar.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-container">
      <div className="w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden" style={{ backgroundColor: "#1e293b" }}>
        <div className="p-8">

          {/* Logo + Headline */}
          <div className="flex flex-col items-center mb-6">
            <img src="/logo-icon.svg" alt="Vereinskantine" className="w-16 h-16 rounded-2xl shadow-lg mb-4" />
            <h1 className="text-2xl font-bold text-white">Einrichtung</h1>
            <p className="text-sm text-slate-400 mt-1 text-center">
              Richte deine Kantine in wenigen Schritten ein.
            </p>
          </div>

          <Progress step={step} />

          {/* ── Schritt 1: Vereinsname ── */}
          {step === 1 && (
            <div className="flex flex-col gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                  Vereinsname
                </label>
                <input
                  className={inputCls}
                  style={inputStyle}
                  placeholder="z. B. Flugsportclub Musterstadt"
                  value={clubName}
                  onChange={e => setClubName(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && handleStep1Next()}
                  autoFocus
                />
              </div>
              {error && (
                <p className="text-sm text-red-400 bg-red-900/30 border border-red-800 rounded-xl px-3 py-2">{error}</p>
              )}
              <button
                onClick={handleStep1Next}
                className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold py-3 rounded-xl text-sm transition-colors"
              >
                Weiter →
              </button>
            </div>
          )}

          {/* ── Schritt 2: Passwort ── */}
          {step === 2 && (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-slate-400 -mt-2">
                Lege das Admin-Passwort für <strong className="text-white">{clubName}</strong> fest.
              </p>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                  Admin-Passwort
                </label>
                <input
                  type="password"
                  className={inputCls}
                  style={inputStyle}
                  placeholder="Mindestens 6 Zeichen"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && handleSubmit()}
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                  Passwort bestätigen
                </label>
                <input
                  type="password"
                  className={inputCls}
                  style={inputStyle}
                  placeholder="Passwort bestätigen"
                  value={confirm}
                  onChange={e => setConfirm(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && handleSubmit()}
                />
              </div>
              {error && (
                <p className="text-sm text-red-400 bg-red-900/30 border border-red-800 rounded-xl px-3 py-2">{error}</p>
              )}
              <div className="flex gap-3">
                <button
                  onClick={() => { setError(""); setStep(1); }}
                  className="font-medium py-3 px-4 rounded-xl text-sm transition-colors text-slate-300 hover:text-white"
                  style={inputStyle}
                >
                  ← Zurück
                </button>
                <button
                  onClick={handleSubmit}
                  disabled={loading}
                  className="flex-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-semibold py-3 rounded-xl text-sm transition-colors"
                >
                  {loading ? "Wird gespeichert…" : "Einrichtung abschließen"}
                </button>
              </div>
            </div>
          )}

          {/* ── Schritt 3: Erfolg ── */}
          {step === 3 && localIp && (() => {
            const base = `http://${localIp}:8000`;
            return (
              <div className="flex flex-col gap-4">
                <div className="text-center">
                  <div className="text-5xl mb-3">🎉</div>
                  <p className="text-slate-300 text-sm">
                    <strong className="text-white">{clubName}</strong> ist einsatzbereit!
                  </p>
                </div>
                <div className="rounded-xl p-4 flex flex-col gap-3" style={{ backgroundColor: "#0f172a", border: "1px solid #334155" }}>
                  <div>
                    <div className="text-xs font-semibold text-slate-500 mb-1">Kassen-UI</div>
                    <a href={`${base}/kasse`} target="_blank" rel="noreferrer"
                       className="font-mono text-sm text-blue-400 hover:text-blue-300 break-all">
                      {base}/kasse
                    </a>
                  </div>
                  <div style={{ borderTop: "1px solid #1e293b" }} />
                  <div>
                    <div className="text-xs font-semibold text-slate-500 mb-1">Admin-Panel</div>
                    <a href={base} target="_blank" rel="noreferrer"
                       className="font-mono text-sm text-blue-400 hover:text-blue-300 break-all">
                      {base}
                    </a>
                  </div>
                </div>
                <p className="text-xs text-slate-500 text-center">
                  Diese Adressen sind im lokalen Netzwerk erreichbar.
                </p>
                <button
                  onClick={onComplete}
                  className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold py-3 rounded-xl text-sm transition-colors"
                >
                  Zum Admin-Panel →
                </button>
              </div>
            );
          })()}

        </div>
      </div>
    </div>
  );
}
