"""Mailversand über den SMTP-Server des Vereins (Standardbibliothek, keine zusätzliche Abhängigkeit).
Zugangsdaten stehen in der .env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, SMTP_SECURITY."""
import os
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr

import mailtemplates

_TIMEOUT = 20


def is_configured() -> bool:
    return bool(os.getenv("SMTP_HOST") and (os.getenv("SMTP_FROM") or os.getenv("SMTP_USER")))


def _send(msg: EmailMessage) -> None:
    if os.getenv("DEMO_MODE") == "1":  # sonst verschickt jeder Besucher Mails über den Demo-Server
        raise RuntimeError("Im Demo-Modus werden keine E-Mails verschickt")
    host = os.getenv("SMTP_HOST", "")
    security = (os.getenv("SMTP_SECURITY") or "starttls").lower()
    port = int(os.getenv("SMTP_PORT") or (465 if security == "ssl" else 587 if security == "starttls" else 25))
    user, password = os.getenv("SMTP_USER", ""), os.getenv("SMTP_PASSWORD", "")
    ctx = ssl.create_default_context()
    if security == "ssl":
        server: smtplib.SMTP = smtplib.SMTP_SSL(host, port, timeout=_TIMEOUT, context=ctx)
    else:
        server = smtplib.SMTP(host, port, timeout=_TIMEOUT)
    try:
        server.ehlo()
        if security == "starttls":
            server.starttls(context=ctx)
            server.ehlo()
        if user:
            server.login(user, password)
        server.send_message(msg)
    finally:
        try:
            server.quit()
        except Exception:
            pass


def _message(to: list, subject: str, body: str, club: str) -> EmailMessage:
    sender = os.getenv("SMTP_FROM") or os.getenv("SMTP_USER", "")
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((club, sender)) if club else sender
    msg["To"] = ", ".join(to)
    msg.set_content(body)
    mailtemplates.attach_design(msg, body, club)  # HTML-Fassung, wenn das Aussehen eingeschaltet ist
    return msg


def send_voucher(to: list, voucher: dict, pdf: bytes, club: str = "") -> None:
    value = f"{voucher['value']:.2f}".replace(".", ",")
    who = voucher.get("recipient_name") or voucher.get("guest_name")
    subject, body = mailtemplates.render("voucher", {
        "gutschein": voucher["product_name"], "wert": f"{value} €", "code": voucher["code"],
        "fuer": f" für {who}" if who else ""}, club)
    msg = _message(to, subject, body, club)
    msg.add_attachment(pdf, maintype="application", subtype="pdf", filename=f"Gutschein-{voucher['code']}.pdf")
    _send(msg)


def send_text(to: list, subject: str, body: str, club: str = "") -> None:
    _send(_message(to, subject, body, club))


def send_pdf(to: str, subject: str, body: str, pdf: bytes, filename: str, club: str = "") -> None:
    msg = _message([to], subject, body, club)
    msg.add_attachment(pdf, maintype="application", subtype="pdf", filename=filename)
    _send(msg)


def send_file(to: str, subject: str, body: str, data: bytes, filename: str, club: str = "") -> None:
    msg = _message([to], subject, body, club)
    msg.add_attachment(data, maintype="application", subtype="zip", filename=filename)
    _send(msg)


def send_test(to: str, club: str = "") -> None:
    _send(_message([to], "Testmail der Vereinskantine", "Der Mailversand ist korrekt eingerichtet.", club))
