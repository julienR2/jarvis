#!/usr/bin/env python3
"""Push to GitHub through its REST API instead of `git`.

Why: in the agent's sandbox $GITHUB_TOKEN holds a placeholder that the
sandbox's proxy swaps for the real token only in an `Authorization` header to
GitHub's hosts. `git` sends the token base64-encoded in Basic auth, where the
proxy can't see it, so `git push` fails. The API takes the token as a Bearer
header, so everything below works — and works the same outside the sandbox.

  gh_push.py fetch  OWNER/REPO DIR [--ref BRANCH]
      Download the repo (tarball) into DIR, to read or edit it.

  gh_push.py push   OWNER/REPO DIR --message MSG [--branch B] [--base B]
                    [--prefix PATH] [--replace] [--delete PATH ...]
                    [--create] [--public]
      Write the files under DIR into the repo as ONE commit on --branch
      (default: the repo's default branch). A branch that doesn't exist yet is
      created from --base (default: the default branch) — that's how you
      prepare a pull request. By default the files are laid over what's there;
      --replace makes DIR the whole content. --prefix puts DIR's files under a
      subfolder. --delete removes paths. --create makes the repo first if it
      doesn't exist (private unless --public).

  gh_push.py pages  OWNER/REPO [--branch B] [--path /|/docs]
      Turn on GitHub Pages for the branch (default: default branch, root).
      Prints the site URL.

Open a PR afterwards with the API (see SKILL.md).
"""

import argparse
import base64
import io
import json
import os
import sys
import tarfile
import urllib.error
import urllib.request

API = "https://api.github.com"
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv"}


def token() -> str:
    t = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if not t:
        sys.exit("GITHUB_TOKEN is not set (load the github connector)")
    return t


