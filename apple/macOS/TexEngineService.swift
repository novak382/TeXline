import CryptoKit
import Darwin
import Foundation

// Reserve both the cache and the publication destination without holding an NSLock across await.
private final class BuildCoordinator: @unchecked Sendable {
    static let shared = BuildCoordinator()
    struct Reservation: Hashable {
        let directories: Set<String>
        let stem: String
    }
    private let lock = NSLock()
    private var active = Set<Reservation>()

    func reserve(_ directories: [URL], stem: String = "") -> Reservation? {
        let paths = Set(directories.map { $0.standardizedFileURL.resolvingSymlinksInPath().path.lowercased() })
        let key = Reservation(directories: paths, stem: stem.lowercased())
        return lock.withLock {
            for other in active where !key.directories.isDisjoint(with: other.directories) {
                if key.stem.isEmpty || other.stem.isEmpty || key.stem == other.stem { return nil }
            }
            active.insert(key)
            return key
        }
    }

    func release(_ key: Reservation) {
        lock.withLock { _ = active.remove(key) }
    }
}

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

    private let companionRoot: String?

    public init(fileService: FileAndWatchService, companionRoot: String? = nil) {
        self.companionRoot = companionRoot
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
            if let root = companionRoot, !dir.hasPrefix("/") || FileAndWatchService.isPathInsideRoot(candidate, root: root) { continue }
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
        if isSync && companionRoot == nil {
            let hash = FileAndWatchService.sha256Hex(Data(docUrl.standardizedFileURL.path.utf8)).prefix(16)
            return fileService.supportDirectory
                .appendingPathComponent("build-cache", isDirectory: true)
                .appendingPathComponent(String(hash), isDirectory: true)
        }
        return docUrl.deletingLastPathComponent().appendingPathComponent(".texline-cache", isDirectory: true)
    }

    // A historical build owns only its private working directory. Project files
    // are inputs, never output destinations. Cancellation is scoped to a ticket.
    private final class SnapshotJob: @unchecked Sendable {
        let ticket: String
        let directory: URL
        private let state = NSLock()
        private var stopped = false
        private var active: Process?
        var cancelled: Bool { state.withLock { stopped } }

        init(_ ticket: String) {
            self.ticket = ticket
            directory = FileManager.default.temporaryDirectory.appendingPathComponent(
                "texline-history-\(UUID().uuidString)", isDirectory: true)
        }
        deinit { try? FileManager.default.removeItem(at: directory) }

        func cancel() {
            state.withLock {
                stopped = true
                if let active, active.isRunning { active.terminate() }
            }
        }

        func render(source: String, parent: String, executable: String, environment: [String: String]) -> JSONValue {
            func failure() -> JSONValue {
                .object(["ok": .bool(false), "error": .string(cancelled ? "cancelled" : "compile_failed")])
            }
            let fm = FileManager.default
            let pdf = directory.appendingPathComponent("snapshot.pdf")
            var env = environment
            env["openout_any"] = "p"
            env["openin_any"] = "p"
            env["TEXINPUTS"] = ".:\(parent):"
            env.removeValue(forKey: "TEXMFOUTPUT")
            env.removeValue(forKey: "TEXMF_OUTPUT_DIRECTORY")
            do {
                try fm.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                try Data(source.utf8).write(to: directory.appendingPathComponent("snapshot.tex"), options: .withoutOverwriting)
                var unresolved = true
                for _ in 0..<3 {
                    let proc = Process()
                    proc.currentDirectoryURL = directory
                    proc.executableURL = URL(fileURLWithPath: executable)
                    proc.arguments = ["-no-shell-escape", "-no-parse-first-line", "-halt-on-error",
                                      "-interaction=nonstopmode", "-synctex=0", "snapshot.tex"]
                    proc.standardInput = FileHandle.nullDevice
                    proc.standardError = FileHandle.nullDevice
                    proc.standardOutput = FileHandle.nullDevice
                    proc.environment = env
                    try state.withLock {
                        if stopped { throw CancellationError() }
                        try proc.run()
                        active = proc
                    }
                    let deadline = DispatchWorkItem { [weak self, weak proc] in
                        guard let self, let proc else { return }
                        self.state.withLock {
                            if self.active === proc && proc.isRunning {
                                self.stopped = true
                                proc.terminate()
                            }
                        }
                    }
                    DispatchQueue.global().asyncAfter(deadline: .now() + 45, execute: deadline)
                    proc.waitUntilExit()
                    deadline.cancel()
                    state.withLock { active = nil }
                    guard !cancelled, proc.terminationStatus == 0 else { return failure() }
                    let log = directory.appendingPathComponent("snapshot.log")
                    let attrs = try log.resourceValues(forKeys: [.fileSizeKey])
                    guard (attrs.fileSize ?? Int.max) <= 8 * 1024 * 1024 else { return failure() }
                    let text = String(decoding: try Data(contentsOf: log), as: UTF8.self)
                    let rerun = text.contains("Rerun to get") || text.contains("Label(s) may have changed") || text.contains("Rerun LaTeX")
                    unresolved = rerun || text.contains("undefined references") || text.contains("undefined citations")
                        || text.contains("Please (re)run Biber") || text.contains("No file snapshot.bbl")
                    if !rerun { break }
                }
                let attrs = try pdf.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                guard !cancelled, attrs.isRegularFile == true, attrs.isSymbolicLink != true,
                      (attrs.fileSize ?? 0) > 5 else { return failure() }
                let handle = try FileHandle(forReadingFrom: pdf)
                defer { try? handle.close() }
                guard try handle.read(upToCount: 5) == Data("%PDF-".utf8) else { return failure() }
                return rpcOk(["pdfPath": .string(pdf.path), "unresolved": .bool(unresolved)])
            } catch { return failure() }
        }
    }
    private var history: SnapshotJob?

    func cancelHistory(_ ticket: String? = nil) {
        let old = lock.withLock { () -> SnapshotJob? in
            guard ticket == nil || ticket == history?.ticket else { return nil }
            defer { history = nil }
            return history
        }
        old?.cancel()
    }

    @MainActor func historyPreview(_ p: [String: JSONValue]) async -> JSONValue {
        let ticket = p.string("ticket"), path = p.string("filePath")
        let engine = p.string("engine"), source = p.string("texSource")
        let unavailable: JSONValue = .object(["ok": .bool(false), "error": .string("unavailable")])
        guard companionRoot == nil, UUID(uuidString: ticket) != nil, !source.isEmpty,
              source.utf8.count <= 8 * 1024 * 1024, path.hasPrefix("/"), path.lowercased().hasSuffix(".tex"),
              path.rangeOfCharacter(from: CharacterSet(charactersIn: ":$!{}~\0\n\r")) == nil,
              ["pdflatex", "xelatex"].contains(engine), let executable = resolveExecutable(engine) else { return unavailable }
        let file = URL(fileURLWithPath: path)
        guard let attrs = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
              attrs.isRegularFile == true, attrs.isSymbolicLink != true else { return unavailable }
        let job = SnapshotJob(ticket)
        let accepted = lock.withLock {
            guard !compiling else { return false }
            history?.cancel()
            history = job
            return true
        }
        guard accepted else { return unavailable }
        let env = processEnv(), parent = file.deletingLastPathComponent().path
        let result = await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: job.render(source: source, parent: parent,
                                                         executable: executable, environment: env))
            }
        }
        return lock.withLock {
            guard history === job else { return .object(["ok": .bool(false), "error": .string("cancelled")]) }
            if result["ok"] != .bool(true) { history = nil }
            return result
        }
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

    private static let latexmkRunRegex = try? NSRegularExpression(
        pattern: #"Run number\s+(\d+)\s+of rule\s+'([^']+)'"#,
        options: .caseInsensitive
    )
    private static let latexmkBibRegex = try? NSRegularExpression(
        pattern: #"Running\s+'(biber|bibtex)\b"#,
        options: .caseInsensitive
    )

    private final class LatexmkPhaseTracker: @unchecked Sendable {
        private let lock = NSLock()
        private var remainder = ""
        private var lastKey = "tex1:1"
        private var maxPass = 1
        private var bibTool = ""

        func consume(chunk: String, engine: String, rootPath: String, emit: @Sendable (String, JSONValue) -> Void) {
            let lines: [String] = lock.withLock {
                let combined = remainder + chunk
                let parts = combined.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init)
                if let last = parts.last, !(combined.hasSuffix("\n") || combined.hasSuffix("\r")) {
                    remainder = last
                    return Array(parts.dropLast())
                }
                remainder = ""
                return parts
            }
            for line in lines {
                handleLine(line, engine: engine, rootPath: rootPath, emit: emit)
            }
        }

        func finish(engine: String, rootPath: String, emit: @Sendable (String, JSONValue) -> Void) {
            let tail = lock.withLock {
                let pending = remainder
                remainder = ""
                return pending
            }
            if !tail.isEmpty {
                handleLine(tail, engine: engine, rootPath: rootPath, emit: emit)
            }
        }

        var summary: (passes: Int, bibTool: String) {
            lock.withLock { (maxPass, bibTool) }
        }

        private func handleLine(_ line: String, engine: String, rootPath: String, emit: @Sendable (String, JSONValue) -> Void) {
            guard let parsed = TexEngineService.parseLatexmkPhaseLine(line) else { return }
            let shouldEmit = lock.withLock { () -> Bool in
                if !parsed.bibTool.isEmpty { bibTool = parsed.bibTool }
                if parsed.rawPhase.hasPrefix("tex") { maxPass = max(maxPass, parsed.pass) }
                let key = "\(parsed.rawPhase):\(parsed.pass)"
                if key == lastKey { return false }
                lastKey = key
                return true
            }
            if shouldEmit {
                TexEngineService.emitCompilePhase(
                    rawPhase: parsed.rawPhase,
                    pass: parsed.pass,
                    engine: engine,
                    rootPath: rootPath,
                    emit: emit
                )
            }
        }
    }

    private static func mapCompilePhase(rawPhase: String, engine: String, pass: Int) -> (stage: String, rawPhase: String, pass: Int, tool: String) {
        let safePass = max(1, pass)
        if rawPhase == "bibtex" || rawPhase == "biber" {
            return ("bib", rawPhase, safePass, rawPhase)
        }
        if rawPhase == "sync" {
            return ("sync", "sync", safePass, "synctex")
        }
        if rawPhase.hasPrefix("tex"), let n = Int(rawPhase.dropFirst(3)), n > 0 {
            let clamped = min(4, n)
            return (n <= 1 ? "pass1" : "pass2", "tex\(clamped)", n, engine)
        }
        return ("pass1", "tex1", safePass, engine)
    }

    private static func parseLatexmkPhaseLine(_ line: String) -> (rawPhase: String, pass: Int, bibTool: String)? {
        guard !line.isEmpty else { return nil }
        let ns = line as NSString
        let full = NSRange(location: 0, length: ns.length)
        if let runRe = latexmkRunRegex,
           let m = runRe.firstMatch(in: line, range: full), m.numberOfRanges >= 3 {
            let n = max(1, Int(ns.substring(with: m.range(at: 1))) ?? 1)
            let rule = ns.substring(with: m.range(at: 2)).lowercased()
            if rule.contains("biber") { return ("biber", n, "biber") }
            if rule.contains("bibtex") { return ("bibtex", n, "bibtex") }
            if rule.contains("pdflatex") || rule.contains("xelatex") || rule.contains("lualatex") || rule == "latex" {
                return ("tex\(min(4, n))", n, "")
            }
        }
        if let bibRe = latexmkBibRegex,
           let m = bibRe.firstMatch(in: line, range: full), m.numberOfRanges >= 2 {
            let tool = ns.substring(with: m.range(at: 1)).lowercased()
            return (tool, 1, tool)
        }
        return nil
    }

    private static func emitCompilePhase(
        rawPhase: String,
        pass: Int,
        engine: String,
        rootPath: String,
        emit: @Sendable (String, JSONValue) -> Void
    ) {
        let info = mapCompilePhase(rawPhase: rawPhase, engine: engine, pass: pass)
        emit("compile.state", .object([
            "compiling": .bool(true),
            "phase": .string(info.rawPhase),
            "stage": .string(info.stage),
            "pass": .number(Double(info.pass)),
            "tool": .string(info.tool),
            "engine": .string(engine),
            "rootPath": .string(rootPath),
        ]))
        emit("compile.phase", .object([
            "compiling": .bool(true),
            "phase": .string(info.stage),
            "rawPhase": .string(info.rawPhase),
            "pass": .number(Double(info.pass)),
            "tool": .string(info.tool),
            "engine": .string(engine),
            "rootPath": .string(rootPath),
        ]))
    }

    private func approvedFile(_ path: String, workspace: String) -> String? {
        guard workspace.hasPrefix("/"), path.hasPrefix("/"),
              !path.utf8.contains(0), !workspace.utf8.contains(0),
              let base = realpath(workspace, nil) else { return nil }
        defer { free(base) }
        guard let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        guard let dir = String(validatingCString: base), let file = String(validatingCString: resolved) else { return nil }
        let prefix = dir == "/" ? "/" : dir + "/"
        guard file.utf8.starts(with: prefix.utf8), file.utf8.count > prefix.utf8.count else { return nil }
        var part = ""
        for component in path.split(separator: "/") {
            part += "/" + String(component)
            var info = stat()
            guard lstat(part, &info) == 0, info.st_mode & mode_t(S_IFMT) != mode_t(S_IFLNK) else { return nil }
        }
        var info = stat()
        guard stat(file, &info) == 0, info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG) else { return nil }
        return file
    }

    private func approvedRoot(_ path: String, workspace: String) -> String? {
        guard let active = approvedFile(path, workspace: workspace) else { return nil }
        // Companion requests already have an explicit validated root.
        if companionRoot != nil { return active }
        guard let handle = FileHandle(forReadingAtPath: active) else { return nil }
        defer { try? handle.close() }
        let bytes: Data
        do { bytes = try handle.read(upToCount: 8192) ?? Data() }
        catch { return nil }
        let head = String(decoding: bytes, as: UTF8.self)
        var root = active
        for line in head.components(separatedBy: "\n").prefix(25) {
            guard line.trimmingCharacters(in: .whitespaces).hasPrefix("%"),
                  let marker = line.range(of: "!tex root", options: .caseInsensitive),
                  let eq = line[marker.upperBound...].firstIndex(of: "=") else { continue }
            let value = line[line.index(after: eq)...].trimmingCharacters(in: .whitespacesAndNewlines)
            if value.isEmpty { continue }
            let candidate = value.hasPrefix("/") ? value : (active as NSString).deletingLastPathComponent + "/" + value
            guard let file = approvedFile(candidate, workspace: workspace) else { return nil }
            root = file
        }
        return root
    }

    public func compile(
        params: [String: JSONValue],
        emit: @escaping @Sendable (String, JSONValue) -> Void
    ) async -> JSONValue {
        let input = params.string("filePath", default: params.string("rootPath", default: params.string("path")))
        let rootPath: String
        let workspace = params.string("approvedWorkspaceDir")
        if !workspace.isEmpty {
            guard let approved = approvedRoot(input, workspace: workspace) else {
                return .object(["started": .bool(false), "error": .string("Compilation root outside approved workspace or redirected")])
            }
            rootPath = approved
        } else { rootPath = input }
        let projectDir = params.string("projectDir")
        guard rootPath.lowercased().hasSuffix(".tex"), !URL(fileURLWithPath: rootPath).lastPathComponent.hasPrefix("-"),
              projectDir.isEmpty || FileAndWatchService.isPathInsideRoot(rootPath, root: projectDir) else {
            return .object(["started": .bool(false), "error": .string("invalid filePath")])
        }
        let accepted = lock.withLock {
            guard !compiling else { return false }
            compiling = true
            activeCancelled = companionRoot != nil && Task.isCancelled
            return true
        }
        guard accepted else { return .object(["started": .bool(false)]) }
        defer { lock.withLock { compiling = false } }
        cancelHistory()

        let startTime = Date()
        let docUrl = URL(fileURLWithPath: rootPath)
        let docDir = docUrl.deletingLastPathComponent()
        let stem = docUrl.deletingPathExtension().lastPathComponent
        let requestedEngine = params.string("engine", default: "auto")
        let engine = resolveEngine(requested: requestedEngine, texPath: rootPath)
        let isSync = params.bool("isolateCache", default: params.bool("isSyncDoc"))
        let writeBackSync = params.bool("writeBack", default: params.bool("writeBackSync", default: !isSync))

        let outDir = cacheDir(for: rootPath, isSync: isSync)
        guard let reservation = BuildCoordinator.shared.reserve([outDir, docDir], stem: stem) else {
            return .object(["started": .bool(false), "error": .string("Build or cache cleanup in progress")])
        }
        defer { BuildCoordinator.shared.release(reservation) }
        try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

        Self.emitCompilePhase(rawPhase: "tex1", pass: 1, engine: engine, rootPath: rootPath, emit: emit)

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
            let tracker = LatexmkPhaseTracker()
            let res = await runStreamingProcess(exe: exePath, args: args, cwd: docDir, emit: emit) { chunk in
                tracker.consume(chunk: chunk, engine: engine, rootPath: rootPath, emit: emit)
            }
            tracker.finish(engine: engine, rootPath: rootPath, emit: emit)
            let summary = tracker.summary
            combinedLog += res.output
            diagnosticLog = res.output
            exitCode = res.exitCode
            passes = summary.passes
            bibToolUsed = summary.bibTool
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

            if exitCode == 0 && !isCancelled() {
                if let (tool, signature) = bibliographySignature(outDir, docDir, stem, startTime, pass1.output),
                   let binary = resolveExecutable(tool) {
                    let stamp = outDir.appendingPathComponent("\(stem).bib-signature")
                    let bbl = outDir.appendingPathComponent("\(stem).bbl")
                    let previous = try? String(contentsOf: stamp, encoding: .utf8)
                    let explicitRequest = pass1.output.contains("Please (re)run Biber") || pass1.output.contains("Please (re)run BibTeX")
                    if previous != signature || explicitRequest || ((try? bbl.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) == 0 {
                        bibToolUsed = tool
                        Self.emitCompilePhase(rawPhase: tool, pass: 1, engine: engine, rootPath: rootPath, emit: emit)
                        let biber = tool == "biber"
                        let args = biber ? ["--input-directory", outDir.path, "--output-directory", outDir.path, stem] : [stem]
                        try? FileManager.default.removeItem(at: stamp)
                        let result = await runStreamingProcess(exe: binary, args: args, cwd: biber ? docDir : outDir,
                                                               bibliographyRoot: docDir, emit: emit)
                        combinedLog += result.output
                        exitCode = result.exitCode
                        if exitCode != 0 { diagnosticLog = result.output }
                        else if !isCancelled() { try? Data(signature.utf8).write(to: stamp, options: .atomic) }
                    }
                }

                let needsRerun = !bibToolUsed.isEmpty
                    || pass1.output.contains("Rerun to get cross-references right")
                    || pass1.output.contains("Label(s) may have changed")
                if needsRerun && exitCode == 0 && !isCancelled() {
                    Self.emitCompilePhase(rawPhase: "tex2", pass: 2, engine: engine, rootPath: rootPath, emit: emit)
                    let pass2 = await runStreamingProcess(exe: exePath, args: baseArgs, cwd: docDir, emit: emit)
                    combinedLog += pass2.output
                    diagnosticLog = pass2.output
                    exitCode = pass2.exitCode
                    passes += 1
                    if exitCode == 0 && (!bibToolUsed.isEmpty || pass2.output.contains("Rerun to get cross-references right")) && !isCancelled() {
                        Self.emitCompilePhase(rawPhase: "tex3", pass: 3, engine: engine, rootPath: rootPath, emit: emit)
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
            Self.emitCompilePhase(rawPhase: "sync", pass: max(1, passes), engine: engine, rootPath: rootPath, emit: emit)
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
        if !dir.isEmpty {
            let dirUrl = URL(fileURLWithPath: dir)
            candidates.append(dirUrl.appendingPathComponent(".texline-cache").appendingPathComponent("\(stem).aux"))
            candidates.append(dirUrl.appendingPathComponent("\(stem).aux"))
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
            if let root = companionRoot, c.resolvingSymlinksInPath().path != c.path ||
                !FileAndWatchService.isPathInsideRoot(c.path, root: root) { continue }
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

    private func synctexStamp(_ pdfUrl: URL) -> Date? {
        let dir = pdfUrl.deletingLastPathComponent()
        let stem = pdfUrl.deletingPathExtension().lastPathComponent
        guard !stem.isEmpty else { return nil }
        let fm = FileManager.default
        var latest: Date?
        for suffix in [".synctex.gz", ".synctex"] {
            let file = dir.appendingPathComponent(stem + suffix)
            if let root = companionRoot, file.resolvingSymlinksInPath().path != file.path ||
                !FileAndWatchService.isPathInsideRoot(file.path, root: root) { continue }
            guard let attrs = try? fm.attributesOfItem(atPath: file.path), attrs[.type] as? FileAttributeType == .typeRegular,
                  let date = attrs[.modificationDate] as? Date else { continue }
            latest = max(latest ?? date, date)
        }
        return latest
    }

    private func resolveEffectiveSynctexPdf(requestedPdfPath: String, fallbackDocDir: String = "") -> URL {
        let reqUrl = URL(fileURLWithPath: requestedPdfPath)
        var best = reqUrl, latest = synctexStamp(reqUrl)
        func consider(_ candidate: URL) {
            guard let date = synctexStamp(candidate), date > (latest ?? .distantPast) else { return }
            best = candidate
            latest = date
        }
        let stem = reqUrl.deletingPathExtension().lastPathComponent
        guard !stem.isEmpty else { return reqUrl }
        var searchDirs = [reqUrl.deletingLastPathComponent()]
        if !fallbackDocDir.isEmpty {
            let fbUrl = URL(fileURLWithPath: fallbackDocDir, isDirectory: true)
            if fbUrl.path != searchDirs[0].path { searchDirs.append(fbUrl) }
        }
        for baseDir in searchDirs {
            let localCachePdf = baseDir.appendingPathComponent(".texline-cache", isDirectory: true).appendingPathComponent("\(stem).pdf")
            consider(localCachePdf)
            let isoPdf = cacheDir(for: baseDir.appendingPathComponent("\(stem).tex").path, isSync: true).appendingPathComponent("\(stem).pdf")
            consider(isoPdf)
        }
        return best
    }

    public func synctexForward(params: [String: JSONValue]) async -> JSONValue {
        let texPath = params.string("texPath").isEmpty ? params.string("file") : params.string("texPath")
        let pdfPath = params.string("pdfPath")
        let line = max(1, params.int("line", default: 1))
        let col = max(0, params.int("col", default: 0))
        guard let exe = resolveExecutable("synctex"), !texPath.isEmpty, !pdfPath.isEmpty else {
            return .object(["ok": .bool(false), "error": .string("synctex unavailable")])
        }
        let texDir = URL(fileURLWithPath: texPath).deletingLastPathComponent().path
        let effectivePdf = resolveEffectiveSynctexPdf(requestedPdfPath: pdfPath, fallbackDocDir: texDir)
        if companionRoot != nil && synctexStamp(effectivePdf) == nil { return .object(["ok": .bool(false)]) }
        let res = await runCapturedProcess(
            exe: exe,
            args: ["view", "-i", "\(line):\(col):\(texPath)", "-o", effectivePdf.path],
            cwd: effectivePdf.deletingLastPathComponent()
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
        let fallback = params.string("fallbackDocDir")
        let effectivePdf = resolveEffectiveSynctexPdf(requestedPdfPath: pdfPath, fallbackDocDir: fallback)
        if companionRoot != nil && synctexStamp(effectivePdf) == nil { return .object(["ok": .bool(false)]) }
        let res = await runCapturedProcess(
            exe: exe,
            args: ["edit", "-o", "\(page):\(x):\(y):\(effectivePdf.path)"],
            cwd: effectivePdf.deletingLastPathComponent()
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
        guard let reservation = BuildCoordinator.shared.reserve(caches) else {
            return .object(["ok": .bool(false), "error": .string("Build or cache cleanup in progress")])
        }
        defer { BuildCoordinator.shared.release(reservation) }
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

    // Only bibliography inputs participate. Page numbers and ordinary label churn are irrelevant.
    private func bibliographySignature(_ cache: URL, _ project: URL, _ stem: String, _ started: Date,
                                       _ log: String) -> (String, String)? {
        var inputs = [String]()
        func stamp(_ name: String, _ ext: String) {
            let file = project.appendingPathComponent(name.hasSuffix(ext) ? name : name + ext)
            let stat = try? file.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
            inputs.append("\(file.path):\(stat?.fileSize ?? -1):\(stat?.contentModificationDate?.timeIntervalSince1970 ?? 0)")
        }
        let bcf = cache.appendingPathComponent("\(stem).bcf")
        let date = try? bcf.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        let tool: String
        if (date ?? .distantPast) >= started.addingTimeInterval(-2) || log.contains("biblatex") || log.contains("Biber"),
           let xml = try? String(contentsOf: bcf, encoding: .utf8), xml.contains("<bcf:controlfile"),
           xml.contains("<bcf:citekey") || xml.contains("<bcf:datasource") {
            tool = "biber"
            inputs.append(xml)
            for part in xml.components(separatedBy: "<bcf:datasource").dropFirst() {
                guard let start = part.firstIndex(of: ">"), let end = part.range(of: "</bcf:datasource>"),
                      start < end.lowerBound else { continue }
                stamp(String(part[part.index(after: start)..<end.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines), ".bib")
            }
        } else {
            tool = "bibtex"
            var seen = Set<String>()
            var hasData = false
            func scan(_ url: URL) {
                let path = url.resolvingSymlinksInPath().standardizedFileURL.path
                guard seen.count < 512, path.hasPrefix(cache.resolvingSymlinksInPath().path + "/"),
                      seen.insert(path).inserted, let text = try? String(contentsOfFile: path, encoding: .utf8) else { return }
                for line in text.components(separatedBy: .newlines) {
                    let row = line.trimmingCharacters(in: .whitespaces)
                    guard let open = row.firstIndex(of: "{"), let close = row.firstIndex(of: "}"), open < close else { continue }
                    let arg = String(row[row.index(after: open)..<close])
                    switch String(row[..<open]) {
                    case "\\@input":
                        if arg.hasSuffix(".aux") { scan(cache.appendingPathComponent(arg)) }
                        continue
                    case "\\bibdata":
                        hasData = true
                        for name in arg.components(separatedBy: ",") { stamp(name.trimmingCharacters(in: .whitespaces), ".bib") }
                    case "\\bibstyle": stamp(arg, ".bst")
                    case "\\citation": break
                    default: continue
                    }
                    inputs.append(row)
                }
            }
            scan(cache.appendingPathComponent("\(stem).aux"))
            if !hasData { return nil }
        }
        return (tool, FileAndWatchService.sha256Hex(Data(([tool] + inputs).joined(separator: "\0").utf8)))
    }

    fileprivate func resolveEngine(requested: String, texPath: String) -> String {
        if requested != "auto" && !requested.isEmpty { return requested }
        if !texPath.isEmpty, let text = try? String(contentsOfFile: texPath, encoding: .utf8) {
            if ["luacode", "luatexja", "directlua", "lualatex", "luatex"].contains(where: { text.contains($0) }) {
                return "lualatex"
            }
            if text.contains("ctex") || text.contains("xeCJK") || text.contains("fontspec") {
                return "xelatex"
            }
        }
        return "pdflatex"
    }

    private func shellQuote(_ s: String) -> String {
        "'\(s.replacingOccurrences(of: "'", with: "'\\''"))'"
    }

    private func processEnv() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        if companionRoot != nil { env["openout_any"] = "p" }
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
        emit: (@Sendable (String, JSONValue) -> Void)?,
        onChunk: (@Sendable (String) -> Void)? = nil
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
                        let text = String(decoding: chunk, as: UTF8.self)
                        emit?("compile.log", .object(["chunk": .string(text)]))
                        onChunk?(text)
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
        let errRe = try? NSRegularExpression(pattern: #"^\s*(.+?\.(?:tex|sty|cls|bib|bbl|aux)):(\d+):\s*(.+)$"#)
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

/// Non-Windows clients use a disposable single-shot fragment. No shared compile process or log.
actor TexPreviewCoordinator {
    typealias Emit = @Sendable (String, JSONValue) -> Void
    private var context: (hash: String, generation: Int, preamble: String, slides: Bool, exe: String, root: URL, cache: URL)?
    private var child: Process?
    private var deadline: Task<Void, Never>?
    private var retained = [URL]()
    private var latest = -1

    func cancel(release: Bool) -> JSONValue {
        deadline?.cancel()
        if let process = child, process.isRunning { process.terminate() }
        child = nil
        if release {
            context = nil
            latest = -1
            for dir in retained { try? FileManager.default.removeItem(at: dir) }
            retained.removeAll()
        }
        return rpcOk()
    }

    func prepare(_ p: [String: JSONValue], tex: TexEngineService, emit: Emit) -> JSONValue {
        let path = p.string("filePath")
        let preamble = p.string("preamble")
        let engine = tex.resolveEngine(requested: p.string("engine"), texPath: path)
        guard path.lowercased().hasSuffix(".tex"), !preamble.isEmpty, preamble.utf8.count <= 524288,
              ["pdflatex", "xelatex", "lualatex"].contains(engine), let exe = tex.resolveExecutable(engine) else {
            return .object(["ok": .bool(false)])
        }
        let root = URL(fileURLWithPath: path)
        let cache = tex.cacheDir(for: path, isSync: p.bool("isolateCache"))
        let hash = FileAndWatchService.sha256Hex(Data(("v22\0" + exe + "\0" + preamble).utf8))
        let generation = p.int("generation")
        if context?.generation != generation || context?.hash != hash || context?.root != root {
            _ = cancel(release: true)
        }
        context = (hash, generation, preamble, p.bool("slides"), exe, root, cache)
        let info = rpcOk(["preambleHash": .string(hash), "generation": .number(Double(generation)), "ready": .bool(false)])
        emit(TexPreviewRPC.ready.rawValue, info)
        return info
    }

    func request(_ p: [String: JSONValue], tex: TexEngineService, emit: @escaping Emit) -> JSONValue {
        let revision = p.int("revision")
        guard let c = context, c.hash == p.string("preambleHash"), c.generation == p.int("generation"),
              revision > latest, !p.string("source").isEmpty, p.string("source").utf8.count <= 262144 else {
            return .object(["ok": .bool(false)])
        }
        _ = cancel(release: false)
        latest = revision
        let start = Date()
        let dir = c.cache.appendingPathComponent("v22/previews/\(UUID().uuidString)", isDirectory: true)
        let proc = Process()
        do {
            let fm = FileManager.default
            guard dir.resolvingSymlinksInPath().path == dir.standardizedFileURL.path else { throw CocoaError(.fileWriteNoPermission) }
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            for ext in ["aux", "bbl"] {
                let file = c.cache.appendingPathComponent(c.root.deletingPathExtension().lastPathComponent + "." + ext)
                if let data = try? Data(contentsOf: file) {
                    try data.write(to: dir.appendingPathComponent("driver." + ext), options: .atomic)
                }
            }
            var body = c.slides ? "\\begin{frame}\n$x^2$\n\\end{frame}\n" : "\\pagestyle{empty}$x^2$\n"
            body += "\\clearpage\n"
            for (name, number) in p["counters"]?.objectValue ?? [:] {
                guard name.range(of: "^[a-zA-Z]{1,32}$", options: .regularExpression) != nil,
                      case let .number(value) = number, value >= 0, value < 10000000 else { continue }
                body += "\\ifcsname c@\(name)\\endcsname\\setcounter{\(name)}{\(Int(value))}\\fi\n"
            }
            let driver = c.preamble + "\n\\begin{document}\n" + body + p.string("source") + "\n\\par\\clearpage\n\\end{document}\n"
            try Data(driver.utf8).write(to: dir.appendingPathComponent("driver.tex"), options: .atomic)
            proc.currentDirectoryURL = dir
            proc.executableURL = URL(fileURLWithPath: c.exe)
            proc.arguments = ["-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", "-synctex=0", "driver.tex"]
            var env = ProcessInfo.processInfo.environment
            env["PATH"] = tex.searchPaths().joined(separator: ":")
            env["TEXINPUTS"] = ".:" + c.root.deletingLastPathComponent().path + ":"
            env["openout_any"] = "p"
            proc.environment = env
            proc.standardInput = FileHandle.nullDevice
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = FileHandle.nullDevice
            proc.terminationHandler = { process in
                Task { await self.finished(process, dir: dir, revision: revision, start: start, emit: emit) }
            }
            try proc.run()
            child = proc
            deadline = Task {
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                if !Task.isCancelled && proc.isRunning { proc.terminate() }
            }
            return rpcOk()
        } catch {
            try? FileManager.default.removeItem(at: dir)
            return .object(["ok": .bool(false)])
        }
    }

    private func finished(_ proc: Process, dir: URL, revision: Int, start: Date, emit: Emit) {
        guard proc === child, let c = context else { try? FileManager.default.removeItem(at: dir); return }
        child = nil
        deadline?.cancel()
        let pdf = dir.appendingPathComponent("driver.pdf")
        let data = (try? Data(contentsOf: pdf, options: .mappedIfSafe)) ?? Data()
        let valid = proc.terminationStatus == 0 && data.starts(with: "%PDF-".utf8)
            && data.suffix(64).range(of: Data("%%EOF".utf8)) != nil
        if valid {
            retained.append(dir)
            if retained.count > 32 { try? FileManager.default.removeItem(at: retained.removeFirst()) }
        } else { try? FileManager.default.removeItem(at: dir) }
        emit(TexPreviewRPC.done.rawValue, .object([
            "revision": .number(Double(revision)), "generation": .number(Double(c.generation)),
            "preambleHash": .string(c.hash), "outcome": .string(valid ? "ok" : "miss"),
            "pdfPath": .string(valid ? pdf.path : ""), "previewPage": .number(2), "readyHit": .bool(false),
            "executionMs": .number(Date().timeIntervalSince(start) * 1000), "workerReadyMs": .number(0), "finalTailMs": .number(0)
        ]))
    }
}
