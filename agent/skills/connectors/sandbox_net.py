"""Mail (and any raw TCP) from inside the agent's sandbox.

In the sandbox, traffic leaves through a proxy. Its HTTP proxy decrypts what
goes through it and only understands web requests, so IMAP and SMTP fail
there. Its SOCKS proxy relays raw TCP untouched — the server's own TLS end to
end. Python's imaplib and smtplib don't use a proxy on their own; these
drop-in classes connect through SOCKS when the sandbox provides one, and
exactly like the standard ones otherwise.

    import sys; sys.path.insert(0, "/jarvis/agent/skills/connectors")
    from sandbox_net import IMAP4_SSL, SMTP, SMTP_SSL, create_connection

    m = IMAP4_SSL("imap.gmail.com")              # instead of imaplib.IMAP4_SSL
    with SMTP("smtp.gmail.com", 587) as s:       # instead of smtplib.SMTP (STARTTLS)
        s.starttls(); ...
    sock = create_connection(("host", 22))       # any other TCP service
"""

import imaplib
import os
import smtplib
import socket
import struct
from urllib.parse import urlparse


def _socks():
    """The sandbox's SOCKS proxy (it advertises it as the FTP proxy), or None."""
    for name in ("FTP_PROXY", "ftp_proxy", "ALL_PROXY", "all_proxy"):
        raw = os.environ.get(name, "")
        if raw.startswith("socks"):
            u = urlparse(raw)
            return u.hostname, u.port or 1080, u.username or "", u.password or ""
    return None


def _read(s, n):
    while n > 0:
        chunk = s.recv(n)
        if not chunk:
            raise OSError("SOCKS proxy closed the connection")
        n -= len(chunk)


def create_connection(address, timeout=None, source_address=None):
    """socket.create_connection, through the sandbox's SOCKS5 proxy when there is one."""
    proxy = _socks()
    if not proxy:
        return socket.create_connection(address, timeout, source_address)
    host, port = address
    phost, pport, user, password = proxy
    s = socket.create_connection((phost, pport), timeout)
    try:
        if user:
            s.sendall(b"\x05\x01\x02")
            if s.recv(2) != b"\x05\x02":
                raise OSError("SOCKS proxy refused username/password auth")
            u, p = user.encode(), password.encode()
            s.sendall(b"\x01" + bytes([len(u)]) + u + bytes([len(p)]) + p)
            if s.recv(2)[1:2] != b"\x00":
                raise OSError("SOCKS proxy rejected the credentials")
        else:
            s.sendall(b"\x05\x01\x00")
            if s.recv(2) != b"\x05\x00":
                raise OSError("SOCKS proxy wants authentication")
        h = host.encode()
        s.sendall(b"\x05\x01\x00\x03" + bytes([len(h)]) + h + struct.pack(">H", port))
        reply = s.recv(4)
        if len(reply) < 2 or reply[1] != 0:
            raise OSError(f"SOCKS connect to {host}:{port} failed (code {reply[1] if len(reply) > 1 else '?'})")
        # Skip the bound address and port that end the reply.
        kind = reply[3] if len(reply) > 3 else 1
        if kind == 3:
            _read(s, s.recv(1)[0] + 2)
        else:
            _read(s, (16 if kind == 4 else 4) + 2)
        return s
    except Exception:
        s.close()
        raise


class IMAP4(imaplib.IMAP4):
    def _create_socket(self, timeout):
        return create_connection((self.host, self.port), timeout)


class IMAP4_SSL(imaplib.IMAP4_SSL):
    def _create_socket(self, timeout):
        sock = create_connection((self.host, self.port), timeout)
        return self.ssl_context.wrap_socket(sock, server_hostname=self.host)


class SMTP(smtplib.SMTP):
    def _get_socket(self, host, port, timeout):
        return create_connection((host, port), timeout, self.source_address)


class SMTP_SSL(smtplib.SMTP_SSL):
    def _get_socket(self, host, port, timeout):
        sock = create_connection((host, port), timeout, self.source_address)
        return self.context.wrap_socket(sock, server_hostname=self._host)
