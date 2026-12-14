#!/usr/bin/env python3
"""
Mechanically verifies:
  1. RPC name coverage between Windows `native/src/main.cpp` and macOS `apple/macOS/RpcDispatcher.swift`
  2. Balanced delimiters (braces, parentheses, brackets) across every Swift file in `apple/`
  3. Zero Chinese periods (`。`) in Apple UI Swift strings
"""

from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
CPP_MAIN = ROOT / "native" / "src" / "main.cpp"
SWIFT_DISPATCHER = ROOT / "apple" / "macOS" / "RpcDispatcher.swift"
APPLE_DIR = ROOT / "apple"


def extract_cpp_rpcs(text: str) -> set[str]:
    return set(re.findall(r'm\s*==\s*"([^"]+)"', text))


def extract_swift_rpcs(text: str) -> set[str]:
    return set(re.findall(r'case\s+"([^"]+)":', text))


def strip_swift_comments_and_strings(src: str) -> str:
    """Removes Swift comments and string literals so delimiter balance checking has no false positives."""
    out: list[str] = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        # Line comment
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            while i < n and src[i] != "\n":
                i += 1
            continue
        # Block comment (supports nesting)
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            depth = 1
            i += 2
            while i < n and depth > 0:
                if src[i] == "/" and i + 1 < n and src[i + 1] == "*":
                    depth += 1
                    i += 2
                elif src[i] == "*" and i + 1 < n and src[i + 1] == "/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
            continue
        # Raw string #"..."# or #"""..."""#
        if ch == "#" and i + 1 < n and src[i + 1] == '"':
            i += 2
            while i < n:
                if src[i] == '"' and i + 1 < n and src[i + 1] == "#":
                    i += 2
                    break
                i += 1
            continue
        # Triple-quoted multiline string
        if src.startswith('"""', i):
            i += 3
            while i < n and not src.startswith('"""', i):
                if src[i] == "\\" and i + 1 < n:
                    i += 2
                else:
                    i += 1
            i += 3
            continue
        # Regular double-quoted string (handles \( ... ) interpolation safely by tracking nested parens)
        if ch == '"':
            i += 1
            while i < n and src[i] != '"':
                if src[i] == "\\" and i + 1 < n:
                    if src[i + 1] == "(":
                        i += 2
                        pdepth = 1
                        while i < n and pdepth > 0:
                            if src[i] == "(":
                                pdepth += 1
                            elif src[i] == ")":
                                pdepth -= 1
                            elif src[i] == '"':
                                i += 1
                                while i < n and src[i] != '"':
                                    i += 2 if (src[i] == "\\" and i + 1 < n) else 1
                            i += 1
                        continue
                    i += 2
                    continue
                i += 1
            i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def check_swift_balance(path: pathlib.Path) -> list[str]:
    text = path.read_text(encoding="utf-8")
    cleaned = strip_swift_comments_and_strings(text)
    pairs = {"(": ")", "[": "]", "{": "}"}
    closing = {")": "(", "]": "[", "}": "{"}
    stack: list[tuple[str, int]] = []
    line = 1
    errors: list[str] = []
    for ch in cleaned:
        if ch == "\n":
            line += 1
        elif ch in pairs:
            stack.append((ch, line))
        elif ch in closing:
            if not stack or stack[-1][0] != closing[ch]:
                errors.append(f"{path.relative_to(ROOT)}:{line}: unmatched '{ch}'")
            else:
                stack.pop()
    for open_ch, open_line in stack:
        errors.append(f"{path.relative_to(ROOT)}:{open_line}: unclosed '{open_ch}'")
    return errors


def main() -> int:
    cpp_rpcs = extract_cpp_rpcs(CPP_MAIN.read_text(encoding="utf-8"))
    swift_rpcs = extract_swift_rpcs(SWIFT_DISPATCHER.read_text(encoding="utf-8"))

    # Local process management belongs to the Win32 editor, never a remote peer.
    windows_only = {"ipad.control"}
    server = (APPLE_DIR / "companion" / "server.mjs").read_text(encoding="utf-8")
    if not windows_only <= cpp_rpcs or windows_only & swift_rpcs or "ipad.control" in server:
        print("FAIL: unexpected Windows-only process control surface")
        return 1
    print("Windows-only RPCs:", sorted(windows_only))
    shared = cpp_rpcs - windows_only
    missing = sorted(shared - swift_rpcs)
    extra = sorted(swift_rpcs - cpp_rpcs)

    print(f"Windows main.cpp RPC count       : {len(cpp_rpcs)}")
    print(f"macOS RpcDispatcher.swift count  : {len(swift_rpcs)}")
    if "app.init" not in cpp_rpcs or "tex.compile" not in cpp_rpcs:
        print("FAIL: could not identify Windows RPC dispatch table")
        return 1
    if missing:
        print(f"FAIL: Missing RPCs in macOS Swift ({len(missing)}): {missing}")
        return 1
    # These methods were added after the public Windows 2.0.1 snapshot.
    known = {"tex.readAuxLabels", "window.editorPointToCite", "window.pdfCiteResult"}
    if not known.issubset(swift_rpcs):
        print("FAIL: Missing macOS preview methods", sorted(known - swift_rpcs))
        return 1
    if extra:
        print("Additional Mac methods:", extra)
    extra = sorted(set(extra) - known)
    if extra:
        print(f"FAIL: Extra RPCs in macOS Swift ({len(extra)}): {extra}")
        return 1

    swift_files = sorted(APPLE_DIR.rglob("*.swift"))
    print(f"Checking Swift delimiter balance across {len(swift_files)} files...")
    all_errors: list[str] = []
    cn_period_hits: list[str] = []
    for sf in swift_files:
        all_errors.extend(check_swift_balance(sf))
        for idx, line in enumerate(sf.read_text(encoding="utf-8").splitlines(), start=1):
            if "。" in line:
                cn_period_hits.append(f"{sf.relative_to(ROOT)}:{idx}: {line.strip()}")

    if all_errors:
        print("FAIL: Swift delimiter balance errors:")
        for e in all_errors:
            print(" ", e)
        return 1

    if cn_period_hits:
        print("FAIL: Found Chinese period ('。') in Apple Swift files:")
        for h in cn_period_hits:
            print(" ", h)
        return 1

    print(f"PASS: {len(shared)}/{len(shared)} shared RPC names match (payloads and behavior not checked), {len(swift_files)} Swift files balanced, 0 Chinese periods")
    return 0


if __name__ == "__main__":
    sys.exit(main())
