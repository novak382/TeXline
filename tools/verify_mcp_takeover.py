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
     - tools/list asserting the original 10 tools in order, then get_paper_map
     - get_paper_map across an included section and a declared bibliography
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
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from hidden_desktop import launch_in_hidden_desktop  # noqa: E402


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
    "get_paper_map",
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
\usepackage{amsmath,amssymb,booktabs,subcaption}\newtheorem{lemma}{Lemma}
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
\clearpage
\begin{lemma}\label{lem:diagonal}The identity is diagonal.\end{lemma}
\setcounter{equation}{16}
\begin{align}
a &= 1 \label{eq:a}\\
b &= 2 \label{eq:b}
\end{align}
\begin{figure}[h]
\begin{subfigure}{.45\linewidth}\centering\rule{44pt}{7pt}\caption{Small}\label{fig:small}\end{subfigure}
\begin{subfigure}{.45\linewidth}\centering\rule{44pt}{13pt}\caption{Large}\label{fig:large}\end{subfigure}
\caption{Test observations}\label{fig:both}
\end{figure}
\input{methods}
\appendix
\input{appendix}
\input{blocked}
\bibliographystyle{plain}
\bibliography{library}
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
            cwd=exe.parent,
            creationflags=subprocess.CREATE_NO_WINDOW,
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
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Test MCP helper did not exit after EOF") from exc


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


