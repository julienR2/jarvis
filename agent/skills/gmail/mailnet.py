"""IMAP4_SSL, SMTP_SSL and SMTP that also work where the only way out is a proxy.

With HTTPS_PROXY set, the connection is opened with an HTTP CONNECT through it,
then TLS goes to the mail server itself, certificate checked. Without it, these
are the stdlib classes.
"""
import imaplib
import os
import smtplib
import socket
import ssl
from urllib.parse import urlsplit
from urllib.request import proxy_bypass_environment

PROXY = os.environ.get("https_proxy") or os.environ.get("HTTPS_PROXY")

IMAP4_SSL, SMTP_SSL, SMTP = imaplib.IMAP4_SSL, smtplib.SMTP_SSL, smtplib.SMTP


def _tunnel(host, port, *timeout):
    """A socket to host:port through the proxy."""
    url = urlsplit(PROXY if "//" in PROXY else "//" + PROXY)
    sock = socket.create_connection((url.hostname, url.port or 80), *timeout)
    target = f"{host}:{port}"
    sock.sendall(f"CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n".encode())
    reply = b""
    # One byte at a time: the server's greeting can follow right behind.
    while not reply.endswith(b"\r\n\r\n") and len(reply) < 8192:
        byte = sock.recv(1)
        if not byte:
            break
        reply += byte
    status = reply.split(b"\r\n")[0].decode("latin-1")
    if status.split()[1:2] != ["200"]:
        sock.close()
        raise OSError(f"proxy {url.hostname} refused CONNECT {target}: {status or 'connection closed'}")
    return sock


if PROXY:
    class IMAP4_SSL(imaplib.IMAP4_SSL):
        def __init__(self, *args, ssl_context=None, **kwargs):
            super().__init__(*args, ssl_context=ssl_context or ssl.create_default_context(), **kwargs)

        def _create_socket(self, timeout=None):
            if proxy_bypass_environment(self.host):
                return super()._create_socket(timeout)
            sock = _tunnel(self.host, self.port, *([] if timeout is None else [timeout]))
            return self.ssl_context.wrap_socket(sock, server_hostname=self.host)

    class SMTP(smtplib.SMTP):
        def _get_socket(self, host, port, timeout):
            if proxy_bypass_environment(host):
                return super()._get_socket(host, port, timeout)
            return _tunnel(host, port, timeout)

        def starttls(self, *, context=None):
            return super().starttls(context=context or ssl.create_default_context())

    # SMTP sits after smtplib.SMTP_SSL in the method order, so SSL wraps its tunnel.
    class SMTP_SSL(smtplib.SMTP_SSL, SMTP):
        def __init__(self, *args, context=None, **kwargs):
            super().__init__(*args, context=context or ssl.create_default_context(), **kwargs)
