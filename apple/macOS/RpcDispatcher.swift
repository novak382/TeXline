import Foundation

/// Dispatch names are checked separately from request and response semantics.
/// Mechanically verified by `apple/tools/verify_rpc_parity.py`.
@MainActor
public final class RpcDispatcher {
    private let previews = TexPreviewCoordinator()
    private unowned let controller: TeXlineMacController

    public init(controller: TeXlineMacController) {
        self.controller = controller
    }

    public func dispatch(_ req: RpcRequest, from bridge: TeXlineWebViewBridge) async throws -> JSONValue {
        let p = req.params
        let files = controller.fileService
        let tex = controller.texService
        let agent = controller.agentService

        let emitEditor: @Sendable (String, JSONValue) -> Void = { [weak controller] ev, data in
            Task { @MainActor in controller?.emitToEditor(event: ev, data: data) }
        }
        let emitPdf: @Sendable (String, JSONValue) -> Void = { [weak controller] ev, data in
            Task { @MainActor in controller?.emitToPdf(event: ev, data: data) }
        }

        if bridge.role == "map" {
            guard bridge === controller.mapSlot?.bridge,
                  ["app.init", "window.mapMessage", "window.closeMap", "window.startDrag", "window.startResize",
                   "window.close", "window.minimize", "window.toggleMaximize", "file.statMany", "file.stat",
                   "collab.readFileBase64", "synctex.forward"].contains(req.method) else {
                throw RpcError.unsupported("Unavailable in Paper Map")
            }
        }

        if req.method.hasPrefix("localAgent.") {
            let isEditor = (bridge === controller.editorSlot?.bridge)
            guard isEditor || (req.method == "localAgent.control" && p.string("op") == "yield") else {
                throw RpcError.unsupported("Editor only")
            }
            #if TEXLINE_STORE
            throw RpcError.unsupported("Local Agent Control is unavailable in the App Store edition")
            #else
            let local = controller.localAgent
            switch req.method {
            case "localAgent.status": return local.status()
            case "localAgent.setEnabled": return await local.setEnabled(p)
            case "localAgent.reply": return local.reply(p)
            case "localAgent.setWorkspace": return local.setWorkspace(p)
            case "localAgent.control": return local.control(p, fromEditor: isEditor)
            case "localAgent.detectClients": return LocalAgentControl.detectClients()
            case "localAgent.writeClientConfig": return LocalAgentControl.writeClientConfig(p)
            case "localAgent.testMcp": return await Task.detached { LocalAgentControl.testMcp() }.value
            case "localAgent.setCliPath":
                guard let on = p["enabled"]?.boolValue else { throw RpcError.invalidParams("Expected enabled") }
                return LocalAgentControl.setCliPath(on)
            default: throw RpcError.unsupported("Unknown local agent method")
            }
            #endif
        }
        #if TEXLINE_STORE
        if req.method == "file.write" || req.method == "tex.compile" || req.method == TexPreviewRPC.prepare.rawValue {
            let path = p.string(req.method == "file.write" ? "path" : "filePath")
            if !path.isEmpty && !controller.projectAccess.ensureFolder(for: path) {
                throw RpcError.runtime("请在文件菜单授权包含文稿的项目文件夹")
            }
        }
        if ["tool.runCustomCommand", "agent.runCli", "agent.openCliLogin", "tex.remoteCompile", "tex.remoteTest"].contains(req.method) {
            throw RpcError.unsupported("沙盒版不支持此命令行操作")
        }
        if req.method == "agent.discoverClis" { return rpcOk(["clis": .array([])]) }
        #endif
        switch req.method {
        // MARK: - App & Settings (2)
        case "ipad.control":
            guard bridge === controller.editorSlot?.bridge else { throw RpcError.unsupported("仅允许本机编辑器管理共享") }
            return controller.ipadSharing.control(p)
        case "app.init":
            return controller.appInit(from: bridge)
        case "settings.save":
            return controller.saveSettings(params: p)

        // MARK: - File System & Dialogs (20)
        case "file.read":
            if p["approvedWorkspaceDir"] != nil || p["validateOnly"] != nil || p["renameProjectDir"] != nil {
                #if TEXLINE_STORE
                throw RpcError.unsupported("Local Agent Control is unavailable in the App Store edition")
                #else
                guard bridge === controller.editorSlot?.bridge else { throw RpcError.unsupported("Editor only") }
                if p["renameProjectDir"] != nil && p["approvedWorkspaceDir"] == nil && p["validateOnly"] == nil {
                    return try controller.localAgent.readRenameSource(p)
                }
                return try controller.localAgent.readPaperSource(p)
                #endif
            }
            let result = files.read(params: p)
            guard result["ok"]?.boolValue == true else { throw RpcError.runtime(result["error"]?.stringValue ?? "读取失败") }
            return result
        case "file.write":
            return files.write(params: p)
        case "file.stat":
            return files.stat(path: p.string("path"))
        case "file.statMany":
            return files.statMany(params: p)
        case "file.create":
            return files.create(params: p)
        case "file.copy":
            return files.copy(params: p)
        case "file.delete":
            return files.delete(params: p)
        case "file.renameMove":
            return files.renameMove(params: p)
        case "file.exportCopy":
            return files.exportCopy(params: p)
        case "file.copyAssetToFigures":
            return files.copyAssetToFigures(params: p)
        case "file.saveClipboardImage":
            return files.saveClipboardImage(params: p)
        case "pdf.native": throw RpcError.unsupported("Windows only")
        case "live.command": throw RpcError.unsupported("Windows only")
        case "reader.open": throw RpcError.unsupported("Windows only")
        case "file.openDialog":
            return files.openDialog(params: p)
        case "file.saveDialog":
            return files.saveDialog(params: p)
        case "file.pickFolder":
            return files.pickFolder(params: p)
        case "file.pickImages":
            return files.pickImages(params: p)
        case "file.revealInExplorer":
            return files.revealInExplorer(params: p)
        case "file.isDropboxPath":
            return files.isDropboxPath(params: p)
        case "file.listConflictCopies":
            return files.listConflictCopies(params: p)
        case "file.archiveConflictCopy":
            return files.archiveConflictCopy(params: p)
        case "file.watch":
            let path = p.string("path")
            files.watchFile(path: path, dependencyRoot: p.string("dependencyRoot"),
                            dependencies: p.stringArray("dependencies")) { changedPath in
                emitEditor("file.externalChanged", .object(["path": .string(changedPath), "owner": .string(path),
                                                            "dependency": .bool(path != changedPath)]))
            }
            return rpcOk()

        // MARK: - PDF Print & Watch (2)
        case "pdf.print":
            return files.printPdf(params: p)
        case "pdf.watch":
            let path = p.string("path")
            let toEditor = p.string("target") == "editor" || p.bool("toEditor")
            files.watchPdf(path: path) { changedPath in
                let payload = JSONValue.object(["path": .string(changedPath)])
                if toEditor { emitEditor("pdf.externalChanged", payload) }
                else { emitPdf("pdf.externalChanged", payload) }
            }
            return rpcOk()

        // MARK: - Project & Store (5)
        case "project.listFiles":
            return files.listProjectFiles(params: p)
        case "project.listFigures":
            return files.listProjectFigures(params: p)
        case "project.readLocalSnippets":
            return files.readLocalSnippets(params: p)
        case "store.readJson":
            return files.storeReadJson(params: p)
        case "store.writeJson":
            let result = files.storeWriteJson(params: p)
            guard result["ok"]?.boolValue == true else { throw RpcError.runtime(result["error"]?.stringValue ?? "存储版本冲突") }
            return result

        // MARK: - TeX Engine & SyncTeX (15)
        case "tex.preview.prepare":
            return await previews.prepare(p, tex: tex, emit: emitEditor)
        case "tex.preview.request":
            return await previews.request(p, tex: tex, emit: emitEditor)
        case "tex.preview.cancel":
            return await previews.cancel(release: false)
        case "tex.preview.release":
            return await previews.cancel(release: true)
        case "tex.compile":
            _ = await previews.cancel(release: true)
            return await tex.compile(params: p) { event, data in
                emitEditor(event, data)
                if event == "compile.state" || event == "compile.phase" { emitPdf(event, data) }
            }
        case "tex.stop":
            return tex.stop()
        case "tex.readAuxLabels":
            return tex.readAuxLabels(params: p)
        case "tex.cleanCache":
            return tex.cleanCache(params: p)
        case "tex.historyPreview":
            #if TEXLINE_STORE
            throw RpcError.unsupported("History preview requires the direct edition")
            #else
            guard bridge === controller.editorSlot?.bridge else { throw RpcError.unsupported("Editor only") }
            _ = await previews.cancel(release: true)
            return await tex.historyPreview(p)
            #endif
        case "tex.historyCancel":
            guard bridge === controller.editorSlot?.bridge else { throw RpcError.unsupported("Editor only") }
            tex.cancelHistory(p.string("ticket"))
            return rpcOk()
        case "tex.compileSnippet":
            return await tex.compileSnippet(params: p)
        case "tex.diagnoseEnv":
            return tex.diagnoseEnv()
        case "tex.formatLatex":
            return await tex.formatLatex(params: p)
        case "tex.getLastPublishedSnapshot":
            return tex.getLastPublishedSnapshot(params: p)
        case "tex.publishPdf":
            return tex.publishPdf(params: p)
        case "tex.remoteCompile":
            return await tex.remoteCompile(params: p, emit: emitEditor)
        case "tex.remoteTest":
            return await tex.remoteTest(params: p)
        case "tex.runLatexDiff":
            return await tex.runLatexDiff(params: p)
        case "tex.setBinDir":
            return tex.setBinDir(params: p)
        case "synctex.forward":
            return await tex.synctexForward(params: p)
        case "synctex.inverse":
            if bridge === controller.pdfSlot?.bridge && controller.ipadSharing.inverse(p) {
                return rpcOk(["routed": .bool(true)])
            }
            return await tex.synctexInverse(params: p)

        // MARK: - AI Agent, Keychain & Bibliography (10)
        case "agent.cancel":
            return agent.cancelAgent(params: p)
        case "agent.credDelete":
            return agent.credDelete(params: p)
        case "agent.credSet":
            return agent.credSet(params: p)
        case "agent.credStatus":
            return agent.credStatus(params: p)
        case "agent.discoverClis":
            return agent.discoverClis()
        case "agent.dpapiSelfTest":
            return agent.dpapiSelfTest()
        case "agent.openCliLogin":
            return agent.openCliLogin(params: p)
        case "agent.runCli":
            return agent.runCli(params: p, emit: emitEditor)
        case "agent.runHttp":
            return agent.runHttp(params: p, emit: emitEditor)
        case "bib.http":
            return await agent.bibHttp(params: p)

        // MARK: - Git, LSP, Collaboration & Custom Tool (14)
        case "git.run":
            return await agent.gitRun(params: p)
        case "git.clone":
            return await agent.gitClone(params: p)
        case "lsp.ensureStarted":
            return agent.lspEnsureStarted(params: p, emit: emitEditor)
        case "lsp.request":
            return await agent.lspRequest(params: p)
        case "lsp.notify":
            return agent.lspNotify(params: p)
        case "lsp.status":
            return agent.lspStatus()
        case "lsp.shutdown":
            return agent.lspShutdown()
        case "collab.listProjectFiles":
            return await Task.detached(priority: .userInitiated) { agent.collabListProjectFiles(params: p) }.value
        case "collab.readFileBase64":
            return await Task.detached(priority: .userInitiated) { agent.collabReadFileBase64(params: p) }.value
        case "collab.writeFileBase64":
            return await Task.detached(priority: .userInitiated) { agent.collabWriteFileBase64(params: p) }.value
        case "collab.readJson":
            return agent.collabReadJson(params: p)
        case "collab.writeJson":
            return agent.collabWriteJson(params: p)
        case "collab.snapshotLatexdiff":
            return await agent.collabSnapshotLatexdiff(params: p)
        case "tool.runCustomCommand":
            return await agent.runCustomCommand(params: p)

        // MARK: - Window management and inter-window messages
        case "window.openMap":
            guard bridge === controller.editorSlot?.bridge else { throw RpcError.unsupported("Editor only") }
            return controller.openMap(focus: p.bool("focus", default: true))
        case "window.closeMap":
            return controller.routeMap(p, from: bridge, close: true)
        case "window.mapMessage":
            return controller.routeMap(p, from: bridge, close: false)
        case "window.tilePaper":
            guard bridge === controller.editorSlot?.bridge else { throw RpcError.unsupported("Editor only") }
            return controller.tilePaper()
        case "window.openPdf":
            return controller.openPdfWindow(params: p)
        case "window.closePdf":
            return controller.closePdfWindow()
        case "window.close":
            return controller.closeWindow(from: bridge)
        case "window.minimize":
            return controller.minimizeWindow(from: bridge)
        case "window.toggleMaximize":
            return controller.toggleMaximize(from: bridge)
        case "window.setFullscreen":
            return controller.setFullscreen(from: bridge, params: p)
        case "window.setTitle":
            return controller.setTitle(from: bridge, params: p)
        case "window.getBounds":
            return controller.getBounds(from: bridge, params: p)
        case "window.setBounds":
            return controller.setBounds(from: bridge, params: p)
        case "window.sideBySide":
            return controller.sideBySide(params: p)
        case "window.startDrag":
            return controller.startDrag(from: bridge)
        case "window.startResize":
            return controller.startResize(from: bridge, params: p)
        case "window.focusEditor":
            return controller.focusEditor()
        case "window.pdfForwardSync":
            return controller.pdfForwardSync(params: p)
        case "window.editorInverseSync":
            return controller.editorInverseSync(params: p)
        case "window.editorPointToCite":
            return controller.editorPointToCite(params: p)
        case "window.pdfCiteResult":
            return controller.pdfCiteResult(params: p)
        case "window.notifyPdfStale":
            return controller.notifyPdfStale(params: p)
        case "window.pdfReportState":
            return controller.pdfReportState(params: p)
        case "window.pdfRestoreState":
            return controller.pdfRestoreState(params: p)
        case "window.syncPdfMeta":
            return controller.syncPdfMeta(params: p)
        case "window.requestCompile":
            return controller.relayToEditor(event: "editor.requestCompile", params: p)
        case "window.requestLayoutMode":
            return controller.relayToEditor(event: "editor.requestLayoutMode", params: p)
        case "window.requestPdfSource":
            return controller.relayToEditor(event: "editor.requestPdfSource", params: p)
        case "window.requestPublishPdf":
            return controller.relayToEditor(event: "editor.requestPublishPdf", params: p)
        case "window.openSettingsOnEditor":
            return controller.relayToEditor(event: "editor.openSettings", params: p, focus: true)

        // MARK: - Shell & Debug (3)
        case "shell.openExternal":
            return controller.openExternal(params: p)
        #if DEBUG || TEXLINE_SMOKE
        case "debug.capturePng":
            return await controller.debugCapturePng(from: bridge, params: p)
        case "debug.writeText":
            return controller.debugWriteText(params: p)
        #endif

        default:
            throw RpcError.unsupported("Unknown RPC method: \(req.method)")
        }
    }
}
