#!/usr/bin/env python3
"""Hidden-Desktop End-to-End MCP v2 Takeover & Visual Choreography Gate for TeXline.

Runs a disposable copy of `release/TeXline-v2.exe` inside an isolated hidden Win32
desktop with:
  - Private `--user-data-dir`
  - Isolated `TEXLINE_LOCAL_AGENT_FILE=<tmp>/local-agent.json` (never touches
    `%LOCALAPPDATA%\\TeXline\\local-agent.json` or any running TeXline.exe)
  - Isolated sample `.tex` manuscript (never touches user papers)

Verifies BOTH:
  1. Real native `TeXline-v2.exe --mcp` stdio JSON-RPC 2.0 session:
     - `initialize` with `clientInfo: { name: "Antigravity" }`
     - `tools/list` asserting all 10 tools (0..7 backward-compatible order + `trace_impact`, `revert_agent_turn`)
     - `get_workspace_state` enriched fields (`viewport`, `pdfState`, `diagnosticsSummary`, `pendingReviewCount`, `paused`)
     - `inspect_pdf_region` returning authentic `image/png` + `synctex` coordinates
     - `propose_edit` (`apply_and_diff: false`) queuing review safely with zero disk modification (SHA-256 verified)
     - `trace_impact` returning honest `examined_pages` + `coverage`
     - `revert_agent_turn` cleanly rolling back queued hunks
  2. Real WebView2 visual choreography captures (`MCP_TAKEOVER_MODE.json`):
     - `mcp_01_idle.png` (0px delta, neutral `#btn-agent-top`, `137_` sole cobalt focus)
     - `mcp_cloud_menu_2opt.png` (strictly 2-option Cloud Sync right-click menu)
     - `mcp_02_source_pilot.png` (Snell Pilot Capsule + living `137_` + scope rail + ghost caret + baseline scan)
     - `mcp_03_pdf_reticle.png` (4-corner architectural reticle + baseline bar + capture ticks + inverse "Paper Answers" beam)
     - `mcp_04_obsidian_pilot.png` (Dark Obsidian contrast check)
     - `mcp_05_focus_suppressed.png` (`F11` Focus Mode + `.reduce-motion` suppression)
     - `mcp_06_yielded_idle.png` (instant `Esc` human takeover -> 0px idle dissolve)
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from stress_bench import launch_in_hidden_desktop  # noqa: E402


EXPECTED_TOOLS = [
    "get_workspace_state",
    "get_structure",
    "compile",
    "run_preflight",
    "inspect_pdf_region",
    "render_pdf_page",
    "propose_edit",
    "navigate",
    "trace_impact",
    "revert_agent_turn",
]

REQUIRED_SHOTS = [
    "mcp_01_idle.png",
    "mcp_cloud_menu_2opt.png",
    "mcp_02_source_pilot.png",
    "mcp_03_pdf_reticle.png",
    "mcp_04_obsidian_pilot.png",
    "mcp_05_focus_suppressed.png",
    "mcp_06_yielded_idle.png",
]

SAMPLE_TEX = r"""% !TEX program = pdflatex
\documentclass[11pt]{article}
\usepackage[margin=1.1in]{geometry}
\usepackage{amsmath,amssymb,booktabs}
\begin{document}
\section*{Spectral Radius Bound and Optical Verification}
Consider the non-backtracking matrix $B$ of a sparse random graph with adjacency matrix $A$ and degree matrix $D$.
\par\noindent By the Ihara--Bass determinant identity,
\begin{equation}\label{eq:ihara}
  \det(I - u B) = (1 - u^2)^{m - n} \det\!\bigl(I - u A + u^2 (D - I)\bigr), \qquad |\lambda_2(B)| \le \sqrt{\rho(B)} + O_{\mathbb{P}}(n^{-1/3}).
\end{equation}

