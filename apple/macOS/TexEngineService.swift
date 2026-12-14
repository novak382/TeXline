import CryptoKit
import Foundation

/// Native macOS TeX engine orchestration: MacTeX / Homebrew PATH discovery,
/// multi-pass LaTeX compilation, SyncTeX forward/inverse, safe recursive `.aux` reader,
/// latexdiff/latexindent/snippet compilation, and remote SSH compilation.
public final class TexEngineService: @unchecked Sendable {
    private let lock = NSLock()
    private var customBinDir: String = ""
    private var cachedSearchPaths: [String]?
    private var activeProcess: Process?
    private var compiling = false
    private var activeCancelled: Bool = false
    private var lastPublishedSnapshots: [String: JSONValue] = [:]
    private let fileService: FileAndWatchService

    public init(fileService: FileAndWatchService) {
        self.fileService = fileService
    }

    // MARK: - Tool Discovery & Environment Diagnostics

    public func setBinDir(params: [String: JSONValue]) -> JSONValue {
        let dir = params.string("binDir").isEmpty ? params.string("dir") : params.string("binDir")
        lock.lock()
        customBinDir = dir
        cachedSearchPaths = nil
        lock.unlock()
        return diagnoseEnv()
    }

    public func searchPaths() -> [String] {
        lock.lock()
        if let cached = cachedSearchPaths {
            lock.unlock()
            return cached
        }
        let custom = customBinDir
        lock.unlock()

        var dirs: [String] = []
        if !custom.isEmpty { dirs.append(custom) }
        dirs.append(contentsOf: [
            "/Library/TeX/texbin",
            "/Library/TeX/Distributions/.DefaultTeX/Contents/Programs/texbin",
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "\(NSHomeDirectory())/.local/bin",
            "\(NSHomeDirectory())/.cargo/bin",
            "/usr/bin",
            "/bin",
        ])
        if let envPath = ProcessInfo.processInfo.environment["PATH"] {
            dirs.append(contentsOf: envPath.split(separator: ":").map(String.init))
        }
        // Preserve order while deduplicating.
        var seen = Set<String>()
        let unique = dirs.filter { !$0.isEmpty && seen.insert($0).inserted }

        lock.lock()
        cachedSearchPaths = unique
        lock.unlock()
        return unique
    }

    public func resolveExecutable(_ name: String) -> String? {
        if name.contains("/"), FileManager.default.isExecutableFile(atPath: name) {
            return name
        }
        for dir in searchPaths() {
            let candidate = URL(fileURLWithPath: dir).appendingPathComponent(name).path
            if FileManager.default.isExecutableFile(atPath: candidate) {
                return candidate
            }
        }
        return nil
    }

    public func detectTools() -> JSONValue {
        .object([
            "pdflatex": .bool(resolveExecutable("pdflatex") != nil),
            "xelatex": .bool(resolveExecutable("xelatex") != nil),
            "lualatex": .bool(resolveExecutable("lualatex") != nil),
            "latexmk": .bool(resolveExecutable("latexmk") != nil),
            "synctex": .bool(resolveExecutable("synctex") != nil),
        ])
    }

    public func diagnoseEnv() -> JSONValue {
        let tools = ["pdflatex", "xelatex", "lualatex", "latexmk", "bibtex", "biber", "synctex", "latexdiff", "latexindent", "texlab", "git"]
        var resolved: [String: JSONValue] = [:]
        for tool in tools {
            resolved[tool] = .string(resolveExecutable(tool) ?? "")
        }
        return rpcOk([
            "platform": .string("macos"),
            "searchPaths": .array(searchPaths().map { .string($0) }),
            "resolved": .object(resolved),
            "binDir": .string(lock.withLock { customBinDir }),
            "tools": .array(tools.map { name in
                let path = resolved.string(name)
                return .object(["name": .string(name), "path": .string(path), "found": .bool(!path.isEmpty), "version": .string("")])
            }),
            "texTools": detectTools(),
        ])
    }

    // MARK: - Build Cache & Compilation

    public func cacheDir(for docPath: String, isSync: Bool) -> URL {
        let docUrl = URL(fileURLWithPath: docPath)
        if isSync {
            let hash = FileAndWatchService.sha256Hex(Data(docUrl.standardizedFileURL.path.utf8)).prefix(16)
            return fileService.supportDirectory
                .appendingPathComponent("build-cache", isDirectory: true)
                .appendingPathComponent(String(hash), isDirectory: true)
        }
        return docUrl.deletingLastPathComponent().appendingPathComponent(".texline-cache", isDirectory: true)
    }