def call(method, path, body=None, ok=(200, 201), raw=False):
    req = urllib.request.Request(
        path if path.startswith("http") else API + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {token()}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            **({"Content-Type": "application/json"} if body is not None else {}),
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            data = r.read()
            return data if raw else (json.loads(data) if data else {})
    except urllib.error.HTTPError as e:
        if e.code in ok:
            return {}
        detail = e.read().decode(errors="replace")[:500]
        raise SystemExit(f"{method} {path}: HTTP {e.code} {detail}")


def exists(path) -> bool:
    try:
        call("GET", path)
        return True
    except SystemExit as e:
        if "HTTP 404" in str(e):
            return False
        raise


def default_branch(repo) -> str:
    return call("GET", f"/repos/{repo}")["default_branch"]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def tarball(repo, ref) -> bytes:
    """The API answers with a redirect to a signed codeload.github.com URL.
    Follow it WITHOUT the Authorization header: the URL carries its own token,
    and in the sandbox the header holds a placeholder that is only filled in
    for api.github.com — codeload would see the placeholder and refuse."""
    req = urllib.request.Request(
        f"{API}/repos/{repo}/tarball/{ref}",
        headers={"Authorization": f"Bearer {token()}", "X-GitHub-Api-Version": "2022-11-28"},
    )
    try:
        urllib.request.build_opener(_NoRedirect).open(req, timeout=60)
        raise SystemExit(f"GET tarball {repo}@{ref}: no redirect")
    except urllib.error.HTTPError as e:
        location = e.headers.get("Location")
        if e.code not in (301, 302, 303, 307, 308) or not location:
            raise SystemExit(f"GET tarball {repo}@{ref}: HTTP {e.code} {e.read().decode(errors='replace')[:300]}")
    with urllib.request.urlopen(location, timeout=300) as r:
        return r.read()


def cmd_fetch(a):
    ref = a.ref or default_branch(a.repo)
    data = tarball(a.repo, ref)
    os.makedirs(a.dir, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        members = tar.getmembers()
        root = members[0].name.split("/")[0] + "/"
        for m in members:
            if not m.name.startswith(root) or m.name == root.rstrip("/"):
                continue
            m.name = m.name[len(root):]
            if m.issym() or m.islnk() or m.name.startswith("/") or ".." in m.name.split("/"):
                continue
            try:
                tar.extract(m, a.dir, filter="data")
            except TypeError:  # Python without extraction filters; the checks above stand in
                tar.extract(m, a.dir)
    print(f"{a.repo}@{ref} → {a.dir}")


def cmd_push(a):
    repo = a.repo
    owner, name = repo.split("/", 1)
    if not exists(f"/repos/{repo}"):
        if not a.create:
            sys.exit(f"{repo} doesn't exist (add --create to make it)")
        me = call("GET", "/user")["login"]
        body = {"name": name, "private": not a.public, "auto_init": True}
        call("POST", "/user/repos" if owner == me else f"/orgs/{owner}/repos", body)
        print(f"created {repo} ({'public' if a.public else 'private'})")

    base = a.base or default_branch(repo)
    branch = a.branch or base
    ref = call("GET", f"/repos/{repo}/git/ref/heads/{branch}", ok=(200,)) if exists(f"/repos/{repo}/git/ref/heads/{branch}") else None
    if ref:
        head = ref["object"]["sha"]
    else:
        head = call("GET", f"/repos/{repo}/git/ref/heads/{base}")["object"]["sha"]
    base_tree = call("GET", f"/repos/{repo}/git/commits/{head}")["tree"]["sha"]

    entries = []
    prefix = a.prefix.strip("/") + "/" if a.prefix else ""
    for root, dirs, files in os.walk(a.dir):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for f in files:
            full = os.path.join(root, f)
            if os.path.islink(full):
                continue
            rel = prefix + os.path.relpath(full, a.dir).replace(os.sep, "/")
            with open(full, "rb") as fh:
                content = base64.b64encode(fh.read()).decode()
            blob = call("POST", f"/repos/{repo}/git/blobs", {"content": content, "encoding": "base64"})
            mode = "100755" if os.access(full, os.X_OK) else "100644"
            entries.append({"path": rel, "mode": mode, "type": "blob", "sha": blob["sha"]})
    for d in a.delete or []:
        entries.append({"path": d.strip("/"), "mode": "100644", "type": "blob", "sha": None})
    if not entries:
        sys.exit("nothing to push")

    tree = call("POST", f"/repos/{repo}/git/trees",
                {"tree": entries, **({} if a.replace else {"base_tree": base_tree})})
    commit = call("POST", f"/repos/{repo}/git/commits",
                  {"message": a.message, "tree": tree["sha"], "parents": [head]})
    if ref:
        call("PATCH", f"/repos/{repo}/git/refs/heads/{branch}", {"sha": commit["sha"]})
    else:
        call("POST", f"/repos/{repo}/git/refs", {"ref": f"refs/heads/{branch}", "sha": commit["sha"]})
    n = sum(1 for e in entries if e["sha"])
    print(f"{repo}@{branch}: {commit['sha'][:7]} — {n} file(s)"
          + (f", {len(a.delete)} deleted" if a.delete else "")
          + ("" if ref else f" (new branch from {base})"))


def cmd_pages(a):
    branch = a.branch or default_branch(a.repo)
    source = {"source": {"branch": branch, "path": a.path}}
    if exists(f"/repos/{a.repo}/pages"):
        call("PUT", f"/repos/{a.repo}/pages", source, ok=(200, 201, 204))
    else:
        call("POST", f"/repos/{a.repo}/pages", source)
    print(call("GET", f"/repos/{a.repo}/pages").get("html_url", "(Pages enabled; URL pending)"))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch"); f.add_argument("repo"); f.add_argument("dir"); f.add_argument("--ref")
    s = sub.add_parser("push"); s.add_argument("repo"); s.add_argument("dir")
    s.add_argument("--message", "-m", required=True); s.add_argument("--branch"); s.add_argument("--base")
    s.add_argument("--prefix"); s.add_argument("--replace", action="store_true")
    s.add_argument("--delete", nargs="*"); s.add_argument("--create", action="store_true")
    s.add_argument("--public", action="store_true")
    g = sub.add_parser("pages"); g.add_argument("repo"); g.add_argument("--branch"); g.add_argument("--path", default="/")
    a = p.parse_args()
    {"fetch": cmd_fetch, "push": cmd_push, "pages": cmd_pages}[a.cmd](a)


if __name__ == "__main__":
    main()
