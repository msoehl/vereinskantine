"""E-Mails an Mitglieder: Warnung bei knappem Guthaben und monatlicher Kontoauszug.

Beides ist ab Werk aus. Der Verein schaltet es ein, je Mitglied lässt es sich abwählen.
E-Mail-Adressen sehen nur angemeldete Administratoren, nie die Kasse."""
import logging
import math
import threading
import time
from datetime import datetime

from fastapi import Depends, HTTPException

import mailer
import models
from database import SessionLocal
from models import get_local_now

logger = logging.getLogger(__name__)

DEFAULT_SETTINGS = {"notify_lowbalance": False, "notify_lowbalance_threshold": 5.0,
                    "notify_statement": False, "notify_statement_last": "", "notify_error": ""}
SECRET_SETTINGS = tuple(DEFAULT_SETTINGS)

_MONTH_NAMES = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August",
                "September", "Oktober", "November", "Dezember"]
_MAX_FAILURES = 3  # danach liegt es am Mailserver, nicht an einzelnen Adressen
_lock = threading.Lock()


def _euro(value: float) -> str:
    return f"{value:,.2f}".replace(",", " ").replace(".", ",").replace(" ", ".") + " €"


def _previous_month(now: datetime) -> str:
    year, month = (now.year, now.month - 1) if now.month > 1 else (now.year - 1, 12)
    return f"{year}-{month:02d}"


def _members(db):
    return (db.query(models.User)
            .filter(models.User.pos_enabled == True, models.User.email != None, models.User.email != "",
                    models.User.username != "Gästeverkauf")
            .order_by(models.User.id).all())


def _footer(club: str) -> str:
    return f"\nViele Grüße\n{club or 'Dein Verein'}\n\nDu möchtest diese E-Mails nicht mehr? Sag dem Vorstand Bescheid.\n"