    public func stop() -> JSONValue {
        lock.lock()
        activeCancelled = true
        let proc = activeProcess
        lock.unlock()
        if let proc, proc.isRunning {
            let pid = proc.processIdentifier
            _ = Darwin.kill(-pid, SIGTERM)
            proc.terminate()
        }
        return rpcOk()
    }

    public func compile(
        params: [String: JSONValue],
        emit: @escaping @Sendable (String, JSONValue) -> Void
    ) async -> JSONValue {
        let rootPath = params.string("filePath", default: params.string("rootPath", default: params.string("path")))
        let projectDir = params.string("projectDir")
        guard rootPath.lowercased().hasSuffix(".tex"), !URL(fileURLWithPath: rootPath).lastPathComponent.hasPrefix("-"),
              projectDir.isEmpty || FileAndWatchService.isPathInsideRoot(rootPath, root: projectDir) else {
            return .object(["started": .bool(false), "error": .string("invalid filePath")])
        }
        let accepted = lock.withLock {
            guard !compiling else { return false }
            compiling = true
            activeCancelled = false
            return true
        }
        guard accepted else { return .object(["started": .bool(false)]) }
        defer { lock.withLock { compiling = false } }

        let startTime = Date()
        let docUrl = URL(fileURLWithPath: rootPath)
        let docDir = docUrl.deletingLastPathComponent()
        let stem = docUrl.deletingPathExtension().lastPathComponent
        let requestedEngine = params.string("engine", default: "auto")
        let engine = resolveEngine(requested: requestedEngine, texPath: rootPath)
        let isSync = params.bool("isolateCache", default: params.bool("isSyncDoc"))
        let writeBackSync = params.bool("writeBack", default: params.bool("writeBackSync", default: !isSync))

        let outDir = cacheDir(for: rootPath, isSync: isSync)
        try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

        emit("compile.state", .object(["compiling": .bool(true), "phase": .string("tex1"), "engine": .string(engine), "rootPath": .string(rootPath)]))

        guard ["pdflatex", "xelatex", "lualatex", "latexmk"].contains(engine), let exePath = resolveExecutable(engine) else {
            let err = "TeX engine not found: \(engine)"
            let done = compileDonePayload(
                ok: false, cancelled: false, exitCode: 127, durationMs: 0,
                engine: engine, rootPath: rootPath, pdfPath: "", log: err,
                diagnostics: [], passes: 0, bibTool: "", localPdfPath: "", syncPdfPath: "", cacheDir: outDir.path, wroteBack: false
            )
            emit("compile.state", .object(["compiling": .bool(false)]))
            emit("compile.done", done)
            return .object(["started": .bool(true)])
        }

        var combinedLog = ""
        var diagnosticLog = ""
        var exitCode: Int32 = 0
        var passes = 0
        var bibToolUsed = ""

        if engine == "latexmk" {
            let args = [
                "-norc", "-pdf", "-no-shell-escape", "-synctex=1", "-interaction=nonstopmode", "-file-line-error",
                "-outdir=\(outDir.path)", docUrl.lastPathComponent,
            ]
            let res = await runStreamingProcess(exe: exePath, args: args, cwd: docDir, emit: emit)
            combinedLog += res.output
            diagnosticLog = res.output
            exitCode = res.exitCode
            passes = 1
        } else {
            let baseArgs = [
                "-no-shell-escape", "-synctex=1", "-interaction=nonstopmode", "-file-line-error",
                "-output-directory=\(outDir.path)", docUrl.lastPathComponent,
            ]
            let pass1 = await runStreamingProcess(exe: exePath, args: baseArgs, cwd: docDir, emit: emit)
            combinedLog += pass1.output
            diagnosticLog = pass1.output
            exitCode = pass1.exitCode
            passes = 1

            let bcfUrl = outDir.appendingPathComponent("\(stem).bcf")
            let auxUrl = outDir.appendingPathComponent("\(stem).aux")
            let auxText = (try? String(contentsOf: auxUrl, encoding: .utf8)) ?? ""

            if exitCode == 0 && !isCancelled() {
                if FileManager.default.fileExists(atPath: bcfUrl.path), let biber = resolveExecutable("biber") {
                    bibToolUsed = "biber"
                    emit("compile.state", .object(["compiling": .bool(true), "phase": .string("biber")]))
                    let bibRes = await runStreamingProcess(exe: biber, args: ["--input-directory", outDir.path, "--output-directory", outDir.path, stem], cwd: docDir, emit: emit)
                    combinedLog += bibRes.output
                    if bibRes.exitCode != 0 { diagnosticLog = bibRes.output }
                    exitCode = bibRes.exitCode
                } else if auxText.contains("\\bibdata{"), let bibtex = resolveExecutable("bibtex") {
                    bibToolUsed = "bibtex"
                    emit("compile.state", .object(["compiling": .bool(true), "phase": .string("bibtex")]))
                    let bibRes = await runStreamingProcess(exe: bibtex, args: [stem], cwd: outDir, bibliographyRoot: docDir, emit: emit)
                    combinedLog += bibRes.output
                    if bibRes.exitCode != 0 { diagnosticLog = bibRes.output }
                    exitCode = bibRes.exitCode
                }

                let needsRerun = !bibToolUsed.isEmpty
                    || pass1.output.contains("Rerun to get cross-references right")
                    || pass1.output.contains("Label(s) may have changed")
                if needsRerun && exitCode == 0 && !isCancelled() {
                    emit("compile.state", .object(["compiling": .bool(true), "phase": .string("tex2")]))
                    let pass2 = await runStreamingProcess(exe: exePath, args: baseArgs, cwd: docDir, emit: emit)
                    combinedLog += pass2.output
                    diagnosticLog = pass2.output
                    exitCode = pass2.exitCode
                    passes += 1
                    if exitCode == 0 && (!bibToolUsed.isEmpty || pass2.output.contains("Rerun to get cross-references right")) && !isCancelled() {
                        emit("compile.state", .object(["compiling": .bool(true), "phase": .string("tex3")]))
                        let pass3 = await runStreamingProcess(exe: exePath, args: baseArgs, cwd: docDir, emit: emit)
                        combinedLog += pass3.output
                        diagnosticLog = pass3.output
                        exitCode = pass3.exitCode
                        passes += 1
                    }
                }
            }
        }

        let cancelled = isCancelled()
        let cachePdf = outDir.appendingPathComponent("\(stem).pdf")
        let syncPdf = docDir.appendingPathComponent("\(stem).pdf")
        var activePdf = ""
        var wroteBack = false

        if !cancelled && exitCode == 0 && !combinedLog.contains("No pages of output.") && FileManager.default.fileExists(atPath: cachePdf.path) {
            activePdf = cachePdf.path
            if writeBackSync {
                let published = publishPdf(params: [
                    "localPdfPath": .string(cachePdf.path), "syncPdfPath": .string(syncPdf.path),
                    "includeSynctex": .bool(params.bool("includeSynctex", default: !isSync)),
                ])
                wroteBack = published["ok"]?.boolValue == true
                if wroteBack { activePdf = syncPdf.path }
                else { combinedLog += "\n" + (published["error"]?.stringValue ?? "PDF write-back failed") }
            }
        }

        let ok = !cancelled && exitCode == 0 && !activePdf.isEmpty
        let durationMs = Int(Date().timeIntervalSince(startTime) * 1000.0)
        let diags = parseDiagnostics(log: diagnosticLog, defaultFile: rootPath)

        let done = compileDonePayload(
            ok: ok, cancelled: cancelled, exitCode: Int(exitCode), durationMs: durationMs,
            engine: engine, rootPath: rootPath, pdfPath: activePdf, log: combinedLog,
            diagnostics: diags, passes: passes, bibTool: bibToolUsed,
            localPdfPath: cachePdf.path, syncPdfPath: syncPdf.path,
            cacheDir: outDir.path, wroteBack: wroteBack
        )

        emit("compile.state", .object(["compiling": .bool(false)]))
        emit("compile.done", done)
        return .object(["started": .bool(true)])
    }

