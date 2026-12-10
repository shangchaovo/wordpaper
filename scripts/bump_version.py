#!/usr/bin/env python3
"""Check or atomically bump WordPaper version across all canonical version files.

Usage:
  python3 scripts/bump_version.py --check
  python3 scripts/bump_version.py 2.7.14 [--bump-assets 20261211a] [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import Path

SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+$")

README_PATTERNS = [
    ("README badge", re.compile(r"(Release-v)(\d+\.\d+\.\d+)(-0A84FF)")),
    ("README download heading", re.compile(r"(一键下载与在线体验（v)(\d+\.\d+\.\d+)( 正式版）)")),
    ("README upgrade callout", re.compile(r"(静默升级到 \*\*v)(\d+\.\d+\.\d+)(\*\*)")),
    ("README DMG link", re.compile(r"(GitHub Releases 最新版 \(`v)(\d+\.\d+\.\d+)(`\))")),
]

DOC_VERSION_PATTERN = re.compile(r"(当前版本 \*\*`v)(\d+\.\d+\.\d+)(`\*\*)")
ASSET_QUERY_PATTERN = re.compile(r'((?:css|js)/[A-Za-z0-9._-]+\.(?:css|js)\?v=)([A-Za-z0-9._-]+)')


def atomic_write(path: Path, text: str) -> None:
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def read_versions(root: Path) -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []

    ver_file = (root / "VERSION").read_text("utf-8").strip()
    found.append(("VERSION", ver_file))

    pkg = json.loads((root / "package.json").read_text("utf-8"))
    found.append(("package.json", str(pkg.get("version", "")).strip()))

    lock_path = root / "package-lock.json"
    if lock_path.exists():
        lock = json.loads(lock_path.read_text("utf-8"))
        found.append(("package-lock.json:version", str(lock.get("version", "")).strip()))
        root_pkg = (lock.get("packages") or {}).get("") or {}
        found.append(('package-lock.json:packages[""].version', str(root_pkg.get("version", "")).strip()))

    readme = (root / "README.md").read_text("utf-8")
    for label, pat in README_PATTERNS:
        m = pat.search(readme)
        found.append((label, m.group(2) if m else "<MISSING>"))

    for doc_name in ("AGENTS.md", "CLAUDE.md"):
        doc_path = root / doc_name
        if doc_path.exists():
            m = DOC_VERSION_PATTERN.search(doc_path.read_text("utf-8"))
            found.append((doc_name, m.group(2) if m else "<MISSING>"))

    return found


def check_versions(root: Path) -> int:
    rows = read_versions(root)
    expected = rows[0][1]
    errors: list[str] = []
    if not SEMVER_RE.match(expected):
        errors.append(f"VERSION is not valid semver: {expected!r}")
    for label, val in rows[1:]:
        if val != expected:
            errors.append(f"{label}: expected {expected!r}, found {val!r}")
    if errors:
        print("FAIL version mismatch:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    print(f"PASS version consistent: {expected} ({len(rows)} checks)")
    return 0


def bump_versions(root: Path, new_ver: str, asset_stamp: str | None, dry_run: bool) -> int:
    if not SEMVER_RE.match(new_ver):
        print(f"Error: invalid semver {new_ver!r} (expected X.Y.Z)", file=sys.stderr)
        return 2

    updates: list[tuple[Path, str]] = []

    updates.append((root / "VERSION", new_ver + "\n"))

    pkg_path = root / "package.json"
    pkg_text = pkg_path.read_text("utf-8")
    pkg_new, n = re.subn(r'("version"\s*:\s*")(\d+\.\d+\.\d+)(")', rf'\g<1>{new_ver}\g<3>', pkg_text, count=1)
    if n != 1:
        raise RuntimeError("package.json: failed to locate version field")
    updates.append((pkg_path, pkg_new))

    lock_path = root / "package-lock.json"
    if lock_path.exists():
        lock = json.loads(lock_path.read_text("utf-8"))
        lock["version"] = new_ver
        if isinstance(lock.get("packages"), dict) and isinstance(lock["packages"].get(""), dict):
            lock["packages"][""]["version"] = new_ver
        updates.append((lock_path, json.dumps(lock, indent=2, ensure_ascii=False) + "\n"))

    readme_path = root / "README.md"
    readme_text = readme_path.read_text("utf-8")
    for label, pat in README_PATTERNS:
        readme_text, cnt = pat.subn(rf"\g<1>{new_ver}\g<3>", readme_text)
        if cnt < 1:
            raise RuntimeError(f"README.md: failed to locate {label}")
    updates.append((readme_path, readme_text))

    for doc_name in ("AGENTS.md", "CLAUDE.md"):
        doc_path = root / doc_name
        if doc_path.exists():
            doc_text = doc_path.read_text("utf-8")
            doc_new, cnt = DOC_VERSION_PATTERN.subn(rf"\g<1>{new_ver}\g<3>", doc_text, count=1)
            if cnt != 1:
                raise RuntimeError(f"{doc_name}: failed to locate current version marker")
            updates.append((doc_path, doc_new))

    if asset_stamp:
        if not re.match(r"^[A-Za-z0-9._-]+$", asset_stamp):
            print(f"Error: invalid asset stamp {asset_stamp!r}", file=sys.stderr)
            return 2
        idx_path = root / "index.html"
        if idx_path.exists():
            idx_text = idx_path.read_text("utf-8")
            idx_new, cnt = ASSET_QUERY_PATTERN.subn(rf"\g<1>{asset_stamp}", idx_text)
            if cnt < 1:
                raise RuntimeError("index.html: no local css/js ?v= query strings matched")
            updates.append((idx_path, idx_new))

    for path, content in updates:
        if dry_run:
            print(f"[dry-run] would update {path.relative_to(root)}")
        else:
            atomic_write(path, content)
            print(f"updated {path.relative_to(root)}")

    if not dry_run:
        return check_versions(root)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Check or bump WordPaper version across canonical files.")
    parser.add_argument("version", nargs="?", help="New semantic version (X.Y.Z)")
    parser.add_argument("--check", action="store_true", help="Verify all version references match VERSION")
    parser.add_argument("--bump-assets", metavar="STAMP", help="Also refresh css/*.css?v= and js/*.js?v= in index.html")
    parser.add_argument("--dry-run", action="store_true", help="Preview updates without writing files")
    parser.add_argument("--root", default=str(Path(__file__).resolve().parent.parent), help="Repository root directory")
    args = parser.parse_args(argv)

    root = Path(args.root).resolve()
    if args.check:
        return check_versions(root)
    if not args.version:
        parser.print_help()
        return 2
    return bump_versions(root, args.version.strip(), args.bump_assets, args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