\begin{table}[h]
\centering
\begin{tabular}{@{}lccc@{}}
\toprule
Ensemble & Bulk Radius & Leading Outlier & Concentration Rate \\
\midrule
Erd\H{o}s--R\'enyi $G(n, d/n)$ & $\sqrt{d}$ & $d + O_{\mathbb{P}}(1)$ & $O_{\mathbb{P}}(n^{-1/3})$ \\
Symmetric SBM $(a, b)$ & $\sqrt{(a+b)/2}$ & $(a-b)/2$ & $O_{\mathbb{P}}(n^{-1/3})$ \\
Regular Graph $G_{n,d}$ & $\sqrt{d-1}$ & $d$ & $O_{\mathbb{P}}(\log^{-1} n)$ \\
\bottomrule
\end{tabular}
\end{table}
\end{document}
"""


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def atomic_write_json(path: Path, payload: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


class StdioMcpClient:
    """Line-delimited JSON-RPC 2.0 client for `TeXline-v2.exe --mcp` with strict read timeouts."""

    def __init__(self, exe: Path, env: dict[str, str]):
        self.proc = subprocess.Popen(
            [str(exe), "--mcp"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        )
        self._lines: queue.Queue[str | None] = queue.Queue()
        self._thread = threading.Thread(target=self._reader, daemon=True)
        self._thread.start()
        self._next_id = 1

    def _reader(self) -> None:
        assert self.proc.stdout is not None
        try:
            while True:
                raw = self.proc.stdout.readline()
                if not raw:
                    break
                line = raw.decode("utf-8", errors="replace").strip()
                if line:
                    self._lines.put(line)
        finally:
            self._lines.put(None)

    def notify(self, method: str, params: dict | None = None) -> None:
        assert self.proc.stdin is not None
        msg: dict = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        self.proc.stdin.write((json.dumps(msg) + "\n").encode("utf-8"))
        self.proc.stdin.flush()

    def request(self, method: str, params: dict | None = None, timeout_s: float = 25.0) -> dict:
        assert self.proc.stdin is not None
        rid = self._next_id
        self._next_id += 1
        msg: dict = {"jsonrpc": "2.0", "id": rid, "method": method}
        if params is not None:
            msg["params"] = params
        self.proc.stdin.write((json.dumps(msg) + "\n").encode("utf-8"))
        self.proc.stdin.flush()
        deadline = time.perf_counter() + timeout_s
        while True:
            rem = deadline - time.perf_counter()
            if rem <= 0:
                raise TimeoutError(f"MCP request timed out: {method}")
            line = self._lines.get(timeout=rem)
            if line is None:
                err_txt = ""
                if self.proc.stderr:
                    try:
                        err_txt = self.proc.stderr.read().decode("utf-8", errors="replace")[:500]
                    except Exception:
                        pass
                raise RuntimeError(f"MCP server closed stdout during {method}: {err_txt}")
            obj = json.loads(line)
            if obj.get("id") == rid:
                return obj

    def close(self) -> int:
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
        except Exception:
            pass
        try:
            return self.proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            return -1


def parse_tool_json(resp: dict) -> tuple[dict, list[dict]]:
    if "error" in resp:
        raise AssertionError(f"JSON-RPC error: {resp['error']}")
    result = resp.get("result") or {}
    if result.get("isError"):
        raise AssertionError(f"MCP tool returned isError: {result}")
    content = result.get("content") or []
    text_blocks = [c.get("text", "") for c in content if c.get("type") == "text"]
    payload = json.loads(text_blocks[0]) if text_blocks else {}
    return payload, content


def run_mcp_stdio_probe(exe_copy: Path, agent_file: Path, tex_path: Path, out_dir: Path) -> None:
    ready_file = out_dir / "MCP_READY.json"
    report_file = out_dir / "mcp_takeover_report.json"
    done_file = out_dir / "MCP_PROBE_DONE.json"

    probe_out: dict = {
        "ok": False,
        "steps": {},
        "errors": [],
        "toolNames": [],
        "shaUnchanged": False,
    }

    # Wait for hidden-desktop TeXline to finish compiling & start isolated local-agent server
    deadline = time.perf_counter() + 75.0
    while time.perf_counter() < deadline:
        if ready_file.is_file() and agent_file.is_file():
            break
        if report_file.is_file():
            probe_out["errors"].append("App exited before MCP_READY.json appeared")
            atomic_write_json(done_file, probe_out)
            return
        time.sleep(0.12)
    else:
        probe_out["errors"].append("Timed out waiting for MCP_READY.json and isolated local-agent.json")
        atomic_write_json(done_file, probe_out)
        return

    sha_before = sha256_file(tex_path)
    env = dict(os.environ)
    env["TEXLINE_LOCAL_AGENT_FILE"] = str(agent_file)
    client: StdioMcpClient | None = None

    try:
        client = StdioMcpClient(exe_copy, env)

        # 1. initialize with Antigravity clientInfo
        init_res = client.request(
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "clientInfo": {"name": "Antigravity", "version": "1.0.0"},
                "capabilities": {},
            },
        )
        server_name = init_res.get("result", {}).get("serverInfo", {}).get("name")
        if server_name != "texline":
            raise AssertionError(f"Unexpected serverInfo.name: {server_name}")
        client.notify("notifications/initialized")
        probe_out["steps"]["initialize"] = True

        # 2. tools/list verifying all 10 tools in exact backward-compatible order
        list_res = client.request("tools/list", {})
        tools = list_res.get("result", {}).get("tools") or []
        names = [t.get("name") for t in tools]
        probe_out["toolNames"] = names
        if names != EXPECTED_TOOLS:
            raise AssertionError(f"Tool list mismatch: expected {EXPECTED_TOOLS}, got {names}")
        probe_out["steps"]["toolsList10"] = True

        # 3. get_workspace_state enriched fields
        ws_res = client.request("tools/call", {"name": "get_workspace_state", "arguments": {}})
        ws, _ = parse_tool_json(ws_res)
        required_ws = ("viewport", "pdfState", "diagnosticsSummary", "pendingReviewCount", "paused")
        missing_ws = [k for k in required_ws if k not in ws]
        if missing_ws or ws.get("allowAutoWrite") is not False:
            raise AssertionError(f"get_workspace_state invalid: missing={missing_ws}, allowAutoWrite={ws.get('allowAutoWrite')}")
        probe_out["steps"]["getWorkspaceState"] = True

        # 4. inspect_pdf_region on line 137 -> valid PNG + synctex coords
        insp_res = client.request("tools/call", {"name": "inspect_pdf_region", "arguments": {"line": 137}})
        insp_meta, insp_content = parse_tool_json(insp_res)
        img_blocks = [c for c in insp_content if c.get("type") == "image" and c.get("mimeType") == "image/png"]
        if not img_blocks:
            raise AssertionError("inspect_pdf_region returned no image/png block")
        png_bytes = base64.b64decode(img_blocks[0].get("data", ""))
        if not png_bytes.startswith(b"\x89PNG\r\n\x1a\n") or len(png_bytes) < 512:
            raise AssertionError(f"Invalid PNG payload ({len(png_bytes)} bytes)")
        if not insp_meta.get("page") or not isinstance(insp_meta.get("synctex"), dict):
            raise AssertionError(f"Missing synctex metadata: {insp_meta}")
        probe_out["steps"]["inspectPdfRegion"] = True

        # 5. propose_edit (safe review queue, apply_and_diff: false) -> zero disk writes
        prop_res = client.request(
            "tools/call",
            {
                "name": "propose_edit",
                "arguments": {
                    "hunks": [
                        {
                            "old_text": "By the Ihara--Bass determinant identity,",
                            "new_text": "By the classical Ihara--Bass determinant identity,",
                            "line_hint": 137,
                            "note": "Clarify classical attribution",
                        }
                    ],
                    "summary": "Clarify Ihara-Bass lead-in",
                    "apply_and_diff": False,
                },
            },
        )
        prop, _ = parse_tool_json(prop_res)
        turn_id = prop.get("turnId") or prop.get("turn_id") or ""
        if prop.get("mode") != "queued_for_review" or prop.get("diskModified") is not False or not turn_id:
            raise AssertionError(f"Unexpected propose_edit response: {prop}")
        if sha256_file(tex_path) != sha_before:
            raise AssertionError("propose_edit (review mode) modified .tex on disk!")
        probe_out["steps"]["proposeEditSafeReview"] = True

        # 6. trace_impact -> structured examined_pages & coverage
        impact_res = client.request("tools/call", {"name": "trace_impact", "arguments": {"lines": [137]}})
        impact, _ = parse_tool_json(impact_res)
        if not isinstance(impact.get("examined_pages"), list) or impact.get("coverage") not in (
            "none",
            "targeted",
            "extended",
            "complete",
        ):
            raise AssertionError(f"Unexpected trace_impact response: {impact}")
        probe_out["steps"]["traceImpact"] = True

        # 7. revert_agent_turn -> cleanly drops queued review turn
        rev_res = client.request("tools/call", {"name": "revert_agent_turn", "arguments": {"turn_id": turn_id}})
        rev, _ = parse_tool_json(rev_res)
        if rev.get("ok") is not True or rev.get("diskModified") is True:
            raise AssertionError(f"Unexpected revert_agent_turn response: {rev}")
        if sha256_file(tex_path) != sha_before:
            raise AssertionError("revert_agent_turn (review rollback) modified .tex on disk!")
        probe_out["steps"]["revertAgentTurn"] = True

        rc = client.close()
        client = None
        if rc != 0:
            raise AssertionError(f"--mcp exited with non-zero code {rc}")
        probe_out["shaUnchanged"] = sha256_file(tex_path) == sha_before
        probe_out["ok"] = bool(probe_out["shaUnchanged"] and all(probe_out["steps"].values()))
    except Exception as exc:
        probe_out["errors"].append(str(exc))
    finally:
        if client is not None:
            client.close()
        atomic_write_json(done_file, probe_out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", default=str(ROOT / "release" / "TeXline-v2.exe"))
    ap.add_argument("--out-dir", default=str(Path(tempfile.gettempdir()) / "texline-mcp-takeover-verify"))
    ap.add_argument("--screenshots-dir", default="")
    ap.add_argument("--timeout", type=int, default=180)
    ap.add_argument("--skip-probe", action="store_true")
    args = ap.parse_args()

    src_exe = Path(args.exe).resolve()
    if not src_exe.is_file():
        print(f"Executable not found: {src_exe}", file=sys.stderr)
        return 2
    src_release = src_exe.parent
    src_dist = src_release / "dist"
    src_loader = src_release / "WebView2Loader.dll"
    if not src_dist.is_dir() or not src_loader.is_file():
        print("Missing release/dist or release/WebView2Loader.dll — run build_native.py first", file=sys.stderr)
        return 2

    base = Path(args.out_dir).resolve()
    if base.exists():
        shutil.rmtree(base)
    app_copy = base / "app"
    work_dir = base / "work"
    out_dir = base / "out"
    udata_dir = base / "udata"
    for d in (app_copy, work_dir, out_dir, udata_dir):
        d.mkdir(parents=True, exist_ok=True)

    exe_copy = app_copy / "TeXline-v2.exe"
    shutil.copy2(src_exe, exe_copy)
    shutil.copy2(src_loader, app_copy / "WebView2Loader.dll")
    shutil.copytree(src_dist, app_copy / "dist")

    tex_path = work_dir / "mcp_sample.tex"
    sample = SAMPLE_TEX.replace(r"\documentclass", "\n" * 129 + r"\documentclass", 1)
    assert "By the Ihara--Bass" in sample.splitlines()[136]
    tex_path.write_text(sample, encoding="utf-8")

    agent_file = base / "local-agent.json"
    atomic_write_json(out_dir / "MCP_TAKEOVER_MODE.json", {"enabled": True, "skipProbe": bool(args.skip_probe)})

    prev_env = os.environ.get("TEXLINE_LOCAL_AGENT_FILE")
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(agent_file)
    try:
        probe_fn = None if args.skip_probe else (lambda _desk, _pid: run_mcp_stdio_probe(exe_copy, agent_file, tex_path, out_dir))
        t0 = time.perf_counter()
        rc = launch_in_hidden_desktop(exe_copy, tex_path, out_dir, udata_dir, app_copy, timeout_s=args.timeout, probe=probe_fn)
        elapsed = time.perf_counter() - t0
    finally:
        if prev_env is None:
            os.environ.pop("TEXLINE_LOCAL_AGENT_FILE", None)
        else:
            os.environ["TEXLINE_LOCAL_AGENT_FILE"] = prev_env

    report_path = out_dir / "mcp_takeover_report.json"
    print(f"Hidden-desktop MCP takeover run finished rc={rc} in {elapsed:.1f}s")
    if not report_path.is_file():
        print("FAIL: mcp_takeover_report.json was not produced", file=sys.stderr)
        return 1

    report = json.loads(report_path.read_text(encoding="utf-8"))
    if args.screenshots_dir:
        dst = Path(args.screenshots_dir).resolve()
        dst.mkdir(parents=True, exist_ok=True)
        for png in sorted(out_dir.glob("mcp_*.png")):
            shutil.copy2(png, dst / png.name)
        shutil.copy2(report_path, dst / report_path.name)

    checks = report.get("checks", {})
    for key, val in checks.items():
        status = "PASS" if (isinstance(val, dict) and val.get("ok")) else "FAIL"
        print(f"  [{status}] {key}: {json.dumps(val, ensure_ascii=False)[:240]}")

    missing_shots = [
        name for name in REQUIRED_SHOTS
        if not (out_dir / name).is_file() or (out_dir / name).stat().st_size < 1024
    ]
    if missing_shots:
        print(f"  [FAIL] Missing or empty screenshots: {', '.join(missing_shots)}", file=sys.stderr)

    if report.get("error"):
        print(f"  [ERROR] {report['error']}", file=sys.stderr)

    if missing_shots or not report.get("allPassed"):
        print("\nMCP TAKEOVER VERIFICATION FAILED", file=sys.stderr)
        print(json.dumps(report, indent=2, ensure_ascii=False), file=sys.stderr)
        return 1

    print(f"\nMCP TAKEOVER VERIFICATION PASSED ({len(checks)}/{len(checks)} checks, {len(REQUIRED_SHOTS)} PNGs)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
