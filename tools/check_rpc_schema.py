#!/usr/bin/env python3
"""TeXline Three-Platform RPC Protocol Schema Generator & Parity Verifier.

Single Source of Truth: protocol/rpc_schema.json

Capabilities:
  1. Generates src/bridge/rpcTypes.generated.ts (RpcMethodName, RpcRequestMap,
     RpcResponseMap, RpcEventName, RpcEventMap) so bridge.invoke() & bridge.on()
     are checked at TypeScript compile time.
  2. Verifies 100% method coverage across:
       - Windows native/src/main.cpp
       - macOS apple/macOS/RpcDispatcher.swift
       - Reference Companion apple/companion/server.mjs
       - Win32 Native Companion native/src/companion_server.cpp
       - macOS Native Companion apple/macOS/NativeCompanionServer.swift
  3. Enforces local-only security isolation (remote Companion MUST NEVER expose
     local-only methods like ipad.control / localAgent.* / agent.* / shell.openExternal /
     debug.*, and git.run MUST be a disabled stub returning "Remote Git is disabled").
  4. Verifies core request/response field key parity across Win32, macOS, and Companion.
  5. Verifies every bridge.invoke('...') / bridge.on('...') literal in src/**/*.ts is declared.

Usage:
  python -X utf8 tools/check_rpc_schema.py --write
  python -X utf8 tools/check_rpc_schema.py --check
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCHEMA_PATH = ROOT / "protocol" / "rpc_schema.json"
TS_OUT_PATH = ROOT / "src" / "bridge" / "rpcTypes.generated.ts"

TS_TYPE_MAP = {
    "string": "string",
    "number": "number",
    "boolean": "boolean",
    "object": "Record<string, unknown>",
    "array": "unknown[]",
    "any": "any",
}


def load_schema() -> dict:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def render_fields_ts(fields: dict, allow_extra: bool = True) -> str:
    parts = []
    for k, spec in fields.items():
        ts_t = TS_TYPE_MAP.get(spec.get("type", "any"), "any")
        opt = "" if spec.get("required") else "?"
        key_lit = k if re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", k) else json.dumps(k)
        parts.append(f"{key_lit}{opt}: {ts_t}")
    if allow_extra:
        parts.append("[key: string]: unknown")
    return "{ " + "; ".join(parts) + " }" if parts else "Record<string, unknown>"


def render_generated_ts(schema: dict) -> str:
    methods = schema["methods"]
    events = schema["events"]

    lines = [
        "// Auto-generated from protocol/rpc_schema.json by tools/check_rpc_schema.py — DO NOT EDIT MANUALLY.",
        "",
        "export type RpcMethodName =",
    ]
    for idx, m in enumerate(methods):
        term = ";" if idx == len(methods) - 1 else ""
        lines.append(f"  | '{m['method']}'{term}")

    local_only = [m["method"] for m in methods if m["scope"] == "local-only"]
    shared = [m["method"] for m in methods if m["scope"] == "shared"]

    lines.append("")
    lines.append("export type LocalOnlyRpcMethod =")
    for idx, name in enumerate(local_only):
        term = ";" if idx == len(local_only) - 1 else ""
        lines.append(f"  | '{name}'{term}")

    lines.append("")
    lines.append("export type SharedRpcMethod =")
    for idx, name in enumerate(shared):
        term = ";" if idx == len(shared) - 1 else ""
        lines.append(f"  | '{name}'{term}")

    lines.append("")
    lines.append("export interface RpcRequestMap {")
    for m in methods:
        # Keep request params ergonomic while validating known key types and method names
        req_ts = render_fields_ts(m.get("requestFields", {}), allow_extra=True)
        lines.append(f"  '{m['method']}': {req_ts};")
    lines.append("}")

    lines.append("")
    lines.append("export interface RpcResponseMap {")
    for m in methods:
        if m.get("responseKind") == "array":
            resp_ts = "any[]"
        else:
            resp_ts = render_fields_ts(m.get("responseFields", {}), allow_extra=True)
        lines.append(f"  '{m['method']}': {resp_ts};")
    lines.append("}")

    lines.append("")
    lines.append("export type RpcEventName =")
    for idx, ev in enumerate(events):
        term = ";" if idx == len(events) - 1 else ""
        lines.append(f"  | '{ev['event']}'{term}")

    lines.append("")
    lines.append("export interface RpcEventMap {")
    for ev in events:
        ev_ts = render_fields_ts(ev.get("payloadFields", {}), allow_extra=True)
        lines.append(f"  '{ev['event']}': {ev_ts};")
    lines.append("}")
    lines.append("")
    return "\n".join(lines)


def verify_schema(schema: dict, check_ts_sync: bool) -> list[str]:
    errors: list[str] = []
    methods = schema["methods"]
    events = schema["events"]

    # 1. Duplicate method / event check
    method_names = [m["method"] for m in methods]
    if len(method_names) != len(set(method_names)):
        dups = sorted({m for m in method_names if method_names.count(m) > 1})
        errors.append(f"Duplicate methods in protocol/rpc_schema.json: {dups}")
    event_names = [e["event"] for e in events]
    if len(event_names) != len(set(event_names)):
        dups = sorted({e for e in event_names if event_names.count(e) > 1})
        errors.append(f"Duplicate events in protocol/rpc_schema.json: {dups}")

    desktop_schema = {m["method"] for m in methods if m["scope"] in ("shared", "local-only")}
    companion_schema = {m["method"] for m in methods if m["companionPolicy"] in ("exposed", "disabled-stub")}
    forbidden_remote = {m["method"] for m in methods if m["companionPolicy"] == "forbidden"}
    disabled_stub_remote = {m["method"] for m in methods if m["companionPolicy"] == "disabled-stub"}
    all_method_set = set(method_names)
    all_event_set = set(event_names)

    # 2. Windows main.cpp & macOS RpcDispatcher.swift 1:1 coverage
    cpp_main = (ROOT / "native/src/main.cpp").read_text(encoding="utf-8")
    swift_disp = (ROOT / "apple/macOS/RpcDispatcher.swift").read_text(encoding="utf-8")
    cpp_rpcs = set(re.findall(r'm\s*==\s*"([^"]+)"', cpp_main))
    swift_rpcs = set(re.findall(r'case\s+"([^"]+)":', swift_disp))

    for label, actual in (("native/src/main.cpp", cpp_rpcs), ("apple/macOS/RpcDispatcher.swift", swift_rpcs)):
        missing = sorted(desktop_schema - actual)
        extra = sorted(actual - desktop_schema)
        if missing:
            errors.append(f"{label}: missing schema desktop RPCs: {missing}")
        if extra:
            errors.append(f"{label}: undeclared desktop RPCs not in rpc_schema.json: {extra}")

    # 3. Companion method coverage & local-only isolation across all 3 Companion implementations
    server_mjs = (ROOT / "apple/companion/server.mjs").read_text(encoding="utf-8")
    server_dispatch = server_mjs.partition("async function handleRpc")[2]
    server_cases = set(re.findall(r"case '([a-zA-Z0-9._-]+)':", server_dispatch))

    missing_srv = sorted(companion_schema - server_cases)
    extra_srv = sorted(server_cases - companion_schema)
    if missing_srv:
        errors.append(f"apple/companion/server.mjs: missing companion RPCs: {missing_srv}")
    if extra_srv:
        errors.append(f"apple/companion/server.mjs: undeclared companion RPCs: {extra_srv}")

    for comp_rel in ("apple/companion/server.mjs", "native/src/companion_server.cpp", "apple/macOS/NativeCompanionServer.swift"):
        comp_txt = (ROOT / comp_rel).read_text(encoding="utf-8")
        if comp_rel.endswith(".mjs"):
            dispatch_txt = comp_txt.partition("async function handleRpc")[2]
            literals = set(re.findall(r"case '([a-zA-Z0-9._-]+)':", dispatch_txt))
        else:
            literals = set(re.findall(r'"([a-zA-Z0-9._-]+)"', comp_txt))

        missing_comp = sorted(companion_schema - literals)
        if missing_comp:
            errors.append(f"{comp_rel}: missing companion RPCs: {missing_comp}")

        leaked = sorted(forbidden_remote & literals)
        if leaked:
            errors.append(f"{comp_rel}: SECURITY VIOLATION — exposes forbidden local-only RPCs: {leaked}")

        for stub_m in sorted(disabled_stub_remote):
            if stub_m == "git.run" and "Remote Git is disabled" not in comp_txt:
                errors.append(f"{comp_rel}: SECURITY VIOLATION — git.run must return 'Remote Git is disabled' stub")

    # 4. Core request/response key parity across Win32 C++, macOS Swift, and Companion
    win_corpus = "\n".join(p.read_text(encoding="utf-8") for p in sorted((ROOT / "native/src").glob("*.cpp")) + sorted((ROOT / "native/src").glob("*.h")))
    mac_corpus = "\n".join(p.read_text(encoding="utf-8") for p in sorted((ROOT / "apple/macOS").glob("*.swift")) + sorted((ROOT / "apple/Shared").glob("*.swift")))
    comp_cpp_txt = (ROOT / "native/src/companion_server.cpp").read_text(encoding="utf-8")
    comp_swift_txt = "\n".join(
        (ROOT / rel).read_text(encoding="utf-8")
        for rel in (
            "apple/macOS/NativeCompanionServer.swift",
            "apple/macOS/FileAndWatchService.swift",
            "apple/macOS/TexEngineService.swift",
        )
    )

    for m in methods:
        vkeys = m.get("verifyKeys") or []
        if not vkeys:
            continue
        for key in vkeys:
            quoted = f'"{key}"'
            if m["scope"] in ("shared", "local-only"):
                if quoted not in win_corpus:
                    errors.append(f"Win32 key parity: RPC {m['method']} key {quoted} not found in native/src/*")
                if quoted not in mac_corpus:
                    errors.append(f"macOS key parity: RPC {m['method']} key {quoted} not found in apple/macOS|Shared/*")
            if m["companionPolicy"] == "exposed":
                if quoted not in server_mjs and f"'{key}'" not in server_mjs and f"{key}:" not in server_mjs and f".{key}" not in server_mjs:
                    errors.append(f"Companion JS key parity: RPC {m['method']} key {key} not found in server.mjs")
                if quoted not in comp_cpp_txt:
                    errors.append(f"Companion C++ key parity: RPC {m['method']} key {quoted} not found in companion_server.cpp")
                if quoted not in comp_swift_txt:
                    errors.append(f"Companion Swift key parity: RPC {m['method']} key {quoted} not found in NativeCompanionServer.swift")

    # 5. Frontend bridge.invoke / bridge.on literal audit
    for p in sorted((ROOT / "src").rglob("*.ts")):
        rel = p.relative_to(ROOT).as_posix()
        txt = p.read_text(encoding="utf-8")
        for m_inv in re.finditer(r"\bbridge\.invoke(?:<[^>]*>)?\s*\(\s*['\"]([a-zA-Z0-9._-]+)['\"]", txt):
            meth = m_inv.group(1)
            if meth not in all_method_set:
                errors.append(f"{rel}: bridge.invoke('{meth}') is not declared in protocol/rpc_schema.json")
        for m_on in re.finditer(r"\bbridge\.on\s*\(\s*['\"]([a-zA-Z0-9._-]+)['\"]", txt):
            ev = m_on.group(1)
            if ev not in all_event_set:
                errors.append(f"{rel}: bridge.on('{ev}') is not declared in protocol/rpc_schema.json")

    # 6. Generated TypeScript sync check
    expected_ts = render_generated_ts(schema)
    if check_ts_sync:
        current_ts = TS_OUT_PATH.read_text(encoding="utf-8") if TS_OUT_PATH.exists() else None
        if current_ts != expected_ts:
            errors.append("src/bridge/rpcTypes.generated.ts is out of sync with protocol/rpc_schema.json; run python -X utf8 tools/check_rpc_schema.py --write")

    return errors


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true", help="Regenerate src/bridge/rpcTypes.generated.ts")
    parser.add_argument("--check", action="store_true", help="Verify generated TS and all cross-platform invariants")
    args = parser.parse_args()

    schema = load_schema()
    if args.write:
        expected_ts = render_generated_ts(schema)
        TS_OUT_PATH.write_text(expected_ts, encoding="utf-8", newline="\n")
        print(f"Generated {TS_OUT_PATH.relative_to(ROOT).as_posix()} ({len(schema['methods'])} RPCs, {len(schema['events'])} events)")

    errors = verify_schema(schema, check_ts_sync=(args.check or not args.write))
    if errors:
        print(f"RPC SCHEMA CHECK FAILED ({len(errors)} error(s)):", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    desktop_n = sum(1 for m in schema["methods"] if m["scope"] in ("shared", "local-only"))
    shared_n = sum(1 for m in schema["methods"] if m["scope"] == "shared")
    local_n = sum(1 for m in schema["methods"] if m["scope"] == "local-only")
    comp_n = sum(1 for m in schema["methods"] if m["companionPolicy"] in ("exposed", "disabled-stub"))
    print(
        f"RPC schema check OK: {len(schema['methods'])} total RPCs "
        f"({desktop_n} desktop = {shared_n} shared + {local_n} local-only; {comp_n} companion; "
        f"{len(schema['events'])} events) verified across Win32, macOS, Companion & TS"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
