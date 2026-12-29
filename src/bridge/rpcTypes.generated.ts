// Auto-generated from protocol/rpc_schema.json by tools/check_rpc_schema.py — DO NOT EDIT MANUALLY.

export type RpcMethodName =
  | 'app.init'
  | 'settings.save'
  | 'ipad.control'
  | 'ipad.markup'
  | 'display.present'
  | 'display.forward'
  | 'file.read'
  | 'file.write'
  | 'file.stat'
  | 'file.statMany'
  | 'file.create'
  | 'file.copy'
  | 'file.delete'
  | 'file.renameMove'
  | 'file.exportCopy'
  | 'file.copyAssetToFigures'
  | 'file.saveClipboardImage'
  | 'pdf.native'
  | 'live.command'
  | 'reader.open'
  | 'file.openDialog'
  | 'file.saveDialog'
  | 'file.pickFolder'
  | 'file.pickImages'
  | 'file.revealInExplorer'
  | 'file.isDropboxPath'
  | 'file.listConflictCopies'
  | 'file.archiveConflictCopy'
  | 'file.watch'
  | 'pdf.print'
  | 'pdf.watch'
  | 'project.listFiles'
  | 'project.listFigures'
  | 'project.readLocalSnippets'
  | 'store.readJson'
  | 'store.writeJson'
  | 'tex.compile'
  | 'tex.stop'
  | 'tex.readAuxLabels'
  | 'tex.cleanCache'
  | 'tex.historyPreview'
  | 'tex.historyCancel'
  | 'tex.compileSnippet'
  | 'tex.diagnoseEnv'
  | 'tex.formatLatex'
  | 'tex.getLastPublishedSnapshot'
  | 'tex.publishPdf'
  | 'tex.remoteCompile'
  | 'tex.remoteTest'
  | 'tex.runLatexDiff'
  | 'tex.setBinDir'
  | 'tex.preview.prepare'
  | 'tex.preview.request'
  | 'tex.preview.cancel'
  | 'tex.preview.release'
  | 'synctex.forward'
  | 'synctex.inverse'
  | 'agent.cancel'
  | 'agent.credDelete'
  | 'agent.credSet'
  | 'agent.credStatus'
  | 'agent.discoverClis'
  | 'agent.dpapiSelfTest'
  | 'agent.openCliLogin'
  | 'agent.runCli'
  | 'agent.runHttp'
  | 'bib.http'
  | 'localAgent.status'
  | 'localAgent.setEnabled'
  | 'localAgent.reply'
  | 'localAgent.setWorkspace'
  | 'localAgent.control'
  | 'localAgent.detectClients'
  | 'localAgent.writeClientConfig'
  | 'localAgent.testMcp'
  | 'localAgent.setCliPath'
  | 'git.run'
  | 'git.clone'
  | 'lsp.ensureStarted'
  | 'lsp.request'
  | 'lsp.notify'
  | 'lsp.status'
  | 'lsp.shutdown'
  | 'collab.listProjectFiles'
  | 'collab.readFileBase64'
  | 'collab.writeFileBase64'
  | 'collab.readJson'
  | 'collab.writeJson'
  | 'collab.snapshotLatexdiff'
  | 'tool.runCustomCommand'
  | 'window.openMap'
  | 'window.closeMap'
  | 'window.mapMessage'
  | 'window.tilePaper'
  | 'window.openPdf'
  | 'window.closePdf'
  | 'window.close'
  | 'window.minimize'
  | 'window.toggleMaximize'
  | 'window.setFullscreen'
  | 'window.setTitle'
  | 'window.getBounds'
  | 'window.setBounds'
  | 'window.sideBySide'
  | 'window.startDrag'
  | 'window.startResize'
  | 'window.focusEditor'
  | 'window.pdfForwardSync'
  | 'window.editorInverseSync'
  | 'window.editorPointToCite'
  | 'window.pdfCiteResult'
  | 'window.notifyPdfStale'
  | 'window.pdfReportState'
  | 'window.pdfRestoreState'
  | 'window.syncPdfMeta'
  | 'window.requestCompile'
  | 'window.requestLayoutMode'
  | 'window.requestPdfSource'
  | 'window.requestPublishPdf'
  | 'window.openSettingsOnEditor'
  | 'shell.openExternal'
  | 'debug.capturePng'
  | 'debug.writeText';

