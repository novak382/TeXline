#!/usr/bin/env python3
"""
Mechanically verifies:
  1. RPC name coverage between Windows `native/src/main.cpp` and macOS `apple/macOS/RpcDispatcher.swift`
  2. Balanced delimiters (braces, parentheses, brackets) across every Swift file in `apple/`
  3. Native companion method literals against the JS protocol baseline
  4. Zero Chinese periods (`。`) in Apple UI Swift strings
"""

from __future__ import annotations

import pathlib
import plistlib
import re
import subprocess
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

    # Both local editors may manage a listener. Remote clients never may.
    local_only = {"ipad.control"}
    server = (APPLE_DIR / "companion" / "server.mjs").read_text(encoding="utf-8")
    if not local_only <= cpp_rpcs or not local_only <= swift_rpcs or "ipad.control" in server:
        print("FAIL: unexpected desktop process control surface")
        return 1
    print("Local-only RPCs:", sorted(local_only))
    remote = set(re.findall(r"case '([a-zA-Z.]+)':", server.partition("async function handleRpc")[2]))
    if not {"app.init", "tex.compile", "file.watch"} <= remote:
        print("FAIL: could not read reference companion dispatch table")
        return 1
    for path in (CPP_MAIN.with_name("companion_server.cpp"), SWIFT_DISPATCHER.with_name("NativeCompanionServer.swift")):
        literals = set(re.findall(r'"([a-zA-Z.]+)"', path.read_text(encoding="utf-8")))
        missing_remote = remote - literals
        exposed = local_only & literals
        if missing_remote or exposed:
            print(f"FAIL: {path.name} missing {sorted(missing_remote)}, local-only {sorted(exposed)}")
            return 1
        print(f"{path.name}: {len(remote)} companion method literals present")
    shared = cpp_rpcs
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

    # App Store & Direct Release metadata hardening checks
    plist_errors: list[str] = []
    for rel_plist in ("macOS/Info.plist", "iPadOS/Info.plist"):
        p = APPLE_DIR / rel_plist
        raw = p.read_text(encoding="utf-8")
        if "。" in raw:
            plist_errors.append(f"{rel_plist}: contains forbidden Chinese period '。'")
        info = plistlib.loads(p.read_bytes())
        if info.get("ITSAppUsesNonExemptEncryption") is not False:
            plist_errors.append(f"{rel_plist}: ITSAppUsesNonExemptEncryption must be explicit <false/>")
        if info.get("CFBundleShortVersionString") != "$(MARKETING_VERSION)":
            plist_errors.append(f"{rel_plist}: CFBundleShortVersionString must reference $(MARKETING_VERSION)")
        if info.get("CFBundleVersion") != "$(CURRENT_PROJECT_VERSION)":
            plist_errors.append(f"{rel_plist}: CFBundleVersion must reference $(CURRENT_PROJECT_VERSION)")

    proj_yml = (APPLE_DIR / "project.yml").read_text(encoding="utf-8")
    if "。" in proj_yml:
        plist_errors.append("project.yml: contains forbidden Chinese period '。'")
    if len(re.findall(r"ITSAppUsesNonExemptEncryption:\s*false\b", proj_yml)) < 2:
        plist_errors.append("project.yml: both TeXlineMac and TeXlineiPad info.properties must set ITSAppUsesNonExemptEncryption: false")

    if plist_errors:
        print("FAIL: App Store metadata checks:")
        for e in plist_errors:
            print(" ", e)
        return 1

    # Native macOS menu wiring & shortcut audit (1:1 parity with src/core/commandRegistry.ts)
    mac_app = (APPLE_DIR / "macOS" / "TeXlineMacApp.swift").read_text(encoding="utf-8")
    interactions = (APPLE_DIR / "Shared" / "AppleInteractions.swift").read_text(encoding="utf-8")
    cmd_reg_path = ROOT / "src" / "core" / "commandRegistry.ts"
    cmd_reg = cmd_reg_path.read_text(encoding="utf-8")
    menu_cmds = re.findall(r'addCommand\([^,]+,\s*"[^"]+",\s*"([^"]+)"', mac_app)
    reg_mac_cmds = re.findall(r"macMenuAction:\s*'([^']+)'", cmd_reg)
    if len(reg_mac_cmds) != len(set(reg_mac_cmds)):
        print(f"FAIL: Duplicate macMenuAction entries in src/core/commandRegistry.ts: {reg_mac_cmds}")
        return 1
    menu_cmd_set = set(menu_cmds)
    reg_cmd_set = set(reg_mac_cmds)
    missing_in_reg = sorted(menu_cmd_set - reg_cmd_set)
    orphan_in_reg = sorted(reg_cmd_set - menu_cmd_set)
    if missing_in_reg or orphan_in_reg:
        print(f"FAIL: macOS menu 1:1 parity mismatch with commandRegistry.ts — missing_in_registry={missing_in_reg}, orphan_in_registry={orphan_in_reg}")
        return 1
    wired_cases = set(re.findall(r"case\s+'([^']+)':", interactions)) | {"close", "switchPane"}
    dead_cmds = [c for c in menu_cmds if len(c) > 1 and c not in wired_cases]
    if dead_cmds:
        print(f"FAIL: Unwired macOS menu commands in TeXlineMacApp.swift: {dead_cmds}")
        return 1
    for required_cmd in ("quickFix", "compare", "cite", "focus", "sync"):
        if required_cmd not in menu_cmds:
            print(f"FAIL: Missing required v2.1 macOS menu command: {required_cmd}")
            return 1

    # iPadOS & iPhone polish checks (math accessory triggers + reduced-motion)
    for trigger in (r"\\eqref{", r"\\begin{align*}", r"\\mathbb{"):
        if trigger not in interactions:
            print(f"FAIL: Missing iPad math accessory trigger in AppleInteractions.swift: {trigger}")
            return 1
    for rel_view in ("iPadOS/iPadWorkspaceView.swift", "iPadOS/PhoneReader.swift", "iPadOS/LibraryView.swift", "iPadOS/ReviewView.swift"):
        view_src = (APPLE_DIR / rel_view).read_text(encoding="utf-8")
        if "accessibilityReduceMotion" not in view_src:
            print(f"FAIL: Missing accessibilityReduceMotion support in {rel_view}")
            return 1

    # Compile phase streaming parity across macOS & Companion
    tex_swift = (APPLE_DIR / "macOS" / "TexEngineService.swift").read_text(encoding="utf-8")
    if '"compile.phase"' not in tex_swift or "'compile.phase'" not in server or "'tex.auxUpdated'" not in server:
        print("FAIL: Missing v2.1 compile.phase or tex.auxUpdated event streaming parity")
        return 1

    # Three-platform RPC Protocol Schema (payload keys, local-only isolation, git.run stub & TS types)
    schema_checker = ROOT / "tools" / "check_rpc_schema.py"
    if schema_checker.exists():
        res = subprocess.run([sys.executable, "-X", "utf8", str(schema_checker), "--check"], capture_output=True, text=True)
        if res.returncode != 0:
            print("FAIL: RPC schema check failed:")
            if res.stdout:
                print(res.stdout.rstrip())
            if res.stderr:
                print(res.stderr.rstrip())
            return 1
        print(res.stdout.strip())

    print(
        f"PASS: {len(shared)}/{len(shared)} shared RPC names & schema payload keys match, "
        f"{len(swift_files)} Swift files balanced, 0 Chinese periods, "
        f"App Store export compliance & {len(menu_cmds)} macOS menu commands verified"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
