# Paper Map for local agents

`get_paper_map` reads the current paper through TeXline's local MCP server. Enable local agent access and open the project's main TeX file to include its chapters. Check `root` and `coverage` when starting from a child file. `get_structure` uses the same validated project snapshot and reports the active file's headings and labels plus referenced bibliography entries. Its citations list excludes unrelated and unused entries.

## Follow a citation

1. Call `get_paper_map` with `{"view":"references","key":"Wang"}` to identify a cited work.
2. Use `{"view":"citations","node_id":"n4","snapshot_id":"<returned snapshot_id>"}` with the returned values to find incoming citations and outgoing bibliography links. The response includes the endpoint nodes of the current page.
3. For a citation site, call `navigate` with the edge's `file` and `line`. Use the node location to inspect its definition instead. SyncTeX navigation requires a matching compiled TeX source.

The matching CLI commands are also available via the installed executable.

```text
texline ctl map
texline ctl map --view references --key Wang
texline ctl map --view citations --node-id n4 --offset 0 --limit 25
texline ctl map --view unresolved
```

## Query contract

| View | Result |
| --- | --- |
| `outline` (default) | Document and section hierarchy |
| `objects` | Figures, tables, algorithms, footnotes, equations, quotations and other parsed objects |
| `references` | Bibliography items reached by the parser, including linked entries |
| `structure` | Structural containment, parent → child. A key matches the child. |
| `links` | All resolved explicit uses, source → target |
| `citations` | Explicit citations and bibliographic `crossref` and `related` fields |
| `unresolved` | Missing or ambiguous targets, with the originating node and line |

- Filter by an exact, case-sensitive `key` or by `node_id`. A node filter matches that node in node views, either endpoint in edge views, or the source in unresolved results. Keys support up to 512 UTF-16 code units. IDs are local to a snapshot. Refresh after editing.
- The default `scope` is `project`. Request `compile` to apply the detected include restrictions. Inspect `coverage.files`, `active_files`, `excluded_files`, `conditional_files`, `issues` and `omitted_issues` to understand what was read. A missing target with `uncertain: true` could belong to a file that was inaccessible, excluded or evaluated dynamically. The parser does not expand arbitrary macros.
- `offset` starts at zero. `limit` defaults to 25 and accepts 1–100. Continue at `next_offset` until it is null. `total` counts matching rows, while `counts` describes the whole parsed graph. `truncated` flags incomplete source coverage independently of pagination. Display text is capped at 256 code units. A node reports up to 16 labels with the full `label_count`.
- Paths are workspace-relative, with forward slashes and one-based source lines. The input accepts no paths. Only source files in the approved workspace are eligible. Open editor buffers undergo the same native checks as disk files. The tool never requests compilation, writes a file or contacts an AI provider.
- `origin: "structural"` means containment. `origin: "explicit"` records a parsed use and gives its command or field, key and source location. A reference in a proof is evidence of a textual reference only. Shared citations do not establish a logical or causal dependency. Any further interpretation belongs in a separately labeled AI inference. The server returns `inferred_included: false` and offers no graph mutation operation.
- Pass the returned `snapshot_id` on subsequent pages and node lookups. A mismatch returns a conflict. Restart the query at offset zero and discard previous pages and IDs. Requests without a snapshot ID read the latest data independently. The snapshot fingerprint is for pagination only. It covers source and bibliography revisions, scope, coverage, active version and auxiliary numbering. It carries no write permission.
- A logical node's `kind` and `parent_id` describe its role. Its `env`, `file`, `line`, `column` and optional `end_line` and `end_column` describe the source. Lines and UTF-16 columns are one-based, with an exclusive end column. Each edge identifies its own source site. Keep separate occurrences even when two references share the same line. For `align`, inspect the child equation's `row` and `label_sites` to find the exact label. An exact key filter retains the matching label site within the 16-site limit.
- A source `tag` is separate from a compiled `number` or `page`. `numbering_source: "aux"` means that TeXline found matching compiled label metadata. Check the top-level `numbering_status` for `available`, `stale` or `unavailable`. Missing or newer source files can invalidate the last PDF. File timestamps cannot prove byte-for-byte identity, particularly when restoring files with preserved modification times. Compile again before relying on layout after external edits.

## Edit and verify

1. Navigate to the target file and read `get_workspace_state` or `get_structure`. The version belongs to the active document. Use the current selection or an authorized source reader to obtain the literal text. Map titles may be abbreviated.
2. Pass `document_version` with `propose_edit`. Auto-write requires both this version and explicit local authorization. Review remains the default. If supplied, a `line_hint` must equal the exact start line, including for a unique match. Ambiguous, overlapping and invalid Unicode edits are rejected. Unchanged proposals return `mode: "unchanged"` and create no turn.
3. Inspect `diskModified`, `compiled` and `bufferSynchronized` independently. A failed compile can follow a successful write. Keep the returned `turnId` and resolve conflicts before retrying. `revert_agent_turn` withdraws pending suggestions or restores a matching disk baseline. It cannot withdraw an already accepted review suggestion. Rollback records are process-local and capped at 20 turns with an eight-million-character budget, retaining at most one oversized manuscript.
4. Query the map again after an edit or rollback. A pending review does not change the source graph. A known stale PDF must be recompiled before inspecting page images.

## Verification

Use an isolated project copy. `node --test tools/test_mcp_reliability.mjs` checks stale reads and writes, cancellation, labels and rollback under synthetic failures. `node --expose-gc tools/test_paper_map_mcp.mjs --stress` exercises permissions, high-fanout paging and concurrent reads. On Windows, `python -B tools/verify_mcp_takeover.py` uses a disposable profile and hidden desktop. It checks the stdio MCP session against a synthetic project, compiled labels, same-line references, subfigures, external edits, tab switches, PDF rendering and review rollback.