export type LocalOnlyRpcMethod =
  | 'ipad.control'
  | 'file.exportCopy'
  | 'file.copyAssetToFigures'
  | 'file.saveClipboardImage'
  | 'pdf.native'
  | 'live.command'
  | 'reader.open'
  | 'file.openDialog'
  | 'file.saveDialog'
  | 'file.pickFolder'
  | 'file.pickImages'
  | 'file.revealInExplorer'
  | 'file.archiveConflictCopy'
  | 'pdf.print'
  | 'tex.historyPreview'
  | 'tex.historyCancel'
  | 'tex.compileSnippet'
  | 'tex.formatLatex'
  | 'tex.getLastPublishedSnapshot'
  | 'tex.publishPdf'
  | 'tex.remoteCompile'
  | 'tex.remoteTest'
  | 'tex.runLatexDiff'
  | 'tex.setBinDir'
  | 'agent.cancel'
  | 'agent.credDelete'
  | 'agent.credSet'
  | 'agent.credStatus'
  | 'agent.discoverClis'
  | 'agent.dpapiSelfTest'
  | 'agent.openCliLogin'
  | 'agent.runCli'
  | 'agent.runHttp'
  | 'bib.http'
  | 'localAgent.status'
  | 'localAgent.setEnabled'
  | 'localAgent.reply'
  | 'localAgent.setWorkspace'
  | 'localAgent.control'
  | 'localAgent.detectClients'
  | 'localAgent.writeClientConfig'
  | 'localAgent.testMcp'
  | 'localAgent.setCliPath'
  | 'git.run'
  | 'git.clone'
  | 'lsp.ensureStarted'
  | 'lsp.request'
  | 'lsp.notify'
  | 'lsp.status'
  | 'lsp.shutdown'
  | 'collab.listProjectFiles'
  | 'collab.readFileBase64'
  | 'collab.writeFileBase64'
  | 'collab.readJson'
  | 'collab.writeJson'
  | 'collab.snapshotLatexdiff'
  | 'tool.runCustomCommand'
  | 'window.openMap'
  | 'window.closeMap'
  | 'window.mapMessage'
  | 'window.tilePaper'
  | 'window.openPdf'
  | 'window.closePdf'
  | 'window.close'
  | 'window.minimize'
  | 'window.toggleMaximize'
  | 'window.setFullscreen'
  | 'window.setTitle'
  | 'window.getBounds'
  | 'window.setBounds'
  | 'window.sideBySide'
  | 'window.startDrag'
  | 'window.startResize'
  | 'window.focusEditor'
  | 'window.pdfRestoreState'
  | 'window.syncPdfMeta'
  | 'window.requestCompile'
  | 'window.requestLayoutMode'
  | 'window.requestPdfSource'
  | 'window.requestPublishPdf'
  | 'window.openSettingsOnEditor'
  | 'shell.openExternal'
  | 'debug.capturePng'
  | 'debug.writeText';

export type SharedRpcMethod =
  | 'app.init'
  | 'settings.save'
  | 'file.read'
  | 'file.write'
  | 'file.stat'
  | 'file.statMany'
  | 'file.create'
  | 'file.copy'
  | 'file.delete'
  | 'file.renameMove'
  | 'file.isDropboxPath'
  | 'file.listConflictCopies'
  | 'file.watch'
  | 'pdf.watch'
  | 'project.listFiles'
  | 'project.listFigures'
  | 'project.readLocalSnippets'
  | 'store.readJson'
  | 'store.writeJson'
  | 'tex.compile'
  | 'tex.stop'
  | 'tex.readAuxLabels'
  | 'tex.cleanCache'
  | 'tex.diagnoseEnv'
  | 'tex.preview.prepare'
  | 'tex.preview.request'
  | 'tex.preview.cancel'
  | 'tex.preview.release'
  | 'synctex.forward'
  | 'synctex.inverse'
  | 'window.pdfForwardSync'
  | 'window.editorInverseSync'
  | 'window.editorPointToCite'
  | 'window.pdfCiteResult'
  | 'window.notifyPdfStale'
  | 'window.pdfReportState';

