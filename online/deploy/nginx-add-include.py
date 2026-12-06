#!/usr/bin/env python3
"""Route a domain's nginx server blocks to the game.

Idempotent and conservative: it only inserts a few lines, keeps a timestamped backup, and
refuses to guess — if the blocks cannot be found it exits non-zero, so the caller stops
instead of reloading a config that does not route the game.

  * HTTPS block (listen 443 ssl, server_name <domain>):  include snippets/exil-io.conf;
  * HTTP block  (listen 80,      server_name <domain>):  redirect /exil-io -> https

    nginx-add-include.py /etc/nginx/sites-available/link-forwarder crzx.space
"""
import re
import shutil
import sys
import time

INCLUDE = "snippets/exil-io.conf"
COMMENT = "# exil-io: slither.io-style game (exil-io.service on loopback)"


def server_blocks(lines):
    """Yield (start, end) line indices of top-level `server { ... }` blocks."""
    depth = 0
    start = None
    for i, line in enumerate(lines):
        code = line.split("#", 1)[0]
        if start is None and depth == 0 and re.match(r"\s*server\s*\{", code):
            start = i
        depth += code.count("{") - code.count("}")
        if start is not None and depth == 0:
            yield start, i
            start = None


def block_info(lines, start, end):
    body = "".join(lines[start:end + 1])
    listen = re.search(r"^\s*listen\s+([^;]+);", body, re.M)
    names = re.search(r"^\s*server_name\s+([^;]+);", body, re.M)
    return (listen.group(1) if listen else ""), (names.group(1).split() if names else [])


def insert_before_location_root(lines, start, end, new_lines):
    """Insert before the block's `location / {`, or before its closing brace."""
    for i in range(start, end):
        if re.match(r"\s*location\s+/\s*\{", lines[i]):
            indent = re.match(r"\s*", lines[i]).group(0)
            lines[i:i] = [indent + l + "\n" for l in new_lines] + ["\n"]
            return
    indent = re.match(r"\s*", lines[end]).group(0)
    lines[end:end] = [indent + l + "\n" for l in new_lines] + ["\n"]


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    path, domain = sys.argv[1], sys.argv[2]

    with open(path, encoding="utf-8", newline="") as f:
        lines = f.readlines()

    https_block = http_block = None
    for start, end in server_blocks(lines):
        listen, names = block_info(lines, start, end)
        if domain not in names:
            continue
        if "443" in listen and "ssl" in listen:
            https_block = (start, end)
        elif listen.strip().startswith("80"):
            http_block = (start, end)

    if https_block is None:
        sys.exit(f"no HTTPS server block for {domain} in {path}: nothing inserted")

    changed = []
    start, end = https_block
    if f"include {INCLUDE};" not in "".join(lines[start:end + 1]):
        insert_before_location_root(lines, start, end, [COMMENT, f"include {INCLUDE};"])
        changed.append("https include")

    if http_block is not None:
        start, end = http_block
        if "/exil-io" not in "".join(lines[start:end + 1]):
            insert_before_location_root(lines, start, end, [
                "# exil-io: only over HTTPS",
                "location = /exil-io { return 301 https://$host/exil-io/; }",
                "location ^~ /exil-io/ { return 301 https://$host$request_uri; }",
            ])
            changed.append("http redirect")

    if not changed:
        print(f"{path}: already routed for {domain}")
        return 0

    backup = f"{path}.bak.{int(time.time())}"
    shutil.copy2(path, backup)
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.writelines(lines)
    print(f"{path}: {', '.join(changed)} (backup {backup})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