    // MARK: - Safe Recursive .aux Label Reader

    public func readAuxLabels(params: [String: JSONValue]) -> JSONValue {
        var rootPath = params.string("rootPath", default: params.string("texPath"))
        let pdfPath = params.string("pdfPath")
        let dir = params.string("docDir")
        if rootPath.isEmpty, !dir.isEmpty, !pdfPath.isEmpty {
            let stem = URL(fileURLWithPath: pdfPath).deletingPathExtension().lastPathComponent
            rootPath = URL(fileURLWithPath: dir).appendingPathComponent(stem + ".tex").path
        }
        guard !rootPath.isEmpty || !pdfPath.isEmpty else {
            return .object(["ok": .bool(false), "auxDir": .string(""), "auxTexts": .array([])])
        }

        let stemSource = !rootPath.isEmpty ? rootPath : pdfPath
        let stem = URL(fileURLWithPath: stemSource).deletingPathExtension().lastPathComponent
        var candidates: [URL] = []
        if !pdfPath.isEmpty {
            candidates.append(URL(fileURLWithPath: pdfPath).deletingLastPathComponent().appendingPathComponent("\(stem).aux"))
        }
        if !rootPath.isEmpty {
            let docUrl = URL(fileURLWithPath: rootPath)
            candidates.append(cacheDir(for: rootPath, isSync: true).appendingPathComponent("\(stem).aux"))
            candidates.append(cacheDir(for: rootPath, isSync: false).appendingPathComponent("\(stem).aux"))
            candidates.append(docUrl.deletingLastPathComponent().appendingPathComponent("\(stem).aux"))
        }

        var bestUrl: URL?
        var bestMtime: Date = .distantPast
        for c in candidates {
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: c.path, isDirectory: &isDir), !isDir.boolValue else { continue }
            if let attrs = try? FileManager.default.attributesOfItem(atPath: c.path),
               let mtime = attrs[.modificationDate] as? Date,
               mtime >= bestMtime {
                bestMtime = mtime
                bestUrl = c
            }
        }

