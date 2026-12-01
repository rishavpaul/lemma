#!/usr/bin/env python3
"""Block commits that add company-specific interview material to this public repository.

The list of forbidden words is private on purpose (a list of company names in the repo would be the very thing to avoid):
it is read from $LEMMA_DENYLIST or ~/Lemma/denylist.txt, one case-insensitive word or phrase per line, `#` for comments.

Usage (from git hooks):
    check_company_agnostic.py diff            # staged added lines, for pre-commit
    check_company_agnostic.py message FILE    # a commit message, for commit-msg
Files under app/seed/decks and lockfiles are skipped: decks cite public engineering write-ups, not interviews.
"""
import os
import re
import subprocess
import sys
from pathlib import Path

SKIP = ("app/seed/decks/", "package-lock.json")


def load_denylist() -> list[str]:
    path = Path(os.environ.get("LEMMA_DENYLIST") or Path.home() / "Lemma" / "denylist.txt")
    if not path.is_file():
        print(f"company check skipped: no denylist at {path}", file=sys.stderr)
        return []
    return [ln.strip() for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.lstrip().startswith("#")]


def staged_added_lines() -> list[tuple[str, str]]:
    out = subprocess.run(["git", "diff", "--cached", "-U0", "--no-color"], capture_output=True, text=True, check=True).stdout
    found, current = [], ""
    for line in out.splitlines():
        if line.startswith("+++ b/"):
            current = line[6:]
        elif line.startswith("+") and not line.startswith("+++") and not any(s in current for s in SKIP):
            found.append((current, line[1:]))
    return found


def main() -> int:
    terms = load_denylist()
    if not terms:
        return 0
    pattern = re.compile("|".join(re.escape(t) for t in terms), re.IGNORECASE)
    mode = sys.argv[1] if len(sys.argv) > 1 else "diff"
    hits = []
    if mode == "message":
        text = Path(sys.argv[2]).read_text(encoding="utf-8")
        hits = [("commit message", ln) for ln in text.splitlines() if not ln.startswith("#") and pattern.search(ln)]
    else:
        hits = [(f, ln) for f, ln in staged_added_lines() if pattern.search(ln)]
    if not hits:
        return 0
    print("Blocked: company-specific material must stay in ~/Lemma/packs, not in this public repository.", file=sys.stderr)
    for where, line in hits[:10]:
        print(f"  {where}: {line.strip()[:110]}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