def _topups(db, user_id: int, month: str, pattern) -> list:
    year, m = int(month[:4]), int(month[5:])
    entries = (db.query(models.ActivityLog)
               .filter(models.ActivityLog.entity_type == "user", models.ActivityLog.entity_id == user_id,
                       models.ActivityLog.timestamp >= datetime(year, m, 1),
                       models.ActivityLog.timestamp < datetime(year + m // 12, m % 12 + 1, 1))
               .order_by(models.ActivityLog.timestamp).all())
    rows = []
    for entry in entries:
        found = pattern.match(entry.description or "")
        if found:
            amount = float(found.group(2))
            rows.append((entry.timestamp, amount if found.group(1) == "aufgeladen" else -amount))
    return rows


def register(app, ctx) -> None:
    def remember(**values) -> None:
        with ctx.settings_update_lock:
            settings = ctx.read_settings()
            settings.pop("demo_mode", None)
            settings.update(values)
            ctx.write_settings(settings)

    def deliver(jobs) -> tuple:
        """jobs: (Adresse, Betreff, Text, merken). Gibt (verschickt, Fehlertext) zurück."""
        club = str(ctx.read_settings().get("club_name") or "")
        sent, failures, error = 0, 0, ""
        for address, subject, body, done in jobs:
            try:
                mailer.send_text([address], subject, body + _footer(club), club)
            except Exception as e:
                failures += 1
                error = f"{address}: {e}"[:300]
                logger.warning(f"E-Mail an Mitglied nicht verschickt: {error}")
                if failures >= _MAX_FAILURES:
                    break
                continue
            failures = 0
            sent += 1
            done()
        return sent, error

    def send_low_balance() -> int:
        settings = ctx.read_settings()
        if not (settings.get("notify_lowbalance") and settings.get("balance_enabled") and mailer.is_configured()):
            return 0
        threshold = float(settings.get("notify_lowbalance_threshold") or 0)
        db = SessionLocal()
        try:
            jobs = []
            for user in _members(db):
                balance = float(user.balance or 0)
                if balance >= threshold:
                    user.lowbalance_warned = False  # beim nächsten Unterschreiten wieder warnen
                elif user.mail_lowbalance and not user.lowbalance_warned:
                    def done(u=user):
                        u.lowbalance_warned = True
                        db.commit()
                    jobs.append((user.email, "Dein Kantinen-Guthaben wird knapp",
                                 f"Hallo {user.username},\n\ndein Guthaben in der Kantine beträgt noch {_euro(balance)}.\n"
                                 "Bitte lade es bei Gelegenheit wieder auf.\n", done))
            db.commit()
            sent, error = deliver(jobs)
            if jobs:
                remember(notify_error=error)
            return sent
        finally:
            db.close()

    def send_statements() -> int:
        """Schickt den Kontoauszug des Vormonats an alle, die ihn noch nicht haben."""
        settings = ctx.read_settings()
        month = _previous_month(get_local_now())
        if not (settings.get("notify_statement") and mailer.is_configured()) \
                or str(settings.get("notify_statement_last") or "") >= month:
            return 0
        title = f"{_MONTH_NAMES[int(month[5:]) - 1]} {month[:4]}"
        db = SessionLocal()
        try:
            jobs = []
            for user in _members(db):
                if not user.mail_statement or (user.statement_month or "") >= month:
                    continue
                data = ctx.kontoauszug(user.id, month, db)
                topups = _topups(db, user.id, month, ctx.balance_log_pattern)
                if not data["transactions"] and not topups:
                    continue  # ohne Bewegung keine Mail
                lines = [f"Hallo {user.username},", "", f"dein Kontoauszug für {title}:", ""]
                if data["transactions"]:
                    lines.append("Käufe")
                    for t in data["transactions"]:
                        day = datetime.fromisoformat(t["timestamp"]).strftime("%d.%m. %H:%M")
                        lines.append(f"  {day}  {_euro(t['total'])}  {t['items']}")
                    lines += ["", f"Summe der Käufe: {_euro(data['total_spent'])}"]
                if topups:
                    lines += ["", "Aufladungen und Abbuchungen"]
                    lines += [f"  {ts:%d.%m. %H:%M}  {'+' if amount >= 0 else ''}{_euro(amount)}" for ts, amount in topups]
                if settings.get("balance_enabled"):
                    lines += ["", f"Dein Guthaben heute ({get_local_now():%d.%m.%Y}): {_euro(data['current_balance'])}"]

                def done(u=user):
                    u.statement_month = month
                    db.commit()
                jobs.append((user.email, f"Dein Kontoauszug {title}", "\n".join(lines) + "\n", done))
            sent, error = deliver(jobs)
            if jobs:
                remember(notify_error=error)
            if not error:
                remember(notify_statement_last=month)
            return sent
        finally:
            db.close()

    def run_due() -> None:
        with _lock:
            send_low_balance()
            send_statements()

    def loop() -> None:
        while True:
            time.sleep(75)
            try:
                if not ctx.demo_mode:
                    run_due()
            except Exception as e:
                logger.warning(f"E-Mails an Mitglieder nicht verschickt: {e}")
            time.sleep(525)  # alle zehn Minuten

    threading.Thread(target=loop, daemon=True, name="member-mails").start()

    def state() -> dict:
        s = ctx.read_settings()
        threshold = float(s.get("notify_lowbalance_threshold") or 0)
        db = SessionLocal()
        try:
            with_email = _members(db)
            total = db.query(models.User).filter(models.User.pos_enabled == True,
                                                 models.User.username.notin_(["Gästeverkauf", "admin"])).count()
            below = sum(1 for u in with_email if u.mail_lowbalance and float(u.balance or 0) < threshold)
        finally:
            db.close()
        return {"lowbalance": bool(s.get("notify_lowbalance")), "threshold": threshold,
                "statement": bool(s.get("notify_statement")), "mail_ready": mailer.is_configured(),
                "balance_enabled": bool(s.get("balance_enabled")), "with_email": len(with_email),
                "members": total, "below": below, "error": s.get("notify_error") or ""}

    @app.get("/admin/notifications")
    def get_notifications(_: str = Depends(ctx.require_administrator)):
        return state()

    @app.post("/admin/notifications")
    def save_notifications(body: dict, _: str = Depends(ctx.require_administrator)):
        try:
            threshold = float(body.get("threshold"))
            if not math.isfinite(threshold) or abs(threshold) > 10000:
                raise ValueError
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Bitte einen Betrag für die Warnung angeben")
        statement = body.get("statement") is True
        values = {"notify_lowbalance": body.get("lowbalance") is True,
                  "notify_lowbalance_threshold": round(threshold, 2),
                  "notify_statement": statement, "notify_error": ""}
        # Beim Einschalten nicht sofort den alten Monat schicken, sondern erst nach Ende des laufenden
        if statement and not ctx.read_settings().get("notify_statement"):
            values["notify_statement_last"] = _previous_month(get_local_now())
        remember(**values)
        return state()

    @app.get("/users/mail")
    def get_user_mail(_: str = Depends(ctx.require_administrator)):
        db = SessionLocal()
        try:
            return {str(u.id): {"email": u.email or "", "mail_lowbalance": bool(u.mail_lowbalance),
                                "mail_statement": bool(u.mail_statement)}
                    for u in db.query(models.User).all()}
        finally:
            db.close()

    app.state.run_due_member_mails = run_due  # für Tests