        guard let rootAux = bestUrl else {
            return .object(["ok": .bool(false), "auxDir": .string(""), "auxTexts": .array([])])
        }

        let auxDir = rootAux.deletingLastPathComponent().resolvingSymlinksInPath()
        var visited = Set<String>()
        var auxTexts: [JSONValue] = []
        var totalBytes = 0
        let maxFiles = 24
        let maxBytes = 2 * 1024 * 1024

        let inputRegex = try? NSRegularExpression(pattern: #"\\@input\{([^}]+)\}"#)

        func loadAux(_ fileUrl: URL, depth: Int) {
            if depth > 3 || visited.count >= maxFiles || totalBytes >= maxBytes { return }
            let resolved = fileUrl.resolvingSymlinksInPath().standardizedFileURL
            guard FileAndWatchService.isPathInsideRoot(resolved.path, root: auxDir.path) else { return }
            if !visited.insert(resolved.path).inserted { return }
            guard resolved.pathExtension.lowercased() == "aux",
                  let attrs = try? resolved.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
                  attrs.isRegularFile == true, (attrs.fileSize ?? Int.max) <= maxBytes - totalBytes,
                  let data = try? Data(contentsOf: resolved), totalBytes + data.count <= maxBytes else { return }
            totalBytes += data.count
            let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) ?? ""
            auxTexts.append(.string(text))

            guard let inputRegex else { return }
            let nsText = text as NSString
            let matches = inputRegex.matches(in: text, range: NSRange(location: 0, length: nsText.length))
            for match in matches where match.numberOfRanges >= 2 {
                let rel = nsText.substring(with: match.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
                if rel.isEmpty || rel.contains("..") || rel.hasPrefix("/") { continue }
                let subUrl = auxDir.appendingPathComponent(rel)
                loadAux(subUrl, depth: depth + 1)
            }
        }

        loadAux(rootAux, depth: 0)
        return .object([
            "ok": .bool(!auxTexts.isEmpty),
            "auxDir": .string(auxDir.path),
            "auxTexts": .array(auxTexts),
        ])
    }

    // MARK: - SyncTeX Forward & Inverse