def probe_paper_map(client: StdioMcpClient, exe: Path, env: dict[str, str]) -> dict:
    def query(**args) -> dict:
        result, _ = parse_tool_json(client.request("tools/call", {"name": "get_paper_map", "arguments": args}))
        if result.get("inferred_included") is not False or result.get("root") != "mcp_sample.tex":
            raise AssertionError(f"Invalid paper map metadata: {result}")
        if "HiddenProbe" in json.dumps(result):
            raise AssertionError("Unapproved source leaked into Paper Map")
        return result

    start = time.perf_counter()
    outline = query()
    if not outline["truncated"] or not any(n["file"] == "methods.tex" for n in outline["nodes"]):
        raise AssertionError(f"Included sections or access checks missing: {outline}")
    coverage = outline["coverage"]
    if (coverage["complete"] or not any(i["reason"] == "unread" for i in coverage["issues"])
            or set(coverage["files"]) != {"mcp_sample.tex", "methods.tex", "appendix.tex"}):
        raise AssertionError(f"Access denial absent from workspace coverage: {coverage}")
    objects = query(view="objects", key="eq:ihara")
    equation = next((n for n in objects["nodes"] if n["kind"] == "equation"), None)
    if not equation:
        raise AssertionError(f"Missing labeled equation: {objects}")
    links = query(view="links", node_id=equation["id"])
    if not any(e["to"] == equation["id"] and e["file"] == "methods.tex" and e["line"] == 2
               and e["origin"] == "explicit" and e["kind"] == "ref" for e in links["edges"]):
        raise AssertionError(f"Missing explicit cross reference: {links}")
    refs = query(view="references", key="mapprobe")
    reference = next((n for n in refs["nodes"] if n["file"] == "library.bib"), None)
    if not reference:
        raise AssertionError(f"Missing declared bibliography: {refs}")
    citations = query(view="citations", node_id=reference["id"])
    if not any(e["to"] == reference["id"] and e["kind"] == "cite" and e["origin"] == "explicit"
               and e["file"] == "methods.tex" and e["line"] == 2 for e in citations["edges"]):
        raise AssertionError(f"Missing bibliographic citation: {citations}")
    structure = query(view="structure", limit=1, offset=0)
    if structure["next_offset"] != 1 or structure["edges"][0]["origin"] != "structural":
        raise AssertionError(f"Structural edges or pagination incorrect: {structure}")
    if not any(e["key"] == "missing:probe" for e in query(view="unresolved")["unresolved"]):
        raise AssertionError("Missing unresolved reference")
    bad = client.request("tools/call", {"name": "get_paper_map", "arguments": {"file": "../outside.tex"}})
    if not bad.get("result", {}).get("isError"):
        raise AssertionError("Unexpected file argument accepted")
    ms = round(1000 * (time.perf_counter() - start), 1)
    cli = subprocess.run(
        [str(exe), "ctl", "map", "--view", "links", "--node-id", equation["id"],
         "--key", "eq:ihara", "--offset", "0", "--limit", "1"],
        env=env, cwd=exe.parent, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    if cli.returncode or json.loads(cli.stdout).get("result", {}).get("edges") != links["edges"]:
        raise AssertionError(f"CLI and MCP disagree on explicit references (exit {cli.returncode})")
    return {"ms": ms, "counts": outline["counts"], "cliMatches": True, "deniedCoverage": coverage}


def probe_research_tasks(client: StdioMcpClient, tex_path: Path, report: dict) -> None:
    """Use source positions and the independently compiled aux file as ground truth."""
    def call(name: str, **args) -> dict:
        result, _ = parse_tool_json(client.request("tools/call", {"name": name, "arguments": args}))
        return result

    def rejects(name: str, **args) -> None:
        reply = client.request("tools/call", {"name": name, "arguments": args})
        if not reply.get("result", {}).get("isError"):
            raise AssertionError(f"{name} accepted a stale request")

    metadata = call("get_workspace_state")
    version = metadata["document_version"]
    active = call("get_structure")
    overview = call("get_paper_map")
    snapshot = overview["snapshot_id"]
    if not version or active["document_version"] != version or active["snapshot_id"] != snapshot:
        raise AssertionError("Paper Map and local outline refer to different source versions")
    coverage = overview["coverage"]
    if (not coverage["complete"] or coverage["issues"]
            or set(coverage["files"]) != {"mcp_sample.tex", "methods.tex", "appendix.tex", "blocked.tex"}):
        raise AssertionError(f"Workspace coverage fabricated or incomplete: {coverage}")
    report["coverage"] = coverage
    aux = (tex_path.parent / ".texline-cache" / "mcp_sample.aux").read_text(encoding="utf-8")
    for key, expected in (("eq:a", "17"), ("eq:b", "18")):
        entry = re.search(r"\\newlabel\{" + key + r"\}\{\{([^}]+)\}\{([^}]+)\}", aux)
        if not entry or entry[1] != expected:
            raise AssertionError(f"Independent sample compile did not produce {key} = {expected}")
        result = call("get_paper_map", view="objects", key=key)
        if result["total"] != 1:
            raise AssertionError(f"Expected one labeled equation for {key}: {result}")
        node = result["nodes"][0]
        label = next(a for a in active["labels"] if a["name"] == key)
        lines = tex_path.read_text(encoding="utf-8").splitlines()
        source = lines[label["line"] - 1]
        if (node.get("row") != int(expected) - 16 or node.get("number") != expected or node.get("page") != entry[2]
                or node.get("numbering_source") != "aux" or label.get("number") != expected or label["node_id"] != node["id"]
                or not source[label["column"] - 1:].startswith("\\label{" + key + "}")):
            raise AssertionError(f"Equation mismatch for {key}: {node}, {label}, aux={entry[0]}")
        report[key] = {"row": node["row"], "number": node["number"], "page": node["page"], "source": source}

    for key, expected_files in (
        ("lem:diagonal", ["appendix.tex", "methods.tex", "methods.tex"]),
        ("fig:large", ["appendix.tex", "methods.tex"]),
        ("mapprobe", ["appendix.tex", "methods.tex"]),
    ):
        citation = key == "mapprobe"
        args = {"key": key, "view": "citations" if citation else "links", "limit": 1}
        sites = set()
        for offset in range(len(expected_files)):
            page = call("get_paper_map", offset=offset, **args)
            if (page.get("snapshot_id") != snapshot or page["total"] != len(expected_files)
                    or page["next_offset"] != (offset + 1 if offset + 1 < len(expected_files) else None)):
                raise AssertionError(f"Page drift on {key}: {page}")
            edge, = page["edges"]
            target = next(n for n in page["nodes"] if n["id"] == edge["to"])
            if key == "fig:large" and (target.get("env") != "subfigure" or target.get("label") != key):
                raise AssertionError(f"Subfigure collapsed into parent: {target}")
            path = tex_path.parent / edge["file"]
            if path.parent != tex_path.parent or path.name not in expected_files:
                raise AssertionError("Unexpected source path in edge")
            line = path.read_text(encoding="utf-8").splitlines()[edge["line"] - 1]
            command = ("\\cite{" if citation else "\\ref{") + key + "}"
            if edge["origin"] != "explicit" or not line[edge["column"] - 1:].startswith(command):
                raise AssertionError(f"Incorrect edge source: {edge}, {line}")
            sites.add((edge["file"], edge["line"], edge["column"]))
        if sorted(file for file, _, _ in sites) != expected_files:
            raise AssertionError(f"Duplicate or missing uses of {key}: {sites}")
        report[key] = sorted(sites)
    rejects("propose_edit", document_version=version + "-old",
            hunks=[{"old_text": "Spectral Radius", "new_text": "Changed"}])
    rejects("navigate", document_version=version + "-old", line=137, sync_pdf=False)
    if call("get_workspace_state")["pendingReviewCount"] != metadata["pendingReviewCount"]:
        raise AssertionError("Stale edit entered the review queue")
    report["staleRequestsRejected"] = True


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

        # 2. tools/list verifying all tools in exact backward-compatible order
        list_res = client.request("tools/list", {})
        tools = list_res.get("result", {}).get("tools") or []
        names = [t.get("name") for t in tools]
        probe_out["toolNames"] = names
        if names != EXPECTED_TOOLS:
            raise AssertionError(f"Tool list mismatch: expected {EXPECTED_TOOLS}, got {names}")
        probe_out["steps"]["toolsList11"] = True

        # 3. get_workspace_state enriched fields
        ws_res = client.request("tools/call", {"name": "get_workspace_state", "arguments": {}})
        ws, _ = parse_tool_json(ws_res)
        required_ws = ("viewport", "pdfState", "diagnosticsSummary", "pendingReviewCount", "paused")
        missing_ws = [k for k in required_ws if k not in ws]
        if missing_ws or ws.get("allowAutoWrite") is not False:
            raise AssertionError(f"get_workspace_state invalid: missing={missing_ws}, allowAutoWrite={ws.get('allowAutoWrite')}")
        probe_out["steps"]["getWorkspaceState"] = True
        probe_out["paperMap"] = probe_paper_map(client, exe_copy, env)
        probe_out["steps"]["getPaperMap"] = True
        # The denial fixture must keep compiled numbers untrusted. Replace
        # only the disposable link itself with a new, authorized local file.
        blocked = tex_path.parent / "blocked.tex"
        outside = tex_path.parent.parent / "outside.tex"
        if not blocked.samefile(outside):
            raise AssertionError("Expected disposable denial fixture")
        outsider_hash = sha256_file(outside)
        replacement = tex_path.parent / "allowed.tex"
        replacement.write_text("% authorized synthetic appendix\n", encoding="utf-8")
        replacement.replace(blocked)
        if sha256_file(outside) != outsider_hash or blocked.samefile(outside):
            raise AssertionError("The test must leave the outside fixture unchanged")
        clean_compile, _ = parse_tool_json(client.request("tools/call", {"name": "compile", "arguments": {}}))
        if not clean_compile.get("ok") or clean_compile.get("errors"):
            raise AssertionError(f"Could not compile the complete fixture: {clean_compile}")
        probe_out["steps"]["authorizedCompile"] = True
        probe_out["research"] = {}
        probe_research_tasks(client, tex_path, probe_out["research"])
        probe_out["steps"]["researchTasks"] = True
        before_review, _ = parse_tool_json(client.request("tools/call", {"name": "get_paper_map", "arguments": {}}))
        map_schema = next(t for t in tools if t["name"] == "get_paper_map")["inputSchema"]["properties"]
        probe_out["hasSnapshotSchema"] = "snapshot_id" in map_schema
        if not {"snapshot_id", "scope"} <= map_schema.keys():
            raise AssertionError("Native MCP schema lacks guarded pagination or scope")
        snap = before_review["snapshot_id"]
        continuation, _ = parse_tool_json(client.request("tools/call", {
            "name": "get_paper_map", "arguments": {"view": "links", "snapshot_id": snap, "limit": 1, "offset": 1}}))
        stale = client.request("tools/call", {
            "name": "get_paper_map", "arguments": {"snapshot_id": snap + "-old"}})
        scoped, _ = parse_tool_json(client.request("tools/call", {
            "name": "get_paper_map", "arguments": {"scope": "compile"}}))
        if (continuation["snapshot_id"] != snap or not continuation["edges"] or scoped["coverage"]["scope"] != "compile"
                or not stale.get("result", {}).get("isError")):
            raise AssertionError("Native continuation or compile scope check failed")
        probe_out["steps"]["guardedPaging"] = True

        # Simulate a second editor changing only the disposable appendix.
        # A subsequent page may never silently inherit the new topology.
        appendix = tex_path.parent / "appendix.tex"
        original = appendix.read_bytes()
        try:
            appendix.write_bytes(original.replace(b"Replication", b"Replication revised")
                                 + b"\n\\ref{lem:diagonal}\n")
            fresh, _ = parse_tool_json(client.request("tools/call", {
                "name": "get_paper_map", "arguments": {"view": "links", "key": "lem:diagonal"}}))
            if (fresh.get("snapshot_id") == before_review["snapshot_id"] or fresh["total"] != 4
                    or not any(n["title"] == "Replication revised" for n in fresh["nodes"])):
                raise AssertionError(f"External appendix revision was not indexed: {fresh}")
            latest, _ = parse_tool_json(client.request("tools/call", {
                "name": "get_paper_map", "arguments": {"view": "objects", "key": "eq:b"}}))
            if latest["total"] != 1 or latest["nodes"][0].get("number"):
                raise AssertionError("Outdated auxiliary number leaked after an external appendix edit")
            stale_pdf = client.request("tools/call", {"name": "inspect_pdf_region", "arguments": {"line": 137}})
            if latest.get("numbering_status") != "stale" or not stale_pdf.get("result", {}).get("isError"):
                raise AssertionError("Known stale PDF accepted after an appendix edit")
            stale = client.request("tools/call", {"name": "get_paper_map", "arguments": {
                "view": "links", "offset": 1, "snapshot_id": before_review["snapshot_id"]}})
            if not stale.get("result", {}).get("isError"):
                raise AssertionError("Continued pagination after external appendix revision")
        finally:
            appendix.write_bytes(original)
        restored, _ = parse_tool_json(client.request("tools/call", {
            "name": "get_paper_map", "arguments": {"view": "links", "key": "lem:diagonal"}}))
        if (restored["total"] != 3 or not any(n["title"] == "Replication" for n in restored["nodes"])
                or appendix.read_bytes() != original):
            raise AssertionError("Restored appendix was not indexed")
        probe_out["steps"]["externalRevision"] = True
        def tool(name: str, **args):
            return parse_tool_json(client.request("tools/call", {"name": name, "arguments": args}))

        compile_result, _ = tool("compile")
        if not compile_result.get("ok") or compile_result.get("cancelled") or compile_result.get("errors"):
            raise AssertionError(f"Explicit TeX build failed: {compile_result}")
        probe_out["explicitBuild"] = {k: compile_result.get(k) for k in ("engine", "elapsed_ms")}
        probe_out["steps"]["explicitCompile"] = True
        before_review, _ = tool("get_paper_map")
        latest, _ = tool("get_paper_map", view="objects", key="eq:b")
        if latest["nodes"][0].get("number") != "18":
            raise AssertionError("Freshly recompiled equation number was lost")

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
                    "document_version": before_review["document_version"],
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
        after_proposal, _ = parse_tool_json(client.request("tools/call", {"name": "get_paper_map", "arguments": {}}))
        if after_proposal != before_review:
            raise AssertionError("Pending review changed graph or document generation")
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
        after_revert, _ = parse_tool_json(client.request("tools/call", {"name": "get_paper_map", "arguments": {}}))
        if rev.get("revertedCount") != 1 or after_revert != before_review:
            raise AssertionError("Review rollback did not restore the graph and review state")
        probe_out["steps"]["revertAgentTurn"] = True

        page, blocks = tool("render_pdf_page", page=2, dpi=72)
        image = next(c for c in blocks if c["type"] == "image")
        if page["page"] != 2 or page["totalPages"] < 2 or not base64.b64decode(image["data"]).startswith(b"\x89PNG\r\n"):
            raise AssertionError("Page two did not yield a compiled PNG")
        probe_out["steps"]["pageTwo"] = True
        preflight, _ = tool("run_preflight")
        if Path(preflight["file"]) != tex_path or not isinstance(preflight.get("issues"), list):
            raise AssertionError("Preflight changed document")
        probe_out["steps"]["preflight"] = True

        # Exercise a real tab switch and one cross-file round trip. Always end
        # at the originally compiled line for the visual verification below.
        for target, line, title in (("methods.tex", 3, "Methods"),
                                    (tex_path.name, 137, "Spectral Radius Bound and Optical Verification")):
            nav, _ = tool("navigate", file=target, line=line, sync_pdf=False)
            view, _ = tool("get_workspace_state")
            structure, _ = tool("get_structure")
            if (not nav["ok"] or Path(view["activeFile"]).name != target or view["cursorLine"] != line
                    or view["document_version"] != structure["document_version"]
                    or not any(n["title"] == title for n in structure["outline"])):
                raise AssertionError(f"Inconsistent cross-file navigation: {target}, {nav}, {structure}")
        probe_out["steps"]["navigateRoundTrip"] = True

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
            try:
                client.close()
            except RuntimeError as exc:
                probe_out["errors"].append(str(exc))
        atomic_write_json(done_file, probe_out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", default=str(ROOT / "release" / "TeXline-v2.exe"))
    ap.add_argument("--out-dir", help="Fresh or empty verification directory")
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

    base = Path(args.out_dir).resolve() if args.out_dir else Path(tempfile.mkdtemp(prefix="texline-mcp-"))
    if base.exists() and any(base.iterdir()):
        ap.error("--out-dir must be empty")
    print(f"Verification directory: {base}")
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
    (work_dir / "methods.tex").write_text(
        "\\section{Methods}\nSee \\eqref{eq:ihara} and \\cite{mapprobe}.\\phantom{\\ref{missing:probe}}\n"
        "By \\ref{lem:diagonal}, see \\ref{fig:large}, \\eqref{eq:b} and \\ref{lem:diagonal}.\n",
        encoding="utf-8")
    (work_dir / "appendix.tex").write_text(
        "\\section{Replication}\nSee \\ref{fig:large}, \\ref{lem:diagonal} and \\cite{mapprobe}.\n",
        encoding="utf-8")
    (work_dir / "library.bib").write_text(
        "@misc{mapprobe, author={Test Fixture}, title={Paper Map Probe}, year={2025}}\n", encoding="utf-8")
    outside = base / "outside.tex"
    outside.write_text("\\section{HiddenProbe}\n", encoding="utf-8")
    os.link(outside, work_dir / "blocked.tex")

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
