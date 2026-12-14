# MacBook 接力 · Windows 快速联动与 iPadOS Remote 2.0.1 Build 3

本分支 `codex/windows-ipad-quickconnect` 基于 GitHub `main` 的 `a42b45e`，已包含该提交的 macOS Universal 预览工程。Windows 原工作区基线为 `9ea3f99`，本次只移入 Windows 端、共享 Companion、前端和相关测试。没有合并回 main。

## 先确认本机现状

在 MacBook 先读本机的 AGENTS.md、`apple/README.md` 和 [联动说明](IPAD_REMOTE.md)，检查未提交及未跟踪文件。尤其要保留 MacBook 上真实的 iPad Build 3 Swift 源码、签名配置和更新过的 Companion。本分支保留公开 macOS 工程，未携带 Windows 上旧的 iPad Swift 工程，也不包含可直接安装的 iPad App。若本机没有 iPad target，需要另找 Mac 上的 Build 3 工程。不要用 Windows 旧工程覆盖。

可在干净的独立副本中查看差异。以下命令只拉取远端引用和查看差异。

```sh
git fetch origin main codex/windows-ipad-quickconnect
git diff --stat a42b45e..origin/codex/windows-ipad-quickconnect
git diff a42b45e..origin/codex/windows-ipad-quickconnect -- apple/
```

## 合并关注点

- `apple/build.py` 复制根目录 `src` 和 `public` 后用 `apple/web/src` 覆盖同名文件。Mac 侧的 Swift、资源、`project.yml`、构建脚本和前端覆盖目录保持了 a42b45e 的原始内容。忽略行尾后，两个前端同名文件的差异集中于 `main.ts`、`styles/theme.css`、`ui/pdfWindow.ts`。两份 `verifySuite.ts` 仅行尾有差异。新增的根目录 `src/ui/ipadRemote.ts` 服务于 WebView2。根目录 npm 依赖新增锁定版本的二维码生成器。
- Windows 增量还包含此前未提交的 PDF 光学刷新、灯箱、指哪引哪及其原生接口。保留独立源码窗与 PDF 窗、外部改稿审核、SHA-256 写入保护和按事件刷新。不要整树替换 Mac 的实现。
- `apple/companion/server.mjs` 是共享服务。请与本机 Build 3 的服务逐段比较，保留双屏路由、SyncTeX 中文路径、批注摘要校验和离线收件箱。Windows 通过 `apple/companion/windows.mjs` 和 `native/src/ipad_companion.h` 在本机管理进程。仅 Windows 原生编辑器可调用 `ipad.control`，禁止作为网络 RPC 暴露。Mac 若要做快捷配对，可复用既有协议并单独选用 Keychain。无需 Windows 与 Mac 直接互联。
- 快捷联动首次明确授权，成功连接后才记住文稿路径和主机地址对应的单份配对。仅本次共享不持久化。停止关闭监听，忘记配对撤销下次复用。配对令牌属敏感信息，不提交二维码、日志、用户资料、真实文稿、归档或签名密钥。当前协议为局域网明文，只共享可信的独立项目。

## 验证与剩余任务

本分支快照在 Windows 隔离副本中完成根前端和 Mac 覆盖后前端的构建，两次桥接测试通过。Companion 回环 19 项及额外 4 条 PASS，静态比对 97 个共享 RPC 名称。此前相同 Windows 实现的隐藏桌面、重连和外部改稿测试见 [基线记录](BASELINE.md)。前端构建没有验证 AppKit、签名或 iPad 真机。

在 Mac 的干净临时副本按 `apple/README.md` 准备工具。输出目录须为新目录。

```sh
npm ci
npm run build
node apple/tools/test_bridge.mjs
node apple/tools/test_companion_e2e.mjs
python3 apple/tools/verify_rpc_parity.py
python3 apple/build.py --test --output "$(mktemp -d)/macOS"
```

检查 SKIP 和实际编译器可用性。最后用合成项目做真机验收，覆盖首次配对与重连、Windows 或 Mac 编译刷新、iPad 外接键盘编辑与双向定位、Pencil 批注副本、离线重启和确认同步。分别报告自动化、Mac 实测和 iPad 实测。visionOS 尚在讨论阶段。