    public func synctexForward(params: [String: JSONValue]) async -> JSONValue {
        let texPath = params.string("texPath").isEmpty ? params.string("file") : params.string("texPath")
        let pdfPath = params.string("pdfPath")
        let line = max(1, params.int("line", default: 1))
        let col = max(0, params.int("col", default: 0))
        guard let exe = resolveExecutable("synctex"), !texPath.isEmpty, !pdfPath.isEmpty else {
            return .object(["ok": .bool(false), "error": .string("synctex unavailable")])
        }
        let res = await runCapturedProcess(
            exe: exe,
            args: ["view", "-i", "\(line):\(col):\(texPath)", "-o", pdfPath],
            cwd: URL(fileURLWithPath: pdfPath).deletingLastPathComponent()
        )
        var page = 0
        var x = 0.0, y = 0.0, w = 0.0, h = 0.0
        for rawLine in res.output.split(separator: "\n") {
            let lineStr = rawLine.trimmingCharacters(in: .whitespaces)
            if lineStr.hasPrefix("Page:"), page == 0 { page = Int(lineStr.dropFirst(5).trimmingCharacters(in: .whitespaces)) ?? 0 }
            else if lineStr.hasPrefix("h:"), x == 0 { x = Double(lineStr.dropFirst(2).trimmingCharacters(in: .whitespaces)) ?? 0 }
            else if lineStr.hasPrefix("v:"), y == 0 { y = Double(lineStr.dropFirst(2).trimmingCharacters(in: .whitespaces)) ?? 0 }
            else if lineStr.hasPrefix("W:"), w == 0 { w = Double(lineStr.dropFirst(2).trimmingCharacters(in: .whitespaces)) ?? 0 }
            else if lineStr.hasPrefix("H:"), h == 0 { h = Double(lineStr.dropFirst(2).trimmingCharacters(in: .whitespaces)) ?? 0 }
        }
        guard page > 0 else {
            return .object(["ok": .bool(false), "error": .string("no synctex match")])
        }
        return rpcOk([
            "page": .number(Double(page)),
            "x": .number(x), "y": .number(y), "w": .number(w), "h": .number(h),
        ])
    }

    public func synctexInverse(params: [String: JSONValue]) async -> JSONValue {
        let pdfPath = params.string("pdfPath")
        let page = max(1, params.int("page", default: 1))
        let x = params.double("x")
        let y = params.double("y")
        guard let exe = resolveExecutable("synctex"), !pdfPath.isEmpty else {
            return .object(["ok": .bool(false), "error": .string("synctex unavailable")])
        }
        let res = await runCapturedProcess(
            exe: exe,
            args: ["edit", "-o", "\(page):\(x):\(y):\(pdfPath)"],
            cwd: URL(fileURLWithPath: pdfPath).deletingLastPathComponent()
        )
        var file = ""
        var line = 0
        var col = 0
        for rawLine in res.output.split(separator: "\n") {
            let s = rawLine.trimmingCharacters(in: .whitespaces)
            if s.hasPrefix("Input:"), file.isEmpty { file = String(s.dropFirst(6)).trimmingCharacters(in: .whitespaces) }
            else if s.hasPrefix("Line:"), line == 0 { line = Int(s.dropFirst(5).trimmingCharacters(in: .whitespaces)) ?? 0 }
            else if s.hasPrefix("Column:"), col == 0 { col = Int(s.dropFirst(7).trimmingCharacters(in: .whitespaces)) ?? 0 }
        }
        guard !file.isEmpty, line > 0 else {
            return .object(["ok": .bool(false), "error": .string("no synctex inverse match")])
        }
        let fallback = params.string("fallbackDocDir")
        let dir = fallback.isEmpty ? URL(fileURLWithPath: pdfPath).deletingLastPathComponent() : URL(fileURLWithPath: fallback, isDirectory: true)
        file = URL(fileURLWithPath: file, relativeTo: dir).standardizedFileURL.path
        guard (try? URL(fileURLWithPath: file).resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
            return .object(["ok": .bool(false), "error": .string("SyncTeX source missing")])
        }
        return rpcOk(["file": .string(file), "line": .number(Double(line)), "col": .number(Double(max(0, col)))])
    }

    // MARK: - Auxiliary TeX Operations