export interface RpcRequestMap {
  'app.init': { display?: boolean; [key: string]: unknown };
  'settings.save': { __patch?: Record<string, unknown>; [key: string]: unknown };
  'ipad.control': { op: string; [key: string]: unknown };
  'ipad.markup': { path?: string; page?: number; [key: string]: unknown };
  'display.present': { path: string; [key: string]: unknown };
  'display.forward': { path: string; page: number; x: number; y: number; w?: number; h?: number; [key: string]: unknown };
  'file.read': { path: string; approvedWorkspaceDir?: string; validateOnly?: boolean; [key: string]: unknown };
  'file.write': { path: string; content: string; expectedSha256?: string; expectedMtimeMs?: number; force?: boolean; preserveBom?: boolean; [key: string]: unknown };
  'file.stat': { path: string; [key: string]: unknown };
  'file.statMany': { paths: unknown[]; [key: string]: unknown };
  'file.create': { path: string; content?: string; [key: string]: unknown };
  'file.copy': { srcPath: string; dstPath: string; [key: string]: unknown };
  'file.delete': { path: string; [key: string]: unknown };
  'file.renameMove': { oldPath: string; newPath: string; [key: string]: unknown };
  'file.exportCopy': { srcPath: string; dstPath: string; overwrite?: boolean; [key: string]: unknown };
  'file.copyAssetToFigures': { docDir: string; srcFile: string; [key: string]: unknown };
  'file.saveClipboardImage': { docDir: string; base64Data: string; ext?: string; [key: string]: unknown };
  'pdf.native': { action?: string; session?: string; [key: string]: unknown };
  'live.command': { action?: string; session?: string; [key: string]: unknown };
  'reader.open': { path?: string; [key: string]: unknown };
  'file.openDialog': { ipad?: boolean; [key: string]: unknown };
  'file.saveDialog': { defaultName?: string; [key: string]: unknown };
  'file.pickFolder': { title?: string; [key: string]: unknown };
  'file.pickImages': { [key: string]: unknown };
  'file.revealInExplorer': { path: string; [key: string]: unknown };
  'file.isDropboxPath': { path: string; customDirs?: unknown[]; [key: string]: unknown };
  'file.listConflictCopies': { path: string; [key: string]: unknown };
  'file.archiveConflictCopy': { path: string; [key: string]: unknown };
  'file.watch': { path: string; isSync?: boolean; [key: string]: unknown };
  'pdf.print': { pdfPath: string; [key: string]: unknown };
  'pdf.watch': { path: string; target?: string; toEditor?: boolean; [key: string]: unknown };
  'project.listFiles': { dir: string; [key: string]: unknown };
  'project.listFigures': { docDir: string; [key: string]: unknown };
  'project.readLocalSnippets': { docDir: string; [key: string]: unknown };
  'store.readJson': { relPath: string; [key: string]: unknown };
  'store.writeJson': { relPath: string; data: any; expectedSha256?: string; [key: string]: unknown };
  'tex.compile': { filePath: string; engine?: string; isolateCache?: boolean; autoBib?: boolean; enableSynctex?: boolean; extraArgs?: unknown[]; shellEscape?: boolean; publishMode?: string; [key: string]: unknown };
  'tex.stop': { [key: string]: unknown };
  'tex.readAuxLabels': { rootPath?: string; filePath?: string; docDir?: string; isolateCache?: boolean; [key: string]: unknown };
  'tex.cleanCache': { docDir: string; rootPath?: string; [key: string]: unknown };
  'tex.historyPreview': { ticket: string; filePath: string; texSource: string; engine: string; [key: string]: unknown };
  'tex.historyCancel': { ticket: string; [key: string]: unknown };
  'tex.compileSnippet': { workDir: string; texSource: string; engine?: string; [key: string]: unknown };
  'tex.diagnoseEnv': { [key: string]: unknown };
  'tex.formatLatex': { workDir?: string; content: string; indentWidth?: number; isolateCache?: boolean; [key: string]: unknown };
  'tex.getLastPublishedSnapshot': { rootTexPath: string; isolateCache?: boolean; [key: string]: unknown };
  'tex.publishPdf': { localPdfPath: string; syncPdfPath?: string; rootTexPath?: string; [key: string]: unknown };
  'tex.remoteCompile': { filePath?: string; host?: string; port?: number; remoteRoot?: string; engine?: string; [key: string]: unknown };
  'tex.remoteTest': { host?: string; port?: number; remoteRoot?: string; engine?: string; [key: string]: unknown };
  'tex.runLatexDiff': { workDir: string; newPath: string; oldPath?: string; gitRef?: string; engine?: string; [key: string]: unknown };
  'tex.setBinDir': { dir: string; [key: string]: unknown };
  'tex.preview.prepare': { filePath: string; engine?: string; preamble?: string; preambleHash?: string; generation?: number; [key: string]: unknown };
  'tex.preview.request': { filePath: string; fragment: string; revision?: number; generation?: number; preambleHash?: string; [key: string]: unknown };
  'tex.preview.cancel': { [key: string]: unknown };
  'tex.preview.release': { [key: string]: unknown };
  'synctex.forward': { texPath: string; pdfPath: string; line: number; col?: number; [key: string]: unknown };
  'synctex.inverse': { pdfPath: string; page: number; x: number; y: number; fallbackDocDir?: string; [key: string]: unknown };
  'agent.cancel': { jobId: string; [key: string]: unknown };
  'agent.credDelete': { profileId: string; [key: string]: unknown };
  'agent.credSet': { profileId: string; secret: string; origin?: string; [key: string]: unknown };
  'agent.credStatus': { profileId?: string; [key: string]: unknown };
  'agent.discoverClis': { [key: string]: unknown };
  'agent.dpapiSelfTest': { [key: string]: unknown };
  'agent.openCliLogin': { cliId: string; [key: string]: unknown };
  'agent.runCli': { jobId?: string; cliId?: string; prompt?: string; workDir?: string; [key: string]: unknown };
  'agent.runHttp': { jobId?: string; profileId?: string; url?: string; model?: string; messages?: unknown[]; [key: string]: unknown };
  'bib.http': { url: string; accept?: string; [key: string]: unknown };
  'localAgent.status': { [key: string]: unknown };
  'localAgent.setEnabled': { enabled?: boolean; allowAutoWrite?: boolean; [key: string]: unknown };
  'localAgent.reply': { reqId: string; ok: boolean; result?: any; error?: string; code?: number; telemetry?: Record<string, unknown>; [key: string]: unknown };
  'localAgent.setWorkspace': { workspaceDir?: string; workspaceRoot?: string; activeFile?: string; [key: string]: unknown };
  'localAgent.control': { op: string; cooldownMs?: number; reason?: string; activity?: Record<string, unknown>; [key: string]: unknown };
  'localAgent.detectClients': { [key: string]: unknown };
  'localAgent.writeClientConfig': { clientId: string; content: string; expectedSha256?: string; expectAbsent?: boolean; [key: string]: unknown };
  'localAgent.testMcp': { [key: string]: unknown };
  'localAgent.setCliPath': { enabled: boolean; [key: string]: unknown };
  'git.run': { workDir: string; args: unknown[]; [key: string]: unknown };
  'git.clone': { url: string; targetDir: string; [key: string]: unknown };
  'lsp.ensureStarted': { rootDir: string; [key: string]: unknown };
  'lsp.request': { method: string; params?: any; [key: string]: unknown };
  'lsp.notify': { method: string; params?: any; [key: string]: unknown };
  'lsp.status': { [key: string]: unknown };
  'lsp.shutdown': { [key: string]: unknown };
  'collab.listProjectFiles': { docDir: string; [key: string]: unknown };
  'collab.readFileBase64': { docDir: string; relPath: string; [key: string]: unknown };
  'collab.writeFileBase64': { docDir: string; relPath: string; bytesBase64: string; [key: string]: unknown };
  'collab.readJson': { docDir: string; relPath: string; [key: string]: unknown };
  'collab.writeJson': { docDir: string; relPath: string; content: string; expectedSha256?: string; [key: string]: unknown };
  'collab.snapshotLatexdiff': { workDir?: string; oldContent?: string; newPath?: string; engine?: string; [key: string]: unknown };
  'tool.runCustomCommand': { workDir?: string; command?: string; args?: unknown[]; [key: string]: unknown };
  'window.openMap': { focus?: boolean; [key: string]: unknown };
  'window.closeMap': { generation?: number; [key: string]: unknown };
  'window.mapMessage': { payload: string; generation?: number; [key: string]: unknown };
  'window.tilePaper': { [key: string]: unknown };
  'window.openPdf': { pdfPath: string; title?: string; focus?: boolean; syncMeta?: Record<string, unknown>; [key: string]: unknown };
  'window.closePdf': { [key: string]: unknown };
  'window.close': { [key: string]: unknown };
  'window.minimize': { [key: string]: unknown };
  'window.toggleMaximize': { [key: string]: unknown };
  'window.setFullscreen': { enabled: boolean; [key: string]: unknown };
  'window.setTitle': { workspaceEmpty?: boolean; title: string; [key: string]: unknown };
  'window.getBounds': { target?: string; [key: string]: unknown };
  'window.setBounds': { target?: string; x?: number; y?: number; width?: number; height?: number; maximized?: boolean; animate?: boolean; [key: string]: unknown };
  'window.sideBySide': { animate?: boolean; [key: string]: unknown };
  'window.startDrag': { [key: string]: unknown };
  'window.startResize': { edge: string; [key: string]: unknown };
  'window.focusEditor': { [key: string]: unknown };
  'window.pdfForwardSync': { page?: number; x?: number; y?: number; w?: number; h?: number; armCite?: string; focus?: boolean; source?: string; clientName?: string; [key: string]: unknown };
  'window.editorInverseSync': { file?: string; line: number; col?: number; [key: string]: unknown };
  'window.editorPointToCite': { page?: number; x?: number; y?: number; text?: string; [key: string]: unknown };
  'window.pdfCiteResult': { ok?: boolean; candidates?: unknown[]; inserted?: string; [key: string]: unknown };
  'window.notifyPdfStale': { stale: boolean; [key: string]: unknown };
  'window.pdfReportState': { pdfPage?: number; pdfScrollTop?: number; pdfZoom?: number; pdfFitMode?: string; [key: string]: unknown };
  'window.pdfRestoreState': { pdfPath?: string; pdfPage?: number; pdfScrollTop?: number; pdfZoom?: number; pdfFitMode?: string; pdfPaperColor?: string; [key: string]: unknown };
  'window.syncPdfMeta': { isSyncDoc?: boolean; localPdfPath?: string; syncPdfPath?: string; activeSource?: string; pendingPublish?: boolean; reloadPath?: string; [key: string]: unknown };
  'window.requestCompile': { [key: string]: unknown };
  'window.requestLayoutMode': { mode: string; [key: string]: unknown };
  'window.requestPdfSource': { source: string; [key: string]: unknown };
  'window.requestPublishPdf': { localPdfPath?: string; [key: string]: unknown };
  'window.openSettingsOnEditor': { tab?: string; [key: string]: unknown };
  'shell.openExternal': { url: string; [key: string]: unknown };
  'debug.capturePng': { path: string; target?: string; [key: string]: unknown };
  'debug.writeText': { path: string; text: string; [key: string]: unknown };
}

