#!/usr/bin/env python3
"""Stamp each page's local .js/.css links with ?v=<hash of that file>, so a
browser or edge cache can never serve an old copy after a deploy.

Usage: python3 tools/version.py   (run before committing a JS or CSS change)
"""
import glob, hashlib, os, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REF = re.compile(r'((?:src|href)=")(/?)([\w./-]+\.(?:js|css))(?:\?v=[\w]+)?(")')


def stamp():
    changed = []
    for page in sorted(glob.glob(os.path.join(ROOT, "**", "*.html"), recursive=True)):
        s = open(page, encoding="utf-8").read()

        def fix(m):
            path = os.path.join(ROOT if m.group(2) else os.path.dirname(page), m.group(3))
            if not os.path.isfile(path):
                return m.group(0)
            v = hashlib.sha1(open(path, "rb").read()).hexdigest()[:8]
            return m.group(1) + m.group(2) + m.group(3) + "?v=" + v + m.group(4)

        out = REF.sub(fix, s)
        if out != s:
            open(page, "w", encoding="utf-8").write(out)
            changed.append(os.path.relpath(page, ROOT))
    return changed


if __name__ == "__main__":
    for p in stamp():
        print("versioned", p)
