/* Dashboard: beanstandete Buchungen. Sehen dürfen Verwalter, entscheiden (stornieren) nur Administratoren. */
import { useEffect, useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { useAuth } from "../AuthContext";
import { formatEuro } from "../lib/money";
import { Button } from "./ui/button";
import { useConfirm } from "./ui/confirm";
import { SectionCard } from "./ui/section-card";

export default function DisputesCard() {
  const authFetch = useAuth();
  const confirm = useConfirm();
  const [disputes, setDisputes] = useState([]);
  const [error, setError] = useState("");
  const isAdministrator = sessionStorage.getItem("userRole") === "Administrator";

  const load = async () => {
    try {
      const res = await authFetch("/disputes");
      if (res.ok) setDisputes(await res.json());
    } catch {}
  };
  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, []);

  const decide = async (d, action) => {
    if (action === "accept" && !(await confirm({
      title: "Buchung stornieren?",
      message: `${d.username}: ${d.items} (${formatEuro(d.total)}). Das lässt sich nicht rückgängig machen.`,
      confirmLabel: "Stornieren",
      danger: true,
    }))) return;
    setError("");
    const res = await authFetch(`/disputes/${d.id}/${action}`, { method: "POST" });
    if (!res.ok) setError("Das hat nicht geklappt.");
    load();
  };

  if (disputes.length === 0) return null;
  return (
    <SectionCard title={`Beanstandete Buchungen (${disputes.length})`} description="Von Mitgliedern in der Handy-Ansicht gemeldet.">
      {error && <p role="alert" className="text-sm text-red-500 mt-0">{error}</p>}
      <ul className="m-0 p-0 list-none divide-y divide-slate-200 dark:divide-slate-800">
        {disputes.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <div className="font-semibold text-sm flex items-center gap-2">
                <MessageSquareWarning className="h-4 w-4 text-amber-500 shrink-0" aria-hidden="true" />
                {d.username} · {d.items} · {formatEuro(d.total)}
              </div>
              <div className="text-sm break-words">„{d.reason}“</div>
              <div className="text-xs text-slate-400">{new Date(d.timestamp).toLocaleString("de-DE")} · Transaktion #{d.transaction_id}</div>
            </div>
            {isAdministrator ? (
              <div className="flex gap-2">
                <Button size="sm" onClick={() => decide(d, "accept")}>Stornieren</Button>
                <Button size="sm" variant="secondary" onClick={() => decide(d, "reject")}>Ablehnen</Button>
              </div>
            ) : (
              <span className="text-xs text-slate-400">Entscheidet ein Administrator</span>
            )}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
