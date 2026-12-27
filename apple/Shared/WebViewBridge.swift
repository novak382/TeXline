import Foundation
import WebKit

/// Resolves `texline-app://` (bundled dist/ static assets) and `texline-pdf://` (local or remote PDFs).
@MainActor
public final class TeXlineSchemeHandler: NSObject, WKURLSchemeHandler {
    private var requests: [ObjectIdentifier: Task<Void, Never>] = [:]
    private let distDirectory: URL?
    private let remotePdfFetcher: (@MainActor (String) async throws -> Data)?

    public init(distDirectory: URL?, remotePdfFetcher: (@MainActor (String) async throws -> Data)? = nil) {
        self.distDirectory = distDirectory
        self.remotePdfFetcher = remotePdfFetcher
        super.init()
    }

    public func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        if url.scheme == "texline-pdf" {
            handlePdfRequest(url: url, task: urlSchemeTask)
            return
        }

        if url.scheme == "texline-app" {
            handleAppAsset(url: url, task: urlSchemeTask)
            return
        }

        urlSchemeTask.didFailWithError(URLError(.unsupportedURL))
    }

    public func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        requests.removeValue(forKey: ObjectIdentifier(urlSchemeTask))?.cancel()
    }

    private func handleAppAsset(url: URL, task: any WKURLSchemeTask) {
        guard url.host == "app", let base = distDirectory?.resolvingSymlinksInPath().standardizedFileURL else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let rawPath = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let rel = rawPath.isEmpty ? "index.html" : rawPath
        let candidate = base.appendingPathComponent(rel).resolvingSymlinksInPath().standardizedFileURL
        guard candidate.path.hasPrefix(base.path + "/"),
              let data = try? Data(contentsOf: candidate) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let mime = Self.mimeType(for: candidate.pathExtension)
        let response = URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: mime.hasPrefix("text/") ? "utf-8" : nil)
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    private func handlePdfRequest(url: URL, task: any WKURLSchemeTask) {
        let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
        guard url.host == "file", let pdfPath = comps?.queryItems?.first(where: { $0.name == "path" })?.value,
              pdfPath.lowercased().hasSuffix(".pdf") else {
            task.didFailWithError(URLError(.badURL))
            return
        }

        if let fetcher = remotePdfFetcher {
            let id = ObjectIdentifier(task)
            requests[id] = Task { @MainActor [weak self] in
                do {
                    let data = try await fetcher(pdfPath)
                    guard let self, self.requests.removeValue(forKey: id) != nil else { return }
                    self.finishPdf(data, url: url, task: task)
                } catch {
                    guard self?.requests.removeValue(forKey: id) != nil else { return }
                    task.didFailWithError(error)
                }
            }
            return
        }

        let fileURL = URL(fileURLWithPath: pdfPath).resolvingSymlinksInPath()
        guard fileURL.pathExtension.lowercased() == "pdf", let data = try? Data(contentsOf: fileURL, options: .mappedIfSafe) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        finishPdf(data, url: url, task: task)
    }

    private func finishPdf(_ data: Data, url: URL, task: any WKURLSchemeTask) {
        let resp = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": "application/pdf",
                "Content-Length": "\(data.count)",
                "Cache-Control": "no-store",
                "Access-Control-Allow-Origin": "*",
            ]
        )!
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html"
        case "js", "mjs": return "application/javascript"
        case "css": return "text/css"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "webp": return "image/webp"
        case "mp4": return "video/mp4"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "bcmap": return "application/octet-stream"
        case "pfb": return "application/octet-stream"
        case "pdf": return "application/pdf"
        default: return "application/octet-stream"
        }
    }
}

/// Bridges `window.webkit.messageHandlers.texline` <-> Swift async RPC handler + push events.
@MainActor
public final class TeXlineWebViewBridge: NSObject, WKScriptMessageHandler {
    public weak var webView: WKWebView?
    public let role: String
    public let generation: UInt64
    public var isReady: Bool = false
    let menuPresenter = AppleMenuPresenter()
    private var paperSurface: PaperSurfaceBridge?
    func releasePaperSurface() {
        paperSurface?.reset()
        paperSurface = nil
    }
    var onChrome: (([String: JSONValue]) -> Void)?
    private var pendingEvents: [(String, JSONValue)] = []
    private let onRpc: @MainActor (RpcRequest, TeXlineWebViewBridge) async throws -> JSONValue