export interface RpcResponseMap {
  'app.init': { version?: string; role?: string; initialFile?: string; activePdfPath?: string; activePdfTitle?: string; maximized?: boolean; fullscreen?: boolean; dpiScale?: number; texTools?: Record<string, unknown>; settings?: Record<string, unknown>; [key: string]: unknown };
  'settings.save': { ok?: boolean; [key: string]: unknown };
  'ipad.control': { ok?: boolean; running?: boolean; uri?: string; [key: string]: unknown };
  'ipad.markup': { ok?: boolean; [key: string]: unknown };
  'display.present': { ok?: boolean; displays?: number; [key: string]: unknown };
  'display.forward': { delivered?: number; [key: string]: unknown };
  'file.read': { ok?: boolean; path?: string; content?: string; sha256?: string; hasBom?: boolean; stat?: Record<string, unknown>; [key: string]: unknown };
  'file.write': { ok?: boolean; conflict?: boolean; sha256?: string; currentSha256?: string; stat?: Record<string, unknown>; error?: string; [key: string]: unknown };
  'file.stat': { exists?: boolean; mtimeMs?: number; size?: number; [key: string]: unknown };
  'file.statMany': any[];
  'file.create': { ok?: boolean; error?: string; [key: string]: unknown };
  'file.copy': { ok?: boolean; error?: string; [key: string]: unknown };
  'file.delete': { ok?: boolean; error?: string; [key: string]: unknown };
  'file.renameMove': { ok?: boolean; error?: string; [key: string]: unknown };
  'file.exportCopy': { ok?: boolean; error?: string; [key: string]: unknown };
  'file.copyAssetToFigures': { ok?: boolean; relPath?: string; error?: string; [key: string]: unknown };
  'file.saveClipboardImage': { ok?: boolean; relPath?: string; error?: string; [key: string]: unknown };
  'pdf.native': { [key: string]: unknown };
  'live.command': { [key: string]: unknown };
  'reader.open': { [key: string]: unknown };
  'file.openDialog': { path?: string; [key: string]: unknown };
  'file.saveDialog': { path?: string; exclusive?: boolean; [key: string]: unknown };
  'file.pickFolder': { path?: string; [key: string]: unknown };
  'file.pickImages': any[];
  'file.revealInExplorer': { ok?: boolean; [key: string]: unknown };
  'file.isDropboxPath': { isDropbox?: boolean; isSync?: boolean; provider?: string; rootDir?: string; [key: string]: unknown };
  'file.listConflictCopies': { ok?: boolean; files?: unknown[]; [key: string]: unknown };
  'file.archiveConflictCopy': { ok?: boolean; error?: string; [key: string]: unknown };
  'file.watch': { ok?: boolean; [key: string]: unknown };
  'pdf.print': { ok?: boolean; [key: string]: unknown };
  'pdf.watch': { ok?: boolean; [key: string]: unknown };
  'project.listFiles': any[];
  'project.listFigures': { ok?: boolean; files?: unknown[]; [key: string]: unknown };
  'project.readLocalSnippets': { ok?: boolean; exists?: boolean; content?: string; error?: string; [key: string]: unknown };
  'store.readJson': { exists?: boolean; data?: any; sha256?: string; status?: string; error?: string; [key: string]: unknown };
  'store.writeJson': { ok?: boolean; sha256?: string; error?: string; [key: string]: unknown };
  'tex.compile': { started?: boolean; ok?: boolean; [key: string]: unknown };
  'tex.stop': { ok?: boolean; [key: string]: unknown };
  'tex.readAuxLabels': { ok?: boolean; auxTexts?: unknown[]; [key: string]: unknown };
  'tex.cleanCache': { ok?: boolean; error?: string; [key: string]: unknown };
  'tex.historyPreview': { ok?: boolean; pdfPath?: string; error?: string; unresolved?: boolean; [key: string]: unknown };
  'tex.historyCancel': { ok?: boolean; [key: string]: unknown };
  'tex.compileSnippet': { ok?: boolean; pdfPath?: string; error?: string; [key: string]: unknown };
  'tex.diagnoseEnv': { binDir?: string; tools?: unknown[]; [key: string]: unknown };
  'tex.formatLatex': { ok?: boolean; usedExternal?: boolean; formatted?: string; [key: string]: unknown };
  'tex.getLastPublishedSnapshot': { exists?: boolean; snapshotPath?: string; publishedAt?: number; [key: string]: unknown };
  'tex.publishPdf': { ok?: boolean; syncPdfPath?: string; error?: string; [key: string]: unknown };
  'tex.remoteCompile': { ok?: boolean; pdfPath?: string; log?: string; error?: string; [key: string]: unknown };
  'tex.remoteTest': { ok?: boolean; error?: string; [key: string]: unknown };
  'tex.runLatexDiff': { ok?: boolean; pdfPath?: string; texPath?: string; diffTexPath?: string; engine?: string; durationMs?: number; error?: string; [key: string]: unknown };
  'tex.setBinDir': { binDir?: string; tools?: unknown[]; [key: string]: unknown };
  'tex.preview.prepare': { ok?: boolean; ready?: boolean; [key: string]: unknown };
  'tex.preview.request': { ok?: boolean; [key: string]: unknown };
  'tex.preview.cancel': { ok?: boolean; [key: string]: unknown };
  'tex.preview.release': { ok?: boolean; [key: string]: unknown };
  'synctex.forward': { ok?: boolean; page?: number; x?: number; y?: number; w?: number; h?: number; error?: string; [key: string]: unknown };
  'synctex.inverse': { ok?: boolean; file?: string; line?: number; col?: number; routed?: boolean; error?: string; [key: string]: unknown };
  'agent.cancel': { ok?: boolean; [key: string]: unknown };
  'agent.credDelete': { ok?: boolean; [key: string]: unknown };
  'agent.credSet': { ok?: boolean; error?: string; [key: string]: unknown };
  'agent.credStatus': { ok?: boolean; profiles?: Record<string, unknown>; [key: string]: unknown };
  'agent.discoverClis': { clis?: unknown[]; ollamaModels?: unknown[]; [key: string]: unknown };
  'agent.dpapiSelfTest': { ok?: boolean; ciphertextDiffers?: boolean; [key: string]: unknown };
  'agent.openCliLogin': { ok?: boolean; error?: string; [key: string]: unknown };
  'agent.runCli': { ok?: boolean; error?: string; [key: string]: unknown };
  'agent.runHttp': { ok?: boolean; error?: string; [key: string]: unknown };
  'bib.http': { ok?: boolean; status?: number; body?: string; error?: string; [key: string]: unknown };
  'localAgent.status': { enabled?: boolean; running?: boolean; port?: number; allowAutoWrite?: boolean; paused?: boolean; controlEpoch?: number; cliPathEnabled?: boolean; exePath?: string; [key: string]: unknown };
  'localAgent.setEnabled': { enabled?: boolean; allowAutoWrite?: boolean; running?: boolean; port?: number; paused?: boolean; controlEpoch?: number; error?: string; [key: string]: unknown };
  'localAgent.reply': { ok?: boolean; [key: string]: unknown };
  'localAgent.setWorkspace': { ok?: boolean; workspaceGen?: number; [key: string]: unknown };
  'localAgent.control': { ok?: boolean; controlEpoch?: number; paused?: boolean; cancelledCount?: number; error?: string; [key: string]: unknown };
  'localAgent.detectClients': { exePath?: string; clients?: unknown[]; [key: string]: unknown };
  'localAgent.writeClientConfig': { ok?: boolean; path?: string; backupPath?: string; sha256?: string; error?: string; [key: string]: unknown };
  'localAgent.testMcp': { ok?: boolean; connected?: boolean; serverVersion?: string; latencyMs?: number; elapsedMs?: number; toolCount?: number; error?: string; [key: string]: unknown };
  'localAgent.setCliPath': { ok?: boolean; cliPathEnabled?: boolean; error?: string; [key: string]: unknown };
  'git.run': { ok?: boolean; exitCode?: number; stdout?: string; stderr?: string; [key: string]: unknown };
  'git.clone': { ok?: boolean; targetDir?: string; error?: string; [key: string]: unknown };
  'lsp.ensureStarted': { ok?: boolean; available?: boolean; running?: boolean; [key: string]: unknown };
  'lsp.request': { ok?: boolean; result?: any; [key: string]: unknown };
  'lsp.notify': { ok?: boolean; [key: string]: unknown };
  'lsp.status': { available?: boolean; running?: boolean; path?: string; [key: string]: unknown };
  'lsp.shutdown': { ok?: boolean; [key: string]: unknown };
  'collab.listProjectFiles': { files?: unknown[]; skippedCount?: number; [key: string]: unknown };
  'collab.readFileBase64': { ok?: boolean; bytesBase64?: string; sha256?: string; size?: number; error?: string; [key: string]: unknown };
  'collab.writeFileBase64': { ok?: boolean; error?: string; [key: string]: unknown };
  'collab.readJson': { exists?: boolean; content?: string; sha256?: string; [key: string]: unknown };
  'collab.writeJson': { ok?: boolean; conflict?: boolean; sha256?: string; error?: string; [key: string]: unknown };
  'collab.snapshotLatexdiff': { ok?: boolean; pdfPath?: string; error?: string; [key: string]: unknown };
  'tool.runCustomCommand': { ok?: boolean; exitCode?: number; stdout?: string; stderr?: string; [key: string]: unknown };
  'window.openMap': { ok: boolean; ready: boolean; generation: number; [key: string]: unknown };
  'window.closeMap': { ok: boolean; [key: string]: unknown };
  'window.mapMessage': { ok: boolean; [key: string]: unknown };
  'window.tilePaper': { ok: boolean; reason?: string; [key: string]: unknown };
  'window.openPdf': { ok?: boolean; [key: string]: unknown };
  'window.closePdf': { ok?: boolean; [key: string]: unknown };
  'window.close': { ok?: boolean; [key: string]: unknown };
  'window.minimize': { ok?: boolean; [key: string]: unknown };
  'window.toggleMaximize': { ok?: boolean; [key: string]: unknown };
  'window.setFullscreen': { ok?: boolean; [key: string]: unknown };
  'window.setTitle': { ok?: boolean; [key: string]: unknown };
  'window.getBounds': { ok?: boolean; open?: boolean; x?: number; y?: number; width?: number; height?: number; maximized?: boolean; workLeft?: number; workTop?: number; workWidth?: number; workHeight?: number; [key: string]: unknown };
  'window.setBounds': { ok?: boolean; [key: string]: unknown };
  'window.sideBySide': { ok?: boolean; [key: string]: unknown };
  'window.startDrag': { ok?: boolean; [key: string]: unknown };
  'window.startResize': { ok?: boolean; [key: string]: unknown };
  'window.focusEditor': { ok?: boolean; [key: string]: unknown };
  'window.pdfForwardSync': { ok?: boolean; [key: string]: unknown };
  'window.editorInverseSync': { ok?: boolean; [key: string]: unknown };
  'window.editorPointToCite': { ok?: boolean; [key: string]: unknown };
  'window.pdfCiteResult': { ok?: boolean; [key: string]: unknown };
  'window.notifyPdfStale': { ok?: boolean; [key: string]: unknown };
  'window.pdfReportState': { ok?: boolean; [key: string]: unknown };
  'window.pdfRestoreState': { ok?: boolean; [key: string]: unknown };
  'window.syncPdfMeta': { ok?: boolean; [key: string]: unknown };
  'window.requestCompile': { ok?: boolean; [key: string]: unknown };
  'window.requestLayoutMode': { ok?: boolean; [key: string]: unknown };
  'window.requestPdfSource': { ok?: boolean; [key: string]: unknown };
  'window.requestPublishPdf': { ok?: boolean; [key: string]: unknown };
  'window.openSettingsOnEditor': { ok?: boolean; [key: string]: unknown };
  'shell.openExternal': { ok?: boolean; [key: string]: unknown };
  'debug.capturePng': { ok?: boolean; path?: string; [key: string]: unknown };
  'debug.writeText': { ok?: boolean; [key: string]: unknown };
}