    public func cleanCache(params: [String: JSONValue]) -> JSONValue {
        guard !lock.withLock({ compiling }) else { return .object(["ok": .bool(false)]) }
        let dir = params.string("docDir")
        let path = params.string("rootPath", default: params.string("path"))
        guard !dir.isEmpty || !path.isEmpty else { return .object(["ok": .bool(false)]) }
        let base = dir.isEmpty ? URL(fileURLWithPath: path).deletingLastPathComponent() : URL(fileURLWithPath: dir)
        var caches = [base.appendingPathComponent(".texline-cache")]
        if !path.isEmpty { caches.append(cacheDir(for: path, isSync: true)) }
        do {
            for cache in caches where FileManager.default.fileExists(atPath: cache.path) {
                try FileManager.default.removeItem(at: cache)
            }
            return rpcOk(["removed": .array(caches.map { .string($0.path) })])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func compileSnippet(params: [String: JSONValue]) async -> JSONValue {
        let latex = params.string("texSource", default: params.string("latex", default: params.string("content")))
        let engine = resolveEngine(requested: params.string("engine", default: "pdflatex"), texPath: "")
        guard let exe = resolveExecutable(engine), !latex.isEmpty else {
            return .object(["ok": .bool(false), "error": .string("engine or snippet missing")])
        }
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("texline-snippet-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        let texFile = tmpDir.appendingPathComponent("snippet.tex")
        try? Data(latex.utf8).write(to: texFile)
        let res = await runCapturedProcess(
            exe: exe,
            args: ["-interaction=nonstopmode", "-output-directory=\(tmpDir.path)", texFile.lastPathComponent],
            cwd: tmpDir
        )
        let pdfFile = tmpDir.appendingPathComponent("snippet.pdf")
        let ok = res.exitCode == 0 && FileManager.default.fileExists(atPath: pdfFile.path)
        return .object([
            "ok": .bool(ok),
            "pdfPath": .string(ok ? pdfFile.path : ""),
            "log": .string(res.output),
        ])
    }

    public func formatLatex(params: [String: JSONValue]) async -> JSONValue {
        let content = params.string("content")
        guard let exe = resolveExecutable("latexindent") else {
            return .object(["ok": .bool(false), "error": .string("latexindent not installed")])
        }
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("texline-fmt-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let input = tmpDir.appendingPathComponent("in.tex")
        try? Data(content.utf8).write(to: input)
        let res = await runCapturedProcess(exe: exe, args: ["-s", input.path], cwd: tmpDir)
        return .object([
            "ok": .bool(res.exitCode == 0),
            "formatted": .string(res.exitCode == 0 ? res.output : content),
            "error": .string(res.exitCode == 0 ? "" : res.output),
        ])
    }

    public func runLatexDiff(params: [String: JSONValue]) async -> JSONValue {
        let oldTex = params.string("oldTex")
        let newTex = params.string("newTex")
        let oldPath = params.string("oldPath")
        let newPath = params.string("newPath")
        guard let exe = resolveExecutable("latexdiff") else {
            return .object(["ok": .bool(false), "error": .string("latexdiff not installed")])
        }
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("texline-diff-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }

        let oldUrl: URL
        let newUrl: URL
        if !oldPath.isEmpty && !newPath.isEmpty {
            oldUrl = URL(fileURLWithPath: oldPath)
            newUrl = URL(fileURLWithPath: newPath)
        } else {
            oldUrl = tmpDir.appendingPathComponent("old.tex")
            newUrl = tmpDir.appendingPathComponent("new.tex")
            try? Data(oldTex.utf8).write(to: oldUrl)
            try? Data(newTex.utf8).write(to: newUrl)
        }
        let res = await runCapturedProcess(exe: exe, args: [oldUrl.path, newUrl.path], cwd: tmpDir)
        return .object([
            "ok": .bool(res.exitCode == 0),
            "diffTex": .string(res.output),
        ])
    }

    public func publishPdf(params: [String: JSONValue]) -> JSONValue {
        let localPdf = params.string("localPdfPath")
        let root = params.string("rootTexPath")
        let inferred = root.isEmpty ? "" : URL(fileURLWithPath: root).deletingPathExtension().appendingPathExtension("pdf").path
        let syncPdf = params.string("syncPdfPath", default: inferred)
        let includeSynctex = params.bool("includeSynctex")
        guard localPdf.lowercased().hasSuffix(".pdf"), syncPdf.lowercased().hasSuffix(".pdf") else {
            return .object(["ok": .bool(false), "error": .string("missing localPdfPath or syncPdfPath")])
        }
        do {
            let pdfData = try Data(contentsOf: URL(fileURLWithPath: localPdf), options: .mappedIfSafe)
            try pdfData.write(to: URL(fileURLWithPath: syncPdf), options: .atomic)
            if includeSynctex {
                let srcSync = URL(fileURLWithPath: localPdf).deletingPathExtension().appendingPathExtension("synctex.gz")
                let dstSync = URL(fileURLWithPath: syncPdf).deletingPathExtension().appendingPathExtension("synctex.gz")
                if FileManager.default.fileExists(atPath: srcSync.path) {
                    try Data(contentsOf: srcSync).write(to: dstSync, options: .atomic)
                }
            }
            let snap = rpcOk([
                "localPdfPath": .string(localPdf),
                "syncPdfPath": .string(syncPdf),
                "publishedAtMs": .number(Date().timeIntervalSince1970 * 1000.0),
            ])
            lock.lock()
            lastPublishedSnapshots[syncPdf] = snap
            lock.unlock()
            return snap
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func getLastPublishedSnapshot(params: [String: JSONValue]) -> JSONValue {
        let key = params.string("syncPdfPath").isEmpty ? params.string("path") : params.string("syncPdfPath")
        lock.lock()
        let snap = lastPublishedSnapshots[key]
        lock.unlock()
        return snap ?? .object(["ok": .bool(false)])
    }

    public func remoteTest(params: [String: JSONValue]) async -> JSONValue {
        let host = params.string("host")
        let port = params.int("port", default: 22)
        guard !host.isEmpty, !host.hasPrefix("-"), (1...65535).contains(port) else { return .object(["ok": .bool(false), "error": .string("invalid host or port")]) }
        let res = await runCapturedProcess(
            exe: "/usr/bin/ssh",
            args: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-p", "\(port)", host, "command -v xelatex pdflatex latexmk || true"],
            cwd: URL(fileURLWithPath: NSHomeDirectory())
        )
        return .object([
            "ok": .bool(res.exitCode == 0),
            "output": .string(res.output),
            "exitCode": .number(Double(res.exitCode)),
        ])
    }

    public func remoteCompile(params: [String: JSONValue], emit: @escaping @Sendable (String, JSONValue) -> Void) async -> JSONValue {
        let host = params.string("host")
        let port = params.int("port", default: 22)
        let remoteRoot = params.string("remoteRoot")
        let engine = params.string("engine", default: "xelatex")
        let rootPath = params.string("filePath")
        let source = URL(fileURLWithPath: rootPath)
        let fileName = source.lastPathComponent
        let start = Date()
        guard params.string("syncMode", default: "shared-cloud") == "shared-cloud",
              !host.isEmpty, !host.hasPrefix("-"), (1...65535).contains(port), !remoteRoot.isEmpty,
              !fileName.hasPrefix("-"), source.pathExtension.lowercased() == "tex",
              ["pdflatex", "xelatex", "lualatex", "latexmk"].contains(engine) else {
            return .object(["ok": .bool(false), "log": .string("仅支持共享目录模式，请检查 SSH 配置和主文件"), "durationMs": .number(0)])
        }
        let accepted = lock.withLock {
            guard !compiling else { return false }
            compiling = true
            activeCancelled = false
            return true
        }
        guard accepted else { return .object(["ok": .bool(false), "log": .string("正在编译"), "durationMs": .number(0)]) }
        defer { lock.withLock { compiling = false } }
        let flags = engine == "latexmk" ? "-norc -pdf" : ""
        let remoteCmd = "cd \(shellQuote(remoteRoot)) && \(engine) \(flags) -no-shell-escape -synctex=1 -interaction=nonstopmode -file-line-error \(shellQuote(fileName))"
        let res = await runStreamingProcess(
            exe: "/usr/bin/ssh",
            args: ["-o", "BatchMode=yes", "-p", "\(port)", host, remoteCmd],
            cwd: URL(fileURLWithPath: NSHomeDirectory()),
            emit: emit
        )
        let cancelled = isCancelled()
        let ok = !cancelled && res.exitCode == 0
        let pdf = source.deletingPathExtension().appendingPathExtension("pdf").path
        return compileDonePayload(
            ok: ok, cancelled: cancelled, exitCode: Int(res.exitCode), durationMs: Int(Date().timeIntervalSince(start) * 1000),
            engine: engine, rootPath: rootPath, pdfPath: ok && FileManager.default.fileExists(atPath: pdf) ? pdf : "",
            log: res.output, diagnostics: parseDiagnostics(log: res.output, defaultFile: rootPath),
            passes: 1, bibTool: "", localPdfPath: "", syncPdfPath: pdf, cacheDir: "", wroteBack: ok
        )
    }

    // MARK: - Internal Helpers

    private func isCancelled() -> Bool {
        lock.lock()
        let v = activeCancelled
        lock.unlock()
        return v
    }

    private func resolveEngine(requested: String, texPath: String) -> String {
        if requested != "auto" && !requested.isEmpty { return requested }
        if !texPath.isEmpty, let text = try? String(contentsOfFile: texPath, encoding: .utf8) {
            if text.contains("ctex") || text.contains("xeCJK") || text.contains("fontspec") {
                return "xelatex"
            }
            if text.contains("luatex") || text.contains("luacode") {
                return "lualatex"
            }
        }
        return "pdflatex"
    }

    private func shellQuote(_ s: String) -> String {
        "'\(s.replacingOccurrences(of: "'", with: "'\\''"))'"
    }

    private func processEnv() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = searchPaths().joined(separator: ":")
        return env
    }

    private func runCapturedProcess(exe: String, args: [String], cwd: URL) async -> (exitCode: Int32, output: String) {
        await runStreamingProcess(exe: exe, args: args, cwd: cwd, emit: nil)
    }

    // A single reader drains the pipe while the child runs, including the last bytes at EOF.
    private func runStreamingProcess(
        exe: String,
        args: [String],
        cwd: URL,
        bibliographyRoot: URL? = nil,
        emit: (@Sendable (String, JSONValue) -> Void)?
    ) async -> (exitCode: Int32, output: String) {
        await withCheckedContinuation { cont in
            DispatchQueue.global(qos: .userInitiated).async { [self] in
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: exe)
                proc.arguments = args
                proc.currentDirectoryURL = cwd
                var env = processEnv()
                if let bibliographyRoot {
                    for key in ["BIBINPUTS", "BSTINPUTS"] {
                        env[key] = bibliographyRoot.path + ":" + (env[key] ?? "")
                    }
                }
                proc.environment = env
                proc.standardInput = FileHandle.nullDevice
                let pipe = Pipe()
                proc.standardOutput = pipe
                proc.standardError = pipe
                do {
                    try proc.run()
                    if emit != nil {
                        let cancelled = lock.withLock { activeProcess = proc; return activeCancelled }
                        if cancelled && proc.isRunning { proc.terminate() }
                    }
                    var output = Data()
                    while true {
                        let chunk = pipe.fileHandleForReading.availableData
                        if chunk.isEmpty { break }
                        output.append(chunk)
                        emit?("compile.log", .object(["chunk": .string(String(decoding: chunk, as: UTF8.self))]))
                    }
                    proc.waitUntilExit()
                    lock.withLock { if activeProcess === proc { activeProcess = nil } }
                    cont.resume(returning: (proc.terminationStatus, String(decoding: output, as: UTF8.self)))
                } catch {
                    cont.resume(returning: (-1, error.localizedDescription))
                }
            }
        }
    }

    private func parseDiagnostics(log: String, defaultFile: String) -> [JSONValue] {
        var diags: [JSONValue] = []
        let errRe = try? NSRegularExpression(pattern: #"^(.+?\.(?:tex|sty|cls|bib)):(\d+):\s*(.+)$"#)
        for raw in log.split(separator: "\n") {
            if diags.count >= 80 { break }
            let line = String(raw)
            let ns = line as NSString
            if let errRe, let m = errRe.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)), m.numberOfRanges >= 4 {
                diags.append(.object([
                    "file": .string(ns.substring(with: m.range(at: 1))),
                    "line": .number(Double(Int(ns.substring(with: m.range(at: 2))) ?? 1)),
                    "severity": .string("error"),
                    "message": .string(ns.substring(with: m.range(at: 3))),
                ]))
            } else if line.contains("LaTeX Warning:") {
                diags.append(.object([
                    "file": .string(defaultFile),
                    "line": .number(1),
                    "severity": .string("warning"),
                    "message": .string(line.trimmingCharacters(in: .whitespaces)),
                ]))
            }
        }
        return diags
    }

    private func compileDonePayload(
        ok: Bool, cancelled: Bool, exitCode: Int, durationMs: Int,
        engine: String, rootPath: String, pdfPath: String, log: String,
        diagnostics: [JSONValue], passes: Int, bibTool: String,
        localPdfPath: String, syncPdfPath: String, cacheDir: String, wroteBack: Bool
    ) -> JSONValue {
        .object([
            "ok": .bool(ok),
            "cancelled": .bool(cancelled),
            "exitCode": .number(Double(exitCode)),
            "durationMs": .number(Double(durationMs)),
            "engine": .string(engine),
            "rootPath": .string(rootPath),
            "pdfPath": .string(pdfPath),
            "log": .string(log),
            "diagnostics": .array(diagnostics),
            "passes": .number(Double(passes)),
            "bibTool": .string(bibTool),
            "localPdfPath": .string(localPdfPath),
            "syncPdfPath": .string(syncPdfPath),
            "cacheDir": .string(cacheDir),
            "wroteBack": .bool(wroteBack),
        ])
    }
}
