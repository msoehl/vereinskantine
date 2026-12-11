"""Mailversand über den SMTP-Server des Vereins (Standardbibliothek, keine zusätzliche Abhängigkeit).
Zugangsdaten stehen in der .env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, SMTP_SECURITY."""
import os
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr

_TIMEOUT = 20


def is_configured() -> bool:
    return bool(os.getenv("SMTP_HOST") and (os.getenv("SMTP_FROM") or os.getenv("SMTP_USER")))


def _send(msg: EmailMessage) -> None:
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
    return msg


def send_voucher(to: list, voucher: dict, pdf: bytes, club: str = "") -> None:
    value = f"{voucher['value']:.2f}".replace(".", ",")
    who = voucher.get("recipient_name") or voucher.get("guest_name")
    body = (
        f"Guten Tag,\n\nanbei erhalten Sie Ihren Gutschein{' für ' + who if who else ''}:\n\n"
        f"  {voucher['product_name']} – {value} €\n  Code: {voucher['code']}\n\n"
        "Bitte bringen Sie den Gutschein (ausgedruckt oder auf dem Handy) zur Einlösung mit.\n\n"
        f"Viele Grüße\n{club or 'Ihr Verein'}\n"
    )
    msg = _message(to, f"Ihr Gutschein {voucher['code']}" + (f" – {club}" if club else ""), body, club)
    msg.add_attachment(pdf, maintype="application", subtype="pdf", filename=f"Gutschein-{voucher['code']}.pdf")
    _send(msg)


def send_text(to: list, subject: str, body: str, club: str = "") -> None:
    _send(_message(to, subject, body, club))


def send_file(to: str, subject: str, body: str, data: bytes, filename: str, club: str = "") -> None:
    msg = _message([to], subject, body, club)
    msg.add_attachment(data, maintype="application", subtype="zip", filename=filename)
    _send(msg)


def send_test(to: str, club: str = "") -> None:
    _send(_message([to], "Testmail der Vereinskantine", "Der Mailversand ist korrekt eingerichtet.", club))