export type RpcEventName =
  | 'compile.phase'
  | 'compile.state'
  | 'compile.log'
  | 'compile.done'
  | 'tex.auxUpdated'
  | 'tex.preview.ready'
  | 'tex.preview.done'
  | 'file.externalChanged'
  | 'file.conflictDetected'
  | 'file.dropped'
  | 'ipad.state'
  | 'ipad.review'
  | 'ipad.miss'
  | 'agent.event'
  | 'localAgent.request'
  | 'localAgent.activity'
  | 'lsp.event'
  | 'live.event'
  | 'app.openFile'
  | 'app.beforeClose'
  | 'app.toolsReady'
  | 'settings.updated'
  | 'window.state'
  | 'map.message'
  | 'map.closed'
  | 'pdf.load'
  | 'pdf.highlightSync'
  | 'pdf.restoreState'
  | 'pdf.syncMeta'
  | 'pdf.externalChanged'
  | 'pdf.stale'
  | 'pdf.stateChanged'
  | 'pdf.citeResult'
  | 'pdf.dockAction'
  | 'editor.inverseSync'
  | 'editor.pointToCite'
  | 'editor.openSettings'
  | 'editor.pinLinkDest'
  | 'editor.requestCompile'
  | 'editor.requestLayoutMode'
  | 'editor.requestPdfSource'
  | 'editor.requestPublishPdf'
  | 'remote.connectionState';