    public init(
        role: String,
        generation: UInt64,
        onRpc: @escaping @MainActor (RpcRequest, TeXlineWebViewBridge) async throws -> JSONValue
    ) {
        self.role = role
        self.generation = generation
        self.onRpc = onRpc
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(appearanceChanged),
                                               name: AppleAppearance.changed, object: nil)
    }

    @objc private func appearanceChanged() {
        let mode = JSONValue.string(AppleAppearance.current.rawValue).toJSONString()
        webView?.evaluateJavaScript("window.__TEXLINE_APPEARANCE__=\(mode);window.dispatchEvent(new Event('texline-appearance'))", completionHandler: nil)
    }

    public static func makeConfiguration(
        platform: String,
        nativeGlass: Bool,
        distDirectory: URL?,
        remotePdfFetcher: (@MainActor (String) async throws -> Data)? = nil,
        bridge: TeXlineWebViewBridge
    ) -> WKWebViewConfiguration {
        let cfg = WKWebViewConfiguration()
        let ucc = WKUserContentController()
        #if TEXLINE_STORE
        let store = "true"
        #else
        let store = "false"
        #endif
        let bootJs = """
        window.__TEXLINE_APPEARANCE__ = \(JSONValue.string(AppleAppearance.current.rawValue).toJSONString());
        window.__TEXLINE_PAPER__ = \(bridge.role == "editor" || bridge.role == "map" ? "true" : "false");
        window.__TEXLINE_STORE__ = \(store);
        window.__TEXLINE_PLATFORM__ = \(JSONValue.string(platform).toJSONString());
        window.__TEXLINE_NATIVE_GLASS__ = \(nativeGlass ? "true" : "false");
        """
        ucc.addUserScript(WKUserScript(source: bootJs, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.addUserScript(WKUserScript(source: AppleInteractions.script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        ucc.add(bridge, name: "texline")
        cfg.userContentController = ucc
        let schemeHandler = TeXlineSchemeHandler(distDirectory: distDirectory, remotePdfFetcher: remotePdfFetcher)
        cfg.setURLSchemeHandler(schemeHandler, forURLScheme: "texline-app")
        cfg.setURLSchemeHandler(schemeHandler, forURLScheme: "texline-pdf")
        return cfg
    }

    public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "texline", message.frameInfo.isMainFrame,
              message.webView === webView, let page = message.frameInfo.request.url,
              page.scheme == "texline-app", page.host == "app", page.path == "/index.html",
              let obj = JSONValue(fromAny: message.body).objectValue else { return }
        if let raw = obj["appleAppearance"]?.stringValue, let mode = AppleAppearance(rawValue: raw) {
            mode.select()
            return
        }
        if let menu = obj["appleMenu"]?.objectValue, let webView {
            menuPresenter.present(menu, in: webView)
            return
        }
        if let paper = obj["paperSurface"]?.objectValue, let webView, role == "editor" || role == "map" {
            if paperSurface == nil { paperSurface = PaperSurfaceBridge(webView) }
            paperSurface?.receive(paper)
            return
        }
        if let chrome = obj["appleChrome"]?.objectValue {
            onChrome?(chrome)
            return
        }
        guard let id = obj["id"]?.intValue,
              let method = obj["method"]?.stringValue else {
            return
        }
        let params = obj["params"]?.objectValue ?? [:]
        if method == "app.init" { releasePaperSurface() }
        let req = RpcRequest(id: id, method: method, params: params)

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let result = try await self.onRpc(req, self)
                self.sendRaw(.object(["id": .number(Double(id)), "result": result]))
                if method == "app.init" {
                    self.markReadyAndFlush()
                    self.appearanceChanged()
                }
            } catch {
                self.sendRaw(.object(["id": .number(Double(id)), "error": .string(error.localizedDescription)]))
            }
        }
    }

    public func emit(event: String, data: JSONValue) {
        if !isReady {
            if pendingEvents.count < 32 { pendingEvents.append((event, data)) }
            return
        }
        sendRaw(.object(["event": .string(event), "data": data]))
    }

    private func markReadyAndFlush() {
        isReady = true
        let queued = pendingEvents
        pendingEvents.removeAll()
        for (ev, data) in queued {
            sendRaw(.object(["event": .string(ev), "data": data]))
        }
    }

    private func sendRaw(_ payload: JSONValue) {
        guard let webView else { return }
        let json = payload.toJSONString()
        let js = "window.__texlineNativeReceive && window.__texlineNativeReceive(\(json));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }
}