export interface RpcEventMap {
  'compile.phase': { phase?: string; detail?: string; [key: string]: unknown };
  'compile.state': { compiling?: boolean; engine?: string; [key: string]: unknown };
  'compile.log': { chunk?: string; [key: string]: unknown };
  'compile.done': { ok?: boolean; cancelled?: boolean; exitCode?: number; durationMs?: number; engine?: string; rootPath?: string; pdfPath?: string; log?: string; diagnostics?: unknown[]; [key: string]: unknown };
  'tex.auxUpdated': { rootPath?: string; auxTexts?: unknown[]; [key: string]: unknown };
  'tex.preview.ready': { preambleHash?: string; generation?: number; [key: string]: unknown };
  'tex.preview.done': { revision?: number; generation?: number; outcome?: string; pdfPath?: string; [key: string]: unknown };
  'file.externalChanged': { path?: string; [key: string]: unknown };
  'file.conflictDetected': { path?: string; [key: string]: unknown };
  'file.dropped': { paths?: unknown[]; [key: string]: unknown };
  'ipad.state': { running?: boolean; clients?: number; uri?: string; [key: string]: unknown };
  'ipad.review': { id?: string; path?: string; page?: number; [key: string]: unknown };
  'ipad.miss': { path?: string; [key: string]: unknown };
  'agent.event': { jobId?: string; kind?: string; text?: string; error?: string; [key: string]: unknown };
  'localAgent.request': { reqId?: string; operationId?: string; controlEpoch?: number; tool?: string; args?: Record<string, unknown>; client?: Record<string, unknown>; workspaceDir?: string; targetFile?: string; workspaceGen?: number; silent?: boolean; op?: string; params?: Record<string, unknown>; [key: string]: unknown };
  'localAgent.activity': { reqId?: string; operationId?: string; controlEpoch?: number; stage?: string; phase?: string; tool?: string; client?: Record<string, unknown>; silent?: boolean; timedOut?: boolean; file?: string; line?: number; endLine?: number; summary?: string; hunkCount?: number; mode?: string; pdf?: Record<string, unknown>; error?: string; [key: string]: unknown };
  'lsp.event': { method?: string; params?: any; [key: string]: unknown };
  'live.event': { session?: string; kind?: string; [key: string]: unknown };
  'app.openFile': { path?: string; [key: string]: unknown };
  'app.beforeClose': { [key: string]: unknown };
  'app.toolsReady': { texTools?: Record<string, unknown>; [key: string]: unknown };
  'settings.updated': { settings?: Record<string, unknown>; [key: string]: unknown };
  'window.state': { maximized?: boolean; fullscreen?: boolean; [key: string]: unknown };
  'map.message': { payload: string; generation: number; [key: string]: unknown };
  'map.closed': { generation: number; [key: string]: unknown };
  'pdf.load': { pdfPath?: string; title?: string; [key: string]: unknown };
  'pdf.highlightSync': { page?: number; x?: number; y?: number; w?: number; h?: number; [key: string]: unknown };
  'pdf.restoreState': { pdfPath?: string; pdfPage?: number; [key: string]: unknown };
  'pdf.syncMeta': { isSyncDoc?: boolean; localPdfPath?: string; syncPdfPath?: string; [key: string]: unknown };
  'pdf.externalChanged': { path?: string; [key: string]: unknown };
  'pdf.stale': { stale?: boolean; [key: string]: unknown };
  'pdf.stateChanged': { pdfPage?: number; pdfZoom?: number; [key: string]: unknown };
  'pdf.citeResult': { ok?: boolean; candidates?: unknown[]; [key: string]: unknown };
  'pdf.dockAction': { action?: string; [key: string]: unknown };
  'editor.inverseSync': { file?: string; line?: number; col?: number; [key: string]: unknown };
  'editor.pointToCite': { page?: number; x?: number; y?: number; [key: string]: unknown };
  'editor.openSettings': { tab?: string; [key: string]: unknown };
  'editor.pinLinkDest': { page?: number; title?: string; [key: string]: unknown };
  'editor.requestCompile': { [key: string]: unknown };
  'editor.requestLayoutMode': { mode?: string; [key: string]: unknown };
  'editor.requestPdfSource': { source?: string; [key: string]: unknown };
  'editor.requestPublishPdf': { localPdfPath?: string; [key: string]: unknown };
  'remote.connectionState': { connected?: boolean; [key: string]: unknown };
}
