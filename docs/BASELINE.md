# 最近版本与验证基线

## Windows 2.3.0 · 2026-12-22 正式打包与线上发布（已验证）

- 在下方 `ea3afa8`（MCP v2 后现代光学接管、云端右键二选一、Antigravity 一键连接）与 12-20 至 12-22 全部特性（`137_` 活徽标、跨窗光学 SyncTeX 光束、液态玻璃公式气泡、轻量中文预热、AI 玻璃面板、单层顶栏与论文结构地图）基础上，单一版本源 `package.json` 升级至 `2.3.0`（同步 `version_gen.h`、`app.manifest`、`Version.xcconfig`、`AppVersion.swift`），重新编译前端、Win32 C++20 宿主与 `apple/Resources/dist/`（`280` 文件）。
- **NSIS 3.11 打包与隐藏桌面安装测试（`tools/package_windows.py` + `tools/test_windows_setup.py`）**：
  - 安装程序：`TeXline-2.3.0-Setup-x64.exe`（`3,552,599` 字节 / `3.55 MB`，SHA-256 `F821AB737ED0A8C63F5DC32A3E0044053891F1F2A985789340C6A7B004FB6045`）；
  - 原生主程序：`release/TeXline-v2.exe`（`2,415,104` 字节 / `2.42 MB`，SHA-256 `A1E4AEE11C7298B9ACFB5870A1B52603A409A5082A787E49B42B463567373126`）；
  - 解包安装体积：`9,630,452` 字节（`9.63 MB`，`286` 个文件，原生 Winsock2 零 Node.js）；
  - 隔离隐藏桌面安装测试 3/3 全绿：`PASS install 286 exact files, native companion`、`PASS repair and user-file preservation`、`PASS uninstall, untouched shell, foreign folder refused`。
- **线上发布同步**：同步更新 `website/`（`release.json`、`vercel.json` 精确 302 跳转、`index.html`、`release.html`）、`CHANGELOG.md`、`docs/V2.3_RELEASE_NOTES.md`、`README.md` 与 `README.zh-CN.md`；源码仅推至私有仓库 `novak382/TeXline-private`（自动触发 `texline.dev` 部署），公开仓库 `novak382/TeXline` 仅发布 `windows-v2.3.0-setup` Release 与门户文档。

## Windows 2.2.0 · 2026-12-22 MCP v2 后现代光学接管、云端右键二选一与 Antigravity 一键补强（已安装）

- **MCP v2 协议、双窗实时遥测与即时接管（[local_agent_control.h](../native/src/local_agent_control.h)、[local_agent_control.cpp](../native/src/local_agent_control.cpp)、[main.cpp](../native/src/main.cpp)、[RpcDispatcher.swift](../apple/macOS/RpcDispatcher.swift)、[LocalAgentControl.swift](../apple/macOS/LocalAgentControl.swift)、[rpc_schema.json](../protocol/rpc_schema.json)、[localAgentBridge.ts](../src/features/agent/localAgentBridge.ts)、[localAgentHost.ts](../src/core/localAgentHost.ts)、[agentActivity.ts](../src/features/agent/agentActivity.ts)）**：
  - 完整向后兼容原有 8 个 MCP 工具并新增 `trace_impact`（基于 [opticalDiffModel.ts](../src/pdf/opticalDiffModel.ts) 光学差异、诊断过宽框、`.aux` 标签编号变化与 SyncTeX 锚点的只读排版核验，定位缺陷时发射逆向光丝）与 `revert_agent_turn`（按轮次撤销待审修订或经 SHA-256 原子校验回退已写盘改动，共 10 个工具）；`--mcp` 会话采集规范客户端身份并经 `emitEventAll("localAgent.activity")` 零轮询推送至源码与 PDF 双窗；新增 `localAgent.control`（`local-only`，远程 Companion 隔离）支持双窗 `Esc` 与直接输入/IME 零延迟让渡，仅终止 Agent 自有编译。
- **极简无字光学编排与零静息像素差（[aiPilotExtension.ts](../src/editor/aiPilotExtension.ts)、[agentOptics.ts](../src/features/agent/agentOptics.ts)、[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[embeddedPdfPane.ts](../src/ui/embeddedPdfPane.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[themes.json](../src/ui/themes.json)、[theme.css](../src/styles/theme.css)、[zh-CN.ts](../src/ui/locales/zh-CN.ts)、[en.ts](../src/ui/locales/en.ts)）**：
  - 静止态零额外 DOM、零像素改动，`#btn-agent-top` 已连接未活跃时保持单色中性，`137_` 维持唯一钴蓝焦点；活跃态于源码窗顶部挂载复用 Snell 液态玻璃的极简胶囊（仅显示 `[活体光针] <客户端> | Esc 接管`，零多余过程播报文字），配合行间扫描光束、语块竖轨与裸 `2 px` 幽灵光标，PDF 侧采用无框无角标无文字的左缘光丝与羽化光幕（内嵌分栏零额外文字标签）；全六套配色同步新增 `--ai-*` 语义令牌，严守 `17/17` `backdrop-filter` 上限与零裸 `#hex`；`F11` 专注模式完全隐藏，`reduce-motion` 跳过全部动态层仅保留静态可接管胶囊与光丝。
- **云端目录右键二选一、Antigravity 补强与 17 项对抗审计 P0 加固（[menuBuilder.ts](../src/core/menuBuilder.ts)、[localAgentClients.ts](../src/features/agent/localAgentClients.ts)、[localAgentPanel.ts](../src/features/agent/localAgentPanel.ts)、[collabDrawer.ts](../src/features/collaboration/collabDrawer.ts)、[main.ts](../src/main.ts)）**：
  - 同步目录编译右键菜单收束为互斥二选一（`本地预览` / `直接写入云端`，命令面板与 PDF 菜单不受影响）；Antigravity 补齐 `ProgramFiles` / `PATH` 探测、`disabled: true` 识别清除与高级选项关键词清理；修复 17 项对抗审计发现的 P0 并发/安全/坐标边界（含 `RpcSlotGuard` 异常自锁、HTTP 504 超时撤销授权、`POST /cancel` 竞态与防饥饿控制槽、重启 `paused` 同步、`parseOverfullBoxes` 行号解析、`revert_agent_turn` 环索引漂移与残留审阅微栏、`syncWorkspaceToNative` `A->B->A` 丢失、`inspect_pdf_region` 旋转/CropBox 坐标一致性等）。
- **验证与正式安装**：
  - 10 组静态与单元测试全部通过：`lint_redlines_v21`（20/20，0 警告，17 处 `backdrop-filter`，`1793` 键 1:1 零中文句号）、`check_rpc_schema.py --check`（114 RPC / 40 事件）、`sync_themes.py --check`（6 套配色）、`test_local_agent_v23 --unit`（**13/13**）、`test_v23_ux_craft`（17/17）、`test_aesthetics_v21`（16/16）、`test_p0_regressions_v23`（10/10）、`test_arch_consolidation`（8/8）、`test_rpc_contract_vectors`（7/7）、`test_native_v21 --skip-full-build`（6/6）；`npm run build` 与 `python -B build_native.py` 零错误完成。
  - 隔离隐藏桌面（私有 `--user-data-dir` + 独立 `TEXLINE_LOCAL_AGENT_FILE`）：`tools/verify_geometry_invariants.py` **4/4 全绿**（`28.8 s`，`uxCraft` 24/24，大纲中位数 `1.1 ms`）；`tools/verify_mcp_takeover.py` **8/8 全绿、0 跳过**（`14.4 s`，含真实 `TeXline-v2.exe --mcp` 10 工具端到端探测、`.tex` SHA-256 零改写、被动读取 `localAgent.status` 核验 `Esc` 递增 `controlEpoch`、焦点与减少动效分流），已逐张目检 7 张实拍截图；隐藏桌面无法替代物理键鼠悬停、真实中文输入法候选窗、前台 DWM 动画与双屏拖拽实测。
  - 经授权结束 2 个后台 `--mcp` 进程（PID `28416`、`34340`）并确认无运行中 `TeXline.exe` 后，已原子安装至 `D:\TeXworks-Research\`（未新增快捷方式，未动 `.webview2-data` 与个人设置）：
    - `D:\TeXworks-Research\TeXline.exe`：`2,415,104` 字节，SHA-256 `8591ECF2EBE1687630601873780554E3D98B9D88F6815D574D4FC060C4353CB6`；
    - `D:\TeXworks-Research\WebView2Loader.dll`：SHA-256 `37996D81F0F3A13E93549F74F722FCE25D70B00E93E4A470C34B75D7231BFD1D`；
    - `D:\TeXworks-Research\dist\`：`280` 个文件，清单 SHA-256 `EA8CB0840EDB0BD750549E70E2A7F6A51545BC315A784CE5C8871D900055ADDC`；
    - 回退快照：`D:\TeXworks-Research\validation\latest-rollback\`（原 `TeXline.exe` SHA-256 `5E659AF942E3E2AE595A36DD3F199675C2455D3A4AC794E65F1D936E29A64170` + `WebView2Loader.dll` + `dist/` 282 文件清单 `05D64BC83C4FB5F3F5018C1516F671108D5F2EEDFD73D95B36019523F4D4C29B`）；安装目录总计 `81.9 MB`，主仓库实测 `0.478 GB`（`< 5 GB`）。

## Windows 2.2.0 · 2026-12-22 Antigravity 一键 MCP 连接（待安装）

- 在下方细节收口版基础上，将 Antigravity 纳入 Win32 / macOS / 前端「AI 连接」首屏一键列表（[local_agent_control.cpp](../native/src/local_agent_control.cpp)、[LocalAgentControl.swift](../apple/macOS/LocalAgentControl.swift)、[localAgentClients.ts](../src/features/agent/localAgentClients.ts)、[localAgentPanel.ts](../src/features/agent/localAgentPanel.ts)、双语字典与单测），读写 `~/.gemini/config/mcp_config.json` 并校验 `.gemini` 与 `config` 重定向防护。
- `sync_themes.py --check`、`check_rpc_schema.py --check`、`lint_redlines_v21`（20/20，1784 键 1:1 零句号）、`test_arch_consolidation`、`test_local_agent_v23`、`test_v23_ux_craft`、`test_p0_regressions_v23`、`npm run build`、`python -B build_native.py` 及隔离隐藏桌面 `verify_geometry_invariants.py` **4/4 全绿**（`27.8 s`，2,000 行大纲中位数 `1.1 ms`），已目检 `geo_ai_connect.png`。
- 候选产物：`release/TeXline-v2.exe`（`2,370,048` 字节，SHA-256 `35F3D32B322B86451A41DB7BB9523B8F3310C7F77A238D401D6078FBF7D6BA09`）+ `release/dist/`（`282` 个文件）；当前正式版正打开 `path1221.tex`，未覆盖安装。

## Windows 2.2.0 · 2026-12-22 细节收口与门禁巩固（已安装）

- 在 12-21 四轮迭代基础上完成以下收口（未改原生编译引擎或 RPC 协议）：
  - **大纲左对齐修复（[theme.css](../src/styles/theme.css)、[verifySuite.ts](../src/verifySuite.ts)）**：为 `.ol-title` 补齐 `flex: 1 1 auto; text-align: left`，根治含折叠箭头的短章节标题被 `justify-content: space-between` 推至侧栏水平居中的排版缺陷，并在隐藏桌面几何断言与单元测试加入防回归守卫。
  - **AI 玻璃面板一击直达与六主题同步（[main.ts](../src/main.ts)、[agentDrawer.ts](../src/features/agent/agentDrawer.ts)、[themes.json](../src/ui/themes.json)、[theme.css](../src/styles/theme.css)）**：无选区且无待审修订时，左键点击顶栏星标直接打开 AI 对话（有选区或待审时保留快捷菜单，右键直达连接）；将 `--ag-surface / --ag-input / --ag-edge` 纳入 `themes.json` 六套配色（亮色提高底透洁净度至 `0.93`，手稿纸与深色系随色温联动）；`#ag-options` 改为相对 `#ag-more` 动态定位并复用玻璃菜单材质，区分对话/连接/模型视图激活态。
  - **公式气泡等待态与悬停微标（[theme.css](../src/styles/theme.css)）**：等待蓝线由 2 次改为持续脉动直至完成（退出等待态即移除），草稿态悬停于右下角浮现极轻 `TeX` 提示（零额外 DOM，静止仍保持零控件）。
  - **双语字典与静态门禁收口（[zh-CN.ts](../src/ui/locales/zh-CN.ts)、[en.ts](../src/ui/locales/en.ts)、[main.ts](../src/main.ts)、[lint_redlines_v21.mjs](../tools/lint_redlines_v21.mjs)）**：将 `main.ts` 中 9 处散落中英三元式全部迁入双语目录（`1783` 键 1:1 零中文句号），同步收紧静态红线双向拦截中文三元式。
- **验证与正式安装**：
  - `sync_themes.py --check`（6 套配色）、`check_rpc_schema.py --check`（113 RPC / 39 事件）、`lint_redlines_v21`（20/20，0 警告，17 处 `backdrop-filter`）、9 组前端/架构单元测试 + `test_v22_preview.mjs` 真实引擎（pdfLaTeX / LuaLaTeX / XeLaTeX）、`npm run build` 与 `python -B build_native.py` 全部通过；
  - 隔离隐藏桌面 `tools/verify_geometry_invariants.py` **4/4 全绿**（`30.2 s`；`uxCraft` **24/24** 含新增 `.ol-sec` 左对齐断言，2,000 行大纲重绘中位数 `1.6 ms`），已目检新实拍 `geo_outline_map.png`、`geo_ai_connect.png`、`geo_paper_sepia.png`、`geo_dark_obsidian.png`；未替代物理键鼠、真实中文输入法、前台 DWM 与双屏实测；
  - 经授权结束 6 个后台 `--mcp` 进程并确认无运行中 `TeXline.exe` 后，已原子安装至 `D:\TeXworks-Research\`（未新增快捷方式，未动 `.webview2-data` 与个人设置）：
    - `D:\TeXworks-Research\TeXline.exe`：`2,369,024` 字节，SHA-256 `5E659AF942E3E2AE595A36DD3F199675C2455D3A4AC794E65F1D936E29A64170`；
    - `D:\TeXworks-Research\WebView2Loader.dll`：SHA-256 `37996D81F0F3A13E93549F74F722FCE25D70B00E93E4A470C34B75D7231BFD1D`；
    - `D:\TeXworks-Research\dist\`：`282` 个文件，清单 SHA-256 `FB8574ED305AEBF223FE5CC30F3489C01C30A0CBA9B9FF5219B3AF9EE2A6ED6A`；
    - 回退快照：`D:\TeXworks-Research\validation\latest-rollback\`（原 `TeXline.exe` SHA-256 `7C059816E083C7820CCD74FBA58F89536214D9D3977502B0143CD1F348B408DF` + `dist/` 282 文件清单 `569AAEE19EFBC9A5605EE7A854E66ACB28F55B40AAFE105DC9780A05DF05D9A6`）；已清理 `bubble / lean / footer / glass` 4 个旧验证目录，安装目录总计 `75.7 MB`，主仓库 `0.236 GB`。

## Windows 2.2.0 · 2026-12-21 AI 玻璃面板（已安装）

- 复用侧栏折射，输入框用半透明叠色，顶栏保留星标、新建和更多。上下文放入输入区，连接、模型与项目指令移至更多菜单。Esc 优先收起菜单。
- npm run build、python -B build_native.py 与 9 组回归检查通过。隐藏桌面私有副本验证菜单、视图切换、新建、Esc 与顶部按钮，125% 缩放模拟密集背景检查明暗主题。未测前台帧率、真实 IME、双屏和内存峰值。
- 14:03 退出 MCP 后安装，程序 SHA-256 7C059816E083C7820CCD74FBA58F89536214D9D3977502B0143CD1F348B408DF，dist 282 569AAEE19EFBC9A5605EE7A854E66ACB28F55B40AAFE105DC9780A05DF05D9A6，新旧校验均通过。回退脚本 D:/TeXworks-Research/validation/glass-1797832796901/Rollback.cmd。

## Windows 2.2.0 · 2026-12-21 源码状态气泡与 AI 对话（已安装）

- 移除底部 24 px 占位，状态气泡锚定源码窗，默认下缘悬停、键盘聚焦、选区及待办时显示，编译消息独立显示，保留显式常显设置。AI 上下文行共用 12 px 字号与 20 px 行高，空对话仅保留输入区上方四个操作，清理中英文介绍文案。未改公式气泡或编译引擎。
- npm run build、python -B build_native.py 完成。红线、架构、美学、编辑器、P0、本地 Agent、UX、PDF 性能、工作流 9 组及 test_v22_preview.mjs 的 JS 部分通过。发布副本隔离桌面几何 4/4，含交互 24 项，渲染中位数 1.1 ms。125% 缩放下私有配置样例的 Codex CLI、proof、生成 AGENTS.md 行框顶边均为 89.8 CSS px，源码行号与引擎行框顶边均为 713.6 CSS px。另用测试副本检查状态样式终点及模拟对话。未验证前台 DWM、物理鼠标、真实 IME 或双屏。
- 交付目录 `D:/TeXworks-Research/validation/footer-1797799363859`。候选程序 SHA-256 `964EBB8EEBCF631F4094DAA5923B82F299F90BF942DCF40EBBFE5C336747A7E0`，dist 282 个文件，路径及 SHA-256 清单摘要 `3D2AAD299B08E60F229212EED14C5394F2F881804735280F610B7BDCE9599BF3`。独立副本安装与回退均核验通过。13:34 退出剩余 MCP 后完成正式安装，程序与 dist 清单校验通过，旧版已备份，可用 Rollback.cmd 回退。

## Windows 2.2.0 · 2026-12-21 轻量编辑与中文首编（已安装）

- 交付目录 `D:/TeXworks-Research/validation/lean-1797795526780`，`candidate/TeXline-v2.exe` 2,369,024 字节，SHA-256 `F2522841F327311300B0EB2707E7D1B0AF09A853618423FC3F74DA087984D0D7`，dist 清单 `282 1754EF24414EE24D66AD4484E62DABE935B6605EEB02281CA3859FAFBCAF5B3E`。2026-12-21 04:13:53 +08:00 按用户明确要求结束最后一个无窗口的 TeXline --mcp 助手（PID 62548），确认无运行中的 TeXline 后安装至 D:/TeXworks-Research。新版及 rollback 旧版的程序与各 282 个前端文件均通过 SHA-256 校验，另执行 Install.ps1 -Rollback -CheckOnly 复核通过。回退脚本为交付目录下的 Rollback.cmd。
- 预览按文档树共享子树核对变更区域两侧，重验局部数学环境和简单正文行，复杂或跨区改动回到全文解析。未改动本轮开始时的玻璃公式气泡。编译与正式局部预览共用一个一次性槽，符合限制的首次中文文档可先在私有目录加载磁盘上的导言，保存快照和编译租约校验后才继续正文，仅为常规复编提供首遍辅助文件。正常引擎仍执行收敛检查并负责发布。未改 TeX Live、原稿、个人设置或系统环境。
- 阅读态页码、短暂缩放值、展开态同一行高，独立和内嵌 PDF 共用。PDF 从当前页沿查找方向先显示首个命中，按页面留存最多 512 项、1,048,576 个 UTF-16 码元，空闲 45 秒或换文档清理。命令补全采用静态 KaTeX 样例，引用显示双行。小批量 AI 建议（至多 8 条）优先就地审阅，宽窗显示对照，空间不足用单行工具，其他情况留详情入口。选区操作只填草稿。大纲保留筛选与手动展开。状态栏新默认自动隐藏，保留显式设置。文件和命令合并搜索，复用顶部文件菜单，菜单、标签、审阅、设置与底栏短过渡服从减少动效。
- 构建 npm run build、python -B build_native.py。红线、架构、美学、编辑器、P0、本地 Agent、UX、PDF 性能、工作流 9 组通过。test_v22_preview.mjs 的 JS 部分通过。隐藏桌面、独立程序及私有数据目录，中文 finalCN 与英文 enWide 各 41 项通过（英文验证脚本在副本里额外关闭菜单和侧栏），AI 使用模拟建议，未调用外部模型。未验证物理鼠标、真实 IME、双屏或前台 DWM 帧率。未重跑 LuaLaTeX 测试。
- 同一份 ctexart、hyperref 中文单页，旧版 before 和最终版 final 的 warm-report.json 各 5 次。编辑到触发等待 6.95 秒，只有第 4 次等 0.70 秒。触发至返回 wallMs 分别为 22040 / 540 / 544 / 4045 / 532 和 14957 / 557 / 545 / 4315 / 573。首编缩短 32%，充分预热中位数 540 → 557 ms，快速提交未提速。进程树按约 0.2 秒采样，XeLaTeX 同时最多 2 → 1，连同 xdvipdfmx 私有提交峰值 379.67 → 351.13 MiB，连续改稿阶段峰值 281.16 → 276.90 MiB，停手 14 秒后均为 0。oracle/final-comparison.json 的原稿、144 dpi 全页栅格和提取文本 SHA-256 与原版 XeLaTeX 双遍结果相同。缓存已建立的 finalCN 正式局部排版首次 5948 ms，重复 39 ms。样本有限，未控制系统负载，不承诺每次一秒。
- 大纲全展开 2,000 行曾测得 3.5 ms，超出 2 ms 预算。修改为仅在有手动覆盖时生成章节键，不含独立 proof 行时跳过关联键。最终 geometryFold 隐藏桌面几何 4/4、UX 24/24，大纲重复渲染中位数 1.7 ms，dist 清单与交付版一致。上列整稿、预览和下列压力数据在最后一处大纲优化前测得，编译器代码此后未变。
- bookLast 的 6 项压力测试通过，49,531 行、8,183,840 字符的正文与公式击键 P95 为 5.9 / 1.9 ms。150 页 PDF 首查 366 ms，换词 1.0 / 1.4 ms，画布峰值 16。125% 缩放下页码、总页数、比例与加号中心均为 1031 CSS px，字号 12 px，行高 24 px。界面截图见 bookLast/out 和 finalCN/evidence。独立微测 cm.txt 在重复正文和公式区域使用 CodeMirror Text，分析中位数 0.42 / 0.25 ms，仅计命中后解析，首次仍约 100 ms。

## Windows 2.2.0 · 2026-12-21 公式玻璃气泡与动态伸缩（已安装）

- 公式预览移除常驻标题、排版按钮与关闭键。点击草稿或按 Alt+P 请求正式排版，Esc 收起，可拖动。普通正文不触发自动预览。失败时保留草稿并显示重试入口。
- 伸缩时从当前屏幕轮廓接续，145–220 ms，回弹量上限 4 CSS px。仅玻璃外壳缩放，公式做局部揭示与平移。缩回后返回未受边界挤压的原锚点，超长式可内部滚动。稳定 225 ms 后使用独立 Snell 折射贴图，尺寸改变或隐藏即释放，不占菜单滤镜缓存。减少动态效果时直接更新。
- 单个 equation 环境识别右侧独立窄编号，气泡中只压缩长段空白，按草稿尺寸对齐原生 TeX 墨迹。文稿、PDF 文件与引擎不变。其他结构保留整块裁切。
- 验证目录 `D:/TeXworks-Research/validation/bubble-1797792700743`。执行 `npm run build`、`python -B build_native.py`。预览测试覆盖裁切、调度和 pdfLaTeX、LuaLaTeX、XeLaTeX。红线、架构、美学、编辑器、P0、本地 Agent 和 UX 七组通过。独立副本、私有数据目录、隐藏桌面验证通过几何 4/4，UX 24/24，中英文预览各 40/40。另在 seek 副本固定动画进度，测得外壳宽度 492.8 → 580.7 → 576.7 px，公式无缩放。该抽样不代表前台实际帧率。
- 安装版副本 `installed/evidence/v22_preview_report.json` 中文复测 40/40。气泡宽 294.31 → 576.74 → 294.30 px，原点恢复到 (635, 231)，嵌套分式高度 79.31 → 93.39 px。单次草稿首帧 119 ms，首次正式预览 12,389 ms，缓存恢复 41 ms。未实测前台 DWM、物理键鼠、真实输入法、双屏或整机内存差值。
- 确认无运行中的 TeXline 后，在 `D:/TeXworks-Research/` 同卷切换 dist 并替换 EXE，保留 `D:/TeXworks-Research/validation/bubble-1797792700743/rollback/`，未改个人设置及快捷方式。安装后复核 EXE SHA-256 `06DE984985E8B6F77169B9511C7C3A334E9AB291599F8B73EBEA55DE3D65D76D`，dist 282 个文件，清单 SHA-256 `3879DCB8FD4A1A89DB5EA2E9574862969D67E1A56DFEF68FF09DEC87AAEC6559`（相对路径以 / 分隔，空格接大写文件哈希，区分大小写排序，LF 拼接，UTF-8 无末尾换行）。

## Windows 2.2.0 · 2026-12-21 跨窗精密光学光束、大纲修复与长文去卡顿版（已安装，分支 `v2.3-ux-craft`）

在下方 `137_` 守恒蓝线版基础上，彻底修复长文大纲行压缩裁切与多项真实卡顿热路径，并落地「跨窗精密光学 SyncTeX 光束 + 中缝棱镜折射」动效（未改 C++ 原生引擎、RPC 协议或 TeX 字体渲染）：

- **大纲行压扁裁切根治与虚拟滚动增强（[theme.css](../src/styles/theme.css)、[main.ts](../src/main.ts)）：**
  - 修复 `.sidebar-list`（纵向 Flex 滚动容器）下非虚拟化 `.sidebar-item` 因 `overflow: hidden` 且缺少 `flex: 0 0 auto` 导致 25–160 项真实论文行高被压扁截断的缺陷，并同步排查全仓 Flex 滚动列表行均显式锁定 `flex-shrink: 0`；
  - 统一四类侧栏行高（`29 px` 垂直居中、单行省略号不截字形），虚拟滚动阈值由 `160` 降至 `80`，滚动时保留重叠 DOM 节点，复用虚拟容器时同步读取实时 `scrollTop`。
- **长文打字与滚动卡顿系统性消除（[main.ts](../src/main.ts)、[latexEditor.ts](../src/editor/latexEditor.ts)、[manuscriptDecorations.ts](../src/editor/manuscriptDecorations.ts)、[reviewExtension.ts](../src/editor/reviewExtension.ts)、[ghostLabels.ts](../src/editor/ghostLabels.ts)、[completionEngine.ts](../src/features/completion/completionEngine.ts)、[theme.css](../src/styles/theme.css)）：**
  - 移除编辑器热路径 `:has(...)` 子树重算与 `.cm-line` 逐行颜色过渡，改由轻量状态类控制；
  - 拆分滚动事件与光标活动回调，避免每次滚动触发布局测量与无谓 `window.getBounds` 原生 IPC 往返；工作区快照合并节流；
  - 为 `renderSidebar()` 引入零分配单遍结构比对（未变化零 DOM 重建，2,000 项侧栏重绘中位数实测 `1.10 ms`），同步修复长稿折叠边界全扫描、审阅槽滚动重建、幽灵标签扫描、实时预览输入后 16 ms 全文扫描与 5,000 标签补全排序（`2.15 ms`，90/90 结果与前版等价）。
- **跨窗精密光学 SyncTeX 光束与中缝棱镜折射（[syncOptics.ts](../src/ui/syncOptics.ts)、[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[embeddedPdfPane.ts](../src/ui/embeddedPdfPane.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[themes.json](../src/ui/themes.json)、[theme.css](../src/styles/theme.css)）：**
  - 六套配色同步新增 `--optical-core` / `--optical-beam` / `--optical-glow` 单一事实来源色值（全仓 0 裸 `#hex`）；
  - 显式正向 SyncTeX 时，源码行基线射出白蓝内核彗星光束，单窗分栏经中缝 `#split-resizer` 的 `2 × 48 px` 棱镜折射纵移对准目标高度（双窗模式经既有同步通道接续），再由 PDF 左侧切入沿公式基线扫亮并收束为 `12 px` 锚线；反向 SyncTeX 镜像倒放；
  - 纯 GPU `transform` / `opacity` 合成，单光束守恒，取消、改稿、切换文档、专注模式及减弱动效下立即清理或静默退让，静止写作零开销且完整保留 `137_` 活徽标。
- **门禁、隐藏桌面实拍与构建状态：**
  - `sync_themes.py --check`（6 套配色）、`check_rpc_schema.py --check`（113 RPC / 39 事件）、`npm run build`、`python build_native.py`、`lint_redlines_v21`（20/20，0 警告，1776 键双语 1:1 零中文句号，17 处 `backdrop-filter`）、`test_arch_consolidation`（8/8）、`test_aesthetics_v21`（16/16）、`test_editor_craft_v21`（26/26）、`test_p0_regressions_v23`（10/10）、`test_local_agent_v23`（6/6）与 `test_v23_ux_craft`（16/16，5 万行热扫描中位数 `2.52 ms`）全部通过；
  - 隔离隐藏桌面 `tools/verify_geometry_invariants.py` **4/4 全绿**（`26.9 s`；`uxCraft` **24/24** 含 60 项非虚拟化不压扁、2,000 项滚动与展开不裁切、正反向光束与自动清理、`renderMedianMs = 1.10 ms`），并目检光束扫亮帧、展开态大纲与三套核心主题截图；未替代物理键鼠、真实中文输入法、前台 DWM 与双屏实测；
  - 用户关闭编辑器窗口并授权结束 3 个后台 `--mcp` 助手后，已原子安装至 `D:\TeXworks-Research\`（未新增快捷方式，未动 `.webview2-data` 与个人设置）：
    - `D:\TeXworks-Research\TeXline.exe`：`2,363,392` 字节，SHA-256 `9B241E7B1FC8BAA01E509E93EAFDF39639318530C194E033C22767EE2C918CD6`；
    - `D:\TeXworks-Research\WebView2Loader.dll`：SHA-256 `37996D81F0F3A13E93549F74F722FCE25D70B00E93E4A470C34B75D7231BFD1D`；
    - `D:\TeXworks-Research\dist\`：`282` 个文件，清单 SHA-256 `021F6BA22232D5567F6C31C37F91D102EF2958E88A51A3159FF9911B85517DC3`；
    - 回退快照：`D:\TeXworks-Research\validation\latest-rollback\`（原 `TeXline.exe` SHA-256 `57361C0CDE77C8D7D5DF4992475F88612FDD91AECF276CA2F9BB4CB8A0FB2B0A` + `WebView2Loader.dll` + `dist/`）；
    - 目录体积实测：主项目 `2.021 GB` + 工作树 `0.102 GB` = `2.124 GB`（远低于 `5 GB` 上限）。

## Windows 2.2.0 · 2026-12-20 纯减法极简与 `137_` 守恒蓝线版（已安装，分支 `v2.3-ux-craft`）

基于下方界面动效版与内存优先版，在不新增后台轮询、不改动原生 TeX 字体保真与双窗独立架构的前提下，完成面向科研高频写作与 AI 联动的纯减法前端重构，并确立「活徽标 `137_` + 16 px 守恒 SyncTeX 蓝线」品牌视觉签名：

- **活徽标 `137_` 与 16 px 守恒 SyncTeX 蓝线（[latexEditor.ts](../src/editor/latexEditor.ts)、[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[embeddedPdfPane.ts](../src/ui/embeddedPdfPane.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[theme.css](../src/styles/theme.css)）：**
  - 移除传统 `2×8 px` 竖向当前行刻度与整行灰底高亮，改为紧贴当前行号基线右侧的 `16×2 px` 直角钴蓝短横线（`1 px` 贴号 + `16 px` 蓝线 + `6 px` 正文留白，总宽严格等于原 23 px 槽宽、代码区零位移）；鼠标移入折叠槽时自动退让为折叠箭头，专注模式、关闭当前行高亮或关闭行号时自动隐去；
  - 显式 SyncTeX 正向跳转时，源码 `137_` 在 `160 ms` 内收短为 `4 px`，PDF 目标行基线左侧（保留 6 px 印刷呼吸距、右锚向左生长、无渐变背景块）同步长出 `12 px`（始终守恒 `4 + 12 = 16 px`），停留 `880 ms` 后回到 `16 px / 0 px`（总计 `1200 ms`）；反向 SyncTeX 呈逆向收放（`580 ms`）；减少动态效果下直接切换不播放过渡动画；
  - 收敛常规界面中的钴蓝干扰：激活标签页底线与大纲选中标线改为沉稳主墨色，让 `137_` 独占写作视图中的唯一钴蓝视觉焦点；顶栏编译细线增加 `180 ms` 延迟并补齐存在警告时的短暂琥珀态。
- **单层顶栏、顶栏 AI 入口与真一键 MCP 连接（[main.ts](../src/main.ts)、[agentDrawer.ts](../src/features/agent/agentDrawer.ts)、[localAgentPanel.ts](../src/features/agent/localAgentPanel.ts)）：**
  - 多文件标签栏并入单层顶栏（单文件隐藏、多文件内联平铺并保留拖拽区），彻底移除第二层标签横栏；
  - 纯单色 AI 入口图标提至顶栏右侧（与其余 5 枚按钮 `28×28 px` 齐平、`0 px` 偏差），左键切对话抽屉、右键直达「连接」页；抽屉与设置共用 `LocalAgentPanel`，首屏直出「本地 AI 连接」与 `Codex / Claude Code / Claude Desktop / Cursor` 状态；点击任一客户端「连接」在无损写入配置成功后自动开启本地 MCP 服务总开关（绝不自动开启「允许自动写入」，该项仍保留显式二次确认），端口自检、通用 JSON 配置与 CLI PATH 收进「高级选项」。
- **论文结构地图、纸面轻底栏与即时偏好设置（[articleManager.ts](../src/features/article/articleManager.ts)、[settingsModal.ts](../src/ui/settingsModal.ts)、[settingsSchema.ts](../src/core/settingsSchema.ts)）：**
  - 侧栏四标签收束为单一 `大纲 ▾` 下拉切换；默认大纲升级为论文结构地图，章节下分层嵌套定理/引理，按需展开关联「证明」与 `\ref` / `\eqref` / `\cref` 引用点（单文件缓存隔离、每标签上限 24 条）；5 万行大书稿热扫描中位数 `2.45 ms`，虚拟滚动容器复用后 2000 项重绘中位数约 `1.5 ms`；
  - 底部状态栏融于画布底色并去掉常驻「就绪」与冗余底栏 AI 按钮，新增可选「自动隐藏状态栏」设置（`autoHideStatusBar`）；设置中心改为即时生效（数值 `120 ms` 防抖）+ 一键「撤销本次更改」+ 当前论文正文实时抽样预览。
- **继续写作欢迎页、压薄预览窗、一行审阅微栏与就地错误轻修（[welcomeView.ts](../src/ui/welcomeView.ts)、[workspaceMemory.ts](../src/features/collaboration/workspaceMemory.ts)、[pdfPreviewLens.ts](../src/pdf/pdfPreviewLens.ts)、[reviewMicroBar.ts](../src/editor/reviewMicroBar.ts)、[diagQuickFix.ts](../src/ui/diagQuickFix.ts)）：**
  - 欢迎页持久化最近章节与行数并呈现「继续写作」主卡、最近打开列表与底部轻文字入口；局部预览压薄阴影与冗余装饰；行内修订点击浮现 `30 px` 单行审阅微栏（严格校验文本与范围防漂移，一步撤销）；明确的环境不匹配报错支持一键就地改为对应 `\end{...}`。
- **门禁、隐藏桌面实拍与原子安装：**
  - `tools/sync_themes.py --check`（清理旧版 10 处裸 `#hex`，全仓 0 裸色值）、`tools/check_rpc_schema.py --check`（113 RPC / 39 事件）、`npm run build`、`python build_native.py`、`lint_redlines_v21`（20/20，0 警告，1776 键双语 1:1 零中文句号）、`test_arch_consolidation`（8/8）、`test_aesthetics_v21`（16/16）、`test_p0_regressions_v23`（10/10）、`test_local_agent_v23`（6/6）与 `test_v23_ux_craft`（11/11，覆盖 `137_` 几何/折叠让位/正反向 16 px 守恒与 4 客户端一键 MCP 自动启总开关）全部通过；
  - 隔离隐藏桌面 `tools/verify_geometry_invariants.py` **4/4 全绿**（`24.1 s`；顶栏均一性 `0 px` 偏差、PDF 适合内容零裁切、中英 12 组引导页 0 溢出 0 重叠、`uxCraft` 全项通过），并逐张目检冷白 / 暗墨 / 手稿纸静止态 `137_`、SyncTeX 守恒 `4 px / 12 px` 瞬态、结构图展开、AI 连接页、即时设置与欢迎页实拍截图。未替代物理鼠标与触控板手感、真实中文输入法候选窗、前台 DWM 合成与双屏体验；
  - 经用户授权结束 3 个后台 `--mcp` 助手进程后，已原子安装至 `D:\TeXworks-Research\`（未新增快捷方式，未动 `.webview2-data` 与个人设置，并清理早先暂存目录 `validation\v230-ux-minimal-20261220`）：
    - `D:\TeXworks-Research\TeXline.exe`：`2,363,392` 字节，SHA-256 `57361C0CDE77C8D7D5DF4992475F88612FDD91AECF276CA2F9BB4CB8A0FB2B0A`；
    - `D:\TeXworks-Research\WebView2Loader.dll`：`195,424` 字节，SHA-256 `37996D81F0F3A13E93549F74F722FCE25D70B00E93E4A470C34B75D7231BFD1D`；
    - `D:\TeXworks-Research\dist\`：`282` 个文件，清单 SHA-256 `60F385F806FF96E38EE69FAD5C06392F830B3F57ADEECEEF46214B6A5B9E0A66`；
    - 回退快照：`D:\TeXworks-Research\validation\latest-rollback\`（原 `TeXline.exe` SHA-256 `24B22CF5B5E764C6936B648479BC3FA265F8991062101BD009FBA0390489B43A` + `WebView2Loader.dll` + `dist/`）；
    - 目录体积实测：主项目 `2.021 GB` + 工作树 `0.102 GB` = `2.123 GB`（远低于 `5 GB` 上限）。

## Windows 2.2.0 · 2026-12-20 界面动效版（待安装）

基于内存优先版。TeX 引擎、编译调度、字体和预热策略不变。原生程序与前版逐字节比对，剔除 PE 时间戳及校验和后完全一致。dist 文件从 280 增至 281，体积增加 15,397 字节，无新增依赖或后台进程。

### 交互变化

- 公式窗靠近光标，空间不足时向上展开。横向位置在连续输入间保持稳定，支持拖动和滚动跟随。正文不自动弹窗。按 Alt+P 或「TeX 排版」核对真实局部结果。等待期间保留可用的 KaTeX 草稿，标题显示准备、排版、绘制等状态，排版失败可重试。预览缓存仍最多三项、共 50 万像素。
- 控件按下 85 ms、悬停 120 ms、公式进入 165 ms、结果切换至多 190 ms、侧栏内容 180 ms。主菜单、子菜单和两个 PDF 视图的菜单根据锚点展开。编译细线按轮次、文献、同步、成功和错误状态反馈。AI 工作指示仅在任务中显示，审阅处理最多高亮六个可见行，不引入额外事务。保留减少动态效果与专注模式。
- PDF 更新仅对可见且检出变化的页面做 185 ms 交接，复用已有的上一版快照，取消每帧重绘和额外整页过渡画布。局部变动用短时色带提示，大范围重排只提示重排起点。闪回、分割对比、叠图或切文档时清理动效。

### 前后对照

独立程序副本、隐藏桌面、私有用户目录、合成文档。前后组使用同一台电脑同一类样稿及相同截屏次数。测试时未锁定系统负载。UI 为测试程序与其 WebView2 子进程合计私有提交量，单独记录 TeX 子进程，不能将各自峰值相加推断同一时刻总内存。下表来自 pairedOld.report 和 pairedNew.report，每项各取一轮，约每 350 ms 加采样开销测一次，短峰可能漏采。

| 样稿与版本 | 草稿到两次帧回调 ms | 手动 TeX 到画布 ms | 缓存命中 ms | UI 峰值 MiB | UI 采样中位数 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 中文旧版 | 141 | 6609 | 39 | 386.2 | 315.35 |
| 中文新版 | 125 | 7016 | 39 | 372.8 | 309.8 |
| 英文旧版 | 141 | 4507 | 41 | 367.3 | 305.45 |
| 英文新版 | 143 | 4540 | 41 | 389.2 | 339.0 |

英文组峰值增加 21.9 MiB，中文组下降 13.4 MiB。手动请求的首次真实局部排版仍需数秒。草稿显示与缓存命中计时不含全部过渡完成时间。隐藏桌面从缓存画布出现到检测不到活动动画还用了 635 / 214 ms，含 50 ms 间隔的检查，无法据此推断前台刷新率。未验证物理鼠标、真实输入法、前台 DWM 与双屏。

下表来自 motionBefore.report、motionAfter.report 和 motionControl.report。中文 ctexart 1 页和 31 页，已有辅助文件和字体缓存。每份文档修改末段字符五次。按旧版、新版、旧版复测顺序运行，后两次运行期间用户另有正式版窗口打开。第四次编辑后 0.7 秒触发，其余等 6.95 秒。耗时从编辑器调用编译至返回，含保存，不含前面的等待或前台 PDF 绘制。TeX 峰值合计 XeLaTeX 与 xdvipdfmx 的私有提交量，每次采样间隔约 90 ms 加采样开销。

| 样稿与版本 | 五次耗时 ms | 充分预热中位数 ms | 其中引擎外耗时中位数 ms | TeX 峰值 MiB | 停手至释放 s | 释放时 UI MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 页旧版 | 606 / 561 / 509 / 4053 / 562 | 561.5 | 82 | 281.5 | 12.02 | 244.1 |
| 1 页新版 | 1191 / 601 / 584 / 4342 / 620 | 610.5 | 72 | 281.5 | 12.06 | 241.3 |
| 1 页旧版复测 | 1109 / 586 / 564 / 4544 / 600 | 593 | 72.5 | 281.5 | 12.08 | 238.2 |
| 31 页旧版 | 588 / 565 / 527 / 4870 / 588 | 576.5 | 81 | 282.0 | 11.83 | 266.6 |
| 31 页新版 | 618 / 556 / 611 / 5223 / 623 | 614.5 | 101 | 282.1 | 11.86 | 249.0 |
| 31 页旧版复测 | 588 / 698 / 672 / 5627 / 613 | 642.5 | 98 | 282.0 | 11.86 | 257.0 |

引擎外耗时按每次调用的 wallMs 减 engineMs 后取中位数，含保存、消息传递及界面响应。充分预热一列和引擎外耗时一列均只计四次常规触发。短稿新版第一轮 1191 ms 里原生阶段 1112 ms。两组系统负载未控制，不能据此保证零影响或恒定一秒内完成。两份样稿打开和停手 14 秒后均未观测到编译器或转换器，同时最多一份 XeLaTeX。

### 校验与交付

- 通过 npm run build、python build_native.py、git diff --check。独立副本的 test_aesthetics_v21.mjs 16 项、test_pdf_perf_v21.mjs、test_p0_regressions_v23.mjs 10 项、test_local_agent_v23.mjs 6 项、test_v22_preview.mjs 均通过。中英文各 30 项界面检查覆盖行内与独立公式、正文静默、手动排版、缓存、菜单、侧栏、减少动效、专注模式、模拟 AI 建议接受与拒绝和撤销、PDF 动画复用与清理。审阅使用本地构造的建议，未连接外部模型。页面动画测试使用受控画布。真实 PDF 另以原版 XeLaTeX 作为对照。
- 新版 10 次整稿编译逐次检查 PDF 新字符。160 页全页 110 dpi RGB SHA-256 与原版一致，最终 .aux 一致。14 处 SyncTeX 正向命中数和反向行号一致，最大坐标差 0.000061 pt。
- 交付目录 D:\TeXworks-Research\validation\v220-motion-20261220-2100。ready\TeXline.exe 共 2,363,392 字节，SHA-256 为 04FCC64B7D50BE7A73F34C90D3FDACD20533DFD510200AB3ECDE12CD8631DA85。dist 共 281 项，清单 SHA-256 为 2F62087747CA256009F299118F357C6C2CA280B8075B61694FEF3B5306959D43。独立程序附本机 248 个已校验字体缓存文件。正式目录处于使用中，未覆盖。退出 TeXline 与 Codex 后运行 Install-TeXline.cmd，检查安装前后摘要并保留备份。隔离模拟目标已通过占用拦截、备份替换及重复运行验证。evidence\preview.html 可切换实测截图，原始记录在同目录。

## Windows 2.2.0 · 2026-12-20 内存优先版（待安装）

本节替代下方的三份预热队列。实时 TeX 预览默认开启。打开文件、移动光标不启动整稿预热，实际编辑正文时最多保留一份一次性编译器。XeLaTeX 配一份 xdvipdfmx。局部排版共用这份预算，整稿编译后不补队列，停止编辑约 12 秒后回收。预热进程独立设置 Web2C 的四个表容量，保留已有环境变量。未改系统环境、TeX Live 或用户设置。只对已有成功快照和稳定辅助文件的部分单文件项目做正文预热。简单长文可预排到本次编辑前的完整段落，前缀或辅助文件不一致时走常规编译。首次编译、文献、多文件、自定义宏、连续提交均可能超过一秒。

正文编辑不自动弹出预览。公式优先显示 KaTeX 即时草稿，按 Alt+P 或点击「TeX 排版」可核对局部 TeX 结果。KaTeX 无法显示的受支持片段会尝试真实局部排版。正文仍可用 Alt+P 手动查看。预览位图缓存最多 3 项、合计 50 万像素，去掉 PDF.js 预览工作线程的空闲保留。整稿 PDF 仍由原版引擎生成。

### 本机实测

独立程序副本、隐藏桌面与私有用户目录，TeX Live 2023、已有辅助文件与本机字体缓存。CodeMirror 对中文 ctexart 测试稿最后一段改一个字符，五次分别等 6.95、6.95、6.95、0.70、6.95 秒再触发编译。计时从调用编辑器编译到返回，含保存，未计入此前的编辑等待及前台绘制。每次另用 pdftotext 核对新字符。存在其他构建或测试负载。约每 90 毫秒加上采样开销测一次直接子进程。私有提交量与工作集只合计 TeX 引擎和转换器，未计主程序、WebView2、PDF 窗口。采样峰值可能漏掉瞬态峰值。

| 中文样稿 | 预热私有提交 MiB | 工作集 MiB | 采样峰值提交 MiB | 编译返回 ms，第四次提早触发 | 停手至退出 s |
| --- | ---: | ---: | ---: | --- | ---: |
| 1 页 | 280.1 | 244.9 | 281.6 | 1063 / 568 / 610 / 4540 / 615 | 12.12 |
| 31 页 | 282.0 | 247.3 | 282.1 | 624 / 600 / 602 / 5842 / 596 | 12.11 |

两份样稿打开时、各次编译返回后及停手 14 秒时实测编译子进程均为零，同时观测到的 XeLaTeX 最多一份。上一轮预热私有提交约 1409 和 1381 MiB，本轮约降八成。早期两轮原始记录也保留在 lowram.report 与 lowfinal.report，最终使用 lowdeliver.report。该比例仅描述这两份样稿的预热开销。

- 中英文各 13 项预览检查通过。首个公式草稿到两帧回调耗时 140 / 130 ms，手动请求真实 TeX 到显示 7603 / 4995 ms，命中已排版结果 42 / 37 ms。包含输入、草稿切换、行内公式、移回正文收起、手动段落预览、未保存内容保护。未测物理鼠标、真实输入法、前台 DWM 与双屏。
- 两份样稿共 10 次编译，160 页和同源原版 XeLaTeX 的 110 dpi 全页 RGB SHA-256 均一致，两份最终 .aux 均一致。14 处 SyncTeX 正向命中数和逆向行号一致，坐标差最大 0.000061 pt。
- npm run build、python build_native.py、git diff --check 通过。隔离副本 test_p0_regressions_v23.mjs 10/10、test_local_agent_v23.mjs 6/6、test_v22_preview.mjs 通过，含仅移动光标不请求引擎的回归测试。最终程序与界面测试副本只差 PE 时间戳和校验和，280 个 dist 文件逐个核验一致。
- 交付目录 D:\TeXworks-Research\validation\v220-lean-20261220-1900。ready\TeXline.exe 为 2,363,392 字节，SHA-256 为 24B22CF5B5E764C6936B648479BC3FA265F8991062101BD009FBA0390489B43A。独立副本预填 248 个本机字体缓存文件。安装脚本只替换程序与 dist，隔离模拟目标验证了占用拦截、备份、替换与重复运行。正式版仍有 TeXline.exe --mcp 运行，未覆盖。退出 TeXline 和 Codex 后运行 Install-TeXline.cmd。原始记录及预览截图见 evidence。

## Windows 2.2.0 · 2026-12-20 连续编译版（待安装）

在下方正文预热版上增加有上限的一次性进程队列。启动时检查逻辑处理器数、可用物理内存和可提交内存。对符合条件的中文文档，最多准备三个整稿 XeLaTeX 进程。较长的简单正文可在约 75% 之前的完整段落处预排，最多两个这样的进程共用一个从正文起点等候的备用进程。另有局部预览、常规编译备用进程和转换器。进程只用一次，队列由已有协调线程按事件补充，不轮询。只有单轮成功、辅助文件一致、未运行文献工具、编辑器仍是同一文档时才保留队列。前文改变则从正文起点编译并废弃旧队列。没有修改 TeX Live 或论文源文件。

- 环境与样稿同下。独立程序、隐藏桌面、独立用户数据及 MCP 发现文件。先用已有 .aux 和已验证的字体缓存预热 12 秒，每次修改最后一段的一个字符后立即写盘并调用 MCP compile。连续组每轮之间仅有读回 PDF 文本、记录进程和保存测试产物的开销，间隔组另等 2.5 秒。每行五次，未控制系统负载。墙钟时间从写入开始，包含客户端启动和 MCP 响应，不含前台 PDF 窗绘制。
- 对照为上一版 D6CDAF... 的隔离程序副本，预热 11 秒，测两次连续提交。中文短稿第二次编译 4652 ms，31 页第二次 5895 ms。对照组与本轮原生构建有时间重叠。原始记录见 control.report。

| 样稿 | 编译 ms | 写入至响应 ms |
| --- | --- | --- |
| 1 页，连续 | 560 / 526 / 547 / 2858 / 662 | 726 / 693 / 760 / 3017 / 821 |
| 31 页，连续 | 758 / 738 / 3703 / 763 / 805 | 945 / 903 / 3885 / 944 / 959 |
| 1 页，间隔 2.5 秒 | 428 / 525 / 511 / 519 / 514 | 581 / 686 / 667 / 675 / 668 |
| 31 页，间隔 2.5 秒 | 718 / 741 / 749 / 725 / 734 | 874 / 913 / 920 / 893 / 889 |

- 两组共 20 次，写入至响应低于 1 秒的次数为 18 次。连续组中短稿第 4 次、长稿第 3 次需等待补充进程。另测 31 页改首段用 1563 ms，再改末段用 740 ms。预热完成后抽样，TeX 引擎与转换器合计私有提交量约 1409 MiB（短稿）和 1381 MiB（长稿），上一版约 717 / 1034 MiB。这个数字不是常驻物理内存。保留原有 90 秒空闲释放，停用后实测剩余进程与 prefix.tex 均为零。
- 上述 22 份 PDF 共 382 页，用 pdftoppm 110 dpi 比较每份全页 RGB 内容的 SHA-256，与常规原版 XeLaTeX 输出一致。三份最终 .aux 相同。25 次 SyncTeX 正反向检查包含首尾及预排版交界，逆向行号、正向命中数相同，最大坐标差 0.000061 pt。更改章节编号和导言、故意写错命令及恢复的测试通过，错误未覆盖上次成功的 PDF。安装程序另在隔离副本上验证了占用拦截、模拟目标替换、备份及重复执行。
- npm run build 与 python build_native.py 均通过。隔离副本 test_p0_regressions_v23.mjs 10/10、test_local_agent_v23.mjs 6/6、test_v22_preview.mjs 通过。未测试真实输入法、物理鼠标、前台 DWM 与双屏。不保证首次、复杂导言、引用变化或连续密集提交在一秒内完成。
- 交付目录 D:\TeXworks-Research\validation\v220-burst-20261220-1818，ready\TeXline.exe 为 2,366,464 字节，SHA-256 为 246CF7EE91B06E3EA5F0BFFCA5B7E80AFF22972377EE6C5D1270B800E97B64F0，dist/ 共 280 个文件。原目录仍被 Codex 的 TeXline.exe --mcp 占用，未安装。退出 Codex 和 TeXline 后可运行本目录 Install-TeXline.cmd，检查旧版和新版哈希、备份、替换程序与前端文件。独立副本另外预填 248 个本机字体缓存文件，未复制个人设置。原始测试记录与脚本见 evidence。

## Windows 2.2.0 · 2026-12-20 正文预热版（待安装）

在下方本机版上继续优化，保持 2.2.0 版本号。MXE 构建增加 zlib 用于 SyncTeX，未更改 TeX Live、引擎、字体、文档源文件或最终 PDF 的压缩参数。Zig 构建未启用本轮整稿预热。

- 实时 TeX 预览开启、已有成功的源快照和 .aux 时，允许的单文件文档用隔离的一次性进程预加载导言，原版 TeX 通过标准输入等候。长篇简单中文稿额外预排到约三分之二之前的完整段落。比较新快照的前缀字节和辅助文件后，选用相符的进程。前文变动时从正文开头重排。使用原版 XeLaTeX 的 XDV 输出与 xdvipdfmx，映射 SyncTeX 源文件及行号，后台并行压缩。不会拼接旧 PDF 或局部预览。
- 限定 TeX Live XeLaTeX/pdfLaTeX、ASCII 字母数字及下划线或短横线的主文件名、ctexart/ctexrep/ctexbook/article 及受支持的导言。自定义类、复杂宏、插图、子文件、外部文献、辅助文件变化、需要重跑、异常等改走既有编译流程。实时预览就绪事件报告已有整稿进程时，停顿编译等待缩至 220 ms，否则 650 ms。不会启用手动模式下的自动保存。预热进程用后重新启动，空闲 90 秒释放。

在独立副本、隔离隐藏桌面、私有用户数据与本地 MCP 发现文件下验证，使用 TeX Live 2023、已准备的字体缓存和下方测试稿的辅助文件。表中每次先改稿，短稿等 7 秒、长稿等 10 秒，再调用 MCP compile。前列是原生 elapsed_ms，后列含新启动 MCP 客户端到收到响应的耗时，不含此前等待与 PDF 窗口呈现。部分测试与其他验证重叠，均为少量样本。

| 样稿与修改 | 编译 ms | MCP 调用 ms |
| --- | --- | --- |
| 中文 1 页，2 段 | 503 / 490 / 551 | 655 / 646 / 708 |
| 中文 31 页，仅改最后一段 | 753 / 788 | 907 / 956 |
| 中文 31 页，同时改 500 段 | 1698 / 1469 | 1866 / 1627 |
| 英文 1 页 | 740 / 741 | 900 / 902 |

另一次先预热 10 秒再改末段，写完立即发请求。中文 1 页引擎 507 / 473 ms，从写入到响应 663 / 635 ms。中文 31 页引擎 776 / 738 ms，从写入到响应 946 / 1001 ms。抽取文本确认均为最新编辑。中文 1 页紧接着无预热再改，4310 / 4478 ms（编译 / 写入到响应）。首次编译、密集连编、导言变化和整篇改写不保证一秒。

- 对上述 9 份新 PDF 共 129 页，与常规编译对照，pdftoppm 110 dpi 全页 RGB 数据 SHA-256 全部相同。三份最终 .aux 一致。synctex view/edit 检查 17 处（含分段前后及末页），命中数和逆向行号相同，最大前向坐标差小于 0.001 pt。原始 XDV 的 SyncTeX 偏移量及字节流不同。
- 缓存失效测试覆盖章节编号变化、导言变化、正文第 6 行错误及恢复，错误时保留上次发布的 PDF。子文件和 BibTeX 更新、报错与修复通过。npm run build、python build_native.py、test_p0_regressions_v23.mjs（10 项）、test_local_agent_v23.mjs（6 项）、test_v22_preview.mjs 通过。未测试前台 DWM、真实输入法、物理键鼠与双屏。
- 安装目录 D:\TeXworks-Research 中仍有运行的 TeXline.exe --mcp，未覆盖。候选程序位于 validation\v220-warm-20261220-1759\ready，2,361,344 字节，SHA-256 为 D6CDAFFEB8EFA89D78F7B17F0177906559B56FA04FA7B8F1DA53AF6D46A99DD6。上级目录 Install-TeXline.cmd 在退出 TeXline 和 Codex 后运行，检查新旧程序和两套 dist 各 280 份文件、保留同卷回退并替换。已在隔离安装副本验证占用拦截和模拟目标的替换、备份及重复执行。实测报告位于同级 evidence。

## Windows 2.2.0 · 2026-12-20 本机编译加速版

基于 v2.2-arch-slim 的 e5ec9a6，保留既有 2.2.0 版本号，仅更新本机 Windows 安装，未发布安装包。正式编译仍运行原版引擎、原稿、SyncTeX 与原有文献和辅助文件收敛流程，未复用正文或预览 PDF。TeX Live 的字体缓存放在用户数据目录的 fontconfig 下，沿用系统字体配置和 fontconfig 的失效检查，已有自定义环境优先。安装时已预填本机验证过的 248 个缓存文件。新配置第一次使用还需一次缓存初始化。

- 实时预览开启时，符合条件的 TeX Live XeLaTeX/pdfLaTeX 单独预启动，等保存、构建锁和快照成功后才给出文件名。首轮无辅助文件时可提前启动第二轮引擎，两轮读写串行。特殊文件名、格式指定行或引擎和路径不符时走常规命令。伴侣请求不走预启动。闲置预览进程 90 秒后释放。
- 中文正文新增单行局部预览，支持简单行内数学，排除复杂环境。仅临时 XeLaTeX 预览使用原版 XDV 与并行预热的 xdvipdfmx。PDF.js 复用解析进程，最近裁切画布最多 6 张、合计 150 万像素。编辑防抖 36 ms，停顿自动编译为 650 ms，编译中仅保留最近有效请求，手动模式不自动保存。
- 隔离隐藏桌面，独立程序副本、私有用户数据与 MCP 发现文件，TeX Live 2023。通过 MCP compile 计时，表中是 elapsed_ms，首次指无项目辅助文件，后两次是不同正文，改后各等 5 秒再发出编译请求。短稿 2 段，长稿 500 段，均加载 amsmath、amssymb、amsthm、graphicx、hyperref 并交叉引用。每种只跑一组，未控制全部后台负载，部分验证重叠。该计时不含独立 PDF 窗首次呈现。

| 样稿 | 原 2.2.0 首次 / 两次改稿 (ms) | 本机版首次 / 两次改稿 (ms) |
| --- | --- | --- |
| 中文 ctexart，XeLaTeX，1 页 | 25231 / 13221 / 12615 | 15803 / 6167 / 5410 |
| 中文 ctexart，XeLaTeX，31 页 | 25977 / 13206 / 13114 | 13424 / 6173 / 6189 |
| 英文 article，pdfLaTeX，1 页 | 5925 / 3294 / 3325 | 4830 / 2296 / 2274 |

- 9 对输出共 99 页，逐份比较 pdftoppm 110 dpi 全页 RGB 字节流的 SHA-256，全部一致。三组最终 .aux 和去除文件路径、字节锚点后的 SyncTeX 内容分别一致。另测子文件、BibTeX 变化、故意编译错误及修复，编号和文献正确更新，失败保留旧 PDF。
- V22_PREVIEW_MODE.json 含 ctexart 时运行中文正文验证。实测首次预热 5807 ms，命中后执行 363 ms，从编辑到画布可读 669 ms，恢复同一片段复用画布 66 ms，6/6 检查通过。英文公式命中后执行 128 ms、编辑到画布 463 ms，5/5 通过。一次性预热进程消耗后需要补充，连续新片段可能等待。上述为 WebView2 画布耗时，未覆盖真实输入法、物理键鼠、前台 DWM 和双屏。
- npm run build 与 python build_native.py 通过。隔离副本 test_p0_regressions_v23.mjs 10/10、test_local_agent_v23.mjs 6/6、test_v22_preview.mjs 通过，包含自动编译合并、取消和版本守卫。第一轮原生改动后 test_native_v21.py --skip-full-build 6/6。最终程序完成上述 MCP 与预览验证。
- 确认 TeXline 已退出，保留同卷回退 D:\TeXworks-Research\validation\v220-speed-20261220-1708\installed-before，测试报告及样稿脚本在同级 evidence。主程序 2,281,472 字节，SHA-256 为 38DCEFB8E51B9764A44E2AEF34CCF31D1CCFA39BE55DAB581B26C8AB4280391E，dist/ 280 份逐文件 SHA-256 一致，未改动个人设置、快捷方式与系统 TeX Live。

## Apple 2.2.0 · 2026-12-20

[Mac build 11](https://github.com/novak382/TeXline/releases/tag/macos-v2.2.0-build.11) · [TeXline Remote build 10](https://github.com/novak382/TeXline/releases/tag/ios-v2.2.0-build.10)

| Download | Bytes | SHA-256 |
|---|---:|---|
| [TeXline-2.2.0-macOS-11-arm64-Preview.dmg](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-arm64-Preview.dmg) | 3,739,179 | `5f6de836d7e627924ece858a7e8af6f971b625e2931a174ee1bfaa4ff6d022fa` |
| [TeXline-2.2.0-macOS-11-arm64-Preview.zip](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-arm64-Preview.zip) | 4,221,966 | `1c9b8ab37cc7e521466ab3214b43a7a5b0104d057d8cc6a9b2826aad6bbf4b8f` |
| [TeXline-2.2.0-macOS-11-x86_64-Preview.dmg](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-x86_64-Preview.dmg) | 3,827,427 | `83c1776a994ccee2ce490a6e0bf2c3fb0ef6b26676b58d3b66f9afe736494fdc` |
| [TeXline-2.2.0-macOS-11-x86_64-Preview.zip](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-x86_64-Preview.zip) | 4,280,295 | `e71503c28b2d9d622ab6ef3430d93ff3e2ffbf361f8578c4c7bc1e0e50a7d09f` |
| [TeXline-Remote-2.2.0-iOS-10-Source.zip](https://github.com/novak382/TeXline/releases/download/ios-v2.2.0-build.10/TeXline-Remote-2.2.0-iOS-10-Source.zip) | 3,592,316 | `76999b7ccda646b21666c444a0868157e01570ac5eb650c41a7b5c36c39d10cf` |

The two Mac installers replace the 104.00 MB Universal DMG. The iOS source package replaces the 33.66 MB archive. Quick Connect now runs on Swift Network.framework. Six bilingual SVG guides replace the video assets. Local Agent Control supports interactive MCP and CLI sessions in the direct build.

Verified 110 desktop RPC names, 36 Mac menu commands, 7 native contract vectors, 21 reference Companion checks and 280 bundled frontend files. Tested the hidden Mac editor and PDF windows, local review suggestions, iPhone and iPad simulators, native pairing and review upload, and a fresh simulator build from the iOS ZIP.

Both Mac downloads are ad hoc signed and unnotarized. Gatekeeper rejected both. Store archives are unsigned. No TestFlight upload. Intel hardware, camera pairing, Apple Pencil, physical multi-display and input method behavior remain unverified.

## 2026-12-20 · Windows / 跨端 2.2.0 正式发布版（92.9% 安装包瘦身、原生网络伴侣、本地 AI MCP/CLI 与六大单一真相源收口）

- [发布说明](V2.2_RELEASE_NOTES.md) · 在 `f6dd96e`（2.1.0）基础上完成全平台瘦身、本地 AI 代理控制面、SyncTeX / 补全 / AI 抽屉与 1:1 多语言升级、28 项安全与稳定性加固，以及 6 项「单一真相源 + 静态门禁」架构收口。
- **安装包瘦身与原生网络底座**：以 Win32 C++20 `Winsock2` 与 macOS Swift `Network.framework` 原生替代 `apple/companion/server.mjs`，彻底移除随包 Node.js 运行时；将 6 组中英文入门引导重构为高锐度纯矢量 SVG 动画并移除全部离线 MP4/WebP；启用 `-Os -s -Wl,--gc-sections`、`woff2` 字体裁剪与 NSIS 固实 LZMA 压缩，完整保留离线 PDF.js `cmaps` 与 `standard_fonts`。候选主程序 `release/TeXline-v2.exe` 降至 `2,266,112` 字节（`2.27 MB`，SHA-256 `F8FDACFDBC9E845B0F84E0EBBFC5BC4813C909ED9568B20925046E8DE776C756`），解包安装体积由 `126.16 MB` 降至 `9.30 MB`（286 个文件，含 280 份 `dist/`），Windows 安装程序 `TeXline-2.2.0-Setup-x64.exe` 由 `48.71 MB` 降至 `3.45 MB`（`3,450,142` 字节，SHA-256 `830631E18A25DA14423804BF1E76E5E823BF4DFAD33E2F4B0F1CF945D5DFE652`）。
- **本地 AI 代理控制面（`TeXline --mcp` 与 `TeXline ctl`）**：默认关闭，仅监听 `127.0.0.1` 随机端口并经高熵 Token（Windows 当前用户 SID DACL / macOS `0600`）与 Host/Origin 校验隔离。提供 `get_workspace_state`、`get_structure`、`compile`、`run_preflight`、`inspect_pdf_region`、`render_pdf_page`、`propose_edit`（强制入审阅队列，不静默覆盖 `.tex`）与 `navigate`；设置「AI 联动」支持 Codex、Claude Code、Claude Desktop、Cursor 一键无损增量接入与连通性自检。
- **编辑器、SyncTeX、补全与多语言**：新增无冲突 `Alt+Click` 与 `Ctrl+Alt+J` 正向跳转并在云盘目录下始终隔离产出 `.synctex.gz`；按实测墨迹外框修复 PDF「适合内容」缩放居中与零裁切；重做 AI 抽屉（多轮记忆、Markdown/KaTeX、内联红绿预览、项目 `AGENTS.md` 自动加载 ≤ 8 KB）；补全引擎扩至 250+ 命令并接入 `.aux` 编号、`.bib` 预览与项目文件路径补全；完成 1,757 键严格 1:1 强类型多语言词典（`zh-CN` / `en`）。
- **单一真相源与自动化门禁**：固化版本号（`package.json` → 前端/Win32/Apple/Companion）、62 项 `AppSettings` Schema、107 条命令与 36 项 macOS 菜单注册表、6 套语义色板与原生外框清单（`themes.json`）、113 项 RPC / 39 项事件三端 Schema 与黑盒契约测试向量，以及隐藏桌面几何不变量门禁。全矩阵构建与测试（`lint_redlines_v21.mjs` 20/20 `WARN=0 FAIL=0`、`verify_rpc_parity.py` 110/110 + 36 菜单、`test_native_v21.py` 7/7、`test_arch_consolidation.mjs` 8/8、`test_rpc_contract_vectors.mjs` 7/7、`test_p0_regressions_v23.mjs` 10/10、`test_local_agent_v23.mjs` 6/6、`test_companion_e2e.mjs` 21/21、`test_website_v21.mjs`、`verify_geometry_invariants.py` 3/3 与两轮无上下文视觉盲审 `PASS_ZERO_AI_SLOP`）全通过。未覆盖物理鼠标拖拽、真实中文输入法候选窗、前台 DWM 与多屏热插拔真机场景。
- **本地原子安装**：确认无运行中 `TeXline.exe` 进程后，先将旧版 2.1.0 主程序、加载器、343 份 `dist/` 与已废弃的 `apple/` 伴侣脚本备份至 `D:\TeXworks-Research\validation\v220-20261220-162916\installed-before`，随后同卷原子更新 `D:\TeXworks-Research\TeXline.exe`（`2,266,112` 字节，SHA-256 `F8FDACFDBC9E845B0F84E0EBBFC5BC4813C909ED9568B20925046E8DE776C756`）、`WebView2Loader.dll`（SHA-256 `37996D81F0F3A13E93549F74F722FCE25D70B00E93E4A470C34B75D7231BFD1D`）、`LICENSE`、`ThirdPartyNotices.txt` 与 280 份 `dist/` 资源（逐文件 SHA-256 一致，保留 `.webview2-data/` 与原快捷方式，未新增快捷方式）。

## 2026-12-20 · Windows / 跨端 2.1.0 正式发布版（含亚秒真 TeX 局部预览与视觉精修，已安装并打包）

- **亚秒真 TeX 局部预览引擎与底座升级**：基于 `d74ea10` 落地预出第 1 页的一次性预热原生 TeX 进程池（Win32 C++20 `PreviewManager` + macOS `TexPreviewCoordinator` + 102/102 RPC 对齐）、独立 `tex.preview.*` 未保存预览通道、PDF.js 逻辑文档 ID 与增删页离屏两阶段无闪白重载、自动紧裁切真 PDF 局部预览纸片，以及 macOS 文献签名去重与自动引擎检测修正。本机 TeX Live 2023 协议实测 `pdflatex` 文章 `80.6 ms`、Beamer `52.7 ms`、中文 `lualatex` `235.7 ms`（Job 零残留）；隔离隐藏桌面 `V22_PREVIEW_MODE` 5/5 通过（WebView2 端到端实测 `finalTailMs = 74.5 ms`，原稿未改动）。
- **顶栏、缩放与视觉噪音精修**：多标签打开时收起顶栏重复文件名并改用柔和胶囊标签、统一顶栏右侧三键扁平视觉层级、以底部浮条内联数字高亮取代重复悬浮缩放胶囊、去除整行铺满的诊断警告波浪线并消除适应宽度及未超宽缩放下的多余水平滚动条。`lint_redlines_v21.mjs` 保持 `PASS=14 / WARN=0 / FAIL=0`，`V21_VISUAL_MODE` 15/15、`V22_PREVIEW_MODE` 5/5 与 `test_website_v21.mjs` 全通过。
- **安装与发布产物**：`release/TeXline-v2.exe` 为 `5,969,123` 字节（SHA-256 `667C3137288B5C815DBBA461FA00C3BB340B1DEB2561D08131EDE3B988754EC0`，343 份 `dist/`），已原子安装至 `D:\TeXworks-Research\`（回退备份 `validation\v210-final-20261220-032244\installed-before`）；NSIS 3.11 打包 `TeXline-2.1.0-Setup-x64.exe`（`48,714,977` 字节，SHA-256 `EEF367B00A3B9479A77AB7CCA7EE69B9C9DD28772B336F12B4EA01D461B42896`）。

## 2026-12-20 · Windows / 跨端 2.1.0 正式版（Wave 1–4 全栈本地集成，已原子安装）

- [发布说明](V2.1_RELEASE_NOTES.md) · 基于 `a8fb739` 在本地分支 `v2.1-integration` 依次完成 Wave 1（`226d13d`）、Wave 2（`1d254d2`）、Wave 3（`ebfb6f1`，11 路合并 `ac2f960`）与 Wave 4 全部 6 条收官分支无冲突合并：`work-editor-craft`（`d0b96f8`）、`work-aesthetics`（`7d7273d`）、`work-workflow-ux`（`a9bfacd`）、`work-power-tools`（`f4d484b`）、`work-format-craft`（`7c9cfad`）、`work-qa-lab`（`96cbfc0`）。全程坚守独立源码窗与独立 PDF 窗架构、零轮询文件监听、100% 原始 TeX PDF 渲染（`useSystemFonts: false`、纯白默认纸面、无画布染色）及全应用 UI 零中文句号红线。
- **PDF 渲染与指向引用（[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[pdfOpticalStage.ts](../src/pdf/pdfOpticalStage.ts)、[opticalDiffWorker.ts](../src/pdf/opticalDiffWorker.ts)、[pointToCite.ts](../src/pdf/pointToCite.ts)、[pointToCiteUi.ts](../src/pdf/pointToCiteUi.ts)、[pdfLinkPreview.ts](../src/pdf/pdfLinkPreview.ts)）：**
  - 双阶段光标锚定 GPU 缩放（Stage 1 CSS `translate3d + scale` + 480 ms 自动淡出 `.pdf-zoom-hud` 读数胶囊，Stage 2 空闲 140 ms 原地重排提交，拦截 `fitWidth` 下 `ResizeObserver` 误回弹）、rAF 合并滚动与滚动方向感知预水合、高倍缩放 650 万像素画布上限（`MAX_PAGE_CANVAS_PIXELS = 6_500_000`），以及零拷贝 Transferable `ArrayBuffer` 独立 Web Worker 光学硫酸纸叠影（含无 Worker 自动同步降级）。
  - 指向引用支持智能多键合并与去重（`\cite{a, b}`、`\cref{a,b}` 与合法配对 `\eqref{a}, \eqref{b}` / `\ref{a}, \ref{b}`，一步撤销），候选弹层内联展示公式/标题预览；PDF 链接悬停预览支持 140 ms 悬停意图延迟、即时 `Esc` 关闭与一键「固定」至侧栏查阅面板。
- **编辑器工艺、格式化与学术工作流（[ghostLabels.ts](../src/editor/ghostLabels.ts)、[envRenameSync.ts](../src/editor/envRenameSync.ts)、[mathCraft.ts](../src/editor/mathCraft.ts)、[hoverPeek.ts](../src/editor/hoverPeek.ts)、[completionEngine.ts](../src/features/completion/completionEngine.ts)、[delimiterCycle.ts](../src/editor/delimiterCycle.ts)、[latexFormatter.ts](../src/features/lsp/latexFormatter.ts)、[diagQuickFix.ts](../src/ui/diagQuickFix.ts)、[workspaceMemory.ts](../src/features/collaboration/workspaceMemory.ts)、[collabDrawer.ts](../src/features/collaboration/collabDrawer.ts)、[latexdiffModal.ts](../src/features/collaboration/latexdiffModal.ts)、[bibLookup.ts](../src/features/collaboration/bibLookup.ts)、[draftRecovery.ts](../src/features/collaboration/draftRecovery.ts)、[templatesModal.ts](../src/features/collaboration/templatesModal.ts)、[annotationManager.ts](../src/features/annotations/annotationManager.ts)）：**
  - 可见视口正体 `.aux` 幽灵编号（`.tl-ghost-label`）、缺失 `\ref`/`\eqref`/`\cref`/`\autoref` 轻克制朱红虚下划线（`.tl-ref-unresolved`）、成对 `\begin`/`\end` 嵌套同步改名、`$selection$` 智能数学包裹、`Tab` 跳出闭合定界符、20 种对齐/矩阵环境 `Shift+Enter` 换行、选区粘贴 URL 自动包裹 `\href`、含 `\middle` 同步的定界符尺寸循环、带 `.aux` 编号与 128 项 LRU KaTeX 缓存的悬停预览、结合 MRU / 自定义宏参数 / `\label{|}` 上下文前缀（`eq:`/`thm:`/`fig:`/`sec:`）的补全排序、行号槽双击与 `Ctrl+Click` 无定义回退正查，以及专注模式跨多行公式聚合段落聚光。
  - 38 px 单行悬浮报错液态玻璃胶囊（`.tl-diag-quickfix`，16 类报错中英翻译，「AI 修复」严格经行内修订审阅流绝不覆盖原稿）、编辑器多图拖放自动归档 `figures/` 并插入 `figure`/`subfigure`/`minipage`、裸 arXiv ID / DOI 直查 BibTeX、64 文件 LRU 深度工作区状态记忆、键盘优先 AI 差异审阅（`Alt+[`/`]`/`Y`/`N`）、`latexdiff` 一键 Git 提交选择器、严格 O(N) 单调游标且支持 `&` 列对齐/verbatim 保护的幂等 LaTeX 格式化器、内容哈希去重与坏 JSON 自愈的草稿恢复、5 套现代可编译学术模板、可重定位 PDF 批注管理器，以及完成全套历史弹窗（设置、引导、Git、项目文件、环境诊断、插图排版、公式工坊）暗色对比度与 XSS 清洗。
- **科研重工具、扩展、原生宿主、Apple 与官网（[tableEditor.ts](../src/features/visual/tableEditor.ts)、[beamerMode.ts](../src/features/beamer/beamerMode.ts)、[preflightAnalyzer.ts](../src/features/article/preflightAnalyzer.ts)、[articleManager.ts](../src/features/article/articleManager.ts)、[labelRefactor.ts](../src/features/extensions/labelRefactor.ts)、[wordCount.ts](../src/features/extensions/wordCount.ts)、[submissionBundle.ts](../src/features/extensions/submissionBundle.ts)、[native/src/*](../native/src/main.cpp)、[apple/*](../apple/companion/server.mjs)、[website/*](../website/vercel.json)）：**
  - 表格工坊支持 TSV/CSV/Excel 粘贴自动推断对齐与 `booktabs`/`siunitx` 导出；Beamer 支持 `Alt+↑/↓` 无损键盘重排与 80 页 O(1) 切换；预检分析器新增缺引/缺文献、日志 Overfull `\hbox`、草稿残留与绝对路径/孤立图件检查；`articleManager` 与 `main.ts` 完成多文件书稿并行缓存、批处理 `file.statMany` 热路径与并发合并，彻底攻克多章书稿热读延迟；多键安全标签重构、正文/图注/公式三分项词数统计、arXiv 打包安全去注释与依赖图检查；内置 4 组 35 条科研代码片段包。
  - 原生 Win32 C++20 宿主新增 WebView2 `NavigationStarting`/`NewWindowRequested` 拖放防 `file:///` 误导航守卫、多文件 `WM_DROPFILES`（上限 64、无 `MAX_PATH` 截断）、真实多轮编译阶段流式推送（`compile.phase` 覆盖 `latexmk`/`xelatex`/`pdflatex`/`biber`/`bibtex`/`sync`）、零拷贝 SHA-256 与去除 `<regex>` 的诊断/SyncTeX/`.aux` 热路径缓存；Apple 端完成伴侣服务 `compile.phase` / `tex.auxUpdated` 转发、98/98 RPC 对齐、App Store `ITSAppUsesNonExemptEncryption=false` 声明、36 项 macOS 菜单命令与 iPad 数学快捷栏扩展；官网完成 Vercel 302 重定向至 GitHub Releases CDN 流量保护、视频懒加载与全站静态资源校验。
- **视觉克制、零告警红线与专注模式纯净度（[liquidGlass.ts](../src/ui/liquidGlass.ts)、[theme.css](../src/styles/theme.css)、[ipad.css](../src/styles/ipad.css)）：**
  - `liquidGlass` 精准目标过滤实现键入零全 DOM 扫描与零 rAF 抖动（`MAX_FILTER_CACHE = 48`），并新增 `destroyLiquidGlassRuntime()` 与 `main.ts` `disposeAppObservers()` 在卸载时清理全部单例观察器；`theme.css` `backdrop-filter` 精简至 17 处，添加安全 `contain: layout style`；`ipad.css` 补全减弱动效覆盖；1.5 px 光学编译曝光细丝、双层纸张托举阴影与档案校对修订色阶适配全部 6 套主题；专注模式（`F11`）彻底隐藏所有控件、幽灵编号、未定义引用线、报错胶囊及诊断行号圆点/波浪线，还原纯净 `#fcfaf6` 纸面。
- **构建、全矩阵自动化验证、6/6 书稿压测与边界说明：**
  - `npm run build`（`tsc --noEmit && vite build`，2.86 s，0 报错，102 个模块）、`python apple/tools/sync_dist_to_apple.py`（343 份资源 / 27.58 MB 同步至 `apple/Resources/dist/` 与 24 份 Mac 引导资源）与 `python -X utf8 tools/test_native_v21.py`（7/7 全通过，含实机 Win32 C++ 压测 `diag50k = 1.32 ms` / `auxWarm = 0.247 ms` / `syncMiss = 0.215 ms` 及 WSL Ubuntu-24.04 MXE 0 警告编译）全部通过。候选程序 `release/TeXline-v2.exe` 为 5,875,383 字节，SHA-256 为 `89D86180112FECA340A2ED03E842D332088ADDD78F4A3C28C898D8DBE53612F6`；`release/dist/` 含 343 个文件；工作目录体积实测 0.350 GB（< 5 GB 上限）。
  - 全部 17 组自动化单元测试、红线审计、对抗测试与微基准全通过：`test_pdf_perf_v21.mjs`、`test_editor_craft_v21.mjs`（26/26）、`test_workflow_ux_v21.mjs`（20/20）、`test_aesthetics_v21.mjs`（16/16）、`test_power_tools_v21.mjs`（16/16）、`test_research_kit_v21.mjs`（10/10，5 万行词数实时编辑中位 0.72 ms / 全量 8.88 ms）、`test_format_craft_v21.mjs`（14/14，5 万行通用格式化中位 5.69 ms / 含 `\frac`/`\label` 的 `align*` 中位 6.92 ms）、`test_website_v21.mjs`（12/12）、`lint_redlines_v21.mjs`（**PASS=14 / WARN=0 / FAIL=0**）、`test_v21_adversarial.mjs`（**30/30**，0 遗留缺陷，`BUG-1..11` 全修复）、`stress_bench_v21.mjs`（**34/34** 达标，`formatMath50k` P95 6.22 ms、`wordCount.liveEdit` P95 0.22 ms、850×1100 叠影 P95 1.32–1.47 ms）、`apple/tools/test_apple_v21.mjs`（6/6）、`apple/tools/verify_rpc_parity.py`（98/98 RPC、37 份 Swift 配平、0 中文句号、App Store 出口合规与 36 项菜单命令）、`test_pdf_gestures.py`、`apple/tools/test_bridge.mjs`、`apple/tools/test_companion_e2e.mjs`（21 项 + 4 项附加 PASS）、`tools/test_native_v21.py`（7/7）。
  - 隔离隐藏桌面实机验证（独立 Win32 隐藏桌面 + 私有 `--user-data-dir` + 真实 `pdflatex`）：`V21_VISUAL_MODE` **15/15** 通过（含稿件预检模态与专注模式零诊断圆点/波浪线断言）、`OPTICAL_CITE_MODE` **19/19** 通过、`STABILITY_MODE` **25/25** 通过；逐帧目检 7 张 Wave 4 完整窗口截图（Light Classic、稿件检查预检模态、38 px 单行报错胶囊、Dark Obsidian、Paper Sepia、双窗光学叠影、零干扰 `#fcfaf6` 专注聚光）确认无视觉异常。
  - 书稿级压测 `python -X utf8 tools/stress_bench.py`（隔离临时目录）：**6/6 全通过（`allPassed = true`，总耗时 4.9 s）**——49,531 行 / 8.18 MB 书稿加载 258.5 ms、正文键入 P95 4.3 ms、公式键入 P95 0.6 ms、跳行滚动 P95 2.3 ms；21,000 字符单行 P95 2.3 ms；虚拟侧栏 521 节 / 1,000 定理 / 2,500 标签渲染 0.8–1.0 ms；15 章 + 1,500 条文献多文件书稿冷读 19.9 ms / 热读 **6.8 ms**（远低于 25 ms 门槛）；全稿查找替换 P95 0.2 ms / 19.5 ms / 撤销 5.3 ms；150 页真实编译 PDF 首屏 923 ms、跳页 32–74 ms、缩放 39–49 ms、活跃画布峰值严格收敛于 16/16。
  - **原子安装与核验**：确认无运行中 `TeXline.exe` / `TeXline-v2.exe` 进程后，先将旧版 `TeXline.exe`（SHA-256 `8479D85E9450E5D9F7DB96C611CEEA1C203016A4A0E964D753989CCB3E5B3E42`）、`WebView2Loader.dll`、342 份 `dist/` 资源及 `apple/companion/` 完整备份至 `D:\TeXworks-Research\validation\v210-20261220-011310\installed-before`，随后在同卷原子替换 `D:\TeXworks-Research\TeXline.exe`（5,875,383 字节，SHA-256 `89D86180112FECA340A2ED03E842D332088ADDD78F4A3C28C898D8DBE53612F6`）、343 份 `dist/` 资源与 2 份 `apple/companion/` 脚本；逐文件 SHA-256 核对全部一致，保留 `.webview2-data/` 与原快捷方式（未新增快捷方式，未自动启动日用配置，未推送远端仓库）。隐藏桌面自动化无法替代物理鼠标滚轮与触控板捏合手感、真实中文输入法候选窗组合、真实资源管理器多图拖放、前台 DWM 合成与多屏 DPI 切换、公网 CrossRef / arXiv 实测及 macOS / iPadOS WKWebView 真机运行。

## 2026-12-15 · Apple 2.0.1 直发预览 10 与 iOS 候选 9

- [直发构建说明](../apple/DIRECT.md) · 基于 89a00c7，保留沙盒 Release、共享前端、根目录个人研究许可和旧版下载
- Mac 直发应用和独立运行时均为 arm64 + x86_64，临时签名，Hardened Runtime，无 JIT 例外。DMG 校验、图标位置、应用程序链接、复制件签名、ZIP 内容一致性通过。Gatekeeper 拒绝，无公证票据
- 隔离 AppKit 双窗口验证 MacTeX、正反向定位、正文双击、灯箱、指向引用、专注、助手样例接受和拒绝、自定义编译及本机联动。沙盒和常规测试通过。SSH 仅检查路径和拒绝无效端口
- 共享前端构建、98 个 RPC 名称、Apple 双归档、Companion 19 项、独立 iPad 和 iPhone 18.1 模拟器通过。iOS 归档未签名，未提交 TestFlight。真实扫码、实体笔、独立新用户及 Tailscale Serve 仍待测试

## 2026-12-15 · Windows 2.0.1 安装版

- Windows 统一发布 TeXline-2.0.1-Setup-x64.exe，48,621,429 字节，SHA-256 为 21E68393D681042488798F39C1A51739831DDCF063B8BE682EAF4E2F67DF52D3。内含 Node.js 24.24.0、12 段离线引导与许可文件。历史 ZIP 仅作旧版本存档。
- 按当前用户安装到 %LOCALAPPDATA%\Programs\TeXline，注册开始菜单和系统卸载入口。安装版使用 %LOCALAPPDATA%\TeXline\User Data，旧便携副本仍读自己的 .webview2-data。卸载只删除清单内的程序文件，保留用户文稿、草稿与偏好。
- 通过 npm run build、python build_native.py、tools/package_windows.py（NSIS 3.13）和 tools/test_windows_setup.py。两处不同长度的中文带空格路径均通过静默安装、352 个文件逐字节比对、运行时检查、覆盖修复、卸载与拒绝覆盖非程序目录。测试在独立隐藏桌面定向到临时目录，跳过当前用户的开始菜单与注册表写入。未在个人账户执行交互式安装，未做 Windows 代码签名。

## 2026-12-15 · Windows 2.0.1 Quick Connect 2

- 双击 PDF 正文或页内空白触发 SyncTeX 反查。保留链接、抓手、放大镜、框选与指向引用各自的交互。Windows 状态栏在设备连接后显示 iOS 入口，协议名称与已保存的配对键保持兼容。共享前端和 Apple 菜单源码已更新名称。已发布的 Mac 9、Remote 8 仍沿用原菜单。
- 便携包 7,907,196 字节，完整包 61,559,401 字节。完整包内置 Node.js 24.24.0 x64 和上游许可，优先于系统 Node。两包都带个人非商业研究许可及第三方声明。原生宿主 5,969,966 字节。发布校验见 website/data/release.json 与 Release 的 SHA256SUMS。
- 隔离副本通过 npm ci、npm run build、python build_native.py、python tools/test_pdf_gestures.py 和两份解压包各自的 python tools/ipad_bench.py 测试。后者在隐藏桌面使用独立用户目录和回环模拟设备，覆盖配对、重连、编译刷新、双窗同步、批注回传、文件锁、忘记与停止监听。打包命令见 README。未在真机验证局域网、扫码、Pencil、双显示器与实体鼠标，未重建或签名 Apple 二进制，未覆盖用户当前安装。

## 2026-12-15 · macOS 2.0.1 构建 9

- Mac 入门指南更换 6 组中英文实录与封面，使用 AppKit 隐藏窗口、WKWebView 逐帧采集和原生窗口按钮绘制。示例曲线由 XeLaTeX 与 TikZ 生成。AI 回复使用标明「示例」的预置内容，修订写入和接受操作由应用执行。
- Mac 引导文案匹配操作，专注模式为 ⇧⌘F。Mac 独立打包 12 段 1728 × 972 H.264 视频与 12 张 WebP 封面，Windows 与移动端保留原引导资源。
- 修正 Mac 端审阅服务的相对路径、内容和摘要参数，复用原子写入与冲突检查。隔离沙盒回归通过 75 项检查，涵盖中英文切换、12 组播放与封面、修订读写和并发保护。通用预览包通过签名校验、全部资源比对与 12 段全长解码，未公证。

## 2026-12-14 · macOS 2.0.1 构建 6 与 TeXline Remote 构建 8

- [Mac 通用预览版](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.6) 采用临时签名，未经 Apple 公证。验证了 arm64、x86_64、沙盒版双窗外观和 PDF 纸色独立切换。已从公开发布页回下载并核对 SHA-256。
- [移动端构建方法](../apple/README.md#mobile)适用于 iOS 和 iPadOS 17 及以上。两端使用一个工程，按设备选择界面。iPhone 14 Pro Max 已通过开发签名安装并核对版本。公开仓库提供移动端源码，未发布个人签名包。
- 在隔离的 iPhone 模拟器中验证本地导入、搜索、目录、书签、选文高亮、文字备注、导出、配对链接解析、电脑端更新 PDF 后取阅新版及离线重启恢复。样稿由 MacTeX 编译，主机通过回环连接。
- 隔离 iPad 模拟器通过离线阅读、PencilKit 批注、双屏、编译、断线恢复和独立纸色检查。测试区分了源码模式的进度提示与完成信号。外观测试在进入阅读模式并等待布局稳定后执行。
- 无签名归档验证了 Mac 通用架构和移动端双设备类型、图标及两端各 342 个网页资源。另通过未签名调试构建、98 个共享 RPC 名称对照。尚未覆盖真实扫码、硬件 Pencil、完整真机局域网流程和商店审核。此次未重新构建 Windows 安装包。

## 2026-12-14 三端快速联动 · Apple 2.0.1 构建 4

- Windows 快捷联动提交 92371d0 与 Mac、iPad 共用前端及桌面服务。原生控制入口只开放给本机编辑器。Mac 用 ⌘⌥I，Windows 用 Ctrl+Alt+I。iPad 可在配对页扫码或粘贴，再核对主机。详见[联动说明](IPAD_REMOTE.md)。
- TypeScript 和 Vite 构建通过。Windows 和 Mac 的 98 个本机 RPC 名称一致。桌面伴侣回环 19 组及附加检查通过，覆盖真实 TeX、双向定位、批注回传、网络端拒绝本机联动管理请求。没有在 Mac 重新运行 Windows EXE。
- Mac 在合成工程上通过 46 条服务检查和 53 条隐藏窗口测试输出。包括沙盒中从原生菜单启动、显示本地二维码、验证客户端握手、由远程请求编译并加载原生 PDF 窗、停止、重连和忘记。测试用临时内存代替桌面钥匙串。Universal ZIP 已解压并核对 arm64、x86_64、临时签名和前端资源，未经 Apple 公证。
- iPadOS 18.1 临时模拟器已验证保存、断线恢复、离线 PDF、PencilKit 批注和两种双屏模式。配对和手写使用测试输入，尚未验证相机实扫、真实局域网和 Pencil 硬件。

## 2026-12-14 Windows 快速联动（已安装，兼容 iPadOS Remote 2.0.1 Build 3）

- [使用说明](IPAD_REMOTE.md)。当前文稿首次按 Ctrl+Alt+I，选择「配对并记住」，面板自动显示本地二维码，已连接后收起。已授权同一路径及主机地址时，快捷键可直接重新启动，普通启动和打开文件不会开启共享。任何时候都能从「视图 → iPad 联动」管理。连接后状态栏出现 iPad 入口，断开后隐藏。默认按可用 Wi-Fi、以太网等顺序推荐，换网卡、换文稿、临时共享与忘记配对收入「更多选项」。iPad 源码模式的呈现及远程编译可直接触发原生独立 PDF 窗，无需预选显示模式。
- Windows 仅在主动选择记住且客户端已连接后，使用当前 Windows 用户的 DPAPI 加密保存最近一份配对，路径为私有用户配置目录下的 `ipad-pair.bin`，绑定完整文稿路径和所选 IP。停止关闭监听，保留已记住的授权，忘记后不可复用。仅本次共享使用独立随机密钥。此机制沿用 Build 3 的持有令牌访问模型，未引入设备认证或网络加密，仍限可信网络和项目。
- 在独立工作副本中运行 `npm run build` 和原生构建脚本副本，WSL 临时目录与输出目录隔离。原生 EXE 为 5,968,942 字节，SHA-256 为 `8479d85e9450e5d9f7db96c611ceea1c203016a4a0e964d753989ccb3e5b3e42`。便携包 `TeXline-Windows-iPad-QuickConnect-2.0.1.zip` 含 349 项及独立样稿，SHA-256 为 `be47c12a0e9bf0ebaea4c442bd98356210c44b76c000057d4043453ff80caddb`。
- 隐藏桌面 `python tools/ipad_bench.py <新目录>` 实测自动推荐本机 Wi-Fi 地址，测试进程只绑定回环，私有配置。模拟客户端通过首次扫码界面、状态栏显隐、两次编译刷新、跨文件和地址隔离、同一文稿重启服务复用配对、双向定位、批注副本、仅显示 PDF、忘记及临时密钥、退出释放端口。前端桥接、Companion 19 项和 4 条额外 PASS、97 个共享 RPC 名称、保存与改稿 25 项均通过。未验证相机识别、真实 iPad 上钥匙串重连、Pencil 及外接键盘。
- 确认日用版已退出后，将旧版 347 个文件与上一版便携包逐项核对，再在 D 盘暂存新版并替换程序、前端、启动脚本和说明。安装目录 `<安装目录>` 和回退目录 `<安装目录>\validation\pre-quickconnect-20261214` 分别与对应便携包的 347 个文件逐项核对 SHA-256，均包含 342 个 dist 文件。保留用户配置、原快捷方式与更早的备份，未启动日用配置。

## 2026-12-14 Windows 对接 TeXline Remote 2.0.1 Build 3（已安装）

- 交接包 `TeXline-Windows-iPad-2.0.1-3.zip` 通过包内校验，按 `Merge/files.tsv` 核对本次工作区，8 个 BASE 和 1 个 NEW，无分叉。隔离运行原包后再合并三组改动。保留 Windows 既有光学刷新、灯箱、指哪引哪、双窗和外部改稿处理，未替换 Swift 工程。没有电脑间同步。
- [使用与真机验收](IPAD_REMOTE.md)。仅 WebView2 编辑器提供「视图 → iPad 联动」和命令面板入口，无常驻图标。选择主文件与网卡后才创建 Node 24 进程。限定单个本机私网 IPv4 或回环地址，使用稳定端口 17921 以匹配 Build 3 的离线目标身份，每次启动换密钥。用户主动显示本地二维码或复制链接。面板关闭可继续共享，显式停止或退出会关闭管道并回收所属 Job。联动共享项目目录的读写和编译权限，HTTP/WS 明文，仅用于可信网络和可信项目。Node、TeX 和 iPad 客户端需另备。
- [原生控制](../native/src/ipad_companion.h) 与 [Windows 管道](../apple/companion/windows.mjs) 复用 [共享服务](../apple/companion/server.mjs)。Windows 仅本地调用 `ipad.control`。电脑显示模式把呈现、高亮送入原生 PDF 窗，反向坐标经 SyncTeX 交给活跃源码端。勾选「iPad 写稿」后可以最小化编辑器。未改写用户的同步目录发布策略。
- 原包在本机 TeX Live 2023 反向定位失败，GBK 中文目录按 UTF-8 解码后触发工作区越界。现按整段输出解码，核对 SyncTeX 报告的 Output 和请求 PDF，再校验 Input 位于工作区且存在。已增加 NTFS 目录联接、备用数据流、文件占用和上传摘要验证。批注只创建副本，收件箱按内容校验重试。
- 隔离副本用 Node 24.14、`npm ci`、`npm run build` 后执行 `build_native.py` 的独立副本，仅将 WSL 临时目录名替换为本轮唯一名字，MXE 编译通过。EXE 为 5,958,436 字节，SHA-256 为 `23671cd943a8a99a1e532ba7519ea82095400fa282741373fe6f34ea142dbacf`。完整便携 ZIP 含 349 项，额外带交接包 Example 样稿，SHA-256 为 `73e8a17c11fc5cec9042045ea64a5f5863dd8fa346e079665dbb824b89b7a961`。
- 自动化。隐藏桌面运行 `node apple/tools/test_bridge.mjs` 通过，`node apple/tools/test_companion_e2e.mjs` 19 项通过，另有独立显示与连续刷新、直接打开 PDF、远程批注、离线收件箱 4 条 PASS，无跳过。使用真实 pdflatex、BibTeX、SyncTeX。静态脚本 `python apple/tools/verify_rpc_parity.py` 核对 97 个共享方法名和 1 个 Windows 专有控制方法，未验证 macOS 运行行为。
- Windows 实机自动化。运行 `python tools/ipad_bench.py <新建测试目录>`，脚本仅在新建的发布副本替换验证模块并接入模拟客户端，私有配置与隐藏桌面。真实 Win32、WebView2、Node、NTFS 与 TeX，回环地址，合成样稿。验证空闲控件隐藏、配对轮换、二维码生成收起、文件占用拒写、两次 Windows 编译通知、模拟保存编译、两类副本内容、PDF 窗渲染与正反向路由、仅显示 PDF、停止与退出释放端口。上传测试用不同字节的合成 PDF，未测试真实 Pencil 笔迹。
- Windows 回归。隔离 `STABILITY_MODE.json` 25/25，覆盖外部冲突、异步保存、撤销、切换和合成输入法事件。`tools/recovery_bench.py` 首轮窗口探针在第 45 秒结束，窗口就绪标记晚约 2 秒。仅在临时测试副本把探针等待上限改为 120 秒，原断言复测全部通过，准备 4 项、恢复 10 项、双窗移出屏幕后恢复 5 项。
- 确认日用版已退出后，在 D 盘暂存并核验，再更新至 `<安装目录>\TeXline.exe`。通过同卷文件替换切换主程序，已按便携包逐项校验 347 个安装文件的 SHA-256，包含 342 个 dist 文件、主程序、原有同版本加载器、两个 Companion 脚本和使用说明。未安装样稿，保留原快捷方式和用户配置。旧版主程序、加载器和 336 个 dist 文件已校验并保留在 `<安装目录>\validation\pre-ipad-2.0.1-3-20261214`。
- 未验证项目包括物理局域网与防火墙、相机扫码唤起、Apple Pencil 真笔迹和 PDFKit 显示、外接键盘、真机断线与离线重启及确认同步、物理多屏与前台输入法。安装后未启动日用配置。

## 2026-12-13 2.0.1 编译后光学刷新、0ms 灯箱双模态对比（硫酸纸叠影 + 光学卷帘）与 PDF「指哪引哪」（已安装）

新增三项紧耦合的 PDF ↔ 源码交互能力并完成一轮工作室级前端视觉打磨，同步覆盖独立双窗 PDF 与单窗分栏 PDF，严格保持零常驻轮询、100% 原始 TeX 字体渲染与单步可撤销编辑：

- **编译后光学揭示、边缘光针与大面积重排感知（[pdfOpticalStage.ts](../src/pdf/pdfOpticalStage.ts)、[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[theme.css](../src/styles/theme.css)）：**
  - 同文件重编重载时按页保留上一版离屏位图快照（LRU 上限 10 页，不阻塞主渲染），经 480px 降采样亮度差分（行像素阈值 ≥ 2，支持单个数学上标或符号变动识别）精准区分局部微调与大面积重排（如插图引发的纵向大位移与换页溢出）；
  - 局部改动时以 `440ms` 钴蓝银光学细丝揭示新页，改动处改用 **2px 纸面边缘光针 + 无硬边羽化柔光**（`.pdf-diff-bloom`，彻底去除生硬平涂蓝框）；遇到大面积重排（纵向覆盖 > 36% 或跨页重排 > 30%）时自动抑制大蓝块，仅在重排起点绘制一条渐隐的 2px 水平光学基准线（`.pdf-reflow-horizon`），并轻弹 `2.2s` 自动淡出的 `版面重排 · +1 页` 微胶囊（点击可直达 0ms 光学卷帘）；无视觉变化时走 `300ms` 极轻微光，开启减弱动效时自动跳过。
- **0ms 灯箱瞬闪、硫酸纸叠影与可拖拽光学卷帘（[pdfOpticalStage.ts](../src/pdf/pdfOpticalStage.ts)、[pointToCiteUi.ts](../src/pdf/pointToCiteUi.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[embeddedPdfPane.ts](../src/ui/embeddedPdfPane.ts)）：**
  - 按住 `B` 或 `\` 零延迟瞬切上一版编译画面（左上角液态玻璃胶囊标注页数增减），松手即回当前版；按 `Shift+B` 或在 PDF「查看」菜单开启「灯箱对比」：局部改动默认进入**硫酸纸追踪叠影**（未改动正文柔化为浅银灰 `rgb(146,146,146)`，删去染朱红、新增染钴蓝，夜间纸色 `tint-night` 取消反色滤镜直接在 `#11141b` 暗纸绘制），大面积重排自动切入**0ms 可拖拽光学卷帘分屏**（左侧旧版、右侧新版，带磨砂玻璃 `‹ ›` 拖拽手柄），左上角 `[ 叠影 | 卷帘 ]` 分段胶囊支持随时一键互切（单窗下严格隔离 CodeMirror 与输入框焦点；独立 PDF 窗胶囊固定于 44px 玻璃顶栏下方，实测 `top = 51px`）。
- **PDF「指哪引哪」（[pointToCite.ts](../src/pdf/pointToCite.ts)、[pointToCiteUi.ts](../src/pdf/pointToCiteUi.ts)、[pdfLinkPreview.ts](../src/pdf/pdfLinkPreview.ts)、[latexEditor.ts](../src/editor/latexEditor.ts)、[main.ts](../src/main.ts)、[tex_engine.cpp](../native/src/tex_engine.cpp)）：**
  - 原生层新增异步 RPC `tex.readAuxLabels`（选取最新 `<stem>.aux` 并递归安全读取 `\@input{}`，拦截重解析点与路径逃逸）及不夺取焦点的跨窗通道 `window.editorPointToCite` / `window.pdfCiteResult`；
  - 支持 `Ctrl+Shift+点击`、「指向引用」点选模式（`Ctrl+Alt+R` / PDF `···` 菜单）与划词浮层「引用」三种入口，联立超链接锚点、`.aux` `\newlabel` 与 SyncTeX 源码环境（免疫嵌套 `cases`/矩阵内部 `\\` 换行）；自动插入 `\eqref{...}` / `\cref{...}` / `\ref{...}` 或在已有 `\ref{...}` 内追加 `, key`，以单一可撤销事务写入编辑器并呈现通透底边钴蓝光晕（`.cm-cite-flash`）；PDF 端配双环光学对焦涟漪、双层排版确认胶囊（轻图标 + 等宽语法令牌）与高透多行候选弹层（支持数字键 `1`–`9` 与方向键，打开时自动清理旧提示）。
- **验收、安装与体积：**
  - 核心单测 `verify_pdf_features.mjs` 172 项断言通过；前端 `npm run build`（`tsc --noEmit && vite build`）与原生 `python build_native.py` 零警告；改动 UI 文件零中文句号。
  - 在独立副本、私有 `--user-data-dir` 与隔离隐藏桌面运行 `OPTICAL_CITE_MODE` 端到端实测（含 0ms 光学卷帘分屏拖拽定位、亮/暗硫酸纸叠影、键盘焦点隔离、单/双窗指向引用、多行 `align` 候选弹层、一步撤销与跨窗英文同步），**19/19 项断言全部通过**（`allPassed = true`），并逐帧目检局部边缘光针、插图换页 2px 水平基准线、光学卷帘、硫酸纸叠影与双层引用提示截图。隐藏桌面未替代物理鼠标手感、真实输入法、前台 DWM 合成与双屏交互。
  - 确认无运行中实例后原子安装至 `<安装目录>\TeXline.exe`（5,831,945 字节，SHA-256 `46C5A7E94652370AC150F49D9922AC59574B93D458CD832F73C9E1BE5F6766E4`，`WebView2Loader.dll` 与 336 份 `dist/` 资源逐文件 SHA-256 校验一致，未新增快捷方式；回退快照保存于 `<安装目录>\validation\v202-optical-cite-20261213-2316\installed-before`；项目目录实测 **0.438 GB**）。

## 2026-12-12 2.0.1 保存、草稿恢复与多文件扫描

- 旧版 2.0.0 加入新用例后复现三个失败项 `queuedAcrossTabs`、`saveAsOpenTab`、`imeTabIsolation`。2.0.1 标准包和完整包分别通过 25 项保存与同步检查。单独加载审阅测试入口，验证接受、拒绝、全部接受、批量拒绝与撤销、外部版本确认。
- 两包各用同一私有 WebView2 用户目录启动两次。第一次绕过正常关闭清理，第二次打开已被外部修改的文件，再从提示恢复 3 份草稿，含清空正文和未命名稿。各通过 19 项断言，包含 100 轮切换、保存、修改、撤销，章节与主文档变化后的索引刷新，源码窗和 PDF 窗移出屏幕后接收 WM_DISPLAYCHANGE 的找回测试。
- 草稿使用本机 WebView2 的 IndexedDB，正文不另行加密。停笔 750 ms 或持续编辑约 3 s 后安排写入，异常退出时可能缺失尚未提交的输入。草稿仅恢复为独立副本。
- 两包分别通过 6 组原门槛压测。15 章书稿和 1,500 条文献的重复扫描，第一轮仅合并文件查询时分别为 24.9、34.3 ms，最终版加入解析结果复用后分别为 24.0、18.3 ms（门槛 < 25 ms）。单轮测量，不保证每次达标。
- 构建依次运行 npm run build、python build_native.py、python tools/package_portable.py。私有副本验证使用 tools/recovery_bench.py 与 tools/stress_bench.py，须分别传入独立的可执行副本和新输出目录。所有运行使用隐藏桌面和私有用户目录。输入法事件与显示器布局改变采用模拟，未覆盖真实中文输入法、物理鼠标、前台 DWM、双屏热插拔、实际断电或连续多天运行。
- 标准包 7,764,339 字节，325 个文件，SHA-256 C433EEAE7063CB41A5AE854623FC548FE09E7C7559A87A898A1A734AC5852BEB。完整包 26,383,820 字节，337 个文件，SHA-256 A2BC58D660D1CC071CE618FEB3936E3B6BC80EDDF1E66EB10EE16C85F9077CAB。逐文件比对仅相差引导标记和 12 段视频，中英文引导验证无缺失资源与外部请求。
- 确认无运行中实例后更新本机完整包，保留旧版于 validation/v201-recovery-20261212-202548/installed-before。已核对 DLL、335 个 dist 文件和 TeXline.exe，EXE SHA-256 为 7C177B21C99BC956AA0D72D38CCAD661834D0E42ADD11F35CC94EB409F3A2B7C。

## 2026-12-12 2.0.0 便携包与官网演示

- `npm run build`、`python build_native.py` 和 `python tools/package_portable.py <新目录>` 依次通过。两个 ZIP 共享同一个 `TeXline.exe`（SHA-256 `002F73DAF7FBBB2396C824D4661CB84092E67ECEA961F34FC8AF7C10A6F6D743`）。这里只发布便携包，保留上次安装的本机版本。
- 标准包 7,759,278 字节，解压 15,756,668 字节、325 个文件，SHA-256 `66A737C20A78C9C48F56759BF6CFCDB486A2658132A2928A4715C731F1BDE59F`。完整包 26,378,759 字节，解压 34,494,071 字节、337 个文件，SHA-256 `FB66B07CED301D775754B469C1F87EC2AF79D62F45E60E6D5C85576E12BFE6D3`。两者仅相差 12 个引导 MP4 和标准包入口 HTML 的静态引导标记。
- 两包在独立副本、私有用户目录和隐藏桌面上分别通过保存与同步 21 项检查。用隔离浏览器载入两个包的引导模块，检查中英文各六个媒体页和设置页。标准包读取 1920 × 1080 本地图，无媒体缺失和外部请求。完整包读取全部 12 段视频。
- 压测 6 组中 5 组通过。15 章书稿缓存复读要求低于 25 ms（`src/verifySuite.ts`），标准包 62.3、44.5、36.9 ms，完整包 41.7 ms，同机本轮修改前的构建 49.5 ms。该耗时未达标，测试门槛未调整。本轮未验证真实输入法、物理鼠标、前台 DWM 和双屏。

## 2026-12-12 2.0.0 保存、撤销和外部改稿可靠性（已安装）

- 保存点使用 CodeMirror 的不可变正文快照，版本号继续用于识别过期操作。撤销和重做回到磁盘内容时清除未保存标记。仅更新保存点不再触发正文变化或让 PDF 显示过期。
- 连续保存按请求顺序写入，每次使用按键时的正文和上次成功写入后的 SHA-256。写入期间的新输入保持未保存。另存为选回原路径时沿用原文件的校验值，写入失败保留草稿。切换标签后，保存回执只更新对应稿件，暂停输入触发的编译不会转到其他稿件。
- 外部改动提示绑定磁盘版本。读取失败保留提示，版本再次变化要求重新核对。外部文件复原或与本地内容一致时清除过期冲突。保留本地、采用磁盘和合并都以实际磁盘内容为保存点。晚到的读取结果不会回滚刚完成的保存，重新加载期间有新输入会中止加载。
- 在空白验证目录写入 `STABILITY_MODE.json`（内容 `{}`）可通过 `--verify-dir` 运行 `src/verifySuite.ts` 保存与同步专项，输出 `stability-report.json`。本次使用独立副本、私有 `--user-data-dir` 和隐藏桌面，使用真实文件读写并控制事件与回执顺序，另模拟读写失败与另存为选路。相同 21 项用例旧版通过 3 项，新版通过 21 项。复测接受、拒绝、全部接受、脱锚建议、撤销重做和外部差异清理通过。
- `python -X utf8 tools/stress_bench.py` 使用独立副本和全新输出目录，6 组压力测试全部通过。49,531 行、8,183,840 字符的样稿加载用时 277.9 ms，50 次正文编辑 P95 为 4.2 ms，150 页 PDF 跳页、缩放、重载通过。本次未运行全量 UI 套件，未覆盖真实输入法、物理鼠标、前台 DWM 和双屏。
- `npm run build` 与 `python build_native.py` 通过。已更新 `D:\TeXworks-Research\TeXline.exe`，SHA-256 为 `122F5A6A2CE6D7CBC86F21A066DBC5EF0C0A6CB40A81F6BC872CDC3516948683`，加载器及 335 份 `dist/` 资源与构建逐项一致。对照报告、压力测试和 `installed-before` 回退副本位于 `D:\TeXworks-Research\validation\v200-stability-20261212-175541\`。

## 2026-12-11 2.0.0 审阅差异清理修复（已安装）

- 接受、拒绝和全部接受现在同步更新待审卡片、行内标记和状态计数，再保存修订记录。全部拒绝处理当前文件中已失去锚点的建议，并保留一步撤销。全部接受遇到失去锚点的建议时提示逐条核对，正文保持原样。
- 外部同步的差异审阅应用后清理状态栏入口，包含全部保留且正文无变化的情况。
- 使用独立副本、私有用户目录和隐藏桌面对照验证。旧版在模拟修订记录写盘延迟时三个按钮均残留卡片，全部拒绝漏掉脱锚建议，外部全部保留后入口残留。修复版通过三个按钮的立即清理、持久化及撤销／重做检查，也通过脱锚保护和外部全部保留检查。本轮运行定向回归，物理鼠标、真实输入法、前台 DWM 与双屏未覆盖。
- `npm run build` 与 `python build_native.py` 通过。已更新 `D:\TeXworks-Research\TeXline.exe`，SHA-256 为 `6C5D99E939811789E54C64D905A38A359029B08CB453D2E28B6F707597DD32BD`，335 份 `dist/` 资源与构建逐项一致。回退文件及前后对照报告位于 `D:\TeXworks-Research\validation\v200-diff-20261211-230035\`。

## 2026-12-11 2.0.0 正式版（零中文残留 1080p 中英实录引导动画重录与同步替换，已安装）

基于 `6733be8` 全应用英文化后的 `release/TeXline-v2.exe`，在隔离隐藏桌面重新录制中英文全部 56 张高 DPI 原始关键帧，目检确认英文固定查阅栏、外部合并、表格工坊、Beamer 总览与暗色扩展全部零中文残留后，重合成并同步替换了网页（`website/assets/media/`）与 App 入门指南（`public/onboarding/`）全部 1080p 30fps H.264 MP4 及配套 WebP 封面图：

- **成片核验与双端差异化（`public/onboarding/demo_*.mp4`、`website/assets/media/demo_*.mp4`）：**
  - 全部 12 支 App 引导视频（17.87 MB）与 12 支官网视频（14.56 MB）统一为 `1920×1080` 30fps High Profile CRF 15 BT.709 faststart 编码；App 第 6 步「专注与扩展」`demo_focus_{en,zh}.mp4` 完整呈现 `F11` 微暖纸面 → 顶部悬停折射岛 → 冷调暗色双页与按需扩展链路，官网专注区 `demo_focus_{en,zh}.mp4` 保持纯粹微暖纸面。
  - 从成片 MP4 中抽帧实测英文固定查阅（`Ref · ... / Source / Close` 单行对齐）、外部合并（`Merge Changes`）、表格工坊（`Table`）、Beamer 总览（`Slide Overview (4)`）与暗色扩展页，确认无任何中文泄漏。
- **构建、原子安装与体积：** 经 `npm run build`（`tsc --noEmit && vite build` 零警告）与 `python build_native.py` 重编同步，确认本机无运行中 `TeXline.exe` 后已原子安装至 `D:\TeXworks-Research\TeXline.exe`（5,812,101 字节，SHA-256 `F01E48C09AC70A1A9D10C0E4EB0077E2BC98E9382BC3FE9C3566529EB388A5EA`，335 份 `dist/` 资源逐文件 SHA-256 校验一致，未新增快捷方式；回退备份保留于 `D:\TeXworks-Research\validation\v222-ob-en-clean-20261211-170818\installed-before`；项目目录实测 **0.297 GB**，官网静态目录 21.51 MB）。本次仅替换媒体资产并重编安装，未复跑 25 项完整功能回归；隐藏桌面实录未替代物理鼠标悬停、真实输入法与前台 DWM 实机体验。

## 2026-12-11 2.0.0 正式版（全应用英文化零中文泄漏 + 固定查阅单行排版 + 极简入门指南，已安装）

系统排查并修复英文界面下散落在各工作台、弹窗、补全引擎、状态栏和原生对话框里的中文残留，同时按「少写字、让界面说话」原则进一步极简化入门指南文案：

- **全仓英文化补齐与动态切换同步（[i18n.ts](../src/ui/i18n.ts)、[main.ts](../src/main.ts)、[pinnedRefPanel.ts](../src/features/article/pinnedRefPanel.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[embeddedPdfPane.ts](../src/ui/embeddedPdfPane.ts)、[main.cpp](../native/src/main.cpp)、[extra_ops.cpp](../native/src/extra_ops.cpp) 等 28 个文件）：**
  - 在 `i18n.ts` 新增 `isEnUi()` / `L(zh, en)` 并在 `main.ts` 切换语言时同步更新 `document.documentElement.lang`、固定查阅栏、底栏状态历史消息（`setStatus`）、行号、字数徽章、隐藏状态按钮与审阅标签，消除切换语言后旧中文文本滞留；
  - 完整本地化全部懒加载模块与扩展：Beamer 模式与逐步动画工作台（`beamerMode.ts` / `beamerParser.ts` / `overlayWorkbench.ts`）、可视化对象工作台（`tableEditor.ts` / `formulaEditor.ts` / `figureLayout.ts` / `tikzWorkbench.ts`）、协作与管理弹窗（`gitModal.ts` / `bibModal.ts` / `latexdiffModal.ts` / `envDiagModal.ts` / `projectFilesModal.ts` / `templatesModal.ts` / `collabDrawer.ts`）、稿件检查与文章结构（`preflightAnalyzer.ts` / `articleManager.ts` / `latexEditor.ts` / `annotationManager.ts`）、智能补全与代码片段（`completionEngine.ts` / `snippetModal.ts` / `snippetPacks.ts` / `customCommandsModal.ts` / `wordCount.ts`）以及原生 Win32 文件/目录选择器、PDF 窗标题与 `latexdiff` 报错（`main.cpp` / `extra_ops.cpp`）；
  - 修复固定查阅栏在英文模式下仍显示中文且「转到源码 / 关闭」折成两行的问题：英文改为 `Ref · ...` 与 `Source / Close`，并加 `white-space: nowrap; flex-shrink: 0` 保证单行对齐（实测按钮高度 `24px`）。
- **入门指南极简化与术语修正（[onboardingModal.ts](../src/ui/onboardingModal.ts)）：**
  - 尾页标签由「快速起步」改为「快速开始」，彻底移除 1–6 页副标题说明段落与尾页底部重复标题/副标题，第 1–6 页仅保留单行短标题配 1080p 演示视频，第 7 页由布局与外观缩略卡直接表达。
- **验收、安装与体积：** 经静态全仓中文泄漏/中文句号扫描（UI 零中文句号）与 150% DPI 隔离隐藏桌面 **25 项完整回归**（含新增 `englishUiZeroLeak` 回归守卫：`allEnglishCleanOk = true`、`chromeNoCjk = true`、`pinEnOk = true`、`pinJumpHeightPx = pinCloseHeightPx = 24`、`settingsEnNoCjk = true`、`obEnNoCjk = true`，以及表格/公式/多图/Git/文献/模板/项目文件/环境诊断/修订对比/代码片段 10 个懒加载弹窗全部 `ok: true, leak: ""`；`onboardingGuide` 中 `setupTabRenamedOk = true`、`noSecondaryBodyOk = true`；其余 24 项回归全部通过，并目检中英引导、暗色尾页、英文固定查阅与英文扩展设置截图；隐藏桌面未替代物理鼠标、真实输入法、前台 DWM 合成与系统原生文件弹窗实机交互）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（5,812,101 字节，SHA-256 `8A8F2B8534CD9BB623039ECA09B263352630035C96EA787E67CA9AD6C89BA18F`，335 份 `dist/` 资源逐文件 SHA-256 校验一致，未新增快捷方式；回退备份保留于 `D:\TeXworks-Research\validation\v222-i18n-20261211-165427\installed-before`；项目目录实测 **0.286 GB**）。

## 2026-12-11 2.0.0 正式版（6+1 步动态实录入门指南 + 现代化动效交互 + 工作台细节修复，已安装）

全面翻新首次进入与菜单「入门指南」，以 2.0.0 真机隔离隐藏桌面实录的 12 份 24-bit 高帧率动态 WebP 取代旧版静态配图，同步重构引导弹窗动效与地道中英双语文案，并顺手修复实拍暴露的三处界面细节：

- **6+1 步跨学科实录动态指南与地道双语文案（[onboardingModal.ts](../src/ui/onboardingModal.ts)、[theme.css](../src/styles/theme.css)、[main.ts](../src/main.ts)、`public/onboarding/demo_*.mp4`）：**
  - 按「写作与预览 → AI 助手 → 云盘与协作 → 表格与多图 → 幻灯片 → 专注与扩展 → 快速起步」顺序重构叙事，彻底重写中英文案去除机翻感（中文零句号、零角落备注）；
  - 6 组动图已全面升级为 `website/assets/media/` 的 1920×1080 30fps H.264 高清 MP4 与配套 1080p 封面图（12 支 MP4 + 12 张 `_poster.webp`，经 `<video autoplay loop muted playsinline>` 无缝循环播放并自动适配 `reduceMotion`），清理旧版动图与静态图；完整演示对称双悬浮单窗与独立双窗切换、`\eqref` 悬停公式预览、真实 PDF 定理裁片固定查阅与公式 2.5× 放大镜、AI 助手直连 CLI 并安全送入行内红绿修订接受、云盘同步/逐块合并/`latexdiff` 红蓝稿与 PDF 批注、考古三线表工作台实时编辑应用、天体物理 JWST Beamer 换页与总览网格、以及 `F11` 微暖纸面零控件专注模式到冷调暗色与按需扩展的完整链路；
  - **现代化动效与交互收尾：** 顶部导航栏与中英切换均升级为滑动玻璃滑块（`.ob-tab-thumb` / `.ob-lang-thumb`），舞台背景按场景氛围平滑变调（冷银、钴蓝、石青、米白、深空黑、微暖纸、暗墨），切页采用带方向深度位移的柔和过渡并从第 1 帧重播视频；尾页「快速起步」提供双窗/单窗、冷白/暗色实时预览微选（切回浅色时自动回退未预启用的外观扩展，不留脏配置）与静默本机工具链就绪显示，全面适配浅/暗双主题与 `reduceMotion`。
- **实拍顺带修复的三处产品 UI 细节（[theme.css](../src/styles/theme.css)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[annotationManager.ts](../src/features/annotations/annotationManager.ts)）：**
  - 修复 Beamer「幻灯片总览」网格缺少 `align-content: start` 导致缩略图卡片被纵向拉伸为空白长条的问题；
  - 修复表格工作台在 `< 720 CSS px` 窄窗堆叠时右侧 `.workbench-inspector` 保留写死 `width: 292px` 以及表格网格被下方预览压缩的问题；
  - 独立 PDF 窗切语言同步更新 `document.documentElement.lang`，使英文界面下的 PDF 批注弹窗完整呈现英文标签（`Add Note / Close / Save`）。
- **验收、安装与体积：** 已替换为 1080p MP4 版并完成前后端零警告编译与原子安装（`TeXline.exe` 5,810,515 字节，SHA-256 `5D83F70325B5A3CEFB9E9D1CD3966FE592662D9187E78C0ED3E894DA7C871713`，335 份 `dist/` 资源逐文件校验一致，未新增快捷方式；回退备份保留于 `D:\TeXworks-Research\validation\v221-ob1080p-20261211-152848\installed-before`；项目目录实测 **0.241 GB**）。此前 `dd1e4cd` 已通过 24 项隐藏桌面回归与 6 维度 5 万行压测，本次替换高清媒体后按指令直接编译安装未复跑回归。

## 2026-12-11 2.0.0 正式版（双窗默认 + 对称双纸页空间单窗 + GPT 深度审计，已安装）

新增可选「双窗独立 / 单窗分栏」布局切换（默认保持「双窗独立」，零常驻加载负担），按 Apple 空间层级哲学将单窗打磨为「对称双悬浮纸页（Twin Floating Folios）」架构，并经 GPT（`gpt-6.2-astra` `xhigh` 只读深度审计）检出 16 项 P0 与 3 项 P1 后全量收口：

- **默认双窗零负担与原生代际安全通道（[main.cpp](../native/src/main.cpp)、[nativeBridge.ts](../src/bridge/nativeBridge.ts)、[embeddedPdfPane.ts](../src/ui/embeddedPdfPane.ts)）：**
  - 默认 `windowLayoutMode: 'dual'`，`embeddedPdfPane.ts`（gzip 10.03 KB）与 PDF.js 渲染链路完全独立分包按需懒加载，双窗模式下零加载、零内存占用；
  - 原生层新增 `window.closePdf`、`window.requestLayoutMode`、`window.getBounds` 工作区矩形回传及 `pdf.watch` 目标窗口严格归属路由（`toEditor == g_app.pdfWatcherTargetsEditor`，杜绝单窗切回双窗时误停独立 PDF 窗监听）；为 `WindowSlot` 引入 `generation` 单调代际号，确保独立 PDF 窗销毁重建时旧异步 RPC/队列与窗口状态（全屏/还原坐标）完全隔离；`settings.save` 仅向对端窗口广播变更字段增量，消除跨窗陈旧配置回写。
- **对称双悬浮纸页单窗架构（[theme.css](../src/styles/theme.css)、[main.ts](../src/main.ts)、[settingsModal.ts](../src/ui/settingsModal.ts)、[pdfViewer.ts](../src/pdf/pdfViewer.ts)）：**
  - **精确 50/50 等宽等高与四角全圆角：** 单窗下全窗共处连续冷白/深黑工作室底面（亮色 `#edeff3` / 暗色 `#0c0e12`，适配全部 6 套色板），顶栏与底栏融于底面且仅保留一条通透顶栏；左侧源码卡与右侧 PDF 纸页卡默认 **50% / 50% 精确等宽、等高、统一 `14px` 四角全圆角**及一致的环境阴影与高光描边，细长 `6px` 内部滚动条收入各自圆角卡内，`fitWidth` 贴边铺满右卡（含窄栏容器查询），代码卡底缘新增 `18px` 柔和渐隐；
  - **呼吸分隔通道与零顶栏液态玻璃控制岛：** 左右双卡间保留 `10px` 呼吸通道，悬停/拖动浮现磨砂胶囊拉条（支持 `28%–74%` 拖拽、`lostpointercapture` 清理与双击回弹 `50% / 50%`）；右侧 PDF 零重复顶栏，操控收束至底部居中 Snell 折射液态玻璃控制岛（窄栏自动折叠增减键、`←` 链接历史返回、页码、缩放、PDF 查找、2.5× 矢量放大镜、5 纸色/视图、框选与导出批注、同步目录源切换/发布及一键切回双窗），并支持 `Ctrl+F` / `Ctrl+±/0` / `Esc` 聚焦键位；
  - **GPT 深度审计全量收口（16 P0 + 3 P1）：** 恢复双窗默认 DOM 父级与查找条定位消除与顶栏重叠；新增 `layoutSwitchSeq` 串行化高频切模式/切标签/编译竞态；自动静默编译（`onSave`/`onPause`）同步刷新可见单窗 PDF；路径切换加载失败先清空旧页防止与新批注错配；`Focus` 退出重同步当前标签 PDF、`另存为`/`新建空白` 及时清理状态；修订稿返回正文恢复原 PDF 监听与同步元数据；批注生成/视图切换增加代际快照防异步串台；Beamer 退出按钮同步恢复单窗分栏；单窗内浮层/链接预览/选区胶囊改用 `.emb-pdf-stage` 局部坐标消除动画期位移；缩放重建页面后重绘批注徽章；框选批注改用指针捕获并加放大镜代际守卫；SyncTeX 正反向跳转增加文档代际与打开结果校验；切入单窗自动展宽按真实 `devicePixelRatio` 换算像素。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,810,515 字节，SHA-256 `371E8F7BB73E38AC03E3BB82E1750A44A40C75D192B07C8F00A3FB1AF07CAB22`，321 份 `dist/` 资源逐文件校验一致，前后端编译零警告，中文 UI 零句号）在 150% DPI 隔离隐藏桌面通过：
  - **6 维度书稿级压测（`allPassed = true`，耗时 5.3s）：** 49,531 行 / 8.18 MB 书稿加载 `303.1ms`、正文敲击 `p95 = 3.7ms`、公式内敲击 `p95 = 0.9ms`；2.1 万字单行 `p95 = 2.8ms`；虚拟侧栏 2500 标签渲染 `1.0ms`（活跃按钮恒定 35）；16 文件书稿温扫描 `14.4ms`；5 万行全部替换 `21.1ms` / 撤销 `6.6ms`；150 页独立 PDF 窗跳 150 页 `40.6ms`、双缓冲重载 `119.1ms`、活跃画布封顶 16 页（落稳 3 页）；
  - **24 项隐藏桌面全量回归：** `v220WindowLayoutModes` 全部断言通过（`allWindowLayoutOk = true`、`edWidthPx = embWidthPx = 431`、`edHeightPx = embHeightPx = 479`、`twinTopAlignedOk = true`、`twinBottomAlignedOk = true`、`twinEqualWidthOk = true`、`twinRadiusMatchOk = true`、`embPageFlushTopOk = true`、`pointerDragResetOk = true`、`dualFindBarNonOverlapOk = true`、`embeddedSyncOk = true`、`focusCoexistOk = true`、`switchBackDualOk = true`），并逐张目检浅色两栏、宽屏三栏、暗色、设置页及双窗独立模式截图（隐藏桌面未替代物理鼠标拖拽手感、真实输入法、前台 DWM 合成与多屏实测）。
  - 已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\TeXline.exe.bak` 与 `dist.bak`，未新增快捷方式）；项目目录实测 **0.185 GB**。

## 2026-12-11 2.0.0 正式版（云端同步协作工作流 + 零污染私有缓存 + SSH 远程编译扩展 + GPT 深度审计，已安装）

面向 Dropbox / OneDrive / iCloud / Google Drive / 坚果云 / Syncthing 等云端同步协作场景，完整重构同步盘本地预览、一键发布、冲突合并与远程编译链路，并经 GPT（`gpt-6.2-astra` `xhigh` 只读全量对抗审计）检出实锤缺陷后全量收口：

- **真·零污染本机私有构建缓存与精准云盘识别（[tex_engine.cpp](../native/src/tex_engine.cpp)、[extra_ops.cpp](../native/src/extra_ops.cpp)、[main.cpp](../native/src/main.cpp)）：**
  - 读取本机 `%LOCALAPPDATA%\Dropbox\info.json` / `%APPDATA%\Dropbox\info.json`（个人/团队双账户）、`OneDriveConsumer`/`OneDriveCommercial`/`OneDrive` 环境变量、常见云盘目录段与用户手动标记目录（`syncCustomDirs`）；
  - 命中同步目录后，普通编译、临时编译、格式化、`latexdiff` 与快照对比全部隔离至 `userDataDir\build-cache\<hash>\`，同步盘内零 `.texline-cache`、零 `.aux`/`.log` 写入；同时支持子目录 `\include{sub/ch}` 预建、Biber 私有 `.bcf` 路径直传、Windows 云盘按需文件占位符重解析点（`IO_REPARSE_TAG_CLOUD*`）识别放行（继续拦截符号链接与目录联接）以及私有缓存正斜杠路径防 pdfTeX 宏误解析；
  - 将冲突归档（`archived-conflicts/`）与上次发布快照（`last-published/`）独立存入持久化 `userDataDir\sync-history\<hash>\`，`清理缓存` 仅清一次性构建产物不毁历史记录。
- **零重编一键发布、极简云标、按项目记忆与发布前护栏（[main.ts](../src/main.ts)、[icons.ts](../src/ui/icons.ts)、[latexdiffModal.ts](../src/features/collaboration/latexdiffModal.ts)）：**
  - 默认「仅本机预览」，不扰动同步盘；改稿满意后按 `Ctrl+Shift+T`、点击底栏静默 `待发布` 或右键 `▶` 即可零重编原子发布已编译 PDF 到同步目录（默认仅发布 `.pdf`，可选连带 `.synctex.gz`），同时按构建时源码快照落盘「上次发布」基准并在 `latexdiff` 弹窗提供「上次发布」一键红蓝修订对比与发布 `*_diff.pdf`；
  - 切至「编译并写回同步目录」时，`▶` 编译键与专注岛编译键自动切换为克制 `14×14` 云标样式；禁止自动写回编译失败的半成品 PDF；发布前存在报错、未解析引用 `[?]` 或源码未重编时弹出紧凑「发布前检查」确认；按项目持久化策略并在多标签页与另存为间实时同步。
- **同步盘冲突副本自动接管、写入防抖与安全保存（[main.cpp](../native/src/main.cpp)、[extra_ops.cpp](../native/src/extra_ops.cpp)、[main.ts](../src/main.ts)）：**
  - `ReadDirectoryChangesW` 零轮询监听支持同步盘 220ms 稳态等待、缓冲区溢出重扫与冲突副本实时发现（精准匹配 Dropbox `conflicted copy` / 中文 `冲突副本` / Syncthing `.sync-conflict-` 等后缀，排除普通标题误报），顶部横幅一键送入逐块合并，合并后按已审阅 SHA-256 校验归档至 `sync-history` 并安全移除副本；
  - `writeFileUtf8Atomic` 与 `copyFileAtomicWithRetry` 增加同步客户端短暂占锁退避重试，同时修复 `ReplaceFileW` Win32 错误码 `1177`/`1176` 下绝不误删唯一存活备份的保底恢复路径。
- **跟看合作者同步盘 PDF 与默认关闭的 SSH 远程编译扩展（[pdfWindow.ts](../src/ui/pdfWindow.ts)、[remoteCompileModal.ts](../src/features/extensions/remoteCompileModal.ts)、[extensionCatalog.ts](../src/features/extensions/extensionCatalog.ts)）：**
  - 新增独立 `pdfWatcher` 监测同步盘 PDF 外部更新并静默双缓冲热刷（关窗立即停止回收，编译中到达的更新延后重放不丢），PDF 窗 `···` 菜单支持按同步目录切换「本机预览版 / 同步目录版」与绑定同源发布；
  - 在 `设置 → 扩展` 新增默认关闭的「SSH 远程编译（云主机 / 实验室服务器）」，原生校验扩展启用开关与可信 System32 OpenSSH 路径、以纯 `ssh` 标准输入/输出流替代 `scp` 杜绝远端 Shell 注入与通配符展开、输出隔离在远端 `/tmp`、对 `latexmk` 强制 `-norc`，并支持点击停止键实时终止远端作业。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,806,655 字节，SHA-256 `2D10B429911A47E801403E9059EED98BC2FE036B226D101DAC066DC1D0833E7F`，320 份 `dist/` 资源逐文件 SHA-256 一致，前后端编译零警告，新增/改动中文 UI 零句号）在 150% DPI 隔离隐藏桌面通过：
  - **6 维度书稿级压测（`allPassed = true`，耗时 5.5s）：** 49,531 行 / 8.18 MB 书稿加载 `353.9ms`、正文敲击 `p95 = 4.0ms`、公式内敲击 `p95 = 0.8ms`；2.1 万字单行 `p95 = 2.3ms`；虚拟侧栏 2500 标签渲染 `1.1ms`（活跃按钮恒定 35）；16 文件书稿温扫描 `15.2ms`；5 万行全部替换 `21.7ms` / 撤销 `6.3ms`；150 页独立 PDF 窗跳 150 页 `39.5ms`、缩放 `32.3ms`、双缓冲重载 `110.5ms`、活跃画布封顶 16 页（落稳 3 页）；
  - **23 项隐藏桌面全量回归：** 含新增 `v210CloudSyncWorkflow` 全部 9 项断言（`allSyncWorkflowOk = true`、`zeroPollutionOk = true`、`privateSynctexOk = true`、`publishStatusVisibleOk = true`、`cloudBadgeOk = true`、`publishZeroRecompileOk = true`、`conflictCopyOk = true`、`diffIsolatedOk = true`、`remoteValidationOk = true`），以及 `allV200Ok = true`、`allPerfGuardsOk = true` 与云标/远程弹窗/PDF 窗实拍目检（隐藏桌面未替代真实 Dropbox/OneDrive 云同步客户端按需占位符实机拉取、真实远端 SSH 主机编译、物理鼠标/输入法与前台 DWM 体验）。
  - 已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v210-sync-20261211-124653\installed-before`，未新增快捷方式）；项目目录实测 **0.183 GB**。

## 2026-12-11 2.0.0 正式版（平衡默认 + 三项按需扩展 + GPT 审计验收，已安装）

在 2.0.0 流体动效与按需扩展架构基础上，回调过度精简的默认开关、补齐三项默认关闭的可拓展模块，并完成 GPT（`gpt-6.2-astra` `xhigh` 只读审计）与实拍目检全量收口：

- **默认开关回调与迁移（[nativeBridge.ts](../src/bridge/nativeBridge.ts)、[extensionCatalog.ts](../src/features/extensions/extensionCatalog.ts)、[main.ts](../src/main.ts)）：**
  - 恢复状态栏 `AI` 入口（`showStatusAi: true`）与 Beamer 自动幻灯片模式（`autoDetectSlides: true`）为默认开启，同步涵盖新配置、旧配置 `settingsSchemaVersion < 4` 增量迁移与 `恢复极简默认` 预设；其余低频辅助项继续保持默认关闭、零常驻开销。
- **三项默认关闭按需扩展（[customCommandsModal.ts](../src/features/extensions/customCommandsModal.ts)、[snippetPacks.ts](../src/features/extensions/snippetPacks.ts)、[appearanceThemes.ts](../src/features/extensions/appearanceThemes.ts)、[appearanceRuntime.ts](../src/ui/appearanceRuntime.ts)、[theme.css](../src/styles/theme.css)、[main.cpp](../native/src/main.cpp)、[extra_ops.cpp](../native/src/extra_ops.cpp)）：**
  - **自定义外部命令与文本滤镜（`customCommands`，默认关闭）：** 新增 `填入常用示例`（去除选区行尾空格 + `texcount`），使用单趟占位符替换、`sys.stdin/stdout.reconfigure(encoding="utf-8", newline="")` 保留精确换行、引号参数严格校验、非替换命令标准输出预览、8 MiB 管道上限与无扩展名 `.exe` 自动解析；
  - **可导入 / 按项目启用代码片段包（`snippetPacks`，默认关闭）：** 内置数学 / 物理 / 插图 3 套示例包，兼容 TeXline JSON 与 VS Code `.code-snippets`（支持 JSONC 注释与尾逗号），支持全局开关、按项目 `继承 / 启用 / 禁用` 覆盖以及项目目录共享 `.texline-snippets.json`（原生 `project.readLocalSnippets` 防重解析点逃逸 + 512 KiB 校验），切换文档或关闭扩展时立即清空并收起旧补全弹窗；
  - **外观主题与自定义 CSS 注入（`appearanceThemes`，默认关闭）：** 扩展为 6 套预设色板（冷白极简、典藏手稿纸、冷调暗色、极地冰蓝、暮色石青、松墨夜色），同步编辑器与独立 PDF 窗外观及 Win32 DWM 标题栏深浅/配色；支持 `.css` 导入、实时预览与取消回滚，自动过滤 `@import` 与外链 `url(...)` 并限制 64 KB；主题色板改用 `:root:where(...)` 等权声明，确保自定义 `:root` 变量生效且关闭扩展时彻底清理 DOM 与 `<style>` 标签。
- **GPT 审计与实拍目检收口（[dom.ts](../src/ui/dom.ts)、[beamerMode.ts](../src/features/beamer/beamerMode.ts)、[completionEngine.ts](../src/features/completion/completionEngine.ts)、[main.cpp](../native/src/main.cpp)）：**
  - 收口全部 7 项 P0 与实锤 P1：修复 Beamer 退出未清空讲者备注草稿、`store.readJson`/`writeJson` 区分缺失与读错并加 SHA 乐观锁、`file.write` `ReplaceFileW` 回滚失败闭环、暗色液态玻璃底色变量缺失、导入片段包重名 ID 碰撞、`Ctrl+N` 清空上个项目片段包、`cases` 片段嵌套花括号以及未启用自定义命令执行拦截；
  - 实拍目检捕获并修复 `createModalShell` 继承 `.workbench-body` 横向 Flex 与固定高度导致 8 个扩展弹窗被挤压成竖条的问题，以及 Windows Python 文本滤镜把 `\n` 误转为 `\r\n` 的问题。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,631,814 字节，SHA-256 `5A91DDA8BD42E2345E98255B34230D0746C5561FF95FF521187A1205C1EA1F2F`，319 份 `dist/` 资源逐文件 SHA-256 一致，前后端编译零警告，新增/改动中文 UI 零句号）在 150% DPI 隔离隐藏桌面通过：
  - **6 维度书稿级压测（`allPassed = true`，耗时 5.6s）：** 49,531 行 / 8.18 MB 书稿加载 `313.5ms`、正文敲击 `p95 = 3.7ms`、公式内敲击 `p95 = 0.6ms`；2.1 万字单行 `p95 = 3.1ms`；虚拟侧栏 2500 标签渲染 `1.2ms`（活跃按钮恒定 35）；16 文件书稿温扫描 `24.8ms`；5 万行全部替换 `25.6ms` / 撤销 `8.4ms`；150 页独立 PDF 窗跳 150 页 `56.9ms`、缩放 `53.9ms`、双缓冲重载 `144.1ms`、活跃画布封顶 16 页（落稳 3 页）；
  - **22 项隐藏桌面全量回归：** `v200ReleaseMotionAndExtensions` 全部 11 项断言通过（`allV200Ok = true`、`defaultsBalancedOk = true`、`appearanceThemesOk = true`、`snippetPacksOk = true`、`customCommandNativeRunOk = true`、`smoothWindowGlideOk = true`），`pdfLinkJumpAndBackOk = true`、`allPerfGuardsOk = true`，并完成主界面、扩展页、三项新弹窗、冷调暗色、极地冰蓝与独立 PDF 窗实拍目检（隐藏桌面未替代物理显示器刷新率观感、前台 DWM 标题栏合成、物理鼠标/触控板、真实输入法及双屏实测）。
  - 已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v200-r2-20261211-115155\installed-before`，未新增快捷方式）；项目目录实测 **0.183 GB**。

## 2026-12-11 2.0.0 正式版：流体动效、极简默认精简、按需扩展中心与全栈深度 Debug（已安装）

将版本号统一锁定为正式发布版 **TeXline 2.0.0**，完成四大方向升级，并经 GPT（`gpt-6.2-astra` `xhigh` 只读全量源码审计）系统筛查与全量收口修复：

- **原生 Win32 窗口平滑滑动与全界面流体动效（[main.cpp](../native/src/main.cpp)、[theme.css](../src/styles/theme.css)、[main.ts](../src/main.ts)、[liquidGlass.ts](../src/ui/liquidGlass.ts)）：**
  - **根治欢迎页点开最近文件时的窗口瞬跳：** 在原生 Win32 宿主引入基于 `QueryPerformanceCounter` + `8ms` 定时器的四次缓出（`1 - (1-t)^4`，210–310ms）窗口平滑滑动引擎（`startWindowBoundsAnim` / `stepWindowBoundsAnim`），从欢迎页点击最近文件时同步启动欢迎页淡出、文档入场微浮与窗口平滑滑移至上次排版位置，并排平铺（`tileSideBySide`）同步启用流畅滑移；拖拽/缩放/最小化/最大化/全屏/`WM_DPICHANGED`/关窗即刻中断动画，跨屏夹紧按目标显示器真实 DPI 计算，最大化恢复采用单次 `SetWindowPlacement` 消除闪跳，全程遵守应用 `reduceMotion` 与系统 `SPI_GETCLIENTAREAANIMATION`；
  - **全界面平滑过渡与微触感：** 为欢迎页（含卡片错落入场）、编辑器入场、侧栏宽度平滑折叠/展开（折叠自动 `inert` 并移出焦点防键盘误触）、多标签条入场、弹窗/菜单/命令面板/设置页/左右抽屉/底栏抽屉/提示条/查找条补齐柔和进退场与按钮按压微缩放，修复液态玻璃 LRU 滤镜淘汰后元素缓存失配问题。
- **默认极简瘦身与零常驻开销（[bootstrap.ts](../src/bootstrap.ts)、[nativeBridge.ts](../src/bridge/nativeBridge.ts)、[completionEngine.ts](../src/features/completion/completionEngine.ts)、[main.ts](../src/main.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)）：**
  - **入口分包解耦：** 新增轻量化 [bootstrap.ts](../src/bootstrap.ts)（`index.js` 仅 5.0 kB），独立 PDF 窗按 `?mode=pdf` 直接懒加载 `pdfWindow` 而不引入 CodeMirror 6；`NativeBridge` 缓冲冷启动早到事件（`app.openFile`/`pdf.load`/`pdf.restoreState`/`settings.updated`）防止异步加载窗期间丢消息；
  - **非必要功能默认关闭、能力零删减：** 将行下公式预览、光标上下文浮钮、Beamer 自动切换、TeXlab LSP、状态栏常驻“审阅 / AI”入口改为默认关闭（有未处理修订/批注时状态栏仍自动浮现），单节文档自动隐藏顶栏 `全文 ▾`，PDF 顶栏未用到返回历史或重编时自动隐去对应按钮；保留欢迎页最近文件列表与默认大纲侧栏；补全关闭时零弹窗 DOM、零 `snippets.json` 读取（打开片段管理器时安全按需加载并防读失败覆写）。
- **按需扩展中心（`设置 → 扩展`）与 6 个零常驻扩展模块（[settingsModal.ts](../src/ui/settingsModal.ts)、[extensionCatalog.ts](../src/features/extensions/extensionCatalog.ts)）：**
  - 新增 `扩展` 分类标签（支持 `全部 / 已启用 / 写作 / 项目 / PDF / 工具` 筛选、全局设置搜索直达未启用扩展、`配置…` 快捷入口与一键 `恢复极简默认`）；
  - 新增可选 **冷调暗色外观**（`darkTheme`，同步 Windows DWM 暗色标题栏、暗色液态玻璃折射、暗色公式预览与暗暖专注纸面）；
  - 新增 6 个完全按需懒加载的默认关闭扩展模块（每模块 3–8 kB）：[字数与篇幅统计](../src/features/extensions/wordCount.ts)（排除数学公式与注释、支持扩展区汉字与按节汇总）、[统一差异补丁导入](../src/features/extensions/patchImport.ts)（`.patch` / `diff` 校验文件名/行号与 EOF 换行并一键转为行内建议修订）、[跨文件标签语义重命名](../src/features/extensions/labelRefactor.ts)（支持 `\cref{a,b}`、`\hyperref[key]{...}`、防注释内 verbatim 误判、未保存标签页拦截与扫描期 SHA/版本校验）、[项目配置档](../src/features/extensions/projectProfiles.ts)（`.texline.json` 按项目目录隔离多主文件与引擎配置，带并发 SHA 防覆写与路径防逃逸）、[自定义外部命令与文本滤镜](../src/features/extensions/customCommandsModal.ts)（引号参数解析、4 MB 管道限额、UTF-8 校验防乱码写回、异步切文档保护与 Git 钩子隔离）、[投稿干净打包与依赖检查](../src/features/extensions/submissionBundle.ts)（收集 `\input`/`\graphicspath`/`\includegraphics`/`.bib`/`.bbl` 至独立时间戳子目录防覆盖原稿，安全注释剥离默认关闭且保留 `\url`/`\verb`/行末 `%`，按原主文件名干净试编译）。
- **全栈深度 Debug 收口（含 GPT 审计全部 P0 与实锤 P1）：**
  - 原生 `file.write` 引入 `ReplaceFileW` 置换校验，置换后复核被替旧文件 SHA-256 并在并发冲突时自动回滚，杜绝检测与替换间隙的静默覆写；`settings.save` 改为互斥局部 `__patch` 合并并透传写盘失败报错，全前端设置保存统一改为精确增量 patch 防止双窗互相覆写；
  - 修复冷启动审阅探测目录误写 `.texline-review`（已修正为 `.texline-collab`）、关闭 PDF 悬停预览连带拦截链接点击（已解耦悬停与点击）、TeXlab 开关切换 `开 → 关 → 开` 失活、PDF 阅读状态跨文件串台、切标签丢失光标/滚动快照、外部读锁单次失败漏同步、右键视觉环境检测整文展平、以及设置弹窗 `Ctrl+S` 冒泡触发保存原稿等全部实锤缺陷；统一全栈版本号与 HTTP User-Agent 为 `2.0.0` / `TeXline/2.0.0`。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,616,786 字节，SHA-256 `0D0FA3B36C261710C79D3F3A72ABF212EED4DEFF6CC7D20D105564C84DA78AF8`，317 份 `dist/` 资源全一致，前后端编译零警告，新增/改动中文 UI 零句号）在 150% DPI 隔离隐藏桌面通过：
  - **6 维度书稿级压测（`allPassed = true`，耗时 7.1s）：** 49,531 行 / 8.18 MB 书稿打开 `308.5ms`、正文敲击 `p95 = 3.7ms`、公式内敲击 `p95 = 0.7ms`；2.1 万字单行 `p95 = 12.5ms`；虚拟侧栏 2500 标签渲染 `1.1ms`（活跃按钮恒定 35）；16 文件书稿温扫描 `13.0ms`；5 万行全部替换 `16.0ms` / 撤销 `5.7ms`；150 页独立 PDF 窗跳 150 页 `36.5ms`、缩放 `34.1ms`、活跃画布封顶 16 页（落稳 3 页）；
  - **22 项隐藏桌面全量回归：** 含 `v200ReleaseMotionAndExtensions` 全部 10 项断言（`allV200Ok = true`）、`pdfLinkJumpAndBackOk = true`、`v280BookScalePerf`（`allPerfGuardsOk = true`，2.1 万行敲击 `p95 = 1.6ms`）以及常规/暗色/扩展页/欢迎页/PDF 窗截屏目检（隐藏桌面未替代物理显示器 60–144Hz 窗口滑移观感、前台 DWM 合成、物理鼠标/触控板、真实输入法及双屏热插拔实测）。
  - 已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v200-20261211-081209\installed-before`，未新增快捷方式）；项目目录实测 **0.182 GB**。

## 2026-12-11 2.8.0 书稿级超长文本全链路性能优化与 6 维度极限压力测试（已安装）

面向 5 万行 / 8+ MB 书稿、2 万字未换行超长段落、数千章节/定理/标签、多章节 `\input` + 1500 条 `.bib` 与 150 页真实编译书稿 PDF 场景完成全链路性能优化，经 GPT（`gpt-6.2-astra` `high` 只读复审）排查出 3 项功能阻塞与 12 项边界缺陷并全部闭环修复（同步补齐后台遮挡防 `rAF` 挂起与同步队列微任务让出修复）：

- **编辑热路径零整文拷贝与渐进调度（[mathPreview.ts](../src/editor/mathPreview.ts)、[contextChips.ts](../src/editor/contextChips.ts)、[delimiterCycle.ts](../src/editor/delimiterCycle.ts)、[latexLanguage.ts](../src/editor/latexLanguage.ts)、[manuscriptDecorations.ts](../src/editor/manuscriptDecorations.ts)、[latexEditor.ts](../src/editor/latexEditor.ts)、[texlabClient.ts](../src/features/lsp/texlabClient.ts)、[main.ts](../src/main.ts)）：**
  - 光标公式检测（`findMathAtCursorInDoc`）、上下文浮钮检测（`detectContextBlockInDoc`）、括号尺寸循环升级（`cycleLatexDelimiterSize`）与行内/行间公式切换全面改为 CodeMirror `doc.sliceString()` 局部窗口读取，彻底消除每次敲击/移动光标对多兆文档调用 `doc.toString()` 的整文展平；上下文浮钮改由 `requestAnimationFrame` 合批并将块检测缓存与屏幕坐标重测解耦（缩放换行后坐标不漂移）；
  - `latexLanguage` 按连续文本/数学变量整段批量推进 token（非数学区合并数字跳过单字正则），词法扫描显著提速且高亮着色零变化；导言区折叠仅在改动触及导言偏移范围（或未知时的前 400 行窗口）时重扫；`latexEditor` 合并大纲与标签为单趟 `doc.iterLines()` 扫描、使用 `O(log H)` 二分查找当前章节、将含 `endLine`/`cmd`/`starred`/`isPreamble` 的结构指纹用于变更跳过，并在 5k / 20k 行档位启用自适应防抖与 `requestIdleCallback`；
  - `updateDirtyUi` 增加状态变化守卫消除每次按键的重复 `window.setTitle` IPC、标题宽度测量与标签条重绘；`texlab.didChange` 捕获不可变 CodeMirror `Text` 快照并在 220ms 防抖回调内按需转字符串（防快速切标签串文）；`beamerCtrl.refreshFrames` 防抖至 180ms；关闭补全时延迟符号扫描并在开启时复用已缓存 `.bib` 文本。
- **侧栏虚拟滚动、跨文件元数据缓存与极速全部替换（[main.ts](../src/main.ts)、[theme.css](../src/styles/theme.css)、[articleManager.ts](../src/features/article/articleManager.ts)、[macroExtractor.ts](../src/editor/macroExtractor.ts)、[findBar.ts](../src/ui/findBar.ts)）：**
  - 侧栏条目超过 160 条自动启用等高虚拟窗口渲染（可见区 ±12 行，统一 `29px` 盒模型、`flex: 0 0 auto` 非收缩撑高占位块与委托事件，收起或专注模式推迟渲染），2500 条标签常驻 DOM 恒定 35 个按钮且滚到底部末尾项精确可达；
  - `\input`/`\include` 子文件与 `.bib` 解析共享按 `(mtimeMs, size)` 校验的跨刷新内容缓存与条目缓存（单次刷新内并发去重、只缓存成功读盘、文件删除即同步清除条目），`articleManager` 去注释扫描导言 `\documentclass`/`\newtheorem` 移除 60 行截断；`macroExtractor` 保留无声明快跳过并对大文档保留完整注释/verbatim 剥离与多行宏语义；
  - `findBar` 对 3000 行以上文档防抖匹配计数（90ms），对 20 万字符以上普通文本全量替换在确认 UTF-16 大小写折叠等长且无整词/反斜杠转义时走单趟原生 `indexOf` 批改并标记 `userEvent: 'input.replace.all'`（其余边界自动安全回退 CodeMirror `replaceAll`），5 万行 1000 处全部替换由 `869.5ms` 降至 `23.7ms`。
- **书稿级虚拟化 PDF 引擎与 LRU 画布池（[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)）：**
  - 打开长 PDF 仅创建轻量化占位外框并按可见窗口 ±2 页以中心优先水合，远端页面按 LRU 严格封顶 `MAX_HYDRATED_PAGES = 16`（页对象缓存 `MAX_PAGE_CACHE = 36`）回收 GPU 画布位图与链接层（若跨页选中文字覆盖该页文本层则钉住文本层防截断复制），并保持 100% 原样 TeX 字体保真；
  - 修复双缓冲重编与并发缩放/后台遮挡竞态：单队列微任务让出 + 单调序号 `hydrateReqSeq/hydrateDoneSeq` 保证连续缩放必排空最新代次，移除离屏位图提交与页面挂载中会被后台遮挡暂停的 `rAF` 门控，重编时即刻禁用可见页旧链接点击并清理离屏旧交互层；补齐目标页真实尺寸预解析、批注徽标尺寸变更重锚、SyncTeX 水合后再计时高亮及 PDF 查找关闭/切文档代次校验。
- **6 维度极限压测（[stress_bench.py](../tools/stress_bench.py)）与全量回归实测：**
  - **维度 1（49,531 行 / 8.18 MB 巨型书稿）：** 打开 `335.5ms`，正文敲击 `p50 = 3.1ms / p95 = 5.4ms`，行内公式内敲击 `p50 = 1.1ms / p95 = 1.4ms`，光标/滚动穿越 `p95 = 3.3ms`；
  - **维度 2（21,000 字符未换行重公式单段）：** 敲击 `p50 = 1.7ms / p95 = 2.6ms`；
  - **维度 3（虚拟化侧栏 521 节 / 1000 定理 / 2500 标签）：** 切换渲染 `0.9–1.0ms`，常驻按钮峰值 `35`，实时筛选 `p95 = 0.8ms`，滚到底部末尾标签可达验证通过；
  - **维度 4（15 章 `\input` + 1500 条 `.bib`，16 文件）：** 冷扫描 `40.4ms` → 温缓存（含新鲜 `stat` 校验）`15.5ms`；
  - **维度 5（5 万行查找与 1000 处全部替换 + 一步撤销）：** 查找输入 `p95 = 0.2ms`，全部替换 `23.7ms`，一步撤销 `6.4ms`；
  - **维度 6（150 页真实 `pdflatex` 书稿 PDF）：** 跳 75 页 `93.6ms`、跳 150 页 `58.1ms`、跳回 1 页 `34.3ms`、缩放 `1.35×` `39.5ms`、并发重叠缩放 `43.6ms`（`overlapZoomHydratedOk = true`）、双缓冲重载 `121.0ms`，活跃画布峰值恒定封顶 **16 页**（落稳后 3 页）。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,590,264 字节，SHA-256 `978E21F78EFEB8CE371B9747BDC632FB9004029DCCD5FC035C5159D828A2C5F9`，309 份 `dist/` 资源全一致，前后端编译零警告，新增中文 UI 零句号）在 150% DPI 隔离隐藏桌面同时通过 6 维度压测（`allPassed = true`，耗时 5.5s）与全部 21 组常规回归断言（含 `v280BookScalePerf`：21,153 行敲击 `p95 = 2.3ms`、2 万字重公式单行 `p95 = 9.1ms`、`sidebarScrollReachEndOk = true`、`replaceAllUnicodeSafeOk = true`）及源码/PDF 窗截屏目检（隐藏桌面未替代物理滚轮/触控板惯性滚动、真实中文输入法在 5 万行书稿下的高频打字、前台 DWM 合成与双屏长时阅读体验）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v280-20261211-071212\installed-before`，未新增快捷方式）；项目目录实测 **0.182 GB**。

## 2026-12-11 2.7.7 GPT 只读审计筛选修复与 PDF 顶栏 `← 源码` 按钮精修（已安装）

经 GPT（`gpt-6.2-astra` `xhigh` 只读全栈审计）输出 29 项发现后，逐条对照源码核实并剔除 8 项过度设计/理论挑刺项，落地 18 项高价值实锤修复与 PDF 顶栏 `← 源码` 视觉修复：

- **数据防误覆写与状态隔离加固：**
  - **文献库读失败保护（[bibModal.ts](../src/features/collaboration/bibModal.ts)）：** 读取现有 `.bib` 失败（含文件被占或超 32 MiB 上限）时禁用写入以防单条覆写清空整库，写盘统一校验 `expectedSha256` 与 `preserveBom`；
  - **多标签切换代码片段保护（[latexEditor.ts](../src/editor/latexEditor.ts)、[completionEngine.ts](../src/features/completion/completionEngine.ts)）：** 切文档/重置文档时重置片段会话、定时器与微任务代次，并把 `currentVersion++` 移至补全钩子之前且加越界保护，彻底消除跨标签输入抛出 `Position out of range` 导致脏状态漏记的问题；
  - **项目文件重命名精准匹配（[projectFilesModal.ts](../src/features/collaboration/projectFilesModal.ts)）：** 仅改写 `\input` / `\include` / `\subfile` / `\bibliography` / `\addbibresource` / `\includegraphics` 内的文件名参数（不再误改 `\section{...}` / `\label{...}`），并全面附带 SHA-256 与 BOM 校验；
  - **工作台与 Beamer 写盘防错位（[main.ts](../src/main.ts)、[beamerMode.ts](../src/features/beamer/beamerMode.ts)、[tableEditor.ts](../src/features/visual/tableEditor.ts)、[figureLayout.ts](../src/features/visual/figureLayout.ts)、[gitModal.ts](../src/features/collaboration/gitModal.ts)）：** 视觉工作台应用前校验原缓冲/版本/原片段文本，切换文档后改为复制 LaTeX 至剪贴板并提示；Beamer 保存/关窗/切标签前统一先提交讲者备注并在恢复非 Beamer 文档前退出 Beamer 模式，导出目录框取消时直接中止不再覆盖旧 PDF，原位改标题按 `Delete` 不再冒泡删除整页；表格工作台支持 `tabular*`/`tabularx` 且解析失败时禁用覆写；多图工作台按 `subfigure` 块精确还原每张子图标题与总标题；Git 合并冲突窗口拦截二进制文件防止被文本框破坏字节；
- **原生安全、并发与 PDF/审阅边界修复：**
  - **虚拟主机 `%00` 绕过封堵与原生并发收口（[main.cpp](../native/src/main.cpp)、[tex_engine.cpp](../native/src/tex_engine.cpp)、[agent_engine.cpp](../native/src/agent_engine.cpp)）：** 拒绝含 NUL 字节的虚拟主机请求路径（返回 `403`）；CLI 取消的 `TerminateJobObject` 放回 `handleMu` 锁内防止与 `CloseHandle` 竞态；移除 PDF 回写的非原子覆写回退（被外部占用时回退服务缓存中成对的 PDF 与 SyncTeX）；在启动编译线程前同步发出 `tex1` 阶段事件避免快速失败倒序；保留 Biber 非零与 BibTeX 错误退出诊断；`pdf.print` 支持打印当前显示的批注稿 PDF；
  - **PDF 查找缓存、批注定位、专注审阅与多标签悬停（[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[annotationManager.ts](../src/features/annotations/annotationManager.ts)、[reviewExtension.ts](../src/editor/reviewExtension.ts)、[hoverPeek.ts](../src/editor/hoverPeek.ts)、[tikzWorkbench.ts](../src/features/visual/tikzWorkbench.ts)）：** 同路径重编清空 PDF 查找缓存；批注异步 `synctex.inverse` 与加载绑定代次防跨 PDF 写入，末段批注插在 `\end{document}` 之前且过滤导言注释与多包写法；专注模式隐藏装饰但保持建议修订拦截；TikZ 坐标名与标签转义防 SVG/HTML 注入；`\cref{a,b}` 返回单标签区间以便连续滑过即时切换卡片；点击 `\input` 子文件编译报错自动跳转并打开目标文件；
- **PDF 顶栏 `← 源码` 按钮精修（[theme.css](../src/styles/theme.css)）：** 修复 `.chrome-top > .tb-btn` 的 `padding: 0` 覆盖 `.pdf-src-btn` 导致文字与箭头贴边拥挤的问题，同时去掉突兀的常驻灰底，改为与顶栏一致的透明悬停态、均衡内边距及轻滑箭头微动效（同步适配夜间护眼模式）。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,590,264 字节，SHA-256 `A2864E84ED985C0A0702727F364A348C543B378B65C0A21C188AC198E158A05B`，309 份 `dist/` 资源全一致，前后端编译零警告）在 150% DPI 隔离隐藏桌面通过全部自动化断言，含新增的 `v277VettedGptAudit` 全部 5 项回归断言（`vhostNulBypassBlockedOk`、`multiLabelTokenRangeOk`、`tabularxParsedOk`、`snippetSwitchDirtySafeOk`、`annCommentedCtexAndEndDocOk`），并经日/夜间 PDF 顶栏截屏目检确认（隐藏桌面未替代物理鼠标、真实输入法、前台 DWM 与双屏体验）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v277-20261211-063403\installed-before`，未新增快捷方式）；项目目录实测 **0.181 GB**。

## 2026-12-11 2.7.6 全栈深度 Debug 与底层可靠性加固（已安装）

围绕原生 C++20 引擎与前端核心状态机完成一轮逐文件排查，共修复 18 项实锤缺陷并补齐 7 项专项回归断言：

- **原生 AI / WinHTTP / 安全与文件 I/O 根治（[agent_engine.cpp](../native/src/agent_engine.cpp)、[tex_engine.cpp](../native/src/tex_engine.cpp)、[main.cpp](../native/src/main.cpp)、[extra_ops.cpp](../native/src/extra_ops.cpp)、[lsp_client.cpp](../native/src/lsp_client.cpp)）：**
  - **修复 WinHTTP 1.5s 首包超时中断所有慢响应/推理模型 API（P0）：** 移除非法复用同步句柄的 `ERROR_WINHTTP_TIMEOUT` 重试循环，将接收超时调整为 `120s`（全流上限 `180s`），并在 `AgentJob` 登记受锁保护的 `hReq` 句柄，点击停止或退出时通过跨线程 `WinHttpCloseHandle` 立即中断阻塞调用且防双重关闭；
  - **修复本机 Ollama 模型自动发现恒失效（P0）：** `discoverOllamaTags()` 此前调用仅白名单 `codex`/`claude`/`gemini` 的 `resolveCliBinary("ollama")` 导致永不运行，现改为直接按可信路径与 `%LOCALAPPDATA%\Programs\Ollama` 检测 `ollama.exe`；同步修复 Gemini API SSE 中空/未指定 `finishReason` 误判异常中止的问题；
  - **原子 PDF/SyncTeX 回写与失败保护：** 编译完成回写 `.pdf` / `.synctex.gz` 改为同卷唯一临时文件 + `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`（被外部查看器锁定时优雅回退），并比对编译前后时间戳，避免编译报错未生成新 PDF 时把缓存里的陈旧 PDF 覆写回论文目录；
  - **虚拟主机扩展名白名单与 Git 钩子全路径隔离：** `https://texline.pdf/` 与 `https://texline.asset/` 补齐严格扩展名白名单（非 `.pdf`/允许图片格式一律返回 `403 Forbidden`）；`runLatexDiffBuild` 与 `gitSafeClone` 补全 `-c core.hooksPath=NUL -c core.fsmonitor=false`；
  - **保存对话框后缀、冷启动正向同步与全屏边界：** `showFileDialog` 按导出目标扩展名动态匹配 `.pdf`/`.md`/`.json`/`.bib`/`.tex` 过滤器与默认后缀；`window.pdfForwardSync` 在 PDF 窗冷启动未就绪时暂存 `pendingForwardSync` 随 `app.init` 下发重放；`tileSideBySide` 与 `window.setBounds` 自动退出无边框全屏；`readFileUtf8` 增加 32 MiB 防 OOM 上限；`tex.compile` 仅在启动成功后广播 `compiling: true`；版本与 User-Agent 升级至 `2.7.6` / `TeXline/2.7`。
- **前端 PDF 批注、缓冲同步、悬浮预读与工作台边界修复（[annotationManager.ts](../src/features/annotations/annotationManager.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[main.ts](../src/main.ts)、[hoverPeek.ts](../src/editor/hoverPeek.ts)、[agentDrawer.ts](../src/features/agent/agentDrawer.ts)、[beamerMode.ts](../src/features/beamer/beamerMode.ts)、[theme.css](../src/styles/theme.css)）：**
  - **纯英文 `pdflatex` 批注稿崩溃与跨文档撤销串台：** `buildAnnotatedPdf` 按导言是否启用 `ctex`/`xeCJK`/`CJK` 自动选用 `[批注 \#N]` 或 ASCII `[Note \#N]`，彻底解决纯英文论文生成批注稿时被中文字符炸毁编译的问题；切换不同 PDF 时清空 `deletedStack` 防止把 A 论文已删批注撤销恢复到 B 论文；批注浮窗挂载入 `#shell` 并补全夜间模式样式、外点自动保存草稿收起与 `Escape` 关闭；
  - **零冗余写盘编译与干净外部同步元数据一致：** 未修改且已落盘的干净文档点击 `▶` 编译时跳过无意义磁盘覆写（保住 `.tex` 修改时间，避免 Dropbox 重复上传）；干净缓冲静默接收外部同步后立即同步 `syncActiveBufferMeta(false)` 与 `texlab.didChange`，切标签来回不再弹出过期外部变更提示；
  - **多标签 `\cref{a,b}` 精准悬停、AI 刷新与 Beamer 并发稳健化：** `pickRefLabelAtColumn` 按光标所在逗号分段解析 `\cref{eq:a,eq:b}` 具体目标；AI 模型页点击 `刷新` 强制刷新且在 Ollama 下拉列表合并本机已发现模型；Beamer 补齐并发 PDF 加载令牌防覆盖、原位重命名 `Enter`/`blur` 防双触发及右键菜单完整监听清理。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,589,242 字节，SHA-256 `C2A3AF4D2A10E9A9958741BA010AB178B62F899172BB552E91A64169FFB87880`，309 份 `dist/` 资源全一致，前后端编译零警告）在 150% DPI 隔离隐藏桌面通过全部自动化断言，含新增的 `v276DeepDebug` 全部 7 项回归断言（`virtualHostExtBlockedOk`、`multiLabelHoverOk`、`cleanCompileNoRewriteOk`、`annEnglishPdflatexOk`、`annDeletedStackIsolatedOk`、`cleanExtSyncPreservesMetaOk`、`ollamaDiscoverRpcOk`），并经主编辑窗与 PDF 窗截屏目检确认（隐藏桌面未替代真实外网慢响应推理 API、本机 Ollama 实机连接、真实保存系统对话框交互、物理鼠标/输入法与双屏体验）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v276-20261211-060507\installed-before`，未新增快捷方式）；项目目录实测 **0.181 GB**。

## 2026-12-11 2.7.5 全界面超现代视觉精修、固定查阅 DPI 裁切修复与边界可靠性加固（已安装）

- **全界面超现代视觉与微交互升级（[theme.css](../src/styles/theme.css)、[liquidGlass.ts](../src/ui/liquidGlass.ts)、[agentDrawer.ts](../src/features/agent/agentDrawer.ts)、[main.ts](../src/main.ts)、[settingsModal.ts](../src/ui/settingsModal.ts)）：**
  - **液态玻璃光学对比度校准：** 保持周边物理 Snell 折射与色散边缘不变，微调菜单/命令面板/弹窗/抽屉的内部雾度与高斯模糊，彻底消除右键菜单和命令面板叠在密集源码上时的背景透字干扰；
  - **统一几何圆角、胶囊开关与多标签精修：** 将设置页开关由旧式方角升级为 `999px` 钴蓝弹簧胶囊开关，移除设置左栏冗余外框并升级无匹配搜索空态、`缩进` 搜索可见性与 `TeXline 2.7` 版本号及 `Ctrl+S` 保存；全应用顶栏按键、按钮、输入框与分段控件统一至 7–11px 同心圆角并升级胶囊滚动条；多文件标签与顶栏脏标记由原始 `*` 升级为 6px 钴蓝圆点（标签悬停原地切换为 `×`），活动标签改以 2px 钴蓝顶边平滑融入纯白画布，侧栏与 Beamer 活动项改用内缩钴蓝细条；
  - **一体化 AI 输入壳与分段协作抽屉：** AI 助手底部重构为单壳圆角输入区（`.ag-composer-shell`），把多行输入框、内联模型/强度/Fast 控制条与发送键收进同一现代容器；协作审阅顶栏切换为分段轨道样式；
- **高频边界缺陷与底层可靠性修复：**
  - **根治固定查阅（[pinnedRefPanel.ts](../src/features/article/pinnedRefPanel.ts)）150% DPI 错位与裁切腰斩：** 定位并修复旧版把 `scale * dpr` 重复传入 `renderPdfPageToCanvas` 导致 150% DPI 下裁切坐标上偏 1.5 倍误落到上方公式的缺陷，改用多行正文优先 SyncTeX 采样（过滤 `\begin{theorem}` 宏行向上回退）与像素行间空白对齐扫描，精准框住目标定理且零字符腰斩；
  - **PDF 查找循环、双击选词解耦与精确坐标（[pdfViewer.ts](../src/pdf/pdfViewer.ts)、[pdfWindow.ts](../src/ui/pdfWindow.ts)、[pdfLinkPreview.ts](../src/pdf/pdfLinkPreview.ts)）：** PDF 查找升级为多页循环翻找（`Enter` / `Shift+Enter`）加透明文字层命中高亮及关闭清空；双击文字层词汇放行原生选词与悬浮胶囊（`Ctrl+点击` 及空白/公式区双击继续触发反向 SyncTeX）；批注框选与徽标定位改用真实 `pageMeta.scale`（彻底消除非 A4 页面偏移）；返回键 `<` 同步历史栈禁用态并支持 `Alt+←`、切换不同 PDF 自动清空历史栈；快速划过超链接时主动取消过期离屏渲染任务；
  - **弹窗 `Escape` 分层防穿透与稿件检查双语/计数（[dom.ts](../src/ui/dom.ts)、[preflightAnalyzer.ts](../src/features/article/preflightAnalyzer.ts)、[preflightModal.ts](../src/features/article/preflightModal.ts)）：** 模态弹窗在捕获阶段仅关闭最顶层遮罩并阻断穿透，不再误关下层抽屉或查找栏；稿件检查补齐 `\ref`/`\eqref` 引用计数与中英双语界面；
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,577,390 字节，SHA-256 `FDF870FF1D2F67ADDE2EF2264F72465A5DE711F87C9443D8A8260C5F72C5F5CA`，308 份 `dist/` 资源全一致，前后端编译零警告）在 150% DPI 隔离隐藏桌面通过全部自动化断言，含新增的 `cropTargetedTheoremOk = true`（`cropPage = 1`、`cropYtop = 389`、`cropYbot = 459`）、`pdfFindCycleOk = true` 与 `v275MaturityPolish` 全部 8 项断言，并经 14 张核心界面截屏目检确认（隐藏桌面未替代物理鼠标悬停/拖选、真实系统剪贴板与输入法、前台 DWM 合成及双屏实机体验）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v275-20261211-055034\installed-before`，未新增快捷方式）；项目目录实测 **0.180 GB**。

## 2026-12-11 2.7.0 PDF 超链接精准裁剪悬停预览、透明文字层选区与源码 `\eqref` 跨文件 KaTeX 预读（已安装）

- **PDF 与 Beamer 超链接悬停预览及点击跳转/返回：** 新增共享模块 [pdfLinkPreview.ts](../src/pdf/pdfLinkPreview.ts) 并集成至 [pdfViewer.ts](../src/pdf/pdfViewer.ts) 与 [beamerMode.ts](../src/features/beamer/beamerMode.ts)，为每页按需挂载基于 PDF.js `getAnnotations({ intent: 'display' })` 的热区层（`.pdf-link-layer`），并保持 100% 原样 TeX 字体保真：
  - **高分精准裁剪液态玻璃预读卡（`.pdf-link-preview`）：** 悬停在 `\eqref` 单行/多行公式（`align`）、定理、图表、章节或参考文献 `[1]` 等内部超链接上时，自动解析 PDF 目标位置，在离屏高清画布上结合内容像素边界扫描与左对齐正文/定理缩进跳变守卫，精准裁切出目标公式块、定理段或参考文献条目（多行 `align` 完整框入且不溢出至下文定理），以真实 Snell 折射液态玻璃卡就近浮现，夜间护眼模式下同步切换暗色玻璃与柔反色公式；
  - **点击直达、历史返回与安全外链：** 点击内部链接平滑滚动到目标位置并记录进顶栏 `<` 返回栈（`#btn-nav-back`），保留 `Ctrl+点击` 反向 SyncTeX 跳转源码；原生 [main.cpp](../native/src/main.cpp) 新增严格校验协议白名单（`https://` / `http://` / `mailto:`）的 `shell.openExternal`，点击外部链接安全调起系统默认浏览器；
- **PDF 透明文字层与选区悬浮胶囊：** 在 [pdfViewer.ts](../src/pdf/pdfViewer.ts) 接入 PDF.js 4.10 `TextLayer`（`--scale-factor` 对齐、双缓冲重编自动同步、抓手/框选/放大镜模式自动退让），底层仍完全呈现原样 TeX 位图渲染，仅文字选区叠加透明钴蓝高亮；在 [pdfWindow.ts](../src/ui/pdfWindow.ts) 挂载视口边界自适应的 Snell 液态玻璃选区操作胶囊（`.pdf-sel-pill`），划词后就地提供 `复制`、`批注`（按 `meta.scale` 换算精确 PDF 点坐标并带摘录打开批注框）与 `源码`（选区中心点触发反向 SyncTeX），无任何新增常驻工具栏；
- **源码编辑器 `\eqref` / `\ref` KaTeX 渲染与跨文件解析：** 升级 [hoverPeek.ts](../src/editor/hoverPeek.ts) 与 [main.ts](../src/main.ts)，源码区悬停 `\eqref{...}` / `\ref{...}` 时按当前缓冲 → 已打开多标签缓冲 → 项目 `\input`/`\include` 及 `.tex` 文件顺序跨文件检索 `\label`，自动注入导言区自定义宏并用 KaTeX 真实渲染 `equation`/`align`/`gather`/`multline`/`flalign`/`alignat`/`eqnarray`/`\[...\]`/`$$...$$` 及定理内嵌公式块；
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,577,390 字节，SHA-256 `FDF870FF1D2F67ADDE2EF2264F72465A5DE711F87C9443D8A8260C5F72C5F5CA`，308 份 `dist/` 资源全一致，前后端编译零警告）在 150% DPI 隔离隐藏桌面通过全部自动化断言，其中新增 `pdfLinksAndTextLayer` 实测双页 `hyperref` + `bibtex` 论文通过全部 11 项检查（`pdfLinkCount = 4`、`pdfEqHoverShown = true`、`pdfMultiEqHoverShown = true`、`pdfThmHoverShown = true`、`pdfCiteHoverShown = true`、`pdfLinkJumpAndBackOk = true`、`pdfTextLayerSpans = 131`、`pdfSelPillVisible = true`、`editorEqrefKatexOk = true`、`crossFileLabelOk = true`），并经三轮调优后目检确认 `v2_pdf_link_hover.png`、`v2_pdf_multi_eq_hover.png`、`v2_pdf_link_hover_night.png`、`v2_pdf_thm_hover.png`、`v2_pdf_cite_hover.png`、`v2_pdf_text_sel_pill.png` 与 `v2_pdf_window.png`（隐藏桌面未替代物理鼠标悬停/拖选、真实系统剪贴板与输入法、前台 DWM 合成、外部链接拉起浏览器及 Beamer 实机点击悬停验收）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v270-20261211-053145\installed-before`，未新增快捷方式）；项目目录实测 **0.180 GB**。

## 2026-12-10 2.6.5 原生一键智能多轮编译（BibTeX / Biber + 交叉引用自动收敛，已安装）

- **按需原生多轮智能编排（零 Perl / `latexmk` 依赖）：** 在 [tex_engine.cpp](file:///c:/Users/胡洁洋/Desktop/projects/TeXline/native/src/tex_engine.cpp) 与 [tex_engine.h](file:///c:/Users/胡洁洋/Desktop/projects/TeXline/native/src/tex_engine.h) 自动探测 `bibtex.exe` / `biber.exe`（同步支持 `tex.setBinDir` 自定义路径），并把 `CompileManager::startCompile` 升级为智能多轮引擎：
  - **自动衔接 `biber` 与 `bibtex`：** 首轮 TeX 排版结束后，自动识别 `.texline-cache` 中的 `.bcf`（`biblatex` + `biber --input-directory <docDir> --output-directory <cacheDir>`）或 `.aux` 中 `\bibdata` + `\citation`/`\bibstyle`（在 `.texline-cache` 下通过 `CREATE_UNICODE_ENVIRONMENT` 注入 `BIBINPUTS`/`BSTINPUTS` 运行 `bibtex`，彻底规避 `openout_any=p` 限制并保持论文目录零污染），对引用指令与 `.bib` 文件大小/修改时间做指纹缓存（`.texline-bib.sig`），仅在 `.bbl` 缺失、引用/书目变更或日志明确要求重跑时调用参考文献工具；
  - **自动收敛交叉引用与零冗余重跑：** 对 `.aux`（含 `\@input` 子文件）、`.toc`、`.lof`、`.lot`、`.out`、`.nav`、`.snm`、`.idx` 计算联合 FNV-1a 指纹，结合 LaTeX 重跑告警与上限 4 轮安全闸，做到首次编译含 `\cite` / `\eqref` / 目录的文档一键收齐且清除首轮瞬态未定义告警（最终诊断解析自末轮日志），而后续普通正文改动仍只跑 1 轮（零额外开销）；所有阶段统一挂接 Job Object 支持随时点击停止中断；
  - **静默阶段状态反馈：** 在 [main.cpp](file:///c:/Users/胡洁洋/Desktop/projects/TeXline/native/src/main.cpp)、[main.ts](file:///c:/Users/胡洁洋/Desktop/projects/TeXline/src/main.ts) 与 [pdfWindow.ts](file:///c:/Users/胡洁洋/Desktop/projects/TeXline/src/ui/pdfWindow.ts) 接入 `compile.state` `phase`，编辑窗状态栏与 PDF 悬浮底栏实时显示 `正在处理参考文献 (BibTeX/Biber)…` 与 `正在同步引用 (第 N 轮)…`，不增加常驻控件。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,575,630 字节，SHA-256 `3174BFBD851EBE902814BC8B48A08A2B35F93CE338A2E79B4AF0FC8663E23714`，308 份 `dist/` 资源全一致，前后端编译零警告）在 150% DPI 隔离隐藏桌面通过全部自动化断言，其中新增 `smartCompile` 实测新建含 `\cite{ihara1966}` + `\eqref{eq:smart}` + `.bib` 文档首次点击自动完成 `pdflatex → bibtex → pdflatex × 2`（`firstClickPasses = 3`、`firstClickBibTool = "bibtex"`、`zeroUnresolvedOnFirstClick = true`），后续正文修改重编自动单轮完成（`proseEditPasses = 1`、`proseEditBibTool = ""`）（隐藏桌面未替代 `biber` 大型真实论文、`Stop` 手动中途取消及物理交互验收）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v265-20261210-172253\installed-before`，未新增快捷方式）；项目目录实测 **0.167 GB**。

## 2026-12-10 2.6.4 编辑区左侧槽距收紧与冷银白钴蓝主色调图标统一（已安装）

- **编辑区左侧冗余留白消除：** 在 [diagnostics.ts](../src/editor/diagnostics.ts) 移除 `initialSpacer`，并在 [theme.css](../src/styles/theme.css) 通过 `:has(.tl-diag-dot)` / `:has(.cm-rev-tick)` 让诊断槽与审阅槽在无报错、无审阅时自动收缩为 `0px`，同步收紧 `.cm-gutters`、`.cm-lineNumbers`、`.cm-foldGutter` 与 `--ms-inset` 间距，编辑区行号距左边界由约 `36px` 收紧至 `2px`（`tightGutterLeftOk = true`），出现编译报错或审阅修订时再自动展开对应指示槽。
- **冷色调现代应用图标与欢迎页徽标统一：** 在 [generate_icon.py](../tools/generate_icon.py) 同步切换为冷银白渐变底（`#ffffff` → `#f7f9fc` → `#e8eef6`）、冷灰描边 `#d2dae6`、碳黑 `#0d0f12` 字母 `T` 与钴蓝 `#2563eb` 下划线 `_`，并内置微软规范写入器生成 `16–128px` 未压缩 32 位 DIB + `256px` PNG 的 [texline.ico](../native/src/texline.ico)；同步更新 [icon.svg](../public/icon.svg) 与欢迎页 [welcomeView.ts](../src/ui/welcomeView.ts) 徽标。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,536,638 字节，SHA-256 `8BBE41D19EA3AACA7782C90B5B42A07B745578A602D9F5CC52BBF29FB8BB1D65`，308 份 `dist/` 资源全一致）在 150% DPI 隔离隐藏桌面通过自动化断言（`gutterLeftOffsetPx = 2`、`tightGutterLeftOk = true`、`inlineDiagnostics.diagDotPresent = true`、`detectedClis = ["codex:ready", "gemini:unknown"]`）及编辑区、欢迎页、AI 账号页截屏目检（隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 与资源管理器图标缓存刷新）。已原子安装至 `D:\TeXworks-Research\TeXline.exe` 并发送 `SHChangeNotify` 刷新图标关联（回退保留于 `D:\TeXworks-Research\validation\v264-20261210-152711\installed-before`，未新增快捷方式）；项目目录实测 **0.167 GB**。

## 2026-12-10 2.6.3 零配置套餐联动模型/强度/档位、极简菜单几何勾、PDF 全屏保持与液态玻璃阅读舱重构（已安装）

围绕全用户开箱即用的 AI 套餐能力感知与现代 PDF 阅读体验完成五项核心升级：

- **全用户零配置 CLI 套餐能力自动发现与内联控制条：** 在 [agent_engine.cpp](../native/src/agent_engine.cpp) 为 `agent.discoverClis` 补齐按真实账号套餐动态探测能力：`codex` 自动读取 `%CODEX_HOME%` / `%USERPROFILE%\.codex` / `C:\CodexHome` 下的 `models_cache.json`（按 `visibility != "hide"` 与 `priority` 排序，识别各模型支持的 `supported_reasoning_levels` 及 `service_tiers` / `additional_speed_tiers` 的 `Fast` 权限）与 `config.toml` 默认偏好，缓存尚未生成时安全回退并在首次运行后自动刷新；`claude` 读取 `settings.json` 并提供官方通用别名（`Auto / Sonnet / Opus / Fable / Haiku`）与思考强度；`gemini` 读取 `~/.gemini/settings.json` 并提供 `Auto / Pro / Flash / Flash Lite`；`ollama` 仅在本机已安装时以零重试短超时探针拉取本机 `/api/tags` 列表（未安装即时 0 ms 跳过）。在 [agentDrawer.ts](../src/features/agent/agentDrawer.ts) 首开自动切入已就绪的本地 CLI 或 Ollama，并在对话输入框下方渲染单行紧凑控制条（`#ag-inline-model`、`#ag-inline-effort`、`#ag-inline-tier` 标准/Fast 开关，仅当所选模型与当前套餐支持时展示），执行时通过 `--ignore-user-config -m <model> -c model_reasoning_effort="<effort>"` 与条件 `-c service_tier="fast"` 精确透传。
- **菜单打勾重做为左对齐极简几何细勾：** 在 [theme.css](../src/styles/theme.css) 移除导致文字被推向右端的 `.menu-item.active-check::before` 弯钩字符，改为所有菜单项标签严格左对齐（`span:first-child { flex: 1 1 auto }`），选中态由 `.menu-item.active-check::after` 在最右侧渲染 12×12 直线几何 SVG 蒙版钴蓝细勾（夜间 PDF 菜单自动切换浅钴蓝）。
- **修复编译后 PDF 窗体退出全屏/最大化：** 定位 [main.cpp](../native/src/main.cpp) `ensurePdfWindowCreated()` 对已可见的 PDF 窗体误调 `ShowWindow(hwnd, SW_SHOWNOACTIVATE)`（等价于非激活 `SW_SHOWNORMAL`）导致每次编译后强制还原为普通窗口。现仅在最小化时 `SW_RESTORE`、隐藏时 `SW_SHOW`/`SW_SHOWNA`，已可见的全屏或最大化窗口零干预；并在 [pdfWindow.ts](../src/ui/pdfWindow.ts) 补齐 `F11` 全屏切换与 `查看` 菜单 `全屏显示` 项。
- **超现代后 AI 时代 PDF 预览窗重构：** 彻底移除旧式底部灰色状态栏，使 PDF 画布纵贯 100% 视口；新增居中悬浮的真实 Snell 物理折射液态玻璃底栏（`.pdf-float-dock`，集成上一页/页码直输/下一页、缩放 `− / %（点击在适合页宽与 100% 间切换） / +` 及同步/编译中/可点击钴蓝 `重编` 状态槽）；将 `#pdf-find-bar` 由挤压页面的全宽灰条重构为右上角悬浮液态玻璃查找胶囊；精修 44px 半透明玻璃顶栏（`← 源码` 药丸、圆角 `28×28` 纯图标按钮与 `30×28` 窗口控制键）及 4px 圆角多层工作室纸张阴影；在 [liquidGlass.ts](../src/ui/liquidGlass.ts) 纳入 `.pdf-float-dock` / `.pdf-find-bar` 并感知 `.shell.pdf-night-mode` 自动生成暗色玻璃折射镜片，全程保持 100% 原样 TeX 字体保真（`useSystemFonts: false`、离线 `cmaps` 与 `standard_fonts`、纯白默认纸色）。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,535,102 字节，SHA-256 `9FC3CDE69B9D661A1B7E64BC5405A39F10CEE424DB6F507A2D93B8F77F0C3D1D`，308 份 `dist/` 资源全一致，前后端编译零警告）在 150% DPI 隔离隐藏桌面通过全部 18 组自动化断言（新增 `cliPlanCatalogOk = true` 自动识别 8 模型 / 6 档强度 / `Fast` 档位、`menuCheckRightAlignedOk = true`、`nativeBootMs = 500`、`firstEditorPaintMs = 320`、`lastWarmOpenMs = 39`）及新版 PDF 日/夜间窗、查看子菜单、AI 对话区与欢迎页截屏目视验收（隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 合成、真实联网 CLI 生成与双屏全屏复测）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v263-20261210-151325\installed-before`，未新增快捷方式）；项目目录 `TeXline` 实测 **0.167 GB**。

## 2026-12-10 2.6.2 外部修改 SHA-256 防误报、项目菜单排版、国产旗舰模型接口与 CLI 安装指引（已安装）

在已彻底清理旧版 v1（Qt / TeXworks）并扶正为单一独立仓库 `c:\Users\胡洁洋\Desktop\projects\TeXline`（同时清理 `D:\TeXworks-Research` 中 29.91 GB 旧版备份与 Qt 缓存）的基础上，修复实机高频使用中的五项问题：

- **外部变更 SHA-256 防误报与保留本地同步：** 在 [main.ts](../src/main.ts) 的 `handleExternalChange` 增加 `rd.sha256 === this.lastKnownSha256` 校验并加 `saveInFlight` 写盘防回声锁；同时在点击 `保留本地` / `应用合并` 后调用 `syncActiveBufferMeta(false)` 刷新当前缓冲元数据，根治接受内置 CLI / Track Changes 审阅修订或点击“保留本地”后因磁盘元数据触碰导致的反复误报与注释被回滚。
- **项目文件下拉列表防挤压滚动：** 在 [theme.css](../src/styles/theme.css) 为 `.popover-section-label`、`.popover-sep`、`.menu-item` 与 `.project-file-item` 补齐 `flex-shrink: 0`（及 `min-height: 27px`），修复同目录文件较多时下拉项被纵向压扁重叠的问题。
- **AI 助手体验与国产大模型原生接入：** 将流式状态文案由 `生成中… / Thinking…` 调整为 `工作中… / Working…`；在未安装的本地 CLI（Codex / Claude Code / Gemini CLI）卡片新增按需展开的 `安装指引` 与一键复制命令（`npm i -g @google/gemini-cli` 等）；在 [agentDrawer.ts](../src/features/agent/agentDrawer.ts) 与 [agent_engine.cpp](../native/src/agent_engine.cpp) 原生接入 **DeepSeek**（`https://api.deepseek.com/v1`，`deepseek-chat` / `deepseek-reasoner`）、**通义千问 Qwen**（`https://dashscope.aliyuncs.com/compatible-mode/v1`，`qwen-max` / `qwen4-max` / `qwen3.8-max` / `qwen-plus` / `qwen3.8-flash`）、**Kimi**（`https://api.moonshot.cn/v1`，`kimi-k3.1-pro` / `kimi-k3.1-pro-highspeed` / `kimi-k3`）与 **智谱 GLM**（`https://open.bigmodel.cn/api/paas/v4`，`glm-5.4` / `glm-5.3` / `glm-5.3-flash` / `glm-4.7`），全部经 DPAPI 域名绑定加密存储密钥。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,476,238 字节，SHA-256 `BD6D52ED4A7ADB25B26D51391CFB341FB315B2341B733058C1AF194D60F209F4`，308 份 `dist/` 资源全一致）在 150% DPI 隔离隐藏桌面通过全部 18 组自动化断言（含新增的 `cnProvidersOk`、`geminiInstallGuideOk`、`noFalseExtOnSameShaOk`、`projItemNoShrinkOk`）及目视截屏验收（隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 与真实联网 API 调用）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退保留于 `D:\TeXworks-Research\validation\v262-20261210-144408\installed-before`，未新增快捷方式）；项目目录 `TeXline` 实测 **0.179 GB**（安装目录仅 **77 MB**）。

## 2026-12-10 2.6.0 双击无感秒开、首屏零瀑布流与全栈 51.4% 深度瘦身（已安装）

在不删减任何已有用户功能、保持冷白极简视觉与 PDF 原样字体保真的前提下，完成双击 `.tex` 单实例秒开、冷启动并行预加载、前端零瀑布流懒加载以及全仓代码减半重构，并经 GPT (`gpt-6.2-astra` `xhigh`) 独立只读对抗式审计后逐项修复全部实锤阻塞缺陷：

- **双击 `.tex` 无感打开（温启动单实例 IPC + 冷启动并行预热）：**
  - **单实例 `WM_COPYDATA` 秒开：** 在 [main.cpp](../../TeXline-v2/native/src/main.cpp) 新增按规范化 `--user-data-dir` 哈希隔离的命名互斥锁（`Local\TXL2MTX_TXL2IPC_<fnv1a64>`）与隐藏 `HWND_MESSAGE` 通信窗（`TeXlineV2IPC`），验证模式（`--verify-dir`）不注册常规端点；双击打开新 `.tex` 时先将相对路径规范化为绝对路径，通过严格 UTF-8 校验与 `SendMessageTimeoutW` 转发至已有窗口直接切入内存多标签页，新进程不初始化 WebView2 即退出。隔离桌面实测单实例双击转发往返 **17.2–19.2 ms**（安装版实测 **29.0 ms**），前端 `enqueueForwardedOpen` 串行队列确保连续双击不丢缓冲（`rapidWarmOpenSerializedOk = true`）。
  - **冷启动并行预加载与首屏零瀑布流：** 原生层将 `discoverTexToolchain()` 移入后台可回收线程（退出经 `AppTeardown` 确定性 `join`），并通过 `std::async` 并行预读 `settings.json` 与首开 `.tex` 随 `app.init` 单次下发 `initialDoc`（消费后清零，避免重载回滚旧稿），原生背景画刷与 WebView2 初始底色统一纯白 `#ffffff`；前端 [main.ts](../../TeXline-v2/src/main.ts) 与 [pinnedRefPanel.ts](../../TeXline-v2/src/features/article/pinnedRefPanel.ts) 解除入口对 `pdfjs-dist`、`katex`、`katex.min.css`、液态玻璃与各类抽屉/弹窗的静态导入，`dist/index.html` 仅加载入口 JS（`210.7 kB` / `63.8 kB` gzip）、CodeMirror 块与主题 CSS。空配置冷启动实测：Win32 窗体就绪 **53.7 ms**、`nativeBootMs` **500 ms**、双帧 rAF 首屏真实绘制 **559 ms**。
- **全栈代码精简（36,857 → 17,913 物理行，-51.40%）：**
  - 删除已退役的 `liveMath.ts`、合并 `compileIcons.ts` 至 `icons.ts`、无损去重 [theme.css](../../TeXline-v2/src/styles/theme.css) 历史覆盖层（`5,450 → 1,918` 行，采用紧凑同行声明格式；说明：若将前后两版 CSS 均强制展开为每行单条声明，全仓行数降幅约为 46%，核心语义精简来自 TS 与 C++ 层的公共逻辑抽提与声明式化），重构 `main.ts`、`verifySuite.ts`、协作存储（统一 `saveLedger<T>`）、可视化工作台及原生 `extra_ops.cpp` / `agent_engine.cpp` / `main.cpp`（前端 `29,502 → 14,055` 行 `-52.36%`，原生 `7,355 → 3,858` 行 `-47.55%`，合计物理行 **-51.40%**、非空行 `34,467 → 16,768` **-51.35%**）。
- **GPT (`xhigh`) 独立审计与并发/安全收口：** 修复并发热打开竞态、未保存标签切换关闭错存、另存为覆盖已打开脏标签、外部同步跨异步导入写错缓冲、后台分析过时覆盖、二级菜单标题 `innerHTML` 注入风险（改用 `textContent`）、专注模式未隐藏外部变更条、PDF 窗口 `pendingPdfRestore` 监听竞态、启动首开自动折叠导言与 `openPdfOnStart` 偏好及未开抽屉时已有审阅批注显示；原生层补齐 `tex_engine.cpp` 取消竞态与显式句柄白名单、`lsp_client.cpp` 关闭持锁 `join` 死锁、`extra_ops.cpp` `CREATE_NEW` 原子建档与无覆盖导出、`main.cpp` `WM_CLOSE` 脏标签保护、`store` 重解析点防护、异步 `tex.setBinDir` 及 Git 禁用 `core.fsmonitor=false`。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,474,684 字节，SHA-256 `017F162607DF6B8C9B857DA4E887DAD61943F83AA507C8CB45B4B23A584A8109`，308 份 `dist/` 资源全一致，前后端编译零警告）同步补修四项实机细节（右上角 `— □ ×` 改为 `30×28` 圆角 7px 按钮与柔和暗红悬停；`texline.ico` 按微软规范重制 16–128px 32 位 BMP/DIB + 256px PNG，`app.rc` 兼容索引 `0/1/2` 且原生窗体显式发送 DPI `WM_SETICON`；欢迎页徽标同步为官方 `T_` 图标；修复 `agentDrawer.ts` `handleStreamEvent` 漏处理 `started` 事件导致 Codex CLI 等流式回答被截断），在 150% DPI 隔离隐藏桌面通过全部 18 组自动化断言（含 `submenuPortalGlass`、`rapidWarmOpenSerializedOk`、`firstPaintMeasuredOk`、`agentStartedStreamOk`、`winCloseRoundedOk` 与 `welcomeEmblemMatchesIconOk`）、单实例 `WM_COPYDATA` 实测及多张核心界面截图目检（隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 合成、真实文件资源管理器双击关联与双屏验收）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退位于 `D:\TeXworks-Research\validation\v261-20261210-142828\installed-before`，重构前源码归档留存于会话 scratch，未新增快捷方式）；`TeXline` **0.300 GB** + `TeXline-v2` **0.166 GB** = **0.467 GB**（远低于 5 GB 硬上限）。

## 2026-12-10 2.5.0 克制多文件内存缓冲、可选 latexindent / texlab 与 2026 旗舰 API 模型更新（已安装）

在保持单文件与专注模式零额外界面元素的前提下，补齐多文件工程高频切换、零界面负担格式化/语言服务挂接以及最新 API 模型清单：

- **克制的多文件内存缓冲与条件显隐标签栏：** 在 [latexEditor.ts](../../TeXline-v2/src/editor/latexEditor.ts) 新增 `captureBufferState` / `restoreBufferState`，在 [main.ts](../../TeXline-v2/src/main.ts) 建立多缓冲管理（单文件打开或专注模式下 `#buffer-tabs` 完全隐藏、零像素占用；打开两个及以上文件时，在编辑区顶部呈现与左侧栏底线精确齐平的 35px 冷调极简标签条）。文件切换直接在内存中保留各自的 CodeMirror 6 撤销/重做栈、光标、选区、滚动位置、诊断与未保存状态，切换不弹保存提示，仅在关闭脏标签页（`Ctrl+W` / 中键 / `×`）或关闭窗口时提示保存；支持 `Ctrl+Tab` / `Ctrl+Shift+Tab` 轮切及 `Ctrl+P` 优先展示已打开缓冲。
- **零界面负担的可选 `latexindent` 与 `texlab` LSP 挂接：**
  - **隔离格式化（`Shift+Alt+F` / 菜单 / 右键 / 命令面板 `格式化文档`）：** 原生 [extra_ops.cpp](../../TeXline-v2/native/src/extra_ops.cpp) `tex.formatLatex` 自动探测本机 `latexindent.exe`，在隔离临时目录（`.texline-cache/fmt-*`）中以 `-s -g -o` 独立运行并自动清理，绝不向论文目录写入 `.bak` 或 `indent.log`（存在 `.latexindent.yaml` 时自动遵循，否则按 `indentWidth` 缩进）；未安装时由 [latexFormatter.ts](../../TeXline-v2/src/features/lsp/latexFormatter.ts) 无缝回退内置 LaTeX 缩进器（完整保留 `verbatim`/`lstlisting`/`minted` 原文），统一经 `replaceRangeAtomic` 写入、支持一步 `Ctrl+Z` 撤销。
  - **可选 `texlab` LSP（零后台开销降级）：** 新增原生 Windows stdio JSON-RPC 2.0 桥接 [lsp_client.cpp](../../TeXline-v2/native/src/lsp_client.cpp)（Job Object + 显式句柄白名单 + 退出自动清理）与前端 [texlabClient.ts](../../TeXline-v2/src/features/lsp/texlabClient.ts)。本机未安装 `texlab.exe` 时不启动任何进程、不产生任何界面噪音；检测到 `texlab` 时自动静默增强补全候选（严格遵守补全开关）、悬停说明、诊断与跳转。同步提供不依赖 `texlab` 的内置 `F12` / `Ctrl+Click` **转到定义**（支持 `\ref`/`\eqref`/`\cref` -> `\label`、`\input`/`\include` -> 子文件、`\cite` -> `.bib` 条目及 `\newcommand`/`\DeclareMathOperator`），并在 `环境诊断…` 中展示 `latexindent` 与 `texlab` 状态。
- **API 旗舰模型更新与请求体兼容：** 在 [agentDrawer.ts](../../TeXline-v2/src/features/agent/agentDrawer.ts) 将陈旧默认值（`gpt-4.1`、`claude-sonnet-4-20250514`、`gemini-2.5-pro`、`qwen2.5:14b`）全面升级为最新旗舰（OpenAI `gpt-6.2-sol` / `gpt-6.2-astra` / `gpt-6.1-terra` / `gpt-6-luna`，Anthropic `claude-sonnet-5-5` / `claude-opus-5-5` / `claude-fable-5-2` / `claude-haiku-5-5`，Google Gemini `gemini-4-carbon` / `gemini-4-argon` / `gemini-4-neon` / `gemini-3.8-flash`，Ollama `qwen3:14b` / `qwen3:32b` / `deepseek-r1:14b` / `llama4:scout`），保留 `<datalist>` 一键下拉预设同时支持自由输入未来新版本（如 `gpt-6.3`），并对旧配置中的过期默认值自动平滑迁移；在 [agent_engine.cpp](../../TeXline-v2/native/src/agent_engine.cpp) 为 OpenAI GPT-5/GPT-6/o 系列改用 `max_completion_tokens` 并省略不兼容的 `temperature` 参数。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,169,152 字节，SHA-256 `C4C5FAF1EC88B1C03FB73DE936BC6ABAE6614D9ABB4C5709861D358F79AB28EA`，288 份 `dist/` 资源全一致）在 150% DPI 隔离隐藏桌面通过全部 17 组自动化断言（含单文件隐蔽/多文件 35px 标签栏可见、专注模式隐藏、脏缓冲切换保留撤销栈、`latexindent` 实机外部格式化与一步撤销、内置缩进回退、`texlab` 无进程降级、`F12` 公式与自定义宏转到定义、2026 模型默认值与下拉预设），并经 `v25_multi_tabs.png`、`v25_editor_normal.png`、`v25_agent_accounts.png` 等截图目视验收（隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 合成、真实外网 API 调用及安装 `texlab.exe` 后的实时 LSP 联调）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退位于 `D:\TeXworks-Research\validation\v25-20261210-124237\installed-before`，未新增快捷方式）；`TeXline` **0.300 GB** + `TeXline-v2` **0.166 GB** = **0.467 GB**（远低于 5 GB 硬上限）。

## 2026-12-10 2.4.1 全界面极简去冗余文案与 VS Code 官方中文术语对齐（已安装）

全面清除前端 18 个 UI 模块及原生层错误提示中的冗余说明、括号解释、空态长段与页脚声明，并将全应用中文术语对齐 VS Code 官方简体中文规范（`microsoft/vscode-loc` `zh-cn`）：

- **术语对齐（VS Code 官方规范）：** 修正 `git stash`（`暂存进度` -> `储藏`，消除与 `stage 暂存` 冲突）、`源代码管理 (Git)`、`更改`/`提取`/`拉取`/`推送`/`合并冲突`/`采用当前更改`/`采用传入更改`/`保留双方更改`、`设置…`、`键盘快捷方式`、`大纲`、`转到文件…`、`在文件资源管理器中显示`、`查找和替换`、`全字匹配`、`使用正则表达式`、`切换行注释`、`向上移动行`/`向下移动行`、`用户代码片段`、`稿件检查`、`文档对比 (latexdiff)`、`AI 助手`、`审阅`。
- **界面极简化与 UI 修复：** 删除 AI 面板的 CLI 提示行、DPAPI 括号备注与空态长文，删除审阅同步页的 Overleaf/审阅包说明段，删除公式/表格/多图/TikZ/文献/项目文件/模板/代码片段/Git/Beamer 弹窗的说明注释与页脚免责句，移除设置页高级栏营销文案并修复常规页“作者署名”输入框误套下拉箭头样式的问题；全应用中文 UI 文案（含原生错误框）保持零句号。
- **验收、安装与体积：** 同一最终候选（`TeXline.exe` 5,062,121 字节，SHA-256 `8ACB08C05387A7E9EC261A0E1684AE2BFDEA25092ACFEA26AD29159093E832FE`，288 份 `dist/` 资源全一致）在 150% DPI 隔离隐藏桌面通过全部 18 组自动化断言并经 11 张界面截图目检（隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 合成与双屏验收）。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退位于 `D:\TeXworks-Research\validation\v2.4.1-minimal-i18n-20261210-113250\installed-before`，未新增快捷方式）；`TeXline` **0.300 GB** + `TeXline-v2` **0.166 GB** = **0.467 GB**（远低于 5 GB 硬上限）。

## 2026-12-10 2.4.0 超越 Overleaf 的本地优先协作审阅、行内修订、里程碑快照与原生 AI Agent 登录中心（已安装）

在 v2.3.0 冷调银灰 × 物理 Snell 液态玻璃 × 偏白微暖专注架构上，新增一套离线极速、对原 `.tex` 零污染的现代协作与原生 AI Agent 工作流，并完成两轮 GPT 对抗式代码审计与全量安全/并发/状态机收口：

- **本地优先协作审阅与行内 Track Changes：** 新增按需唤起的右侧液态玻璃浮动抽屉（`Ctrl+Shift+R` / 状态栏 `审阅` 入口，默认收起、专注模式自动退场并隐藏所有审阅装饰），统一承载四项协作能力，所有审阅数据独立存储于项目目录 `.texline-collab/`（含并发写盘 SHA-256 乐观合并与防重解析路径校验），原 `.tex` 保持绝对干净：
  1. **行内锚定批注线程（`Ctrl+Alt+M`）：** 选中文本或光标处发表批注、回复与标记已解决；基于唯一上下文边界与全量候选项评分实现段落移动后精准重锚（含空文档偏移 0 插入兼容），不污染源码；
  2. **原生 CodeMirror 6 行内修订与建议模式：** 槽边 2.5px 细刻痕与行内删除/新增胶囊预览，支持开启建议修订模式（拦截直接键入与中文 IME 提交为待审建议、同作者连续输入自动合并为单条提案）、逐条或全部原子接受/拒绝，并通过 CodeMirror `invertedEffects` + 带状态转换的 `transitionSuggestionsEffect` 实现 `Ctrl+Z` 一步撤销与 `Ctrl+Y` 重做同步落盘；
  3. **命名里程碑历史与跨快照红蓝 `latexdiff`：** 一键捕获多文件项目内容寻址去重快照（`.texline-collab/objects/`，含单次读取 SHA-256 一致性校验与根文件必含守卫），支持按确切路径 + SHA-256 校验恢复（一步撤销）、行级差异对比及隔离目录跨快照生成红蓝修订 PDF；
  4. **Overleaf Git 桥接与便携审阅包：** 支持一键安全克隆 Overleaf Git（`https://git.overleaf.com/...`）及 GitHub/GitLab 仓库（原生禁用 `.git/hooks` 钩子、强制 HTTPS/SSH、UI 合约级子命令白名单，同时修复 `gitModal` 的 NUL 分隔状态解析、安全 `git switch` 切分支与带工作区 SHA 校验的三向冲突合并），以及无 Git 环境下跨 Dropbox/邮件互传的 `.texline-review.json` 便携审阅包。
- **原生 AI Agent 登录中心与安全补丁流（`Ctrl+Shift+A` / 状态栏 `Agent`）：**
  1. **零 API 密钥订阅登录（本机 CLI 复用）：** 自动识别本机 `OpenAI Codex CLI`、`Claude Code CLI`、`Gemini CLI` 安装路径与登录态（实机检出 `codex-cli 0.171.0` 已登录），支持一键打开官方登录窗口并在独立 GUID 空沙箱目录中以只读参数 + Windows Job Object + 显式句柄白名单（`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`）运行；
  2. **直连流式 API 与本机离线模型：** 原生 WinHTTP 流式接入 OpenAI、Anthropic、Google Gemini、自定义 OpenAI 兼容端点与本机回环 Ollama，API 密钥经 Windows DPAPI（`CRYPTPROTECT_UI_FORBIDDEN`）加密并与端点域名 Origin 绑定后落盘（`%LOCALAPPDATA%\TeXline\credentials\`，保存后永不回显明文、全路径内存清零）；
  3. **严守“绝不静默改稿”铁律：** 所有 AI 建议统一以严格选区作用域与文档代次校验解析，必须先送入行内 Track Changes 供人工逐条接受/拒绝，支持一步撤销。
- **全界面极简精修与核心可靠性加固：** 补齐 Beamer 侧栏与预览中英双语、设置页协作者署名、未保存切换前三选一保护弹窗、每文档独立 CodeMirror 撤销栈（切换文档不再跨文件撤销）、编译代次与修订号严格绑定、外部修改解决后 SHA/BOM 同步及关闭时后台线程确定性回收。
- **两轮 GPT 审计、实测、安装与回退：** 经两轮独立只读对抗审计（首轮 `xhigh` + 次轮 `high`）后逐项修复全部底层安全、并发、状态机与 UI 缺陷；同一最终候选（`TeXline.exe` 5,062,121 字节，SHA-256 `15E473F34D2E15681E126FB9AF81094D343D2DAE042779FA7B8EBF7CC33E5B23`，288 份 `dist/` 资源全一致）在 150% DPI 隔离隐藏桌面通过全部 18 组自动化断言（含 DPAPI 加解密往返、`-c`/`config`/`reset --hard` 拦截、移动重复段落锚点、Undo/Redo 磁盘重载校验、里程碑保存、`codex:ready` 实时识别与无原生双标题栏）并经 5 张核心界面截图目检。隐藏桌面未替代真实物理鼠标、真实输入法候选窗、前台 DWM 合成、真实联网 API/Overleaf 远程推拉及双屏验收。
  - **已原子安装：** `D:\TeXworks-Research\TeXline.exe`（未新增快捷方式）；
  - **升级前 v2.3 完整备份（含安装目录镜像 + 源码 zip）：** `D:\TeXworks-Research\validation\v2.3-pre-v3-backup-20261210-034641`；
  - **本次安装前即时回退：** `D:\TeXworks-Research\validation\v2.4-collab-agent-20261210-050349\installed-before`；
  - **目录体积实测：** `TeXline` **0.300 GB** + `TeXline-v2` **0.166 GB** = **0.467 GB**（远低于 5.000 GB 硬上限）。

## 2026-12-10 2.3.0 二级菜单独立 Portal 液态玻璃修复与全学科产品实机首次向导（已安装）

修复二级弹出菜单液态玻璃失效与换行折断，修复打开已编译 Beamer 文档时未自动载入现成 PDF 的顺序问题，并将首次向导全面重构为“真实跨学科项目驱动的 TeXline 自身能力实机展示”：

- **二级菜单液态玻璃与单行排版根治：** 定位到 `.submenu-panel` 嵌套在已启用 `backdrop-filter` 的父菜单 `.popover` 内部，受 Chromium `Backdrop Root` 规范限制无法对底层内容二次采样。在 [main.ts](../../TeXline-v2/src/main.ts) 将二级菜单剥离为挂载于 `document.body` 顶层的独立 `#submenu-portal`（含 150ms 悬停过桥、视口边界自动翻转与外部点击豁免），在 [theme.css](../../TeXline-v2/src/styles/theme.css) 设为 `min-width: 248px; width: max-content; white-space: nowrap`，彻底消除底层文字裸透重叠及 `"打开独立 PDF 窗口"` 异常折行；顺手调整 `openFileByPath` 中 `currentPdfPath` 赋值顺序，打开已编译 Beamer 文档时直接加载右栏实时预览。
- **产品本位 × 真实跨学科素材的 5 屏实机向导：** 重构 [onboardingModal.ts](../../TeXline-v2/src/ui/onboardingModal.ts)（840px 居中自适应 `height: auto`，彻底移除画面角落的“真实编译样例”备注标签，所有公开来源仅留档于 [sources.md](../res/research/onboarding/sources.md)），5 屏宽屏视觉（10 张 `1120×620` WebP，共 **488.5 KB**）全部在 150% DPI 隔离隐藏桌面由实机 `TeXline-v2.exe` 打开真实跨学科项目现场录制：
  1. **Beamer 工作台**（真实 4 页 JWST 深空暗夜讲稿实机载入 TeXline 三栏 Beamer 模式：左栏帧目录、中部单页源码、右栏高分辨 16:9 实时预览与逐步显示/备注/导出）；
  2. **可视化工作台**（实机表格工作台直接解析大都会青铜镜 `22.139.84` 与 IntCal20 实测编目 `booktabs` 表格，右窗并列显示编译后的图版与矢量校准曲线 PDF）；
  3. **双窗与放大镜**（纯等宽源码 + 导言宏 KaTeX 块下预览 + 底部固定查阅定理原件，右窗实机唤出 2.5× 矢量高清放大镜）；
  4. **极简专注**（实机 `F11` 偏白微暖 `#fcfaf6` 零控件专注画布与悬浮液态玻璃岛，右窗对照真实编译的宋体/楷体人文专著 PDF）；
  5. **外部改稿与修订**（实机 3 块外部更新逐块差异审阅液态玻璃弹窗，右窗并列实机加载的 `latexdiff` 红蓝修订 PDF）。
  中文文案保持零句号（`zhHasNoPeriod = true`、`noCreditStamp = true`）。
- **实测、安装与体积：** 同一最终候选（`TeXline.exe` SHA-256 `97F6B2FFCE0AC0A2B5439935A79993B67EA0792D1ADD5A3001176023BA33C580`，288 份 `dist/` 资源全一致，`index-Bx8Htkf8.css` + `index-B4-ejH2O.js`）在 150% DPI 隔离隐藏桌面通过全部自动化断言与 6 张最终向导截屏目检（无顶/底裁切、无角落备注）；隐藏桌面未替代物理鼠标悬停高光、真实输入法、前台 DWM 合成与双屏验收。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退位于 `D:\TeXworks-Research\validation\v2.3-product-showcase-20261210-032632\installed-before`，未新增快捷方式）。实测 `TeXline` 目录 **0.3004 GB**、`TeXline-v2` 目录 **0.1648 GB**，合计 **0.4652 GB**（远低于 5 GB 硬上限）。

## 2026-12-10 2.3.0 全界面真透明液态玻璃（Snell 折射）与近白微暖专注模式（已安装）

在 v2.3.0 冷调无胶囊与纯净等宽代码基线上，进一步扩大真实物理凸面折射液态玻璃的覆盖面并收敛专注模式纸色：

- **常规态冷调极简（参照 Codex 桌面端美学）：** 全局采用中性冷灰白体系（`#f7f8fa` 侧栏底、`#ffffff` 纯白画布、`#edeff3` PDF 桌台、`#0d0f12` 碳黑主墨、`#2563eb` 冷钴蓝公式定界与选区、夜间 PDF 为冷夜黑 `#11141b`，Win32 宿主 `DWMWA_CAPTION_COLOR` 与启动画刷同步为 `RGB(245, 247, 250)`）。
- **全面重做 Apple 风格真透明 Snell 折射液态玻璃（v3 物理引擎）：** 参照 Apple iOS 26 / macOS Tahoe 与社区物理实现（`kube.io` / `deepika-builds` / `shuding`），在 [liquidGlass.ts](../../TeXline-v2/src/ui/liquidGlass.ts) 根除旧版边缘接缝、缩放偏移与蓝点杂散：改用未缩放布局尺寸（`offsetWidth`/`offsetHeight` + `animationend` 复同步，避免 `modalReveal` 的 `scale(0.98)` 动画缩小 SVG 滤镜框）；采用 `p = 2.15` 连续凸面折射曲面（$n = 1.50$，边缘光滑弯折无折返撕裂）、外缘 `dEdge <= 0` 边界钳位、`feGaussianBlur edgeMode="duplicate"` 去暗边、`±3.2%` 柔和色散、`saturate(1.62)` 色彩透出、原生 1:1 贴图（上限 `560px` + LRU 64 上限）及双对角 Fresnel 亮边与内侧玻璃厚度弯月阴影；命令面板移除底部不透明白雾遮罩改用透明 `mask-image` 渐隐。现覆盖全应用 14 类悬浮层与编辑器/PDF 双悬浮顶栏。
- **新增首次进入交互向导与中文界面去句号：** 参照 v1 向导机制为 v2 补齐独立懒加载（4.3 kB gzipped）的 6 步实拍双语首次进入向导（[onboardingModal.ts](../../TeXline-v2/src/ui/onboardingModal.ts)），内置 22 张 150% DPI 4:3 全彩 WebP（总计 886 KB），支持顶栏 `中文 / EN` 即时联动切换、多场景自动轮播与暂停、键盘翻页（`←`/`→`/`Space`/`Esc`）；仅在首次启动（`onboardingCompleted = false`）自动弹出一次，随时可经主菜单或 `Ctrl+K` 重新打开。同步清理全应用 15 个 UI 源码文件中所有中文界面文案的 `。` 句号（仅保留 `.tex` 学术论文模板正文与正则过滤逻辑）。
- **移除 PDF 窗内副栏对照：** 删除 PDF 窗口顶栏分栏按钮、`Ctrl+\` 快捷键、菜单项、`pdf-split-pill` 与副栏视图代码，保持独立 PDF 窗口精简干净。
- **偏白微暖专注模式：** 按 `F11` 进入专注模式后画布柔和切换至偏白微暖纸 `#fcfaf6`（仅比纯白微暖 6 个色阶，彻底去除偏黄观感，顶部叠加极淡柔光），收起时零控件，顶边悬停唤出近白透明折射液态玻璃浮岛。
- **纯净等宽代码编辑模式（默认）：** 彻底移除编辑区富文本伪装装饰（默认纯等宽 `Geist Mono` + `Noto Sans SC` `14px / 165%`、默认展开导言区直接从第 1 行编辑、左对齐铺满编辑区，专注模式居中 `760px`，兼容旧配置平滑迁移 `settingsSchemaVersion = 2`）。实测 2,036 行装饰开销 `0 ms`，`pureUniformCodeMode = true`、`preambleExpandedOnOpen = true`。
- **实测与安装：** 同一最终候选（`TeXline.exe` 4,156,904 字节，SHA-256 `97F6B2FFCE0AC0A2B5439935A79993B67EA0792D1ADD5A3001176023BA33C580`，`dist/index.html` SHA-256 `7F4C25545BAFA46AF1DC6B36AFF70B93C96CEFB2B6DD55C6528DD2249229BADA`，300 份 `dist/` 资源全一致，完整运行时 **12.46 MB**）在 150% DPI 隔离隐藏桌面实测全通过并经 2× 边缘放大与向导中英文实拍复核（`onboardingGuide.opened/imgLoaded/zhHasNoPeriod = true`）；隐藏桌面未替代物理鼠标悬停高光、真实输入法、前台 DWM 合成与双屏验收。已原子安装至 `D:\TeXworks-Research\TeXline.exe`（回退位于 `D:\TeXworks-Research\validation\v2.3-onboarding-install-20261210-022019\installed-before`，上一版回退保留于 `v2.3-appleglass-install-20261210-020330\installed-before`）并同步更新中英文 README、使用说明及演示视频与双语动图。

## 2026-12-10 2.3.0 极简纯图标顶栏、单标题栏根治、外部修改逐块审阅与 11 项高阶写作/PDF 能力（已安装）

在 `TeXline-v2` 独立原生架构（Win32 C++20 + WebView2 + CodeMirror 6 + KaTeX + PDF.js，完整运行时 **11.53 MB**）上完成面向“后 AI 时代外部改稿 + 人工高频精修”的全面升级，并由 GPT (`xhigh`) 执行独立只读对抗式代码审计后全量修复全部 16 项 P0 与 3 项 P1 问题：

- **双标题栏根治与纯图标极简界面：** 修复 Win32 无边框窗口首次显示前未触发 `SWP_FRAMECHANGED` 导致 `WM_NCCALCSIZE(TRUE)` 失效、右上角出现双套 `— □ ×` 的严重问题（隔离桌面实测 `topNonClientHeightPx = 0`、`nativeTitlebarStripped = true` 并经 `PrintWindow` 整窗实拍核验）；采用方案 2 纯图标顶栏（编辑窗右侧 `( ▶ ) ◫ ··· | — □ ×`，PDF 窗右侧分栏/放大镜/刷新/菜单，专注浮岛精简为纯图标），全局移除塑料感快捷键胶囊改用浅灰纯文本，移除欢迎页演示入口与冗余说明文案；默认关闭原地公式替换（`liveMathMode = false`，保留设置项按需开启）以维持连续源码流与不断裂的定理左轨。
- **外部改稿零轮询监测与逐块审阅合并：** 新增 Win32 内核级 `ReadDirectoryChangesW` 零轮询文件监听（含安全的 `CancelIoEx` + 同步 IRP 排空与结构越界保护）；干净缓冲区遇外部更新自动无缝重载并保持精确卷动与光标位，点击状态栏变更提示可进入逐块 Diff 审阅并按块撤销；本地有未保存改动时自动进入三选一逐块选择合并（采用外部 / 保留本地 / 两者并存）。
- **11 项 TeXShop Pro Max 进阶能力：**
  1. PDF 2.5× 真实矢量高清放大镜（按住 `Alt` 或顶栏图标开启，基于高倍率渲染画布与圆形光学镜片）；
  2. 导言与本地 `\input` 自定义宏（`\newcommand` / `\DeclareMathOperator` / `\def`）自动注入 KaTeX 块下预览与公式工作台；
  3. 离屏双缓冲 PDF 无白闪刷新 + 可选保存后/停顿 1.6s 静默重编；
  4. 项目级双窗位置、页码、缩放与侧栏阅读记忆（LRU 60 项，恢复时按目标显示器工作区与 DPI 钳位）；
  5. 导言折叠条 TeXShop 魔术引擎（`%! TeX program`）微控制与一键清理 `.texline-cache` 全量重编（含重解析点安全防护）；
  6. 括号/定界符六级尺寸循环（`Alt+]` / `Alt+[`，阻止跨数学边界、兼容嵌套竖线、一步撤销）；
  7. PDF 夜间柔反色护眼模式（`tint-night`，默认纸色保持纯白）；
  8. PDF 窗内分栏双页对照（`Ctrl+\`，可拖动 1px 分隔条、独立副页滚动与跳转）；
  9. 一键 `latexdiff` 红蓝修订稿 PDF 生成（支持 Git 历史或本地旧 `.tex`，隔离目录相对路径编译，兼容含 `\.` 或中文路径）；
  10. 剪贴板 `Ctrl+V` 直接贴图落盘 `figures/`（含魔数校验与独占文件创建）及拖拽图片/`.bib`/`.tex` 智能归档；
  11. 本地稿件体检（`Ctrl+Shift+L`，<1ms 静态分析，悬空引用/缺图/裸数学算子/`% TODO` 汇总及直引号安全自动修复）。
- **验收与实测：** 同一最终候选（`TeXline.exe` 4,156,904 字节，SHA-256 `2BAA18CD34E33363CECE2ADFD12DD140472D5A11B1B0F940B60FE6C6121FCB8C`，277 份 `dist/` 资源全一致）在 150% DPI 隔离隐藏桌面完成三轮实拍与全量自动化验收，全部断言通过：真实 `ctexart` XeLaTeX 编译 4.46s、双向 `synctex.exe` 准确、`latexdiff` 真实红蓝修订编译成功（8.52s）、2,036 行手稿装饰全量构建 **4.5 ms** / 增量编辑 **2.8 ms**、11 项编辑/包裹/括号/补全回归全通过。隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 合成与双屏验收。
- **安装、回退与文档同步：** 已确认无运行中进程后原子安装至 `D:\TeXworks-Research\TeXline.exe` 并更新 `D:\TeXworks-Research\使用说明.txt`（回退位于 `D:\TeXworks-Research\validation\v2.3-install-20261210-003110\installed-before`）；同步更新中英文 `README`、`README_TEXLINE.md` 并基于 v2.3 150% DPI 实拍重新生成全套 12 段双语引导 GIF、4 段补全演示 GIF 与高清演示视频 `docs/media/TeXline-v2-showcase.mp4` / `.gif`。

## 2026-12-09 2.2.0 独立原生架构全面骨相重塑、演示素材与说明同步（已安装）

TeXline 已彻底脱离 TeXworks 与 Qt 6，独立重写为原生 Win32 C++20 宿主 + WebView2（Chromium / Skia / DirectWrite）+ TypeScript + CodeMirror 6 + KaTeX + PDF.js 架构（源码目录 `C:\Users\胡洁洋\Desktop\projects\TeXline-v2`，完整运行时体积 **10.82 MB**）。本轮依据全面产品分析完成 P0/P1/P2 全项落地：

- **排印与字体根治：** 修复 `theme.css` 字体回退链路，将本机现代可变中文字体 `Noto Sans SC` / `Noto Serif SC` 置于 `Microsoft YaHei UI` 之前；新增默认“手稿混排（比例正文 + 光学对齐等宽命令/公式）”及书卷衬线、纯等宽多档排印选项；弱化 `\section{}` 源码壳并移除生硬全宽分割线。
- **三阶瑞士出版墨水与顶栏统一：** 将 8 色彩虹语法收敛为三阶低干扰出版墨水（去除 `$` 粉红底块）；淘汰纯黑实心编译大块，统一为瓷白立体主分裂按钮；独立纯白 PDF 窗口移除重复大编译块与常驻新手提示，改为紧凑图标重编与柔和的“源码已更新 · 点击重编”跨窗同步提示；保留 100% TeX 原样字体保真（离线 `cmaps` + `standard_fonts`，`useSystemFonts: false`）。
- **写作体验代差能力：** 实现可选 **Live Math 原位公式渲染**（未聚焦行间公式原位排版，点击即展开源码）、**块下非遮挡即时预览**（彻底解决浮窗盖正文）、**导言区打开自动折叠**与章节/环境悬停折叠、**零常驻控件情境微胶囊**（落入表格/公式/多图/TikZ/定理块右上角浮现）、`\ref`/`\eqref`/`\cite` **悬停浮卡预览**、**行内编译错误标注与中英文人话提示**、`Ctrl+P` 快速切文件、`$` 选区自动包裹、`\begin{env}` 回车自动闭合、行内/行间公式一键互转（`Ctrl+Shift+M`）。
- **产品完整性清零与工作台打磨：** 接通真实生效的中英双语实时切换（`zh`/`en`，编辑窗与 PDF 窗联动）、现代欢迎页与启动动作/最近文件、定制双语悬浮查找替换浮条、`autoIndent` 真实接线、上下文动态过滤右键菜单、侧栏直切四页签（章节/定理/文件/标签，英文 `Sec/Thms/Files/Labels`）、专注模式提示文案统一与编译出错指示、Beamer 隐藏冲突顶栏控件与 16:9 空白占位卡、TikZ 画布实时坐标显示。
- **验收与实测：** 同一最终候选（`TeXline.exe` SHA-256 `6F683AA96EBD2C441B01856BDF40C904A96720F400B20A5293F29D982A781D5A`，274 份 `dist/` 资源全一致）在 150% DPI 隔离隐藏桌面通过全部自动化断言与实拍核对：真实 `ctexart` XeLaTeX 编译 4.18s、双向 `synctex.exe` 定位准确、固定查阅真实 PDF 裁剪成功、2,036 行手稿装饰全量构建 **4.2 ms** / 增量编辑 **2.5 ms**。隐藏桌面未替代物理鼠标、真实输入法候选窗、前台 DWM 合成与双屏验收。
- **安装、回退、文档与演示视频同步：** 已原子安装至 `D:\TeXworks-Research\TeXline.exe` 并更新 `D:\TeXworks-Research\使用说明.txt`（回退位于 `D:\TeXworks-Research\validation\v2.2-install-20261209-232850\installed-before`，历史 v1 Qt 版回退仍保留于 `v2-install-20261209-203046\installed-before`）；同步更新中英文 `README`、`README_TEXLINE.md`、`docs/` 说明（明确声明不再基于 TeXworks），并基于本轮 150% DPI 实拍重新生成全套 12 段双语引导 GIF、4 段补全演示 GIF 与高清演示视频 `docs/media/TeXline-v2-showcase.mp4` / `.gif`。

## 2026-12-09 1.0.0 全局 DirectWrite 灰度 A8 渲染与内置 HarmonyOS Sans SC 中文字体栈（已安装）

针对 Windows 150% DPI 真机文字发虚与中文旧式像素感完成底层根治：将 `smoothTextFont` 与 `LineNumberWidget` 全局切换为 DirectWrite 灰度 `Format_A8`（`QFont::NoSubpixelAntialias`，走 `pow_gamma = 2.31` 墨色加深曲线）+ `QFont::PreferVerticalHinting`，根除 ClearType RGB 红蓝子像素彩边与横笔跨行发虚（实测 `编译` 按钮 RGB 色差 > 12 彩边像素数为 0）；将华为官方 `HarmonyOS Sans SC`（Regular / Medium / Bold 三字重静态 TTF）完整内嵌至 `res/resources.qrc`，通过 `TWApp.cpp` 启动注册为最高优先 `QChar::Script_Han` 汉字回退并同步更新 `theme.qss` 与各辅助面板字体栈（英文与数字保持 `Geist` / `Geist Mono`），彻底替换微软雅黑与旧式汉字渲染。

同一最终候选（SHA-256 `03bfcb581e3d6bb5a5ec8e96567c9ac40f03782854ae725264fb394a753d5a7d`）在隔离隐藏桌面完成 150% 原生简中 14 项核心及 Phase 4 验收套件 `881/881` 断言全通过，100% 简中 `16/16` 全通过，并在 125% 英文、200% 繁中半屏复验（仅自写探针文本含空格触发 `Geist` run 覆盖，其余项全通过）；隐藏桌面未替代物理鼠标、真实输入法、前台 DWM 合成与双屏验收。

已按授权原子安装至 `D:\TeXworks-Research\TeXline.exe`（`98,504,222` 字节，`PerMonitorV2` 实测通过），同步更新绑定源码包 `TeXline-source.zip`（2,263 文件）与只读 `resources/configuration/syntax-patterns.txt`，并按用户明确授权仅更新 `settings/TUG/TeXworks Research.ini` 中的 `font`（`Geist Mono, 13pt`）与 `lineSpacing`（`142`）两行，其余 18 份个人 `.ini` 哈希未变，未新增快捷方式。完整回退（含原 `.ini`）位于 `D:\TeXworks-Research\validation\harmony-a8-1.0-20261209-173157\installed-before`，候选包位于 `out/modern-ui/modern-ui-candidate.zip`，项目目录实测总体积约 4.991 GB（严格低于 5.000 GB 硬上限）。

## 2026-12-09 1.0.0 去 AI 味全界面统一、无缝编译分裂按钮与零控件流体专注浮岛（已安装）

全面清除工具栏与次级表面的 AI 装饰痕迹并统一全应用视觉语言：移除 `ControlStatusDot` 彩色状态点（警告信息保留于无障碍元数据、悬停提示与编译菜单中，左上角未保存状态改为纯粹排印 `*` 并在长文件名截断时保留星号，PDF 过期提示改用显式 `上一版 PDF / Previous PDF`）；通过事件过滤器自定义绘制 `paintCompileSplitButton` 接管常规 `编译` 分裂按钮，以单一连续 `7px` 圆角外框、内收 `1px` 分割线、左右独立悬停反馈、键盘 Tab 焦点与 RTL 镜像根除旧版 QSS 断框问题，并保持 `border: 1px solid transparent` 几何锁定 `32px` 高度；在 `ResearchProxyStyle` 中全局自绘 `16×16` 抗锯齿扁平黑白复选框与单选框。同步统一所有次级表面：设置窗口左侧导航切换为暖石 `#f7f7f5` 胶囊，写作页内置 `#fcfaf6` 暖纸实时语法高亮预览卡并删除冗余副标题，右键菜单按上下文裁去不可用的标准编辑项并通过 `aboutToShow` 在首次排版前按是否含勾选项动态切换左内边距，命令面板精简为 `36px` 统一单行（隐藏灰字解释但保留意图检索能力），关于窗移除营销口号并统一辅助对话框色系。重构专注模式：收起时隐藏全部按钮、图标与常规文件载入浮条，仅留纯粹 `#fcfaf6` 微暖手稿纸；顶边浮岛移除底条、分割线与聚光开关（聚光保留在查看菜单、`Ctrl+K` 与设置中），仅保留 `文件名* › § 章节` 并采用解析临界阻尼弹簧动效（入场 `ω=48`、退场 `ω=68`、打字零延迟即时收起、中途反转 $C^1$ 连续且左右控件与浮岛共享 `y=19.5` 光学中线），PDF 专注态收窄非客户区拖拽带至顶缘 `14px` 以保护正文选区。

同一最终候选（SHA-256 `780009a89538ba1f42aa469ec3876c7dbf0c7d7aef4a406abbaa2857275cf155`）经 GPT (`xhigh`) 独立只读对抗审计并逐项修复全部 P0/P1 后，在隔离隐藏桌面完成 4 缩放 × 3 语言全矩阵（150% 原生简中、100% 简中、125% 英文、200% 繁中半屏）共 32 场次、1,676 条断言验证：150% 简中 14 项核心与 Phase 4 验收套件 881/881 通过、125% 英文 264/264 通过、100% 简中 284/285、200% 繁中半屏 196/197（`paper-window-test` 47/49 中 2 项及 100%/200% 各 1 项均已确认属旧测试预期或模拟缩放舍入差异，无产品回归）；隐藏桌面未替代物理鼠标、真实输入法、前台 DWM 合成与双屏验收。

已按授权原子安装至 `D:\TeXworks-Research\TeXline.exe`（`73,188,894` 字节，`PerMonitorV2` 实测通过），同步更新绑定源码包 `TeXline-source.zip` 与只读 `resources/configuration/syntax-patterns.txt`；19 份个人设置 INI 保持 100% 未改动，未新增快捷方式。回退位于 `D:\TeXworks-Research\validation\deai-island-1.0-20261209-163031\installed-before`，候选包位于 `out/modern-ui/modern-ui-candidate.zip`，清理临时目录后项目目录实测总体积约 4.949 GB（严格低于 5.000 GB 硬上限）。

## 2026-12-09 1.0.0 现代字体引擎、Geist 字形栈与全界面细节精修（已安装）

嵌入 Windows `PerMonitorV2` 高 DPI 清单（并补齐 `src/CMakeLists.txt` 中 `TeXworks.rc` 对 manifest 的增量构建依赖），在 Qt 6.10.1 默认 DirectWrite 3 引擎下将 `smoothTextFont` 微调策略改为 `QFont::PreferDefaultHinting`，内置 SIL OFL 1.1 开源字体 `Geist`（4 字重）与 `Geist Mono`（5 字重）并把 `Noto Sans SC` 设为汉字最高优先回退，默认编辑器字体更新为 `Geist Mono 13pt / 142% 行距`（同步保留 `JetBrains Mono NL` 与 `PrefsDialog` 小数点字号兼容）。重绘 23 枚核心工作区图标为统一 `18×18` 像素对齐单色矢量线条；将顶栏主操作 `编译` 提升为纯白微边框触感卡片，重写左上角文件切换栏为带矢量文档图标、暖琥珀修改圆点、矢量下拉箭头并支持 RTL 镜像的 `FileSwitchButton`（只裁末尾应用后缀并修正 `WM_NCHITTEST` 半开区间 `qFloor` 映射）；升级专注模式顶边居中胶囊的微阴影与矢量图标并在窄宽下严格保序预算；优化 `LineNumberWidget` 比例字号、DemiBold 6 位数宽幅计算、当前行左侧 `2 px` 指示条与零分配绘制循环；统一命令面板 `32 px` 搜索框与等宽触感键帽，修复文章大纲状态栏章节标签与临时提示文字重叠及目录树选中胶囊样式，并补齐英文界面 `查阅此处上下文…` 词条。

同一最终候选（SHA-256 `425bce60ee7410a1cdf31cb89e7455cf003a3be403c54bf35f6828c4eb4de106`）在隔离隐藏桌面完成 4 缩放 × 3 语言全矩阵（150% 原生简中、100% 简中、125% 英文、200% 繁中半屏）共 25 组运行、1,270 条断言零失败（连同前期同源 150% 专项测试含 10 万行行号性能、设置重置、补全与字形测试，累计 1,642 条断言零失败），并经 GPT (`xhigh`) 独立只读对抗审计后逐项修复全部 P0/P1 边界；隐藏桌面未替代物理鼠标、真实输入法、前台 DWM 合成与双屏验收。

已按授权安装至 `D:\TeXworks-Research\TeXline.exe`（`73,171,486` 字节，内嵌 `RT_MANIFEST #1 PerMonitorV2` 实测通过），同步更新绑定源码包 `TeXline-source.zip` 与只读 `resources/configuration/syntax-patterns.txt`；19 份个人设置 INI 保持 100% 未改动，未新增快捷方式。回退位于 `D:\TeXworks-Research\validation\craft-typography-1.0-20261209-150207\installed-before`，候选包位于 `out/modern-ui/modern-ui-candidate.zip`，项目目录实测总体积约 4.977 GB（严格低于 5.000 GB 硬上限）。

## 2026-11-29 1.0.0 现代极简前端、高辨识度数学配色与微暖手稿纸专注模式（已安装）

统一普通模式顶栏与画布材质为暖灰 `#f7f7f5` 与纯白 `#ffffff`；修正 LaTeX／BibTeX 语法高亮对比度，将 `$`、`$$`、`\[ \]`、`\( \)` 公式门户独立为朱砂红加粗 `#c2410c;B`，换行 `\\`、分组与上下标 `[#{}^_&]` 及 `\left/\Bigl` 定界修饰为暖铜褐 `#b45309/#9a3412`，宏命令为群青蓝 `#0550ae`，环境为松林绿 `#15803d/#166534`，引用与文献命令为紫晶色 `#6d28d9;B`，配对括号改为暖金底色加下划线高亮。专注模式源码画布与行号槽切换为微暖手稿纸 `#fcfaf6` 与 `760 px` 窄版推演视幅，顶边悬停改为 `40 px` 轻声栏与居中可交互胶囊（显示当前文件名、所属章节 `§` 面包屑及聚光开关，Win32 `WM_NCHITTEST` 精确放行 `HTCLIENT`）；提供默认关闭、按需开启的数学语义块聚光（支持公式环境整体清晰、证明上方紧邻定理次级光晕及滚轮／滚动条拖动自动唤醒），打字机模式保持默认关闭。未增加常驻工具栏或联网组件。

同一最终候选完成 24 次隐藏桌面原生运行、1018 项断言通过，覆盖简中／英文／繁中、有效 100/125/150/200%、宽窗与 520 px 半屏、默认／专注切换、首行防遮挡、阅读锚点保持、真实 `WM_NCHITTEST` 胶囊命中、语法词法边界及三层亮度阶梯；两轮独立 C++/Qt6 对抗式代码审计检出的问题均已修复并纳入最终二进制复验。隐藏桌面未替代物理鼠标、真实输入法、前台 DWM 合成及双屏验收。

已按授权安装至 `D:\TeXworks-Research\TeXline.exe`（SHA-256 `aa4a2ab26d6dd1dd0faed013d0712ffa892790c343ebc10efa6e98e6a119e709`），同步更新配套 `TeXline-source.zip`（`bbb55e973eb9684993c16c9a1c7886be1896f9fbacbdc913fb7ab05f209852c0`）与只读 `resources/configuration/syntax-patterns.txt`（`79d93b1ea73bc8962b1bc6167ac2500dd4198527357816e557f930715f4ee906`）；19 份个人设置 INI 与其余 2240 项受保护文件哈希未变，未改动快捷方式或引导。回退位于 `D:\TeXworks-Research\validation\focus-palette-1.0-2026-11-29-231801\installed-before`（更早一版回退保留于 `modern-ui-1.0-2026-11-29-221046\installed-before`）。证据与体积记录见 `.local/fixes/2026-11-29-modern-ui/`。

## 2026-10-28 1.0.0 文件名入口与多文件切换（已验证候选，未安装）

左上角文件名改为可点击的“文件名 ▾”，打开现有项目文件列表；定位当前文件、展开父目录，同一会话在项目窗口间保留展开状态。复用已打开文件的缓冲区、光标与撤销记录。专注模式隐藏文件名，原有菜单入口仍可用。未加入题目识别、自动改稿或新侧栏。

同一候选 188 项检查通过：文件切换、既有 writing-polish 回归和 105 项应用自检。简中／英文／繁中，有效 100/125/150/200%，520 逻辑像素窄窗，专注进出和 Windows 标题区域命中；隐藏桌面合成事件不代表真实鼠标／IME 验收。补充测试曾因 qRound(int) 重载歧义未编译，通过修正夹具解决，应用未改。

安装版正在运行，未关闭进程、未替换程序；仍为此前 Beamer 修复版本。候选 out/file-switch/file-switch-candidate.zip 内含 TeXline.exe、对应源码包及验证记录。程序 SHA-256 `596ad4c2aded5bc8e329cfd503a5d11741bebfef6f366f29df41c533dd785595`。本轮证据 .local/fixes/2026-10-28-file-switch/validation.json；历史两批 reports 已在各自目录内归档并逐文件校验后去除散落副本，清单可恢复所有证据。最终体积见本轮 size-final.json。


## 2026-10-28 1.0.0 Beamer 逐张预览与局部分组兼容（已安装）

修复编译后预览缩小、USTC封面宏／外部表格使逐张映射停用、单页源码误退全文，以及新建讲稿不立即进入模式。收尾发现原稿由别处更新，另取17张独立快照，补齐紧接已知帧的独立单literal-frame局部样式组；整组只读结构范围，源码可编辑且一步撤销，严格用内frame第288行认证而非外组第289行。未知参数／条件／多帧／缺括号及组内续页继续安全降级，未放宽原SyncTeX核验。

最终同候选11次、687项检查通过，包含15张与17张两个独立副本、背景未保存失效、逐张对应、排序、跨文件剪切粘贴、撤销重做和失败恢复。三语言，有效100/125/150/200%，宽窗／740逻辑像素窄窗、专注进出（非专注内预览）。安装和回退各105项raw／身份核对；1335份原始输入与配套源码匹配。19份INI和其他资源／引导未改。物理鼠标、真实IME和任意动态模板未代验。

安装 `D:\TeXworks-Research\TeXline.exe`；程序 `dda20dc020a1f79ed104686684bde4db8eab69dcf970c6328f0731ee187f0080`；源码 `160c3617f535538261640f31e606ebbe0bd053d3cec1e798724058e3dc0aa084`；回退 `D:\TeXworks-Research\validation\beamer-group-1.0-2026-10-28-003748\installed-before`。证据 `.local/fixes/2026-10-27-beamer-repair/review.html`，最终体积见同目录 `size-final.json`。

## 2026-10-27 1.0.0 Beamer 预览与逐张源码修复（已安装）

以实际 USTC 讲稿独立副本重现并修复：编译后预览缩小、封面宏漏计及帧内表格输入使映射失败、结构编辑权限误当成全文显示。只识别有界零参单帧包装宏，注册递归字面表格输入，继续严格核验 SyncTeX；单帧可显示范围与整张编辑权限分开。排序和撤销不再持久切到全文。未映射时预览尺寸与阅读位置独立恢复，顶部显示真实物理 PDF 页码，新建讲稿立即调用已有识别并保留一步撤销。

功能候选10次、568项检查通过；最终候选单键繁体补译后另64项150%复验。三语言、有效100/125/150/200%、宽窗/740逻辑像素窄窗/专注进出，真实15页逐一对应；跨文件、复制剪切粘贴、取消、撤销/重做和失败恢复已覆盖。旧失败与更新夹具记录保留。安装与回退各105项，1335份原始输入核对，个人设置/资源未变，不更新引导。物理鼠标、真实IME与任意复杂动态模板未代验。

安装 `D:\TeXworks-Research\TeXline.exe`；程序 `1a8b764a20af6fdc09696eb9a88cfdb498a208665d8e28c482b326781142df32`；源码 `efca33fb2135b43339aca9a73d6f0a73d82d924217e9d87d9bf9b0e8547e444e`；回退 `D:\TeXworks-Research\validation\beamer-repair-1.0-2026-10-27-235606\installed-before`。证据 `.local/fixes/2026-10-27-beamer-repair/review.html`，最终体积见同目录 `size-final.json`。

## 2026-10-26 1.0.0 二次参数曲线外点切线（已安装）

复用原切线菜单及候选点，支持可解析的非退化二次参数曲线（含横／纵抛物线）的外点两支切线。标准calc/let按当前外点、坐标基及函数维护参数低／高两根；拒绝合并、越界、非二次与不可靠数值，不使用一般采样求根。结果坐标只读，字母仍可独立拖动。修复连续操作残留分支与已有多行函数声明的空白写回。取消、一步撤销和重开保留关系；无常驻控件或引导修改。

同候选9次、1476项相关检查；三语言、有效100/125/150/200%、宽窗与半屏，60个真实PGF锚点最大误差0.00453mm。安装与回退各105项，1333份原始输入一致。实图、9帧动图、独立复审和首轮产品失败与修复记录在`.local/fixes/2026-10-24-tikz-editing/review.html#external-followup`。

程序 `3b324cdf58182b7d7d8130b3365663357bac43590fb3d74aef2cf9fc10ec5742`；源码 `d11a7ba4545d77eab4f5889cf49f67d9c9b19d16cb1be835d616ffdddcfe9a13`；安装 `D:\TeXworks-Research\TeXline.exe`；回退 `D:\TeXworks-Research\validation\tikz-external-1.0-2026-10-26-231526\installed-before`。非二次函数外点切线、非等轴垂足、130图逐幅重建及物理输入未完成。体积见external-size-final.json。

## 2026-10-26 1.0.0 圆椭圆与外点切线（已安装）

复用原切线菜单、右键与候选点，支持普通圆／椭圆及过点圆的点切线和外点两支切线。标准calc/let关系随外点、圆心、半径更新，拒绝合并／消失／失效并保留原位置；结果坐标只读，字母仍可独立拖动。尺寸单列显示完整四位小数和单位。取消、一步撤销和重开保留关系；无常驻控件或引导修改。

同候选8次、1808项相关检查；三语言、有效100/125/150/200%、宽窗与半屏，210个真实PGF锚点最大误差约0.0382mm。安装与回退各105项，1330份原始输入一致。实图、9帧动图、独立复审和首轮夹具失败记录在`.local/fixes/2026-10-24-tikz-editing/review.html#conic-followup`。

程序 `5eafb1c69561cd9a2f2d0de2290782e4ebb7f90bb73cde5c775a7a949b8d41aa`；源码 `4114695325e52db3a1d34166854a5bb109fc2cecf7245cbb200e4336e9b1ffc6`；安装 `D:\TeXworks-Research\TeXline.exe`；回退 `D:\TeXworks-Research\validation\tikz-conic-1.0-2026-10-26-222341\installed-before`。任意函数外点切线、非等轴垂足、130图逐幅重建及物理输入未完成。体积见conic-size-final.json。

## 2026-10-25 1.0.0 约束点切线（已安装）

添加菜单与约束点右键复用切线入口。平面函数／参数曲线取点、参数输入、拖动和函数改写保持切向与相关交点联动；创建、改写、删除可一步撤销。导数方向归一化，删除时保留被引用定义与注释；保守拒绝PGF数值风险和不一致的旧导数。无新增常驻控件或引导修改。

同候选8次、1122项相关检查；三语言、有效100/125/150/200%、宽窗与半屏。117个真实PGF锚点最大约0.0063mm；安装与回退各105项，1327份原始输入一致。实图、9帧动图、独立复审和失败记录在`.local/fixes/2026-10-24-tikz-editing/review.html#tangent-followup`。

程序 `d71dc7486f0b19c6ed1ed963399a60a892163c4e5824d742a87b11c82bb2a0e0`；源码 `7738a5df19bef4bd10ea63fb71d5c1441bf20b5b4eaacff6cf6ac5e8335c8359`；安装 `D:\TeXworks-Research\TeXline.exe`；回退 `D:\TeXworks-Research\validation\tikz-tangent-1.0-2026-10-25-111618\installed-before`。普通圆／椭圆形状及外点切线、非等轴垂足、130图逐幅构造和物理输入仍未完成。体积见tangent-size-final.json。

## 2026-10-24 1.0.0 导入坐标物理位移（补充阶段已安装）

分离路径与节点位移，重复位移顺序累加，裸数位移按TeX磅；引用点拖动、属性输入、圆心与约束点联动保留源码关系。统一保护默认节点位移下的新辅助点，未知样式追加、坐标方向定位和中途样式变化保留源码。无新增常驻控件或引导更改。

同候选7次、881项相关检查；三语言、有效100/125/150/200%、宽窗/半屏；安装与回退各105项。1324项原始输入匹配；设置和资源未改。实图、真实PGF锚点、独立复审及回执位于`.local/fixes/2026-10-24-tikz-editing/review.html#coordinate-followup`。

程序 `2f0833d25bd502e222e16d1a8531591e190a0362f7dc59464ecff540cd667398`；源码 `7da7abdd2ec5a78541cbcfe5f7ef6740ce2db7c49997cfaf5777e04d3d952222`；安装 `D:\TeXworks-Research\TeXline.exe`；回退 `D:\TeXworks-Research\validation\tikz-coordinate-1.0-2026-10-24-223329\installed-before`。一般切线、130图逐幅重建、物理鼠标/IME和真实用户验收仍未完成。体积见coordinate-size-final.json。

## 2026-10-24 1.0.0 圆与椭圆约束点（补充阶段已安装）

复用曲线上点：圆、椭圆与圆心/过点构造的圆可取点并拖动，普通TikZ源码保留中心、半径及角度关系，相关中点/垂足/连线联动。没有新增常驻控件。真实PGF验证修复了半径单位语法、单行插入重叠和缩放后中心错位；复杂继承变换与带位移导入坐标保守拒绝，不冒充支持。

同候选7次、676项相关检查通过，三语言、有效100/125/150/200%、宽窗/半屏/专注；安装与回退各105项。1323份原始编译输入与包一致，设置和引导未改。独立复审及原失败证据保留。

程序 `195e57a245f0d088a65dc2b9a1b20f46ff841bd58ff5c579ffac251b331b0adb`；源码 `bdf3a849f638f61fe254d46d454775f8db25420061bb831d64b326ac5392d047`；安装 `D:\TeXworks-Research\TeXline.exe`；回退 `D:\TeXworks-Research\validation\tikz-ellipse-1.0-2026-10-24-220159\installed-before`。证据沿用`.local/fixes/2026-10-24-tikz-editing/review.html#ellipse-followup`。一般切线、130图逐幅从零构造、真实鼠标/IME和一般导入坐标位移语义仍未完成。体积见ellipse-size-final.json。

## 2026-10-24 1.0.0 TikZ 有限路径交点（补充阶段已安装）

添加菜单按三步选择两条路径及具体交点，使用普通TikZ intersections源码；移动上游图形重算，拒绝失效或不确定换支。字母独立拖动、Esc、一步撤销和重开通过。本阶段仅有限可解析平面路径，相切/重合/过近/自定义路径保留源码；空间投影不冒充空间交点。

最终同候选6次587项检查通过，三语言、有效100/125/150/200%、宽窗/半屏/专注。17点真实PGF对照最大误差约0.0133mm；独立复审与旧失败记录保留。安装/回退各105项，1321份原始构建输入与源码包一致，设置和引导未改。

程序 `a82a654763b4a0fe683869edf802ae5874bb5f7cdbf796be50583efcc2ddcae7`；源码 `a11509d762f928aecc492038d39ae44ac65d02603292d38fe53b5c8119b821e8`；安装 `D:\TeXworks-Research\TeXline.exe`；回退 `D:\TeXworks-Research\validation\tikz-intersection-1.0-2026-10-24-212100\installed-before`。沿用`.local/fixes/2026-10-24-tikz-editing/review.html#intersection-followup`及intersection前缀收据。真实鼠标/IME、圆上约束点、切线和全部130图逐幅从零重建仍未完成。最终体积见intersection-size-final.json。

## 2026-10-24 1.0.0 TikZ 字母独立拖动（补充阶段已安装）

字母可直接拖开，点坐标与构造关系不变；支持方向键、双击文字、Esc、草稿一步撤销、应用后重开及原文一步撤销。同一点的多个标注各自编辑，字号和删除不会误改点或其他字母。采用普通 TikZ 位移参数，保留已有字体、单位与无关源码；不可靠的宏／变换保留源码编辑。同时补齐受支持参数曲线上的点及沿曲线拖动，复用既有中点、垂足与连线；无常驻新增按钮，不更新引导。

独立复审发现的删除目标、公式焦点、锚点顺序、路径计时、标签命中和多标签状态问题均已修复；核心回归发现的 below=of 相对节点兼容问题也已修复。最终同候选7次491项检查通过，覆盖三语言、有效100/125/150/200%、宽窗／半屏／专注、取消／焦点、撤销／重做、重开及真实PGF物理位移核对。旧失败记录保留；第一次PGF测量错误来自夹具局部坐标，已改为绝对物理坐标核对。1318项原始构建输入与配套源码一致。安装与回退各105项私有自检通过，19份INI、1494项设置／资源未变。

安装 `D:\TeXworks-Research\TeXline.exe`，版本1.0.0，SHA-256 `62a5940c39bc1baad841990003afe97d53aebd8e41814cb422dc72f7b4fcce57`；源码 `ad91f0daad34925a620a268c0bc5c08cf655d8aa53bb56f83e2c536f8ed4eddf`；回退 `D:\TeXworks-Research\validation\tikz-label-1.0-2026-10-24-202053\installed-before`。证据沿用 `.local/fixes/2026-10-24-tikz-editing/review.html#label-followup` 与 `label-` 收据，实际10帧动图播放一次。半屏方位菜单的实际滚动与弹出后Esc焦点未单独验证；物理鼠标、IME、陌生用户和全部130图逐幅构造仍未代验。一般曲线求交／切线和任意宏不在此阶段实现范围。最终目录体积见 `label-size-final.json`。

## 2026-10-24 1.0.0 TikZ 原稿虚线保真（补充阶段已安装）

原稿中的数值自定义虚线可识别、拖动及重编辑，画布节距不随线宽漂移；虚线参数沿用现有线型菜单按需展开。保留未改字段的单位与精度，非法输入不覆盖草稿，取消／Esc与一步撤销已验证。独立复审发现的非法缓存、长输入截断和单字段精度问题均修复，真实画面发现的繁体单位不一致也已统一。

功能候选 cef5a747 五次427项通过；最终候选只改变一个繁体译文值，再以繁体150%复验73项。其余1312项构建输入原字节不变，未把旧427项记为最终二进制重跑。覆盖三语言、有效100/125/150/200%、半屏／专注和真实TeX；安装与回退副本各105项私有自检通过。隐藏原生事件不替代物理鼠标、IME或首次用户试用；130幅原图仍未逐幅全部重建。证据沿用 `.local/fixes/2026-10-24-tikz-editing/review.html` 的补充阶段，逐次收据使用 `stroke-` 前缀。

安装 `D:\TeXworks-Research\TeXline.exe`，版本1.0.0，SHA-256 `e6ecc9ff74be75aad68585ec4b4ae1fe329226db3a5294270c70b00f82444345`；源码 `a0550ce07d995b85e2979571cc639450fbf49da7e15a0ae99ce2af5aad35b060`；回退 `D:\TeXworks-Research\validation\tikz-stroke-1.0-2026-10-24-191047\installed-before`。安装时19份INI、1494项设置／资源未变，不更新引导。最终项目体积见同目录 `stroke-size-final.json`。

## 2026-10-24 1.0.0 按需 TikZ 可视构造（本阶段已安装）

复用现有图入口、编辑此处、SourceEdit 跨文件一次撤销和本地草稿排版；新增命令搜索 TikZ 的直接入口，主界面不添按钮。画布支持点、连线、流程图、平面构造、参数曲线及明确 XYZ 的空间示意；属性随选择出现，保留普通 TikZ，未知宏／作用域留在源码和实际排版预览。默认黑白，已有颜色保留。采用原始黑白棱锥进行从零重建比对；Elementary_Math 已清点 495 处／130 幅去重图、25 图像链接、114 绘图脚本，但不称为130幅逐幅重建完成，也不提供一般曲面交线或符号约束求解。

独立复审发现并修复未知引用删除、空白点名冲突、嵌套作用域配对、坐标单位裁切、极大空间坐标网格绘制量及无效输入被覆盖六项问题。新候选11次1096项针对检查通过，覆盖三语言、有效100/125/150/200%、普通／专注、宽窗／半屏、取消/Esc与焦点、原生输入事务、跨文件撤销／重做、已有图重开及实际TeX成图；空间旧夹具直接setText未标记用户输入而产生的失败及随后越界单列保留，修成实际按键后70项通过，未计旧失败为通过。200%坐标取景补证135项通过；1312项构建输入与配套源码原始字节一致。真实物理鼠标、IME、前台合成、首次用户和全部130图逐幅操作未代验。证据、实际动图、补丁与问题清单：`.local/fixes/2026-10-24-tikz-editing/review.html`。

安装 `D:\TeXworks-Research\TeXline.exe`，版本1.0.0，SHA-256 `de5e282f710cff7c8c31c7e80092b587a396328dd68c85830308271759261b47`；源码 `b0e1b7f6f03547b616575716fa4002aceba0f973463e7247dc627e36ca881d58`。安装与回退私有副本各105项自检通过，安装时19份INI及1494项设置／资源未变，不更新引导。回退：`D:\TeXworks-Research\validation\tikz-editing-1.0-2026-10-24-183255\installed-before`。交付清理后完整项目实测约4.983 GB，未超过5 GB；详见本轮 size-final.json。

## 2026-10-24 1.0.0 本机原生草稿预览编译复用（已安装）

表格、公式、多图及逐步显示的草稿预览复用当前临时编辑器的独立工作目录。依据辅助文件变化及重排提示决定遍数；导言、资源或引擎变化会重建，取消／失败不会复用不完整状态，损坏辅助文件可退回独立完整编译。依赖按内容核对，编译记录先去重再解析；关闭后的清理在后台进行。沿用原生引擎与正式全文编译，不新增运行时、控件或引导内容。

同机、同样稿、同设置串行 ABBA：热编辑准备 PDF 的中位数，pdfLaTeX 表格 1938→1176 ms、Beamer 3090→1824 ms、XeLaTeX 中文 6172→3452 ms；包含未改动的 450 ms 等待和绘制的表格预览 2515→1675 ms。各 10／12 个热样本，观测尾部均降低。首次会话增加约 0.10–0.18 s 依赖核对；系统缓存已热，不代表系统冷启动。带 biblatex 的独立样稿首次需三遍稳定辅助状态，随后一遍。完整数据、同尺寸真实画面、失败回执和补丁：`.local/fixes/2026-10-24-compile-reuse/review.html`。

同候选 13 次针对性运行、600 项检查通过，覆盖原生四引擎、真实 PDF 像素一致性、编号、同尺寸同时间样式修改、跨文件编辑、取消、错误和缺失依赖恢复、撤销／重做、Beamer 叠层、导出及正式编译。覆盖三语言、普通／专注、宽窗／半屏和有效 100/125/150/200%；不是全仓库或真实用户、鼠标、输入法、前台合成与所有第三方模板验收。源码相对安装前仅四个编译相关文件变化，271 项实际构建源码核对一致。

安装 `D:\TeXworks-Research\TeXline.exe`，版本 1.0.0，SHA-256 `57ff373131518716b77d9b841a54d0ded265746152f838ad2562cdbe98de6ba2`；配套源码 SHA-256 `4959cf3f5425db9e0c1a2ffeb2d703a76cb31a5dd14ccb6a5e9fb8ae0d55b520`。安装副本及回退副本各 105 项自检通过，19 份 INI、1494 项设置／资源未变。回退：`D:\TeXworks-Research\validation\compile-reuse-1.0-2026-10-24-093152\installed-before`。没有启动个人设置下的编辑器，回退为独立副本检查。

## 2026-10-24 1.0（1.0.0）空白页（已安装）

按用户要求完成两轮 imagegen 后实现“新建文件／打开文件”和最多三条最近文件；普通文档、讲稿、空白源码直接从当前空白页开始，更多模板和最近文件复用既有入口。设置可关闭最近列表，输入后退场，空白未命名文件禁用编译。此前 1.1.x 按未发布测试版本保留，不覆盖旧冻结资料。

精简实机验证发现并修复模板取消后失去活动窗口，以及失效最近文件的错误框归属将被删除的隐藏窗口；给共享模板入口补所属窗口关系，文件读取失败提示使用可见发起窗口。保留防抢焦点守卫。新建菜单仍沿用现有控件，未更新引导。

同一候选 `791c526c4a7d433f95d374a49eb20a489d4438b4b96de6d6e97c01d9d78e3d50` 通过 7 次针对运行、923 项检查，覆盖三语言、有效 100/125/150/200%、实际半屏、普通／专注、取消与焦点、一步撤销／重做、同名最近文件实际打开、失效记录提示和设置保存／取消。六个三语言文档／讲稿新样稿经过正常 Save As 与 Compile，核对实际保存路径和 PDF 正文。旧失败及夹具修正单独保留，不计入通过；不称为全仓测试或性能提速。

已按授权安装到 `D:\TeXworks-Research`，版本 1.0.0；安装与 1.1.11 回退副本各通过 105 项私有自检。19 份个人设置 INI、其他资源与引导校验不变。回退：`D:\TeXworks-Research\validation\first-release-1.0-2026-10-24-035935\installed-before`。源码包 SHA-256 `44203c677ea642e129e9160dbef58ddfcdba2c6fed958478e5f307f9754134de`。源码、候选、修正依赖、实图及回执见 `.local/fixes/2026-10-24-start-design/review.html`、`compiled.json`、`release-validation.json`、`post-install-validation.json`。真实物理鼠标、系统输入法、前台合成、混合缩放双屏与陌生用户试用未代验。

交付前完整项目目录实测 4.996 GB；已清理本轮私有运行环境、可重建缓存与重复下载，验证记录、实图、六份样稿和 PDF、源码及安装回退保留，见 `size-delivery.json`、`cleanup-delivery.json`。

## 2026-10-24 v1.1.11 写作起点与自动衔接（已安装）

沿用 1.1.10。空白页提供“打开文件／从模板开始”，字体和行距可立即预览并取消恢复，专注切换保留章节范围与写作位置。并入 OneDrive／Google Drive 本地目录识别、自动对象预览与备注提交、返回后本地刷新、子文件补包及跨文件原生撤销、图片路径别名、最近现场恢复、文献文件发现和自动项目搜索。未增加常驻工具栏，未更新引导。

同一候选 `3cf4a34e6259995e4e2a1a0d53e4133936c71c03e2f6a06638b1430ad99a286b` 通过 33 次原生运行、2117 项针对性检查，覆盖本轮新增流程和相关回归、三语言、有效 100/125/150/200%、普通／专注与半屏，包含真实 BibTeX／Biber 编译、跨文件撤销、现场恢复、长文布局与动画状态。夹具缺少头文件、跨文件章节样稿前提和 Biber 深临时路径解包失败单独保留修正，没有计入通过；产品二进制在验证期间未改。独立复审通过，不将这些结果称为全仓测试或新的全面提速。

用户保存退出后，已安装到 `D:\TeXworks-Research`。安装副本和 1.1.10 回退副本分别在未激活的隐藏桌面各通过 105 项私有自检；19 份设置 INI 和其余资源哈希未变。回退位置 `D:\TeXworks-Research\validation\writing-start-2026-10-24-031431\installed-before`。源码包 SHA-256 `3dd640396d3c9653e95fa2bde2b0f857a558677f7ce0dfc17211ffe904c02936`。候选、源码与五份修正依赖身份、同尺寸画面、实际动图、运行分布和安装回执见 `.local/fixes/2026-10-24-writing-start/review.html`、`release-validation.json`、`post-install-validation.json`。真实输入法、物理鼠标、前台合成、混合缩放双屏、真实网盘客户端及陌生用户试用未代验。 交付前完整项目目录为 4.988 GB，见 `size-release-final.json`；测试运行环境与重复下载副本已清理，实际画面、报告和回退保留。

## 2026-10-23 v1.1.10 主界面与设置精简（已安装）

设置从九类归为六类，写作、专注与补全共用一页；片段管理按需进入并占用同一页，保留同一份草稿、列表位置及返回前的设置滚动位置。编译工具和低频设置按需展开，菜单与快捷键共用一个分类。保存、取消、重置、搜索和旧命令的直接入口保留。正文用一个范围菜单表达全文／本节，侧栏章节与查阅共用入口；讲稿排序靠近新建，备注进入既有预览菜单。未增加常驻工具栏，未修改引导。

独立复审发现并修复片段管理双滚动、返回标题省略、搜索目标未完整滚入视口，以及英文按钮助记符计宽不一致。按钮按 Qt 实际省略判断的原始文本计宽，保留原助记符语义；验证使用样式内容矩形与整行视口位置，不能仅凭 isVisible 通过。

实现候选 `eb7761299232f9dec4623c902868c28745249948ec51c2d80e9612c795af5837` 完成三语言、有效 100/125/150/200%、普通／专注、宽窗／半屏矩阵，共 44 次原生运行、3310 项检查。最后只统一繁体分类“菜單與快捷鍵”，交付候选 `9b071c93986c28b244c24c43c1f3309baff763de8159b8a91c37e3b565791746` 另完成繁体 100/200% 的 6 次针对运行、470 项检查。1302 份构建输入逐一对照，除该字典值外均相同，5 份修正依赖归档一致；不把前一矩阵说成在后一二进制上运行。一次私有设置目录占用导致的启动前中断单独记录，未计通过，仅补跑未启动项。

同机、同样稿、同设置的 100% 对照，每宽度 19 次实际设置切换：880 px 中位 3.64 → 3.50 ms、最大 4.62 → 5.58 ms；520 px 中位 3.21 → 3.18 ms、最大 4.77 → 4.32 ms。统计调用与事件处理，整体保持同一量级，不宣称动画或编译全面提速。真实控件动图、同尺寸前后画面、原始数据和安装／回退回执位于 `.local/fixes/2026-10-23-minimality/review.html`。

已安装到 `D:\TeXworks-Research`。安装与原版回退副本各通过 105 项私有自检，19 份设置 INI 与其余资源哈希未变；原 1.1.9 程序与源码位于 `D:\TeXworks-Research\validation\minimality-2026-10-23-210153\installed-before`。安装回执见 `minimal-install.json`、`minimal-post-install-validation.json`；完整项目目录为 4.956 GB，见 `size-final.json`，历史源码包无损归档且逐项校验。隐藏桌面没有替代物理鼠标、真实输入法、前台合成、混合缩放双屏及陌生用户试用。

## 2026-10-23 v1.1.9 写作流程衔接（已验证）

沿用 1.1.8，核对六条核心写作流程。修复引用选择与详情不一致、空搜索旧候选、缺失文献反馈、局部版本过期比较刷新、查阅旧结果与跨文件返回位置、写作现场和讲稿预览状态。引导仅完善三语言首屏键盘和窄窗布局，六页文字与演示不改。

补齐首次关联文献后的原窗口选择、普通 article 的兼容文献样式、Windows 上 Biber 的项目路径处理，以及实际文献错误的恢复提示。查阅刷新校验源文件内容并取消过期结果，保留跨文件返回锚点；写作现场恢复章节范围、选区方向、查阅对象、PDF 位置及讲稿展开状态，新的输入或滚动可立即取消延后恢复。

候选通过 63 次原生运行、4396 项检查和独立复审，覆盖简体／繁体／英文、有效 100/125/150/200%、普通／专注、宽窗／半屏，以及适用的取消、焦点、撤销、跨文件与失败恢复。六条首用流程另有实际控件录制；历史样本缺失、旧语言断言和录制取景失败单独保留，不计为通过。候选 SHA-256 `14bd9c8356ab4d619d3485e4354469189f3acd324bc5586b5221a5ce43119b07`，1301 份构建输入与工作区一致，18 份六页引导资源未变。

动画复用既有机制，仅针对分段测量确认的构造开销延迟创建片段试写编辑器。同机相同 180 万字符样稿的最终相邻 100% 对照：片段弹窗调用中位 52.54 → 34.64 ms，最大 55.84 → 40.69 ms；专注切换中位 50.86 → 48.86 ms；侧栏中位 39.55 → 43.03 ms，最大 84.64 → 50.84 ms；设置中位 3.32 → 3.69 ms。侧栏中位略增，早期 341.94 ms 事件长停顿未在最终相邻对照复现、原因未定；200% 半屏仍观察到 143.21 ms 响应间隔。不宣称全部动画提速或消除卡顿，这些是隐藏桌面原生事件指标，不能替代前台显示器帧率。

问题队列、同尺寸前后画面、11 段实际控件动图、性能原始记录及安装／回退回执位于 `.local/fixes/2026-10-23-menu-choice`，本轮入口为 `continuity-review.html`。安装状态以 `continuity-install.json` 和 `continuity-post-install-validation.json` 为准。真实输入法、物理鼠标、前台合成、双屏及陌生用户首次试用尚未验收；英文单复数及少量繁体菜单用词差异作为低影响遗留记录。

## 2026-10-23 v1.1.8 菜单与面板自定义（已验证）

正文右键、编辑、插入及幻灯片菜单采用统一可选入口定义。设置 → 菜单与面板选择额外入口，默认保留基础编辑和当前位置相关操作。菜单借用原命令，只移除菜单项，不改变命令可见状态、快捷键所属控件或命令搜索；普通／专注共享配置。保存下次展开即生效，取消不写入，重置本页恢复默认，设置搜索可定位到内部菜单分组。

“设为引文”从编辑统一归入插入，与命令注册一致。幻灯片右键按剪贴板、编排和撤销重做分组；保留筛选、导出、完整源码及导言与模板，重复的导言和缩略图快捷入口可选。未增加常驻按钮，未更新引导。使用同一独立样稿的可见操作项：正文选区右键 14 → 10，编辑 18 → 11，插入 8 → 6；不是易用性或性能评分。

候选通过 19 次相关原生运行、1400 项检查，覆盖简体／繁体／英文、有效 100/125/150/200%、半屏、普通／专注、设置保存／取消／重置／搜索、连续切换、晚注册与销毁命令、隐藏命令的搜索与合成快捷键输入、一步撤销及幻灯片多选复制粘贴。候选 SHA-256 `4ed77099e81d6cf5dd6329d8ee612d1c21d2d059724ceb21d14b4f8a34575665`。原生菜单与设置截图、验证和安装回退回执位于 `.local/fixes/2026-10-23-menu-choice/review.html`。真实鼠标、输入法及陌生用户首次使用尚未验收；不宣称本轮提升动画或编译性能。机制说明见 [菜单与面板](MENU-CUSTOMIZATION.md)。

## 2026-10-23 v1.1.7 动画专项与语言开头页（已验证）

专注切换只捕获、重绘界面边缘，排除正文与 PDF 阅读区域；侧栏与弹窗的过渡层完整绘制自身背景，避免每帧连带重绘底下的编辑器。专注模式可从当前合成画面立即反向，不排队；输入、滚动及内容变动仍立即结束过渡，沿用现有节奏与缓动。未增加常驻控件或装饰动画。

实际动图复审发现“侧栏打开时进入专注”仍会重复塑形；专注折叠/恢复侧栏现与直接侧栏开合共用同一宽度排版缓存事务。新增开/关侧栏两组专注测量，并逐次检查光标、选区和阅读锚点，避免仅测量关闭侧栏的轻量路径。

修复 Qt 依赖更新后未被识别的源码排版能力开关；复用已验证的增量排版修正。对于至少一百万字符的源码，Qt 原有后台排版计时器每批目标从最高 200,000 字符限制为 8,000（单个长段落可超过该目标），前台光标、绘制及整篇尺寸请求仍同步满足。保留之前全部 Qt 修正及独立依赖回退，修正源码与哈希见 `BUILD_RESEARCH_WINDOWS.md`、`docs/dependency-provenance.json`。

同机相同独立样稿、无并行构建或录制的 100% 对照：长文侧栏操作中位 43.70 → 43.34 ms；最坏响应间隔 243.39 → 62.91 ms；每次过渡绘制次数中位 3.5 → 19。短文侧栏正文重绘中位 22 → 2 次。重点改善过渡中的停顿，不宣称首次长文布局成本消失；这些是原生事件/绘制指标，不是前台显示器帧率。

引导开头页提供等宽同排的“简体中文／繁體中文／English”，选择后保存语言。六页引导内容、媒体和触发规则未改。删除写作现场、局部版本、幻灯片主题、图片、导出及分支视图的重复用途/操作说明，保留字段、必要入口和错误反馈。

最终候选通过 39 次原生运行、2701 项检查，覆盖有效 100/125/150/200%、简体/繁体/英文、宽窗/半屏、普通/专注、快速反向、动画中输入、合成输入事件、Esc/焦点/选区/滚动/撤销，以及跨文件写作恢复和可视化编辑。新增长文中段/末尾/等长改字/撤销/字体变化与冷排版的逐像素及几何对照。候选 SHA-256 `c39eb9200f8af1ede163d9e3695e3cb353fefdb37d7c350cb66817293b0fd30a`；源码、候选与修正依赖已核对一致。

真实原生控件录制、前后性能明细、安装/回退自检与完整目录体积回执位于 `.local/fixes/2026-10-23-motion-flow`，入口 `review.html`。录制在未激活的隐藏桌面完成，动作由测试驱动；真实输入法候选窗、物理鼠标、前台 DWM、混合缩放双屏与陌生用户试用尚未验收。

## 2026-10-23 v1.1.6 界面成熟度、操作与繁体中文（已安装）

设置分类复用通用 15 px 字号，调整纵向留白；设置搜索按目标控件去重，单击或 Enter 定位结果，Esc 先清空搜索再关闭，避免搜索时误触保存。沿用浅色按钮与已有布局，不增加常驻工具栏。新增繁體中文选项及 1690 条静态界面文案，共享简繁／英文显示、搜索与常用区域用词；正文、文件名、用户输入和格式化参数不转换。引导未更新。候选同时包含上一轮已验证的可视化编辑器重做。维护约定见 [界面成熟度与语言](MATURITY-UI.md)。

翻译显示使用反向索引与有界缓存；沿用既有动效，窗口捕获超过两帧预算时直接展示可操作内容。编译提交在每个事务边界合并共同依赖的读取，保留前后内容校验与失败回退。同机固定样稿包含 5.8 MB 图片，实际 pdfLaTeX 的前／后／前对照中，结果校验中位 338.04 → 268.60 ms（减少 20.5%）；准备、排版和提交合计 1055.91 → 1013.06 ms（观测减少 4.1%，不包括 PDF 首屏）。长文侧栏中位 43.98 → 43.85 ms，基本持平，不宣称显著加速。

同一最终候选通过 32 次原生运行、1770 项检查，覆盖简体／繁体／英文、有效 100/125/150/200%、宽窗／半屏，并回归设置、菜单、动效、编译、写作恢复及可视化编辑。早期夹具错误和过时菜单断言保留单独复审记录，未混入最终通过统计。源码、候选、源码包与修正依赖已核对一致；候选 SHA-256 `8010762463d5916fbce280f182862970fef716c6824e7d2bc2b65bdd35b48115`。

用户保存退出后，已安装至 `D:\TeXworks-Research`。安装程序与回退程序分别以独立副本、私有设置在隐藏桌面运行，各通过 105 项自检；19 份 INI 与 1450 项设置／资源哈希未变，未增加快捷方式或更新引导。原安装版本 1.1.4 的程序与源码保留于 `D:\TeXworks-Research\validation\maturity-2026-10-23-073416\installed-before`，未关闭用户进程。安装与回退状态、项目完整体积及无损归档回执见 `.local/fixes/2026-10-23-maturity`。同尺寸实际窗口对照、繁体界面、两段真实控件录制与性能数据见该目录的 `review.html`。物理鼠标、真实输入法、前台合成、混合缩放双屏、陌生用户试用及繁体母语用户校稿未覆盖。

## 2026-10-23 v1.1.5 可视化对象编辑重做（已验证，安装待退出）

多图排版、公式结构与幻灯片逐步显示改为共用浅色工作台：主要区域显示编辑对象或实际排版，右侧提供当前对象的调整项。多图使用直接排列画布；公式使用矩阵／分段结构及括号；逐步显示使用大幅讲稿预览、内容列表与 SVG 切步箭头。统一 15 px 界面文字、间距、浅色按钮和底部操作，移除表格外壳、上下重复预览和常驻刷新按钮；预览自动更新，手动更新收进已有菜单。新窗口随写作窗口宽度适配，不增加常驻工具栏，不更新引导。

复用源码事务、资源导入、项目预览和统一命令。支持已有标准内容重新编辑、取消／Esc、焦点恢复和一步撤销／重做。保留标签和外围环境；资源或原稿变化时保留草稿、停止应用。支持主文件及当前文件的字面量图片搜索路径，子文件复用主文件宏包；复杂自定义排版与相对显示规则留在源码中编辑。使用与范围见 [可视化对象编辑](VISUAL-AUTHORING.md)。

最终同一候选 22 次原生运行、1169 项检查通过，覆盖中英文、有效 100/125/150/200%、宽窗／半屏、普通／专注，回归原有插图、表格、引用、幻灯片、菜单入口、首次使用及预览展开。独立约 137 万字符文稿中，9 次打开并绘制公式编辑器中位 22.68 ms、最大 28.62 ms；9 次缓存切步并绘制窗口中位 4.24 ms、最大 4.95 ms。均为隐藏桌面事件与光栅化测量，没有可比的重做前性能基线，不宣称加速。

源码、候选和修正依赖已核对一致，引导内容、媒体和实现文件哈希未变。候选 SHA-256 `ed7294e03c33cc989f2ce0f8ae1b59a26443cf529b1fec56b47bc2540fbeea13`。当前安装检查检测到运行中的程序，按约定保留候选并请求用户保存退出，未强行关闭。最终安装、回退和目录体积以 `.local/fixes/2026-10-23-visual-authoring` 中的回执为准。

实机同尺寸前后对照、独立论文示例和三段真实运行录制：`.local/fixes/2026-10-23-visual-authoring/review.html`。录制为真实窗口中的脚本操作；物理鼠标、真实输入法、前台合成、混合缩放双屏和陌生用户试用未覆盖。

## 2026-10-22 v1.1.4 首次操作、意图搜索与单行查找

菜单、右键和命令面板统一使用“查阅此处上下文”“保留选区版本”“保存写作现场”等动作入口。正文右键只保留当前位置与选区有关的操作。首次保存预填可修改名称、展示内容摘录，并隐藏空列表和不可用的恢复操作；引用窗口空态直接提供关联文献文件。命令面板复用本地词表，支持“改之前备份”“接着写”“哪里用到”等意图，当前可用结果优先，主要操作附一行用途。

查找始终一行，只占源码区；范围始终可见，替换与低频选项进入菜单，Ctrl+H 直接打开临时替换面板。Esc 先关面板再关查找。窄区隐藏的前后按钮可从菜单或 Enter/Shift+Enter 操作，保留替换算法、范围与撤销行为。

按本轮授权更新六页引导为打开论文并看到 PDF、插入引用、查阅引用并返回、保留证明版本并取回、关闭后恢复现场、讲稿排序及展开预览。12 段中英文原生录制保留操作时间；查阅、版本、现场和文献入口可按需打开对应短示范。已看过引导的用户不会因内容更新重新收到启动提示。

同一候选 30 次原生运行、1576 项检查通过，覆盖中英文、有效 100/125/150/200%、宽窗与半屏，回归取消/Esc、选区与焦点、撤销/重做、跨文件定位与恢复、六页播放及解码器释放。96 组预览展开/返回事件处理中位 25.0 ms、最大 58 ms；不是显示器帧时间，不宣称相对加速。

真实陌生用户试用尚未开展，物理鼠标、真实输入法、前台合成和混合缩放双屏未覆盖，本轮未新增大型文稿压力对照。六项真实试用任务单与同尺寸前后图见 `.local/fixes/2026-10-22-first-use/review.html`。安装状态、回退路径、私有设置保护、完整源码核对及项目体积以该目录的交付回执为准。

## 2026-10-22 v1.1.3 源码查找布局与幻灯片展开预览（已安装）

查找栏移入源码区域，右边缘与编辑区对齐，打开时不再占据左侧列表与 PDF 的顶部；窄编辑区内查找控件换行，范围保持可见。预览右上角使用 SVG 展开／收起图标，展开时暂时隐藏源码，只留列表和大预览。再次点击或 Esc 返回；同页恢复原选区、滚动和焦点，浏览跨文件幻灯片时保持预览，返回编辑再进入对应源码。源码查找、编辑正文、导言及专注模式入口正确退出展开状态；关闭窗口前恢复布局，不持久化临时隐藏状态。引导未更新。

最终候选 13 次原生运行、437 项检查通过，覆盖中英文及有效 100/125/150/200%、宽窗／半屏、同页与跨文件、Esc、焦点、快速切换，并回归查找替换、文章模式、原有入口及菜单生命周期。96 组展开／返回配对事件处理耗时中位数 25 ms、最大 53 ms；这是隐藏桌面的事件处理测量，不代表显示器刷新时间或相对旧版加速。真实鼠标、输入法、前台合成、双屏混合缩放及大型讲稿压力未纳入本轮新增场景的验收。

安装版本 1.1.3，程序 SHA-256 `1e45e893c763e7cda685337910fd95a66234122929e0c4221631670a8f311d5d`；源码包 SHA-256 `71a1250cd9751ce856489ad430d4221a88c5fc5b77b4ac1ec802a59d04d84fa5`。安装和回退副本各 105 项自检通过，19 份 INI 与 1365 项设置／资源未变；未新建快捷方式或关闭用户进程。1.1.2 回退保留于 `D:\TeXworks-Research\validation\preview-layout-2026-10-22-213112\installed-before`。

同尺寸实际窗口对照、最终回执及本轮源码差异：`.local/fixes/2026-10-22-preview-layout/review.html`。源码、候选和修正依赖已核对一致；已结束的测试程序和运行目录清理，必要候选以无损压缩保存，旧候选与安装回退核对后去重。项目总量以本轮 `size-final.json` 的完整目录实测为准。

## 2026-10-22 v1.1.2 写作入口与幻灯片查找（已安装）

查阅上下文进入主菜单首层，正文右键可查阅点击位置而不移动写作光标或清除选区；有选区时提供“保存选区版本…”。写作现场进入正文右键和文件菜单的保存附近，原有局部版本管理入口保留。复用原命令和弹窗，不新增常驻按钮、工具栏或引导内容。

幻灯片模式顶部已有结构按钮及 `Ctrl+Shift+O` 直接展开／收起左侧幻灯片列表，“查看”菜单同步标识列表状态。左侧筛选明确限定幻灯片标题、章节与页码；顶部源码查找输入框限制宽度，范围直接显示为当前张源码、文件源码、选区源码或已打开源码，不再藏在选项中。范围算法和替换逻辑保持原实现，不宣称性能加速。

最终同候选 23 次原生运行、811 项检查通过；包含中英文、有效 100/125/150/200% 缩放、宽窗／半屏、普通／专注、正文右键及选区保留、取消/Esc、焦点、查找替换与撤销，另回归写作上下文、幻灯片连续操作及章节范围。旧章节测试仍要求“本节”，已改为“本节源码”，保留原范围标识断言和旧失败记录；重跑 71 项通过。真实鼠标、输入法和前台合成未覆盖。

安装 `D:\TeXworks-Research\TeXline.exe`，版本 1.1.2，SHA-256 `19b5991ed8e792146b9fbc98c8312b1fd6e1a7594e297460b07177771bc2ccef`；配套源码 SHA-256 `7bd7ffe79bfff52207751fee5c5c8ecd976f6c0f199f627014d488d6c06ca792`。安装副本与回退副本各 105 项自检通过，19 份 INI 和共 1365 项设置／资源未变。回退：`D:\TeXworks-Research\validation\entry-polish-2026-10-22-205812\installed-before`。先检测到运行中的编辑器而停止安装，收到用户退出确认后完成；未强行关闭进程。

同尺寸原生前后图及全部回执：`.local/fixes/2026-10-22-entry-polish/review.html`。源码、候选和修正依赖核验一致，引导资源未变。

交付前全项目实测约 4.981 GB（十进制，包含隐藏目录、Git、归档及构建，无枚举错误），低于 5 GB。已结束测试程序清理；历史候选与安装回退逐字节核对后去重，报告和原生截图保留。

## 2026-10-22 v1.1.1 写作上下文与可靠性（已安装）

新增显式引用的查阅上下文、命名写作现场、局部改写版本和默认关闭的打字机模式，复用现有固定查阅、导航历史、本地历史与 Git 入口。跨文件位置恢复采用内容锚点，歧义时拒绝错误定位；局部恢复支持撤销。查阅、现场和局部版本窗口统一为 15 px 界面文字，以字重、间距和浅色区分层级，精确源码对照沿用编辑字体。不增加常驻工具栏，不更新引导。使用说明见 [写作上下文](WRITING-CONTEXT.md)。

同时补齐受保护的保存重试、文献批量导入及默认关闭的已有条目更新、DOI/arXiv 去重与 ZIP 项目导入。最终同候选 42 次原生运行、3286 项断言通过，覆盖中英文、半屏及有效 100/125/150/200% 缩放；另完成性能对照和原生录制。历史 reference-coverage 三套语料缺失，该次前置条件失败保留且未计为通过；使用独立样稿的 stale-pdf 实际编译及定位回归通过。

1500 条文献预览以本轮批量化前候选为基线，ABBA 串行测量中位数从 4856 ms 降至 607 ms；新增身份核对使纯合并部分从 9.5 ms 增至 53.5 ms。不是与已安装 1.1.0 的完整性能比较。约 170 万字符稿普通输入分组中位数 10.96–14.75 ms，打字机模式 9.90–9.99 ms；样本仅支持此次观测，不宣称模式使输入加速。真实前后图、原生帧动图与完整回执：`.local/fixes/2026-10-22-research-readiness/review.html`。

已安装 `D:\TeXworks-Research\TeXline.exe`，版本 1.1.1，SHA-256 `e9c1902483f22a71e5dc976d9a0c544bc338c185b984b39082b84a2d885e4420`；对应源码包 SHA-256 `25a11e50d6ea2cc00116a5462e791d934b0edb259b9257e1b29ab562f3aa0524`。安装副本与回退副本各通过 105 项自检，1344 项设置/资源保持一致。回退：`D:\TeXworks-Research\validation\research-readiness-2026-10-22-200831\installed-before`。未关闭用户程序，未新增快捷方式，未覆盖当前安装模拟实际回退。

验证使用独立样稿、私有设置和未激活隐藏桌面。物理鼠标/中文输入法、前台合成、混合缩放双屏、私人 Zotero 库及真实新用户试用尚未覆盖；原生录制使用自动输入，不冒充真人试用。

交付前全项目实测 4.996 GB（十进制，包含隐藏目录、Git、构建和归档，无枚举错误），低于 5 GB。结束的生成样稿和私有快照经逐项哈希核验后归档；旧便携包以冻结包相同成员及差量保留全部文件内容，不声称保留旧 ZIP 容器字节。源码、报告、图像和必要回退均保留。

<!-- parity-final-start -->
## 2026-10-22 v1.1.0 返工完成（已安装，安装与回退副本自检通过）

文献与项目、内置 Git、首次写作的已列缺口逐项返工，通过局部复审后进入完整验证。文献增加类型字段、缺失提示、DOI/arXiv 重复识别、逐项导入、引用键跨文件更新及成组撤销、独立 `.bib` 管理；项目补齐多选剪贴板、批量移动/删除、拖入、预览取消与撤销/重做。版本窗口补齐选中行暂存、提交修订与恢复、按文件历史/作者、分支跟踪/比较、stash 预览、拣选/变基和工作副本。首篇中英文文章与经典幻灯片完成实际编译，缺少工具直接进入现有修复窗口。浅色控件、按需菜单和六页引导保持不变。

最终同候选 51 次原生运行、2523 项断言执行通过。覆盖中英文、有效 100/125/150/200% 缩放、普通/专注、半屏、跨文件、取消/Esc、焦点恢复、撤销/重做、外部修改合并、错误恢复与动画中输入。候选 SHA-256：`e3dbccf79efc78e7de0837f79515438fd71cfc3e54cad9f0b8dfeea318153303`。编译源码、测试程序和修正依赖核验一致，引导资源哈希未变。

12 文件、120,000 行替换计划同机交替各 3 次：上一未安装候选中位数 30 ms、最大 33 ms；最终候选中位数 37 ms、最大 38 ms。无并行构建；只测扫描与计划，不含确认后写盘。这不是相对已安装 1.0.3 的加速结论。

完整矩阵发现项目文件替换重试的并发竞争。确定性用例修复前 12/12 失败；最终通过写入保护、受保护的内容复核和 Windows 原子替换保留后来写入的内容，同时复验正常移动/撤销及短暂占用。第一版 Qt 普通替换与保护句柄不兼容的局部失败也保留。相关 API 依据 [Microsoft 文件重命名说明](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information)，没有复制竞品实现。

历史 0xC0000005 退出异常已用原始测试二进制和调试堆复现。机器码匹配及同产品程序的修复前后对照确认：测试中的 `QTreeWidgetItemIterator` 活得比目录窗口更久，析构访问已释放的模型。修正三个测试迭代器作用域后正常退出；没有以未经证实的产品关闭补丁掩盖夹具错误。旧失败与追踪保留，后续归因记录在 `.local/fixes/2026-10-22-parity-rework/exit-root-cause.json`。

对标结论限于本轮明确审查的工作流程，不宣称全面超越。Texpile 1.6.0 文献页有相同数据、尺寸和缩放的实机对照；项目操作还核对固定源码。VS Code 隔离窗口处于 Restricted Mode，Git 基线依官方文档与固定源码，未冒充完成对方实机流程。TeXstudio 依据已安装帮助与官方文档，TeXline 对应首篇任务已实测；未做新用户计时研究。公共账户、真实 Zotero 库、物理鼠标/输入法、前台合成、混合缩放双屏、超大 Git 仓库与大批量确认后写盘的最坏延迟未覆盖。

完整实机对照、原生录制 GIF 和回执：`.local/fixes/2026-10-22-parity-rework/review.html`。范围清单见 [返工报告](PARITY-REWORK-2026-10-22.md)。原 v1.0.0 冻结包保留。

安装 `D:\TeXworks-Research\TeXline.exe`，版本 1.1.0；安装副本 105 项、回退副本 105 项自检通过。1344 项设置/资源保持一致。回退：`D:\TeXworks-Research\validation\project-collaboration-2026-10-22-165501\installed-before`。只执行独立副本自检，没有覆盖当前安装来模拟实际回退，也未关闭用户程序或增加快捷方式。

交付前项目实测 4.976 GB（十进制，包含隐藏目录、Git、归档与构建输出），无枚举错误，低于 5 GB。
<!-- parity-final-end -->

## 2026-10-22 v1.1.0 初版候选（未安装，三项对标未达标，继续返工）

文献字段/源码编辑、导入与 DOI/题名检索、Zotero 本地接口，按需项目文件事务与查找替换，以及 Git 暂存、提交、历史、分支、同步与三方冲突处理已贯通。编译下拉恢复 Dropbox 项目的“本机预览 / 写回同步目录”。版本窗口沿用浅色控件，修复右侧统计裁切和半屏文件列表横向滚动条；不增加常驻工具栏，不更新引导。

最终同候选 39 次原生运行、1989 项断言通过。中英文、有效 100/125/150/200% 缩放、普通/专注和半屏均覆盖；文献编辑、项目事务、取消、撤销、选区保留、Git 差异块暂存、双方协作、冲突及恢复均有独立夹具。公开 DOI 实际检索通过；Zotero 仅验证官方协议的私有服务夹具。前期失败和修复证据保留，不计入最终通过统计。

12 个文件共 120,000 行的扫描与替换计划，9 次测量中位数 32 ms、最大 38 ms，测量时未并行构建。这是新操作的绝对耗时，没有旧版等价操作的加速比例。大批量确认后同步写盘、大型 Git 仓库最坏响应未测；真实鼠标、输入法、前台合成及混合缩放双屏未覆盖。本轮中文 200% 写作回归曾在 27 项操作检查通过后，以 0xC0000005 异常退出；该次不计入通过统计。带追踪复查的结果单独保留，原因尚未确认；不能将此前同类退出异常视为已修复。

候选版本 1.1.0，SHA-256：`b2d76cb3f1344e678a6caf27df512c892d60cd01fb516384d04b693e39545ecf`。源码、候选、测试程序和修正依赖逐项核验，引导资源未改。状态：验证完成，待安装。

同尺寸实机前后图、真实运行 GIF 和完整回执位于 `.local/fixes/2026-10-22-project-collaboration/review.html`。原 v1.0.0 冻结包不变。

详见 [实现与验证报告](PROJECT-COLLABORATION-2026-10-22.md) 和 [研究计划](PROJECT-COLLABORATION-PLAN-2026-10-22.md)。尚未实现 VS Code 的 Live Share、PR 服务及部分高级 Git 工具；未做全新 Windows 真人上手试验，不宣称全面齐平。

## 2026-10-22 v1.0.3 论文写作与界面精修（已安装）

统一“补全与片段”术语、界面字体及浅色控件，收紧设置间距并取消片段列表的固定最大高度；搜索、分类与新建同排，模板窗口沿用设置控件。菜单打开时更新查找操作语言。论文目录对象可直接固定查阅而不移动正文选区；文献选择器可打开实际 BibTeX 条目，编辑后返回同一查询、页码并刷新，再前进会关闭原选择器。按需的“文件 → 项目文件…”支持相关源文件，继承主文件并恢复阅读位置，不增加常驻工具栏；引导未变。

长文侧栏复用同步宽度变化中的文字整形，字体、方向、格式及屏外行正常失效，缓存上限为 2,097,152 个 UTF-16 单元。同候选 ABBA 对照，约 183 万字符稿宽窗口操作中位数 483.8→65.0 ms，半屏 304.3→44.7 ms；额外私有内存约 75 MiB，仍有后续绘制长尾。性能数据为隐藏原生窗口观测，不代表物理输入或前台合成帧率。

最终同候选 66 次原生运行、3465 项断言通过。双语、四档缩放、普通／专注、半屏、跨文件、取消／焦点／撤销与动画中输入均覆盖；前台输入法、DWM 和混合缩放双屏未覆盖。程序 SHA-256：`3278ee3ea1f03cf0a4e83211c3718bf9542983aca18efe7593581ee65e6f73d0`。修正依赖来源及配方已记录，源码与编译输入核验一致。

另有一次写作测试在操作断言通过后的退出异常，原因未确认；不计入通过次数。相同产品字节下追加 13 次调试、24 次普通追踪和 32 组快速关闭场景，以及后续完整矩阵均未复现，不宣称已修复。原始失败和追踪保存在本轮私有验证目录。

已安装 `D:\TeXworks-Research\TeXline.exe`，版本 1.0.3；安装副本另通过 105 项自检。19 份 INI 及 1301 项设置／资源核验未变。回退：`D:\TeXworks-Research\validation\writing-polish-2026-10-22-021850\installed-before`，文件哈希已核验，旧版备份的隔离副本另通过 105 项自检；未覆盖当前安装模拟实际回退。源码快照 SHA-256：`b757d36a5c2bf8fb025a43a2b5cab50cb744722aa8dbb6e0f921987454e139f5`，为安装前快照。原 v1.0.0 冻结包不变。

详见[本轮报告](WRITING-POLISH-2026-10-22.md)及 `.local/fixes/2026-10-21-writing-polish/review.html` 的同尺寸前后图、真实动图、性能和边界说明。

## 2026-10-21 v1.0.2 菜单与模板（已安装）

菜单入口改为可读标签，插入居首，片段设置归入编辑；仅保留简体中文和 English。普通警告收进编译入口的小标记与菜单，错误仍明确显示。PDF 标签不随编辑变长，上一版状态保留轻量提示；页码字体和基线统一，保留字号与文字完整性。

从模板新建增加经典空白幻灯片、ZIP／文件夹导入、真实编译预览及可复用的多文件模板库。新建生成独立项目，保留模板资源和许可；取消保存位置返回模板选择器。以 USTC Beamer 和 ElegantBook 原模板实测；支持直接打开普通文件夹中的主文件，以及文档类和参考文献编辑。宏生成的封面和自动目录沿用既有整稿 PDF 回退，未声称所有动态页面均可逐张匹配。

本轮共 40 次原生运行、2288 项断言执行通过；安装副本另通过 105 项自检。最终重建只更新一条过时的菜单自检断言，产品交互代码未变；最终程序另通过界面冒烟和全部自检。源码与候选及修正后的依赖归档一致；引导未变。个人设置和现有资源未改，没有新增快捷方式或关闭用户程序。

安装版本 1.0.2：`D:\TeXworks-Research\TeXline.exe`；程序 SHA-256：`8fdbebd486af67b1cc8766ae501572c3ad87851d53ce3e900224cd0bf555c45d`；回退：`D:\TeXworks-Research\validation\quiet-chrome-2026-10-21-165802\installed-before`。源码快照 SHA-256：`d622bce5204302d07bf2bc6585df5267cf429f5f580970c906b9ff9cccc69f1f`。原 v1.0.0 冻结包保持不变。

详见[验证报告](QUIET-CHROME-2026-10-21.md)及 `.local/fixes/2026-10-21-quiet-chrome/review.html`。覆盖中英文、四档缩放、半屏、取消、错误与撤销；物理输入、前台合成和混合缩放双屏未覆盖。

## 2026-10-21 v1.0.1 设置精修与残留批注修复（已安装）

收紧设置默认尺寸并统一选择项行高；片段列头与行共用列宽，短窗仅保留列表滚动；创建弹窗内容前置，沿用浅色主次按钮。鼠标点击分类的内部细框已移除，键盘焦点保留。帮助入口改为 TeXline 引导、资源位置及关于，保留上游许可署名。无内容或失效批注不再产生顶部按钮；重载核对磁盘删除，旧记录不阻塞有效批注。

最终程序 `20b61680a7c4e1dd1672f0c0a4a9f88c20c4d1a5f71dc8b68ff285094e69ef98`，68,817,396 字节；同候选 30 次原生运行、2852 项断言执行通过，包含中英文四档缩放、半屏、取消／焦点／撤销、批注编译与重开、状态栏汉字完整性。安装副本另通过 105 项工作流自检；19 份 INI 及全部设置、引导／PDF 资源未变。没有关闭用户程序或新增快捷方式。

安装：`D:\TeXworks-Research\TeXline.exe`，产品版本 1.0.1；回退：`D:\TeXworks-Research\validation\settings-polish-2026-10-21-140811\installed-before`。对应源码 SHA-256：`43bb699c8e9d7d40cd9401545d0e240117e5c25c008b6a7197f6756255dbd724`，为安装前源码快照；安装及最终目录大小回执保留在本轮私有验证目录。原 v1.0.0 冻结交付包不变。

实际重跑 Texpile 1.5.0，设置均为 768×544、125%；同一样稿窄窗约 714×760。TeXline 的可视化片段任务更直接，Texpile 顶层菜单更易发现；不宣称整体已超过。真实物理输入、前台合成与混合缩放双屏仍未覆盖；超长稿侧栏性能短板未在本轮修改。

详见[本轮报告](SETTINGS-POLISH-2026-10-21.md)和 `.local/fixes/2026-10-21-settings-polish/review.html` 的真实前后图、同尺寸比较、动图与观测耗时。

## 2026-10-21 v1.0.0 冻结与本地安装包

当前完整实现（包含未提交及未跟踪产品源文件）已冻结为 **v1.0.0**，不创建 GitHub 仓库、不推送或公开上传。逐文件核验六页引导交接的 1,051 个产品输入；程序侧仅调整 `TWVersion.h` 与 Windows 版本资源，其余功能代码、六页内容和十二段 GIF 保留。引导录制身份仍为 `54544e86…`，没有改标为版本重建后的录像。

程序 SHA-256：`045c80b6dbd4e1982120abc073cdb9e044643437bfed4d6e6cf2e33cfdf92e9b`，68,811,252 字节，文件及产品版本均为 1.0.0。最终 Source ZIP SHA-256：`6ebdc16ec563eeeef0f8a6b09c23feb18e5b94b7f184412ea0f1422dad5ca47e`。使用重定位后的既有修正 SDK 完成全新应用构建；最终源码包再次缓存重建，程序逐字节一致。五份修正档案、72 份实际静态链接 SDK 档案及其对应来源均已核验；完整工具链／依赖从零重建未认证。

同候选 7 次原生运行、571 项断言通过，包含 x64、六页双语四档有效缩放、补全与工作流。最终 Setup 另通过 63 项安装场景检查及两次安装副本各 105 项自检：真实独立 HKCU 卸载命名空间下的新装、旧包升级、同版重装、锁定拒绝、旧包回退、卸载、设置／自建文件保留和论文／Beamer 实际编译。测试登记项均已清理，正式登记与文件关联未变。旧版安装使用相同旧 payload 的隔离夹具，未将夹具说成原发布 Setup 本体。

`D:\TeXworks-Research` 已同步 1.0.0 程序及对应源码，19 份设置与 287 项引导／PDF 支持资源未变；安装字节的隔离副本另通过 105 项自检。回退位于 `D:\TeXworks-Research\validation\release-v1.0.0-2026-10-21-065840\installed-before`。此前六页引导回退与 preview.1 文件保留。没有新增快捷方式、强占关联或关闭用户程序。

交付目录：[out/v1.0.0](../out/v1.0.0/DELIVERY.md)，包含 Setup、Source、Portable、SHA256SUMS、冻结清单、验证报告和真实向导图；对应依赖及源码复用 `out/release/TeXline-2026.10.20-preview.1-RebuildKit.tar.xz`。项目总量及清理校验见交付回执。极长稿侧栏重排仍有先前 246–431 ms 中位、686 ms 最大值；真实鼠标／输入法、前台合成、混合缩放双屏和外部真人试用仍未全面覆盖。最终打包复核修正一行重建路径，并完整重跑最终安装包链路，初始版本证据另存。

## 2026-10-21 六页引导（已安装，交接 v1.0.0 冻结）

引导由八页收紧为六页：按章节论文写作、固定查阅、专注写作、Beamer 编辑与输出选择、源码／PDF 联动、外部修改审核。通用图表／文献工具不再独立占页，两种讲稿输出并入 Beamer。中英文各六段均以当前界面、有效 150% 缩放重新录制，帧上限 1440×900，避免预先放大；继续／开始写作统一为浅色按钮。升级保留观看状态，菜单“更多 → 帮助 → 认识 TeXline”可重新打开。

候选 `54544e86a972b3e1b238ed8bb6cb87f932bba850eb2dfd64e64f792b14facf23`，68,811,252 字节。最终高分辨率包通过 6 次同候选运行、701 项检查，包含双语真实工作流录制、四档缩放下中英文六页验收及工作流自检；安装副本另通过 105 项自检。标准分辨率结果及旧夹具失败分别保留，不混计。五份修正依赖未变。

已更新 `D:\TeXworks-Research\TeXline.exe`、17 项引导包内容和配套源码，19 份设置未变；287 项静态资源核验通过。回退程序、旧引导及源码位于 `D:\TeXworks-Research\validation\onboarding-six-2026-10-21-061454\installed-before`。配套源码包 SHA-256：`a729d3435a9be9d6be0adb3ab60d2766bb5959ff9f3dff4e867df2d34d8ec42e`。

本轮完成后按用户要求，由“评估 TeXline 开源准备度”对话继续冻结并封装 **v1.0.0**；本条记录对应六页引导候选，冻结后安装包的版本及验证另行记录。前台物理输入、合成器和双屏未覆盖，上一轮超长文稿侧栏重排的性能短板仍保留。

交接前项目实测约 4.971 GB，低于 5 GB；精确清点见本轮 `size-final.json`。原始帧采用无损像素归档，逐帧核对并保留实际时间戳、原 PNG 容器哈希及非帧原始字节；程序与源码重复副本在核对安装及回退后清理。详情见[六页引导与验证](ONBOARDING-SIX-2026-10-21.md)及 `.local/fixes/2026-10-21-onboarding-six/review.html`。

## 2026-10-21 设计精修与统一动效（已安装）

统一设置标题、间距、列表和浅色控件；片段分列、试写按需展开，修正多层滚动与英文长分类截断。设置关闭后恢复原编辑焦点；专注、侧栏、设置分类及弹窗复用 160 ms 缓出节奏，输入、滚动与后台控件刷新可立即结束过渡。原有状态栏字号及显隐逻辑保留，引导未改。

最终候选 `45dd03cb892fed66afb8d3dc56f142707936081f8fd53ca3c2a2e71926f86a8d`，68,811,764 字节；42 次同候选运行、2965 项断言执行通过，覆盖中英文、四档缩放、半屏、动画中输入、取消与焦点／选区／阅读位置恢复。安装副本另通过 105 项自检。19 份设置、22 份引导文件和 291 份静态资源核验通过。

安装：`D:\TeXworks-Research\TeXline.exe`；回退：`D:\TeXworks-Research\validation\design-2026-10-21-052750\installed-before`。配套源码包 SHA-256 为 `0a18d8c36a602634421fb6204216d5576fa834f53e201a0be0692a4b21b802a2`，为验证后、安装前快照；安装及最终体积回执另存于私有验证目录。

实际运行 Texpile 1.5.0，完成相同样稿的编辑、设置、菜单、片段、Esc 与撤销对照；不宣称整体已经超过。长文正文输入中位数 9.10→7.92 ms，设置过渡处理约 5.5–6.1 ms。183 万字符侧栏重排仍有约 246–431 ms 中位耗时，最长 686 ms；两轮全部数据保留，该场景尚未达到极度丝滑。前台物理输入、合成器与混合缩放双屏未覆盖。

交付前项目实测约 4.993 GB（十进制，含隐藏目录及 Git，目录链接不重复展开），低于 5 GB；精确清点见本轮 `size-final.json`。本轮原始帧、失败证据和独立样稿已去重归档并核验，测试程序与私有运行缓存已清理。

详见[本轮实现与验证](DESIGN-2026-10-21.md)和 `.local/fixes/2026-10-21-design-refinement/review.html` 中的真实前后对照、Texpile 逐项比较、动图及性能表。此前 preview.1 发布包保持冻结。

## 2026-10-21 直觉操作与 PDF 精确选文（已安装）

完成幻灯片及表格区域剪贴板、图片确认导入、批注完整撤销、文献同窗关联及原位修改、共享阅读历史和目录 F2 改名。PDF 逐字形选择按可见行／栏排序，覆盖上标、分式、公式编号和中文；修复跨磁盘批注稿、子文件全文跳转及无项目片段时的重复主文件扫描。沿用浅色控件，引导未改。

候选 `261fb1b898e5c2c528c9713d98923381116d97509e86ebcb16d2240002441670`，68,775,924 字节；44 次同候选运行、2346 项断言通过。此前矩阵单列，不混计。安装副本另通过 105 项自检，设置与引导资源不变。安装：`D:\TeXworks-Research\TeXline.exe`；回退：`D:\TeXworks-Research\validation\intuitive-2026-10-21-033756\installed-before`。

交付前项目实测 4.946408 GB（4,946,408,201 字节），低于 5 GB。

性能对照、实际控件动图和未覆盖范围见[本轮实现与验证](INTUITIVE-2026-10-21.md)及 `.local/fixes/2026-10-21-intuitive-workflows/`。此前 preview.1 发布包保持冻结。

## 2026-10-20 设置、菜单与专注输入（已安装）

设置重组为八组，支持搜索、窄窗分类和本页重置；保存及相关弹窗统一为浅色控件。命令、菜单和快捷键复用稳定动作，保留双语语言恢复入口。专注速记提供推荐、试写、选区片段和图形自定义命令；查阅沿用原有界面。状态栏默认 24 逻辑像素，字号保持 14 px，按字体测量保留上下余量；引导未更新。

最终候选 `f433bc7053e0578b806b9676bef2696ea2392d3b5e162e2b41945026de087bc6`，68,532,724 字节。14 次同候选原生隔离运行、1417 项检查通过；包含中英文设置、有效 100/125/150/200% 缩放、窄窗导航、浅色保存按钮、真实 LaTeX 试写，以及命令补全和内置工作流自检。另有 7 次组件回归、461 项检查通过，覆盖片段、引用补全、整行编辑、查阅、专注/幻灯片和 PDF 设置；该批对应 `75cd8af3cd0ccd76f1d5489f9113dcffdb4e01aacf11807c0116f01c2a97766a`，此后最终源码仅修正 ResearchAppearance 的设置标题刷新与 ui-en 文案，相关组件源码未变，两批不混计。源码与 1221 个编译输入逐文件一致，五份修正静态依赖与既有基线一致。引导源码和资源哈希未变。

已安装到 `D:\TeXworks-Research\TeXline.exe`。回退程序与源码包位于 `D:\TeXworks-Research\validation\settings-2026-10-20-233151\installed-before`。设置 INI 与引导资源哈希保持不变，没有关闭用户进程、增加快捷方式或改变文件关联。安装文件与候选哈希一致；安装副本在未激活桌面另通过 105 项自检，19 份设置、22 份引导文件及 291 份静态资源核对通过。

交付前项目实测 4.992766 GB（4,992,766,268 字节，十进制，含隐藏目录及 Git，目录链接不重复展开）；低于 5 GB。

详见[本轮实现与验证](SETTINGS-2026-10-20.md)及 `.local/fixes/2026-10-20-settings-redesign/` 回执。此前 preview.1 发布包保持冻结。

## 2026-10-20 批注虚线与控件精简（已安装）

选中内容用细虚线标记，点击即可编辑；虚线也由 LaTeX 编入静态导出 PDF。顶部统一为等宽“原稿 / 批注”，去掉下拉栏；窄窗口仅保留批注切换。管理和导出统一收进按需菜单，删除重复入口与空按钮。意见由 LaTeX 排在对应内容之后，保持实际纸张尺寸；辅助代码仅进入临时副本，原始源码、原 PDF、编辑缓冲区及源码撤销记录不受污染。首次安装引导未改动。

补全仍默认关闭，保留关闭/手动/自动与 300 ms 延迟。按用户更新的要求统一 Tab：候选可见先接受，片段内跳参数，其余正常缩进；Esc 后可缩进，Enter 换行，Ctrl+Enter 兼容，输入法组合期间不接管。带参数模板优先成为有用首项；自定义普通缩写、同号字段联动和选区变量共用现有候选与设置，无新增常驻控件。移除旧可选片段 Tab 项；详见[补全验证](COMPLETION-CONTEXT-2026-10-20.md)。

最终候选 `eb5a119a519ac08395b1f489c660c2e5f9fc5c85ed03f3e5d9c32ec35daba658`，68,317,684 字节；12 次同候选原生运行、1085 项检查通过，含中英文及四档缩放、半屏、逐帧按钮重叠、三引擎、A4/Letter、多行与重复短语、静态虚线导出、点击原稿及批注虚线、旧 PDF 定位与悬停，以及命令/引用补全与片段交互。两段实际控件动图保存在本轮私有交付目录。已安装；安装副本另完成 105 项自检。

安装到 `D:\TeXworks-Research\TeXline.exe`，回退位于 `D:\TeXworks-Research\validation\annotations-2026-10-20-192927\installed-before`。 没有关闭用户进程、增加快捷方式、改变关联或更新引导；交付前项目实测 4.969 GB。来源、失败证据、性能与真实输入限制见[本轮报告](ANNOTATION-MINIMAL-2026-10-20.md)和 `.local/fixes/2026-10-20-annotation-minimal/` 回执。此前 preview.1 发布包保持冻结。

## 2026-10-20 LaTeX 批注（已安装）

PDF 选择后按需进入“批注 / Annotation”，第一条真实意见才显现原稿／批注稿入口；窄窗口使用单一当前视图入口。意见由 LaTeX 排在对应内容之后，保持实际纸张尺寸；辅助代码仅进入临时副本，原始源码、原 PDF、编辑缓冲区及源码撤销记录不受污染。首次安装引导未改动。

最终候选 `2ae2dba769fb885ba14c633695bfb399663e4419b6ebe69b8f5f8f0129511249`，68,231,156 字节；15 次同候选原生运行、1060 项检查通过，含中英文四档缩放、半屏、三引擎中文与公式、A4/Letter、静态导出、跨文件、重定位和旧 PDF 定位悬停。两段实际控件动图保存在本轮私有交付目录。已安装；安装副本另完成 105 项自检。

安装到 `D:\TeXworks-Research\TeXline.exe`，回退位于 `D:\TeXworks-Research\validation\annotations-2026-10-20-153554\installed-before`。 没有关闭用户进程、增加快捷方式、改变关联或更新引导；交付前项目实测 4.974 GB。来源、失败证据、性能与真实输入限制见[本轮报告](ANNOTATIONS-2026-10-20.md)和 `.local/fixes/2026-10-20-annotations/` 回执。此前 preview.1 发布包保持冻结。

## 2026-10-20 本地补全原生验收（已安装）

本机接续云端源码，完成宏签名、必选／可选参数、环境配对、无标记嵌套字段、短 note、未保存跨文件宏、按需详情和图形片段配置的原生验收。补全默认关闭，Enter／Tab 保留原行为，可选键检查冲突；支持的片段语法有明确边界。

最终候选 `88e7440eb6f264659c1fd5c9eb086f24892095746be38e4aee33007725f542f2`，68,000,756 字节；27 次同候选运行、1,860 项检查通过，含中英文四档有效缩放、普通／专注及半屏，完整目录和相关编辑／编译／PDF／审核回归，另有四段真实控件动图。核验了 1,209 个产品／夹具输入文件和五份修正静态依赖。

修复输入法预编辑的粗粒度整块变化使参数导航失效，以及同步主文件推断引起的约 250 ms 长 note 补全停顿。最终串行交错对照中，常用补全到绘制中位旧版 2.50／本版 7.88 ms，p95 为 5.07／14.03 ms；功能增加有开销，不宣称全面提速。25,001 行首屏仍有约 1.62 秒偶发值。真实输入法、物理鼠标、前台合成和双屏未验收。

用户保存并正常退出后，已将 `88e7440e…` 安装到 `D:\TeXworks-Research\TeXline.exe`，同步对应源码包（SHA-256 `4dfcdbed00abfbc4f55e8f70b60ec36f793090e43951f64759a9ebaa1b2eec98`）。旧程序与旧源码包回退位于 `D:\TeXworks-Research\validation\completion-local-2026-10-20-120648\installed-before`，均已校验。安装程序的隔离副本另通过 105 项工作流自检；19 份设置 INI 哈希未变，291 个声明发布的引导／PDF 支持资源与源码一致。没有新增快捷方式或更改文件关联，没有关闭用户进程。源码和候选仍保存在 `out/completion-local/final/`。

细节、版本区别、失败证据与实际动图见[本地续接报告](COMPLETION-LOCAL-2026-10-20.md)及 `.local/fixes/2026-10-20-completion-local/` 的安装／交付回执。此前 preview.1 发布包保持冻结，不包含本轮补全更新。

## 2026-10-20 本地补全源码改进（未构建／未安装）

已写入项目宏签名、参数与环境补全、无标记占位符、按需详情和片段配置的源码；按本轮用户反馈将命令候选保持为紧凑单行，移除重复说明。当前 WSL 调用返回 `Wsl/E_ACCESSDENIED`，因此尚未编译、原生验收、录制或安装，不作为新的已验证基线。现有安装继续保留 `3e9d3417`。源码范围、静态检查、待运行矩阵、兼容边界及阻碍见 [本轮记录](COMPLETION-2026-10-20.md)。

用户要求重试后，02:08 UTC 的 WSL 状态、发行版列表与工具链探测仍全部拒绝访问；继续修正片段默认值转义、多段键和第二绑定冲突检测，并扩展未运行夹具。静态检查不能代替原生验收，安装基线未变。

## 2026-10-20 动效、输入与真实科研引导复核

面板和卡片跟随屏幕节奏，实际输入立即释放临时画面；补齐删除途中撤销、首行无遮挡、提示避让选区、目录阅读位置保持，释放反复更新后的窗口菜单及幻灯片子菜单。短 note 保持简洁、全文源码保留。首次引导保留八个功能主题与 Beamer，16 段中英文实录换成有来源的研究场景，不按学科重排页面。

主体动效/输入候选8e2f15bb完成63次完整隔离运行、7,486次断言执行；随后仅补充审核栏一条定向样式，最终程序 `3e9d3417cadcff002f8e904805a89204bb91f495680e9e800231257b3ae1a19d`，67,833,332字节，另完成17次同版本验证、989项检查。两批身份分别保存。包含中英文、有效100/125/150/200%、宽/半屏、旧PDF定位悬停与图注/顶部实际字形。六组串行性能对照中，600项拖动调用中位数9.39→1.77ms、短文专注切换41.35→24.40ms；极长全文改变宽度仍有约0.4秒重排，不宣称全面提速。修复后15分钟长测及主体合并版5分钟有界日志复核通过。

安装、回退、最终大小、真实动图、录制版本区别、已修复失败及未覆盖实机范围见[本轮报告](MOTION-MATURITY-2026-10-20.md)和对应交付回执。用户在收尾阶段取消必须满三小时的要求，必要验证结束后直接安装，不再凑时长。

## 2026-10-20 通用科研写作成熟度复核

修复表格原排版/分组线保留、文字数据粘贴转义、窄窗口切换、控件边界、图像比例和资源失败清理、光标与撤销位置。文献支持多行宏包声明、标准圆括号及自定义条目类型、当前书目缓冲区、稳定选择/阅读位置、长详情滚动及已关联来源去重；补齐实际内容驱动的旧式公式与独立表格发现。短 note 保持原有简洁结构，全文源码始终保留。

最终候选 `1916e32f5b6c1e251aacc3db2b6b0afff9ca70a331389531cb4de5c57fb012c7`，54 次同版本原生隔离运行、2,508 项检查通过，保留十段实际运行动图。三组串行对照中，4,000 条书目下页码输入中位 3.184 → 0.403 ms；正文/图注有小幅波动，不宣称整体提速。旧版、负对照及夹具问题另记。安装、回退、体积和仍需现场复查的抓图差异见[本轮报告](UNIVERSAL-MATURITY-2026-10-20.md)与对应交付回执。

## 2026-10-20 通用查阅、图表和文献工作流

按文稿实际内容提供查阅；图/表/本地引文使用按需工具，短 note 不增加常驻控件，全文源码始终保留。恢复左右布局，图注采用实际 PDF 矢量轮廓，补齐安全应用/取消/撤销和外部资源导入。外部修改审核简化为一行，支持全部采用。编译源码快照和位置映射允许改稿、保存及新编译失败后继续在上一版 PDF 定位和悬停，真实错配仍被阻止。

最终候选 `6b19ec87bc83bf744a7a7496c23b2bfdeffc8251f3269949703aa68f91937f17`，37 次原生隔离运行、1,621 项检查通过；覆盖中英文及有效 100/125/150/200%，保留实际运行的四段动图。安装、回退、边界及物理输入未验收范围见[本轮验证](UNIVERSAL-WRITING-2026-10-20.md)及对应交付回执。


## 2026-10-19 当前界面引导实录更新

独立引导十四段中英文素材全部以当前 2b9dcd68 程序对象重录；保留左侧目录拖动、普通 article 专注，更新筛选、固定查阅字体及真实开合／重排中间帧。七页短文案、语言先选、跳过、暂停和菜单重开保持。资源修订 2026-10-19-motion-guide，重开即读取，无需替换主程序，不重置观看状态。

完整双语实录 214 项、四档有效缩放引导 404 项通过，十四段成片及八组过渡帧已查看。源码包保留真实录制夹具快照；安装后结果与回退见交付记录。原始帧归档阶段曾超出 10 GB 运行上限，已逐帧哈希校验并无损重压缩；最终体积需实测低于 5 GB。详细证据、来源与未覆盖范围见[本轮引导验证](ONBOARDING-MOTION-2026-10-19.md)。

## 2026-10-19 系统动效与写作稳定性

面板开合、卡片增删与重排统一为轻量 150–160 ms 位置反馈，临时提示 120／160 ms；输入、选区、查找、全文／本节、PDF 定位及编译控制保持即时。半屏结构栏保留至少一半写作区，筛选入口明确；拖动实线贴齐缩略图。补齐反向、连续操作、减弱动画和关闭清理，修复实录中抓图空白、透明标题重影、重复淡入及总览提示挤动画布。

最终候选 `2b9dcd6874080f2dc0f979906a8dd50627923cc29abed2985679e367b5afcc48`，67,457,012 字节；68 次中英文四档有效缩放及补充回归、3,510 项通过，另有六段实录与 68 项录制检查。正文布局一次提交，输入立即释放临时画面；章节路径与可见范围更新减少编辑开销。同机交错性能分布、实际中间帧、已修复失败及验收边界见[本轮验证](MOTION-2026-10-19.md)。物理鼠标／真实 IME、前台 DWM 和双屏未验收；安装及最终体积以本轮安装与交付记录为准。

## 2026-10-19 文章写作与固定查阅引导

独立引导扩为七页，保留语言先选、短文案、跳过／暂停和菜单重开。首屏实录短 note 与多章节论文自动识别、本节写作、收起结构，以及完整保存编译。新增“推敲时，随手查阅”：从多文件目录进入子文件，显示“本文件”，搜索并固定已编译定理，再固定未标号证明的当前源码，编辑后重新校验、定位源码和收起。保留左侧幻灯片拖动及普通 article 专注，全部十四段中英文都以当前 34f97788 程序对象重录。

媒体 5,889,311 字节；双语实录 188 项、四档有效 100/125/150/200% 引导回归 404 项通过。主程序与产品实现不改动，资源修订为 2026-10-19-article-writing；重开引导读取，不重置观看状态。录制、成片、安装及边界见[本轮验证](ONBOARDING-ARTICLE-2026-10-19.md)。所有示例自建、设置私有、桌面未激活；物理鼠标／IME、前台合成和双屏未测，不作性能比较。

## 2026-10-19 文章模式成熟度审查

本轮修复注释撤销误跳文首及退出本节、全文查找范围错误继承、短 note 恢复时残留范围控件、未保存新稿暴露占位路径、单个 part 下多 chapter 的漏识别；目录保留折叠，补齐搜索对象、无结果与 Esc，长标题紧凑显示，缩小时收起停靠目录并保留正文。多文件对象按逻辑章节归属，忽略子文件修改并关闭后恢复磁盘版本，缺失文件重建自动刷新。查阅切换和失效立即移除旧内容并禁用定位，编译成功／失败／修复自动重新校验，矢量片段适配窗口；更新中英文可访问标签及重复位置信息。保留原编辑文档、撤销、完整保存编译与既有功能。

最终候选 `34f9778805786f513217f52f4409ded6e74ef20557e845a91d874f6f696c9bdd`，67,379,700字节；41次原生隔离运行、1,977项检查通过，覆盖中英文、有效100/125/150/200%、普通／专注、实际菜单与忽略关闭、自动模式切换、4,883行连续输入和受影响的既有功能。早期通过、主动中断及修复前失败分别保留，不计入最终通过。所有实验仅用自建文件、私有设置、未激活桌面；真实鼠标、IME、前台DWM和双屏未验证。

六组同机交错串行性能比较：新进程首屏中位数旧3160.36／新3106.31ms，最大3980.91／3240.13ms；连续打开中位数旧290.14／新289.80ms，最大349.21／324.33ms。连续打开输入至确认字形中位数旧72.77／新84.30ms，最大92.74／109.08ms；不宣称提速，也不将Qt事件测量当作物理按键延迟。两批采用相反顺序，原始分布均保留，比较期间没有本任务的并行构建或压力测试。

源码／候选／测试身份、差异、截图、逐控件清单、性能分布及安装／回退核验在 `.local/fixes/2026-10-19-article-maturity/`。安装状态以该目录install-final.json为准；最终体积与交付结论见验收交付.md。构建继续使用已修正的Qt／Poppler依赖。

## 2026-10-19 自动文章结构、两层顶部与通知字形修复

非 Beamer 文稿按章节结构自动识别；单个 section 的 draft/note 保持普通编辑界面。文章的“全文／本节”直接并入原工具栏，移除独立第三行，章节位置在状态栏显示。结构可一键收起并记住偏好；宽窗口停靠，窄窗口临时导航后回到整宽源码。主文件与子文件共享论文目录及会话主文件，仍各自保存、撤销；多文件范围明确称为“本文件”。本节使用原始文档的可见范围，完整保存与编译不截断隐藏内容；新章节和不明确边界会展开全文。功能与保守降级见 [ARTICLE.md](ARTICLE.md)。

增加按需固定的定理／证明只读查阅。匹配当前源码的已编译定理显示安全裁剪片段，不能可靠裁剪或未编译时显示当前源码；立即清除过时渲染，未标号证明的定位跟随前方文本插入。相邻证明不得混入定理裁剪。

保存提示的警告换为24逻辑像素等比SVG，来自项目同一固定版本的官方VS Code Codicons，原件、许可及校验随资源保留。“丢弃”改为“忽略”，保存／忽略／取消仍分别保存、忽略未存改动并关闭、取消关闭。底栏裁字的实际原因是浮动通知移入状态栏后仍保留上下内边距：125% 下中文字形只剩13物理像素，英文上下伸部分同样被裁。明确设置真实内容边距后，中文恢复完整高度，英文恢复22物理像素；底栏继续保持28逻辑像素，不靠增高掩盖问题。

Windows x64候选 SHA-256 `8285ec95bd27ca5d2717d705323c83c46f1650d4560685d2e4d3d851c3b6db7c`，67,355,124字节。27次同程序原生运行、1,438项功能检查通过；覆盖中英文、有效100/125/150/200%、默认／专注、整篇保存与编译、目录开合、多文件继承、查阅失效与刷新、完整通知字形、真实保存弹窗三分支及已有编辑／查找／Beamer／引用／PDF控件与工作流。另有安装版复核，结果见本轮安装记录。

三组交错串行比较采用同机、同独立文稿、同应用路径和相同私有初始设置，不与构建或压力测试并行。冷进程首屏实际字形检查中位数旧2,980.27ms、新3,265.01ms，最大分别3,076.76／3,279.06ms；连续打开9个样本的中位数旧274.70ms、新283.73ms，最大335.87／316.95ms。首笔输入完成绘制的累计中位数冷进程旧3,021.91ms、新3,307.07ms，连续打开旧337.19ms、新346.18ms。输入到已确认字形的连续打开中位数旧64.99ms、新66.23ms，最大76.36／85.06ms。冷启动样本约慢0.28s，不声称性能改善；这是进程启动和合成Qt输入测量，不是机器冷启动或物理按键延迟。

早期产品问题及夹具问题分别保留：probe-100的更新期目录选择失效、probe2-100中视觉发现的定理混入相邻证明、status-probe2-125的真实通知裁字均有后续修复证据；status-before-125对状态栏子控件单独抓取导致动画标签空白，后改为完整窗口后裁出状态行。125%目录夹具把“临时目录展开”误认为关闭，修正为检查结构开关；旧通知夹具要求专注模式显示底栏，与既有实现及约定冲突，改为检查专注错误详情和退出专注后的持久摘要。速度夹具的首次反斜杠路径未匹配Qt路径，未产生有效样本，统一路径后重跑；这些失败不计入最终通过。

全部实验使用独立副本、私有设置及未激活隐藏桌面。未覆盖物理鼠标、真实输入法、前台DWM合成效果和双屏。依赖继续使用已修正Qt／Poppler；源码／候选／测试身份、差异、截图、完整分布和安装／回退记录位于 `.local/fixes/2026-10-19-article-mode/`。安装状态以install-final.json为准；保留用户设置与既有引导资源，不关闭用户进程、不增加快捷方式。

## 2026-10-19 引导资源更新：左侧目录拖动与普通论文专注

中英文各六段 GIF 全部改用当前 ee856080 应用对象实录，共 2,622,313 字节。第二页直接在左侧幻灯片目录，将第 4 项 Error bound 拖到第 3 项 Takeaway 上方，展示让位、松手后的目录与源码同步及实际编译预览，不打开总览。第五页使用普通 article 论文，在专注模式继续写解释段落。两页正文相应精简为“拖动幻灯片，调整讲述顺序”和“收起界面，专注正文”，不加末尾句号。

独立资源包修订为 2026-10-19-drag-article；关闭再打开引导即可读取，不替换主程序、不重置观看状态。双语实录 140 项检查通过，四档有效 100/125/150/200% 的引导回归另 364 项通过，实际安装包再复核 91 项通过；编码后的真实动画保留中间帧，成片与弹窗均已查看。详细范围及安装记录见[本轮引导验证](ONBOARDING-REFRESH-2026-10-19.md)。全部使用独立示例、私有设置和未激活隐藏桌面；物理鼠标 OLE、真实输入法、前台 DWM 和双屏未验收。

## 2026-10-19 紧凑PDF控件、总览让位与底栏文字

PDF缩放改为76逻辑像素起的精确输入，当前页用32逻辑像素起的小输入框，总页数单独显示；按实际文字／页数位数增宽。日常使用透明底色和淡边框，悬停与编辑时强调。55页示例的页码组合为59逻辑像素，保留回车确认、Escape恢复和专注模式临时入口。

总览新增150 ms缩略图让位预演，使用稳定网格判断目标；多选、快速改换目标、取消、窗口调整、筛选、只读拒绝和一步撤销均保留。预演只移动视图位置，放下才修改源码。底栏文本明确使用14px中文界面字体，保留28px整行高度；数字输入保持13px。源码与PDF分别对照完整字形参照，检查中文、英文重音及下伸字母的上下边界。

Windows x64候选SHA-256 ee856080d1296749599cd78da37e6b3344f33b6002976c79ad1755fc1e8f42ff，67,190,260字节。18次同版原生运行、883项通过，覆盖中英文及有效100/125/150/200%缩放；详细范围见[本轮验证](PDF-DRAG-VALIDATION-2026-10-19.md)。全部使用自建文稿、私有设置与未激活隐藏桌面，未访问Dropbox工作文件。真实鼠标OLE拖放、输入法、前台DWM／任务栏及双屏仍待实机验收；未作性能对照。安装、回退及安装后复核记录在.local/fixes/2026-10-19-compact-pdf-drag。


## 2026-10-19 首次使用引导与空标题连续输入

引导先选简体中文／English，再进入研究写作、Beamer版式与目录、备注与两版PDF、公式及双向定位、专注、协作与AI外部修改六页。每页一个标题、一句正文，无末尾句号；保留跳过、暂停、返回、进度点及菜单重开。采用当前界面实录，中英文各六段GIF，共2,989,896字节；导出经真实菜单生成两份PDF，完整显示同一页，审核画面同时展示两种实际措辞。外部无冲突修改自动合并，冲突由用户选择。文案不使用版本介绍语气，不调用AI服务。

文字、顺序、布局、样式和媒体由程序旁resources/onboarding独立加载。原生验证实际替换JSON和QSS后重开生效，EXE哈希不变；普通内容调整不会重置已观看状态。引导关闭按钮复用现有Codicons SVG。维护说明见[首次使用引导](ONBOARDING.md)。

实录捕获了空标题输入跳页：解析器按旧标题寻找当前页，新页输入首字后误匹配到另一张空标题页。修复后，源码编辑有焦点时，采用当前源码片段的实时游标锚点，显式插入／移动目标仍优先。新增回归逐字等待真实解析，检查当前页、光标、其他页原文及撤销／重做；中英文、四档有效缩放通过。

Windows x64候选SHA-256 305ab50bc28afbcf62feca27037394972e030f3b13d8e01534aebe3b143a73c1，67,162,612字节。16次同版原生回归共944项通过；中英文实录另138项通过，四档100／125／150／200%验证最终素材。未访问Dropbox工作文件，所有文稿自建、设置私有、桌面从未激活。没有进行版本间性能比较；未验收物理鼠标、真实输入法、前台任务栏／DWM动画或双屏。

详细验证见[引导验证记录](ONBOARDING-VALIDATION-2026-10-19.md)。安装与回退以.local/fixes/2026-10-19-onboarding-current/install-final.json为准，最终目录大小另行实测。

## 2026-10-19 成熟度审视、精简幻灯片控件与真实浮层修复

目录与预览各保留两个常驻操作入口，统一32像素控件、18像素SVG和同高标题行；次要操作保留在更多菜单。修复真实命令／引用补全的透明窗口初始化时机与缺失白底；空白预览、命令面板、设置定位、Qt通用中文按钮、历史代码字体、模板密度和高缩放弹窗边界同步完善。

候选SHA-256 `01abc393248c25d9a9b87e4161320432259e6cb39f45d5224c37e57913c9d573`，50次同版运行、2420项检查通过，中英文各覆盖四档有效缩放。仅隐藏桌面、私有副本与设置；未修改Dropbox工作文件。未验收前台DWM最终画面、物理鼠标、真实输入法或双屏，不声称性能改善。未完成的引导源码未被覆盖，候选保留稳定引导。详见[本轮报告](MATURITY-2026-10-19.md)及`.local/fixes/2026-10-19-maturity-pass/`；安装和回退以install-final.json为准。

## 2026-10-19 紧凑标题栏、窗口动画路径与专注底边

普通标题栏由48降至32逻辑像素，窗口按钮46×32，低于下方40像素工具栏；专注悬浮条继续46×40，与编译／更多对齐。专注模式整条隐藏源码与PDF状态栏，正文延伸到底边；退出后恢复普通底栏，行号的独立设置保留。中英文及100／125／150／200%有效缩放下检查了字体和图标居中、状态栏隐藏、底边布局和第一行完整显示。

最大化／还原按钮使用Windows原生窗口命令，保留caption与resize样式，并启用DWM系统过渡，遵循系统减少动画设置。只替换顶部标题栏，保留1物理像素顶部非客户区与原生侧／底边缩放区域。首轮候选剥除侧边后，Qt计算的客户区宽度偏小16物理像素并使边缘命中失败；该候选未安装，失败报告保留于probe-125。最终保留原生侧／底边，客户区坐标与尺寸检查及八方向缩放通过。最大化同时要求实际客户区与DWM可见边框等于工作区，不将GetWindowRect中的不可见缩放边缘误判为遮挡任务栏；正常还原的原位置和尺寸仍严格检查。

菜单、子菜单、下拉列表及悬停说明在显示前设为透明无边框窗口并禁用原生方形阴影；透明窗口不扩展DWM玻璃边缘。验证不仅检查Qt角落alpha为0、圆弧有半透明过渡，还要求原生窗口layered、无caption／resize边框、无CS_DROPSHADOW，原生客户区与窗口矩形一致。源编辑器和PDF主窗口继续不透明。

补入同一固定提交的官方cloud、check、filter，共38个SVG原件、23种主题图标映射；菜单勾选和子菜单箭头使用对应原件。Dropbox编译恢复由官方play／cloud路径组合的右上角云标，云比三角略小；普通项目和仅本机预览不带云。原件保持字节不变，组合另记为改编，来源、许可和校验值随资源保存。验证四种同步／缓存策略及普通／专注两个编译按钮一致切换。

最终候选Windows x64 SHA-256 `9dc617ce76232f9bfe2e9bd7bda50e7a4c80bb5b737fe942297768da3b419dd3`，66,986,484字节。23次同版Windows原生运行、1237项通过；覆盖默认／专注、中英文、四档有效缩放、窗口切换／关闭／原位置还原、菜单层级、幻灯片、真实编译输出策略、真实讲义公式悬停、引用补全和工作流自检。多次原生还原后再次检查Qt／原生客户区坐标、尺寸及专注正文底边。200%初次云标检查使用固定像素区域，未随DPR变化，是夹具错误；另一次边框检查把顶端PDF正文的614个蓝色像素计入固定8像素边带，实际非客户区没有蓝色像素。修正为实际图像尺寸及真实非客户区后重跑受影响检查，产品程序哈希未变；原失败分别保留于before-cloud-test-dpi与before-native-border-check。所有运行使用未激活隐藏桌面、独立文稿与私有设置，原讲义输入逐文件校验未变。未实测前台DWM动画帧、物理鼠标、输入法或双屏，原生样式与过渡策略通过不等于已测量前台动画观感。本轮不重复字体性能试验，也不宣称性能改善。

相关差异、截图、修复前失败、源码及依赖身份、最终检查与安装记录位于 `.local/fixes/2026-10-19-titlebar-height/`；安装状态及回退以install-final.json为准。此前私有PDF元数据、ClearType／透明浮层字体策略、双向SyncTeX和编译事务保持原实现。

## 2026-10-19 窗口控件、字体、透明圆角与私有编译记录

参考用户提供的 ChatGPT 截图：浅蓝灰顶栏、白色16像素圆角内容区，右侧最小化／最大化／关闭使用连续46×40逻辑像素的平面按钮。图标直接使用VS Code Codicons官方SVG原件（含还原状态），按16逻辑像素居中；实际点击验证普通窗口单框、最大化双框还原，再还原后回到单框。其他可对应的工具栏及菜单图标也统一到同套官方SVG，共35个原件、23种主题图标映射；保留无对应图形的PDF专用图标。保留键盘操作、无障碍名称、窗口拖动与八方向缩放。专注悬浮条按完整的编译／更多按钮区域维持显示，修复下半部被当作正文导致收起的问题。默认顶栏48像素，专注模式继续自动隐藏，在正文输入或选择时收起控件；隐藏后正文第一行完整可见。

主窗口使用微软说明支持的1物理像素非客户区边缘，由系统负责外部圆角。保持原有无系统标题栏的窗口样式，避免完整系统边框附带的最大化越界；检查完整原生窗口不遮挡任务栏，恢复检查同时验证原位置与尺寸。菜单、下拉列表和工具提示使用透明表面，清除下拉框内部容器的方形底色；原生检查要求外角alpha为0、圆弧存在半透明过渡像素。没有把整张编辑窗口改成逐像素透明窗口。

根据 Qt 和微软官方说明，取消不透明文本强制灰度的设置，编辑区与普通界面允许 Windows 原生子像素抗锯齿，透明弹出层继续灰度渲染。保留字体、字号、纵向 hinting、已有 Qt 排版和缓存补丁；PDF 继续使用原有 Poppler 图形／文字抗锯齿。控制样本实际像素确认原灰度路径没有子像素覆盖，新路径有子像素覆盖。新旧策略各3次交错串行比较，固定相同独立源码、私有设置、125%有效缩放和同一当前代码，仅替换字体策略；覆盖2500／100000行、首中尾输入与删除、粘贴、撤销、文首中尾跳转、保存和重排。2500行输入处理的中位数约1.47–2.60ms；100000行文首约111.23ms，旧策略约110.16ms，该既有大文档限制仍在。新策略文首p95约124.45ms、最慢样本约133.78ms；文中中位数约30.16ms、p95约83.38ms，文末中位数约1.29ms。分布存在波动，不将文中样本差异归因于字体提速。原始分布及偶发停顿见本轮 font-performance.json；这不是物理键盘到屏幕的延迟测量。

全部新 PDF 私有记录改存程序 settings/research-build/pdf-metadata，按规范化PDF路径的SHA-256命名。兼容只读旧侧文件，下次成功写回时备份并移除能够确认归属的旧文件；不扫描用户论文目录、不删除未知文件。预览校验、依赖监视、引用、幻灯片与 PDF 窗口统一使用新接口；发布事务v2将私有记录和PDF／SyncTeX一起回退，并兼容旧事务恢复。真实Windows文件锁下的失败、逐字节回退和重试已通过。

最终Windows x64程序 SHA-256 `0d087bcf8ca51acc8f0b1d53d8ab5c222f16de1d04352784f13262949bf4e8fb`，66,982,900字节。21次同版功能及缩放运行、944项通过；另有6次字体配对运行、390项通过。覆盖中英文、默认／专注、有效100／125／150／200%缩放、真实编译、PDF／SyncTeX、输出策略、外部依赖、公式／幻灯片预览和整行编辑。测试均在未激活隐藏桌面、独立文件及私有设置下进行。隐藏捕获验证Qt表面alpha和DWM配置，未替代前台合成效果、物理鼠标、输入法与双屏验收。初轮夹具错误、真实下拉框问题与最大化越界的修复前记录均保留，不计入最终通过。

源码差异、官方资料、截图、性能分布、安装身份与回退记录位于 `.local/fixes/2026-10-19-chrome-text-metadata/`。安装结果以 install-final.json 为准；不新增快捷方式、不关闭用户进程。

## 2026-10-19 中英文文案、精简提示与编译按钮

参考 TeXstudio 4.9.8 官方翻译，并补充核对 VS Code 与 LaTeX Workshop：本轮表格列出72项控件名称和33条精简说明。常用菜单、行操作、PDF缩放、主文档、日志、命令面板与历史／合并入口使用对应中英文术语。修复英文拼写及原有“转至预览”在语言切换后残留中文的问题。保留所有操作、快捷键与设置键。

编译控件缩为“编译／预览”，运行中为“停止”，转到编译窗口为“转到”，按短名称保持稳定宽度。关闭／最小化／最大化、面板×和更多按钮不弹重复悬停说明；无障碍名称、快捷键、输出路径与错误细节继续可用。精简反复强调“已保留／不受影响”的说明，保留冲突、未保存和恢复位置等必要信息。

最终Windows x64程序SHA-256 `2d43a3965d319c8ae8592764fc3e15b2f5ec44fc85bff38ba5ad966098518061`，66,891,252字节，较上一安装版变化-2,048字节。22次同版隔离原生运行、888项通过，覆盖中英文、默认／专注和有效100／125／150／200%缩放，含真实编译、预览／目录输出、保存竞争、主文档、查找替换、补全和整行编辑。首轮语言残留失败及定位证据保留，未计作最终通过。主文档压力用例另外发现既有的后台幻灯片识别退出竞态：线程池创建后才初始化的静态解析器先析构，工作线程随后释放正则匹配对象时触发堆损坏。保留异常调用栈与前后对照；退出时清除待处理的视图任务并等待正在运行的幻灯片任务结束，确保解析器仍有效。最终压力用例正常退出。输出策略测试有一次未成功注入编译期间的外部改动，连带两项依赖断言失败；同一测试程序复核43项全部通过，原记录及分析单独保留，文件锁原因未单独取证。隐藏输入不代表物理鼠标、输入法、双屏或前台桌面验收；没有进行性能配对测量。

安装结果与回退以 `.local/fixes/2026-10-19-terminology/install-final.json` 为准；源码差异、来源版本、截图、按钮尺寸及验证记录在同一目录。保留了一个本轮之前已存在的保存失败提示缺少英文词库映射的问题，未扩展为无关修复。

## 2026-10-18 字体清晰度与平滑边缘

界面主文字14→15逻辑像素，底栏12→13，次要文字加深；保留32／28／22控件层级及36像素幻灯片顶行。保留Windows DirectWrite，修正Qt A8字形缓存选择，使用灰度抗锯齿与垂直笔画对齐，修复小字的RGB彩边；保留用户源码字体、字号、字重与中文回退。默认后端与GDI、FreeType及DirectWrite修复后的等字号原生对照均留存；FreeType未通过退出验证而弃用；不采用未生效的字体策略，也不关闭系统ClearType。

最终Windows x64程序SHA-256 `59fced2f807100ec1444c935d93c853a9624d44fb57e71006b16624a2e298f3f`，66,893,300字节，较上一安装版变化-3,584字节。23次同版隔离运行、1443项通过，中英文有效100/125/150/200%；实际源码与编译按钮边缘均有中间灰阶，RGB彩边像素为0。普通／专注、设置、查找、幻灯片实际编译／范围／步骤／备注、保存与关闭回归通过。字体选择保留，拉丁与中文均取得有效字形。

没有进行性能配对测量；隐藏桌面不代替实体屏幕、真实鼠标、输入法与双屏跨屏DPI验收。源码、字体像素、截图、安装核验和体积记录见 `.local/fixes/2026-10-18-ui-clarity/验收交付.txt`；策略取舍见 `docs/DESIGN.md`。

## 2026-10-18 桌面界面收敛与底栏提示

页签改为连续下划线导航，默认确认动作与次要动作分层；文档设置采用 Windows 确认在左、取消在右的顺序。去掉备注、导出、文档设置的重复图标，保留新建、编译和纯图标导航；目录采用连续选中行与左侧标记，导言／全文显示真实编辑范围。统一数值框箭头、键盘焦点、按下和选中反馈，保持既有32／28／22像素高度层级、5／8像素控件与浮层圆角，源码与PDF保持连续方正。

普通提示移入底栏内部，并跟随实际布局更新；修复候选在高缩放调整窗口后出现正文内“半截灰条”的定位缺陷，同时修复提示控制器晚于显示控件销毁导致的退出异常。专注模式保留必要提示、悬停暂停、优先级、消退与语言切换。产品最终SHA-256 `806336b1db849dbfbcae837739e463f0dcc32bd7a135a816204cbfe76ff8a472`；所有中间失败与实际截图保留，不将其混算为通过。

最终同版23次隔离原生运行、1356项通过，中英文有效100/125/150/200%。按真实工作区检查所有被审查顶层窗口边界、控件与焦点像素，实际编译独立overlay讲稿并操作步骤、切换编辑范围，覆盖设置、图片、备注、总览、菜单、引导、查找、保存、编译与专注／关闭回归。两条旧外观断言按本轮明确设计更新；验证夹具改为检查当前备注面板，避免误取待销毁的旧隐藏控件。真实鼠标、输入法、实体双屏与跨屏DPI未验收；没有进行性能对照。

Windows x64，66,896,884字节，较前版增加6,144字节。设计取舍、网上参考、源码差异、安装／回退与目录体积见 `.local/fixes/2026-10-18-desktop-taste/验收交付.txt` 和 `docs/DESIGN.md`。

## 2026-10-18 整体控件对齐与高缩放设置布局

普通字段、数值框、选择框采用32逻辑像素高度及统一界面字号；路径与编译工具按钮由29统一为32。幻灯片目录与预览顶行统一36，步骤字段与前后按钮同高32，箭头采用同源SVG。查找与替换共用网格列，两端对齐，操作按钮按列居中。保留原来已正确居中的动作；输入、列表和菜单文字左对齐，步骤数字居中。底栏28/22及布局图示、引导的语义尺寸保持。

200%审查发现设置窗口连框728逻辑像素超过690逻辑像素工作区；普通控件断言通过不足以证明可达。加入完整窗口边界检查，在空间不足时只滚动设置内容，并刷新旧最小尺寸，最终连框661逻辑像素，底部按钮完整可见。正常空间不增加常驻控件。

最终同版22次隔离原生运行、1099项通过；中英文有效100/125/150/200%，逐页清点实际控件与像素、真实编译独立overlay讲稿并操作前后步骤、设置全部页、图片/备注/总览/引导、查找与撤销、多文件编辑、保存/审核、底栏和专注首行。保留原安装版9项几何失败、加入窗口边界后5项失败及中间候选7项未通过的记录，不混算最终检查。真实鼠标、输入法、前台任务栏和实体双屏/跨屏DPI未验收；未作性能比较。

Windows x64，66,890,740字节，SHA-256 `0f58c0a16c05207286890ca01fb4cc1b282bf5aa0f703504ffa6265d1d8a144e`。范围判断、截图、安装、回退和目录体积见 `.local/fixes/2026-10-18-control-alignment/验收交付.txt`。

## 2026-10-17 源码与 PDF 底栏高度对齐

旧安装版对照复现源码底栏25、PDF底栏38、PDF输入框33逻辑像素，新增几何检查有8项失败。修复共享状态栏样式和状态字段的通用表单内边距继承；两侧统一28像素，页码/缩放及保存失败操作22像素。保留小圆角、页码/缩放编辑、确认/Esc、专注自动隐藏及工具栏原有尺寸。

同版8次隔离原生运行、354项通过，覆盖中英文有效100/125/150/200%、正常/专注页码编辑/专注缩放编辑/退出恢复的实际几何与底部截图，以及保存失败提示、首行和窗口回归。四档均记录原生DPR及28/22像素几何；隐藏测试不代表物理鼠标、输入法或双屏验收。未作性能对照，不声称修复旧有编译停顿。

Windows x64，66,889,204字节，SHA-256 `05733ebc3f1a13ce38aa247568ac6c9efeb24586eeb7ab5c8e5ea23f59974376`。安装、回退、前后对照和项目体积见 `.local/fixes/2026-10-17-status-height/验收交付.txt`。

## 2026-10-17 控件与浮层小圆角统一

按钮、输入框、菜单选中项及布局控件采用5逻辑像素圆角；菜单、提示、公式与两类补全浮层采用8逻辑像素。源码、PDF、侧栏保持方正连续，历史与审核正文不做卡片化；控件高度、间距、菜单层级、键盘及编辑行为保留，不增加控件、框架或动效。

同一候选21次隔离原生运行、926项检查通过，覆盖中英文、有效100/125/150/200%缩放、普通/幻灯片/专注、设置、PDF、两类补全、公式矢量浮层、审核、引导、保存与窗口首行。检查实际渲染截图，未把样式字符串核对当作视觉验收。未做历史性能对照；物理鼠标、真实输入法、前台任务栏与双屏不在本轮验收范围，之前记录的编译停顿并未由本次样式修改修复。

Windows x64，66,888,180字节，SHA-256 `f0243501ec2b185a4faf4ae3ac416220a6e8670970aece971757e70b58945cd5`。本轮安装、回退、目录体积、差异与截图见 `.local/fixes/2026-10-17-small-corners/验收交付.txt`。

## 2026-10-16 成熟度审查与紧凑编辑区

修复仅备注修改时的保存、全部保存与编译遗漏；多份 PDF 导出先准备全部输出，准备失败不替换原文件；补齐英文导出错误与部分成功反馈。修复 TeX 长路径折行导致真正错误漏识别、失败面板先显示普通警告的问题。普通、幻灯片和专注编辑器统一紧凑边距，取消编辑区顶部额外留白和宽滚动条外侧空白；专注工具栏不再由正文首行唤出，首行不会作为窗口拖动目标，搜索栏展开后窗口按钮仍可到达。

最终同版 46 次隔离原生运行、1737 项检查通过，覆盖 35 类用例。真实论文副本完整写作、故意报错与修复、保存重开及导出；空白六页报告、82 张真实讲稿、多文件、撤销恢复、外部修改、有效 100/125/150/200% 与中英文。原稿未修改。逐项状态与截图见 `.local/fixes/2026-10-16-maturity-audit/验收交付.txt` 和 `验收清单.csv`，未将历史通过结论沿用为当前验收。

保留限制：真实论文编译时仍测得 763–1166 ms 的事件循环最大间隔，未作历史性能对照；中间候选曾有一次 200% 首处公式悬停未出现，最终独立复测通过但未定位触发原因；多文件输出不是跨文件事务；真实鼠标、输入法、双屏、打印与断电未验收。高级编码、完整普通补全目录及用户脚本等未逐一运行，详见清单，不声称全产品无缺陷。

Windows x64，66,887,668 字节，SHA-256 `9086c2f23e7db1dd49b0f6790571bb91c08f3598ed40b6d2bc8f896b9853cd17`。安装状态与回退位置以本轮交付报告为准，保留个人设置和运行中用户进程。

## 2026-10-16 真实讲稿复杂公式预览

使用真实82张讲稿副本，逐项截图核对六处长公式、多行推导和分段表达式；原稿无独立矩阵环境，另以同一导言构建4×4矩阵及三行aligned补充样例。修复Beamer末行同步节点导致无编号公式无法定位、矩阵误取整页父区域，以及多行高度被截短的问题。完整内容保持SVG矢量缩放，优先利用页外空白并保护当前整个公式区域。无法可靠匹配的复杂布局保守不显示。

最终10次隔离运行、513项通过，覆盖中英文有效100/125/150/200%、实际PDF悬停、短公式紧凑宽度回归、普通论文、多文件与逐步显示、专注模式和既有工作流；原稿及图片哈希未变。真实鼠标、输入法、双屏和性能对照未覆盖，不代表所有显示公式已逐一人工确认。

Windows x64，66,871,284字节，SHA-256 `80cff6607c0cb8cf3620c1c21867f5d957ce185f8d9e5fd9a315879a65742e65`。安装、回退、专项边界及实际截图见 `.local/fixes/2026-10-16-real-formulas/验收交付.txt`。

## 2026-10-16 紧凑矢量公式浮层

公式浮层按内容自然宽度显示，取消短公式的固定最小宽度，安全收紧公式与右侧编号之间的空白；保留编号和完整分式，长内容按空间等比例缩放。修复 Windows 下 pdftocairo 无法写入中文绝对输出路径而退回位图的问题，使用私有工作目录及相对输出名；实际验证 SVG 路径渲染。复杂图形公式不重排，工具不可用时仍保留既有位图降级。增加浮层与当前引用行的间距。

最终6次隔离运行、255项通过，覆盖中英文有效100/125/150/200%、不同长度公式、窄空间矢量缩放、多文件/逐步显示、普通论文及完整写作。真实鼠标、输入法、双屏及性能对照未覆盖。

Windows x64，66,840,564字节，SHA-256 `7b2817bb9dd77a655f1b5bd87354fa569620081f5e58d00c03674ed7558ee736`。安装、回退与截图见 `.local/fixes/2026-10-16-compact-formula/验收交付.txt`。

## 2026-10-16 完整写作走查与幻灯片公式悬停

从空白文件通过现有控件完成六页讲稿、图片调整、标题编辑、撤销及独立 PDF 导出。修复标题回车快捷键冲突、章节目录编辑框不可见、无改动的标题/图片设置占用撤销，以及长标题行高不足。未增加编辑功能或常驻控件。

幻灯片内嵌预览接入公式悬停，浮层优先位于引用上方并限制在面板内；切页、缩放、编辑及退出时关闭。修正 Beamer 标签锚点、多文件和后续逐步显示页面的定位；按公式字形区域裁切，歧义区域不显示混合公式。保留普通论文模式。

最终23次隔离原生运行，785项通过；覆盖中英文有效100/125/150/200%、六页完整写作、真实82张讲稿及普通论文公式回归。隐藏合成输入不替代真实鼠标、输入法、前台任务栏与双屏验收；未作性能对照。

Windows x64，66,837,492字节，SHA-256 `91645ba1cccdf44131c72b778c24d8168b3cc9e74d2d1356e43935b3391b3cf1`。安装、回退、讲稿 PDF 与实际截图见 `.local/fixes/2026-10-16-writing-walkthrough/验收交付.txt`。

## 2026-10-16 可视化幻灯片编辑

新增六种布局图示、原位标题编辑、图片宽度/居中/替换面板与拖入流程、章节折叠、总览选中计数，以及原讲稿内的布局保存/复用。保留两行侧栏、纯源码专注模式及独立源码/PDF窗口。图片拖入等待解析并检查源码快照，避免目录刷新时丢失操作。

最终15次隔离原生运行，545项通过；覆盖中英文有效100/125/150/200%、真实82张讲稿、既有编辑与输出、撤销和多文件全文导航。拖放为合成事件，物理鼠标、输入法、前台任务栏与双屏未覆盖，未作性能对照。

布局复用仅限原讲稿；复杂图片命令仍用源码编辑，未实现跨讲稿资源迁移、整节移动或可视化裁剪。Windows x64，66,822,132字节，SHA-256 `6d75842b9aae719ef81312a0d45902463e559e32013c3f8f758980c2f81e5c14`。安装、回退及实际截图见 `.local/fixes/2026-10-16-visual-authoring/验收交付.txt`。

## 2026-10-16 两行侧栏与独立半屏窗口

侧栏默认两行：顶行新建/总览/收起等分居中，第二行导言/全文/搜索；搜索在原位展开，Esc/关闭清除条件并恢复编辑入口。源码与 PDF 保持两个独立窗口，默认左右半屏，专注不自动最大化、不锁定窗口位置。

最终11次隔离原生运行，421项通过，另保留一次33项真实讲稿截图前运行。覆盖中英文有效100/125/150/200%、等分布局、搜索筛选、半屏专注、真实82张讲稿及既有编辑和输出。物理鼠标、输入法、前台拖动与双屏未覆盖。

Windows x64，66,775,540字节，SHA-256 `4c7f42b7fa85a03bc8645d60f827018fdf0af2a5441b72e8d8e09e479fec9862`。安装、回退及实际截图见 `.local/fixes/2026-10-16-sidebar-two-rows/验收交付.txt`。

## 2026-10-16 精简工具栏与纯源码专注模式

目录的新建/总览并入顶栏，搜索/筛选同行；预览页码、备注与导出合为一栏，移除重复标题。保留导言/全文与现有编辑操作。专注模式暂停 Beamer 识别及解析，显示完整源码；退出恢复模式和面板。删除旧的“专注时保留预览”选项，切换前保护备注草稿。修复多窗口模式切换访问已关闭窗口的问题。

同一候选11次隔离原生运行，392项通过；覆盖中英文有效100/125/150/200%、真实82张讲稿、既有编辑和输出流程、源码导航及专注模式。物理鼠标、真实输入法、前台任务栏、双屏与性能对照未覆盖。

Windows x64，66,768,884字节，SHA-256 `f32bd4d5b09ad68db69c09b72950678c9da067199af42325c38ea24c863b851e`。安装、回退和截图见 `.local/fixes/2026-10-16-minimal-focus/验收交付.txt`。

## 2026-10-16 导言与全文直接入口

目录顶部保留“导言”“全文”两个入口，不单列文末。全文状态显示“返回单页”，切页和跨源文件定位继续保持全文；导言和结尾编辑后刷新不收起代码，文末使用 Ctrl+End。原有设置与模板入口保留。

同一候选7次隔离原生运行，294项通过，覆盖中英文有效100/125/150/200%、源码范围、跨文件、编辑撤销与真实82张讲稿。物理鼠标、真实输入法、双屏和性能对照未覆盖。

Windows x64，66,757,108字节，SHA-256 `f5aaaae67a7d61430f79f0977fd3d4a49feb06a192f8038be58412468451a02d`。安装、回退和截图见 `.local/fixes/2026-10-16-source-navigation/验收交付.txt`。

## 2026-10-16 幻灯片写作流程完善

独立导出投影版/讲者版（含未保存的多文件内容），保留导言与当前预览；首次预览与失败提示、F2 标题及 Ctrl+Alt+N 新建、内嵌备注与保存校验、图片导入和相对引用、可保持打开的总览及多选编辑/撤销。原有源码边界保护、多文件上下文、文档设置和编译缓存继续保留。

同一候选 10 次隔离原生运行、415 项检查通过；中文有效100/125/200%、英文150%，真实82张讲稿独立生成投影和讲者两版，原稿与当前预览不变。物理鼠标、真实输入法、前台任务栏、双屏及统计性性能比较本轮未覆盖。

Windows x64，66,750,452 字节，SHA-256 `1ad121b47834dfa2cdc5f5c1be62ffa5f8dc8ad84793dcc3570fa70933faf016`。版本、安装结果、回退及截图见 `.local/fixes/2026-10-16-writing-polish/验收交付.txt` 和对应 JSON。

## 2026-10-16 下拉标记与文字间距修正

展开菜单统一使用编译按钮同款 V 形标记；整颗点击展开的文字按钮预留独立箭头区，修正与文字挤压，保留现有菜单行为及界面层级。同一候选10次隔离运行、537项通过，覆盖中英文和有效100/125/150/200%及真实讲稿副本；物理鼠标、输入法、双屏未验收。

Windows x64，66,655,220字节，SHA-256 `02ff70d2cf088d5ec65a3cebc7e70c61a73f158820ae8ebe24d82b8adb9fce2d`。证据与安装回退见 `.local/fixes/2026-10-16-dropdowns/验收交付.md`。

## 2026-10-16 界面统一与讲稿操作打磨

按用户要求参考现代Apple／Keynote，统一主窗口、PDF、目录、设置、菜单、查找、补全与引用浮层、审核及引导的中性色、文字、细边框和紧凑控件。应用／取消同高，去除过大浅蓝主按钮，图标与文字宽度共同计算。目录长标题换行、设置分组与自定义值、多文件阅读位置和面板状态延续均保留源码及一步撤销。设计依据见 [DESIGN.md](DESIGN.md)，不增加新功能或运行框架。

最终同一候选 24 次原生运行、1105 项通过；涵盖真实82张讲稿、中英文、有效100/125/150/200%、普通／专注及受影响的保存恢复、审核、编辑、菜单、引导和编译。布局及备注配置实际编译，原稿哈希不变。物理鼠标、输入法、前台任务栏、双屏未验收。普通文稿完成串行首屏与输入像素对照，保留中位、最大值与样本限制，不声称全面加速。

Windows x64，66,655,220 字节，SHA-256 `f8da822f5f70b6aa9590136b9949da51d5e4924096adca3fc619d18090dd54bb`。候选、源码、依赖、测试、截图、性能、安装及回退见 `.local/fixes/2026-10-16-apple-ui/验收交付.md` 与同目录JSON。此前界面候选均未安装，不将其通过结果混入最终候选。

## 2026-10-15 讲稿编辑流程完善

缩略图总览支持整份讲稿滚动、正文／备用页／章节筛选及缓存重绘；保留安全多选排序与撤销，补上重复源范围保护。文档设置集中标题、作者、单位、主题及页面比例，子文件／条件声明保留源码入口。输出对话框直接生成投影版或右侧备注讲者版；实际 PDF 备注文本和页面尺寸已验证。跨文件导航继承完整讲稿目录、主文件、筛选与预览，各源文件继续独立保存和撤销。特殊页面名称按可确认的源码标注，不把无标题首张推测为封面。

最终同一候选 20 次原生运行、809 项检查通过，包括真实 82 张讲稿、布局插入与源码完整撤销、中文／英文、有效 100/125/150/200% 缩放及受影响的保存恢复、外部合并、导航和编译流程；原始讲稿及图文件哈希未变。六种布局另行实际编译。物理拖动、真实输入法、双屏放映仍未作实机验收。普通文档按上一安装版／候选／候选／上一安装版完成串行首屏和输入像素测量，具体中位与最大值及测量限制见本轮报告。

Windows x64，66,622,452 字节，SHA-256 `a75a06b2b471435f043513963931fe46f78b80973b30b2604fe8a7df56085091`。源码、依赖、测试身份、失败夹具记录、性能、安装及回退状态见 `.local/fixes/2026-10-15-beamer-editing/验收交付.md` 及同目录 JSON。

## 2026-10-15 界面与讲稿工作流验收

按用户要求冻结本轮功能，转入验收安装；不将历史审查清单中的所有设想视为全部完成。新增的 Beamer 自动识别、目录筛选／总览、文档设置、备注、常用布局、多选复制删除与连续多选拖动保留源码和一步撤销。修正真实 82 张讲稿的识别与预览对应关系。历史按钮缩写为“改动”；成功更新仅短暂提示，保存失败保留重试入口。查找替换共用面板，当前张范围随切换更新；PDF 页码／缩放直接编辑，设置支持搜索与统一补全模式。修正新建幻灯片的黑色下拉块及备注按钮截断。

同一候选 27 次 Windows 隐藏桌面原生运行、953 项检查通过。覆盖真实讲稿、普通／专注、中文和英文、有效 100/125/150/200% 缩放、外部审核合并、恢复、保存失败重试、编辑撤销、补全和编译失败／取消。10 个内置模板、6 个新增布局与讲者备注配置用独立副本实际编译。原始讲稿及图文件哈希未变。真实鼠标拖动、物理输入法、前台任务栏与双屏未验收；隐藏模拟不替代这些场景。

同机、同版本、同一 2,500 行合成普通文档串行交替开／关自动识别，连续打开首屏中位 568.4 → 521.7 ms，首笔输入绘制中位 134.0 → 150.7 ms。对应最大值分别为首屏 623.0 → 596.5 ms、输入 145.6 → 154.6 ms。四个进程共 12 次打开，仅用于检查识别开销，样本不足以证明全面性能改善；独立进程首次打开首屏中位 4.44 → 4.12 秒，最大 5.11 → 4.22 秒；这是新进程及新私有设置下的测量，并非清空系统缓存的测量，也不是与旧安装版的对照。首次启动仍有优化空间，本轮未再扩展优化范围。

候选 Windows x64，66,584,564 字节，SHA-256 `f8d2bbc3d2350dcc14c29f22c09bf3c54849d9bcd73c42ba0a8834045dfa5cac`。源码、修正依赖、测试身份、失败保留记录、安装状态与回退见 `.local/fixes/2026-10-15-ui-workflow/` 的验收报告及 JSON；安装不得强行关闭用户进程。

## 2026-10-15 Beamer 更新提示淡出

移除预览区常驻的“已更新”状态行。仅在成功编译后的新版预览通过核验并实际载入时，复用文件加载的左下角方框提示：约四秒后用既有 220 ms 动画淡出；步骤切换和重新打开缓存预览不重复提示。过期、编译中及失败状态继续显示。

最终候选中文 100%、英文 150% 的 Beamer 检查各 70 项，基础自检 101 项，共 241 项通过，包括提示位置、淡出过程、消失及不重复触发。隐藏桌面验证不替代真实鼠标、输入法或双屏验收；此小型通知修改未重复性能对照。安装身份、大小、截图与回退见 `.local/fixes/2026-10-15-beamer-notice/交付.md` 及对应 JSON。

## 2026-10-15 Beamer 幻灯片模式

按窗口显式启用（格式菜单，`Ctrl+Alt+B`）：左侧显示逻辑幻灯片与章节，中央只显示当前张源码，右侧复用已认证的 PDF 单页预览与步骤切换。导言、主题与模板、公共宏和完整源码均有入口；保存、编译及撤销仍作用于原始完整文档。补充有界的新建、复制、移动、删除操作，遇到标签依赖或无法确认的结构停止操作。普通论文不启动幻灯片解析。使用方法与限制见 [BEAMER.md](BEAMER.md)。

已去掉突兀的“展开”标签与“整份 PDF”文案，步骤显示为独立的前后按钮和 `2 / 3`，成功状态简写为“已更新”；缩小源码右侧留白。中英文隐藏桌面最终运行共 231 项检查通过，含实际 Beamer 编译、展开与续页分组、当前张源码边界、撤销/重做、双向 SyncTeX、失败保留旧预览、普通/专注及窄窗口。有效缩放覆盖中文 100%、英文 150%，未将物理鼠标、真实输入法、125/200% 或双屏列为本轮通过。

同机、相同独立 2,500 行普通论文与私有设置、四次交替进程中的 12 次实际绘制检查通过。连续打开首屏中位旧版约 199 ms、新版约 201 ms，样本不足以证明加速；首次进程受冷缓存波动影响，保留原始数据。源码、修正依赖、候选与安装的哈希核验、最终截图、失败记录及回退位置以 `.local/fixes/2026-10-15-beamer/Beamer交付.md` 和对应 JSON 为准。本轮未恢复历史自主任务。

## 2026-10-15 移除磨砂外观

按用户要求删除“磨砂外观”菜单和半透明样式，源码、PDF及命令面板统一使用不透明浅色表面。旧 `researchFrostedAppearance` 偏好不再参与显示，也不迁移或重写；保留专注切换、窗口控制及最大化工作区边界。此前单行编译状态栏、缓存与同步输出功能保留。

隐藏桌面、独立文档和私有设置下，46项中英文普通/专注界面检查及101项候选自检通过；覆盖旧选项开/关、源码/PDF、编辑撤销、最大化、主题刷新和命令面板。不做性能比较，不扩展为物理鼠标、输入法、前台任务栏或双屏验收。安装版本、源码一致性和回退以 `.local/fixes/2026-10-15-solid-appearance/移除磨砂交付.md` 及对应JSON为准。历史自主goal保持停止，本轮没有恢复。

## 2026-10-13 自主提升第七小轮：逐处审核与自定义合并

Windows x64 候选 65,480,130 字节，SHA-256 `25e84c75862470da656a4a522c8c230b43483468b983e1d94b851ce27aabf27b`；安装结果以 `.local/fixes/2026-10-13-review-choices/install-final.json` 为准。goal 保持 active，启动与编译完成阶段性能目标尚未实现。

普通外部更新也可逐处保留原文、接受外部或编辑合并，决定只影响当前片段。上下文包含相邻段落/公式，实际改动高亮；合并窗口明确仅编辑高亮片段，确认是一次撤销，取消保留未决状态。提交时核对最新磁盘内容和审核/文档版本，旧草稿不会覆盖新版本，另保留到本地历史。关闭所属源窗口会安全释放合并窗口。

旧版六项缺失/行为对照失败，含接受第一处冲突后、新外部版本将其错误重新变为冲突。现以最新磁盘基线合并，保留尚未决定且仍不同的冲突。真实旧读取已完成并排队后，再收到新版本的控制实验另复现旧回调回退新缓冲区；接收新版本现在废止旧读取和稳定候选，修复后通过。

审核前完整版本和最新外部完整版本单独保留，可在本地历史恢复，不被普通最近 30 条历史淘汰；四十处接受后仍存在。普通历史保持 30 条，毫秒内写入使用唯一序号，不覆盖相邻快照。无法保留审核副本时拒绝决定，并保留原缓冲区/未决项；存储恢复后重试可完成。

最终 18 次隐藏桌面运行、502 项检查通过，含有效 100/125/150/200% 默认界面、英文 200% 专注、真实模态合并确认/取消/过期/父窗口关闭、逐处接受、普通历史、保存竞争、外部章节及后台恢复。10 项现有受保护文件哈希与本轮新鲜基线一致，原 `.bbl` 仍缺失。夹具重复链接与短读锁阻止外部写入的早期错误保留；未把未成功写入的版本归为产品行为。隐藏事件不等于物理鼠标、输入法、双屏或前台桌面验收。

本轮不声称启动、载入、输入或内存性能改善。长文档外部接收/副本保留的同步 I/O 成本需量化和优化，输入认证/PDF 复核仍阻塞 GUI；关闭后重开/跨进程恢复、删文件恢复入口和更复杂连续冲突边界仍需深入验证。证据、产品补丁、候选一致性及回退位于 `.local/fixes/2026-10-13-review-choices/`。

## 2026-10-13 自主提升第六小轮：编译完成诊断与发布可靠性

Windows x64 候选 SHA-256 `d93bbf6b8a0f1c6a9fea1c687f0a91360dcc02d702fdb1b55c45d1f47b5794b4`；安装结果以 `.local/fixes/2026-10-13-build-finish/install-final.json` 为准。四项 goal 仍未全部完成。

默认日志解析器在确定不可能匹配时按首字符跳过正则；保留原始规则、文件权限探测、回调、诊断 HTML 和自定义/有状态规则。真实 Qt 下 258 项旧版对照通过。独立 32,543 字符日志的三个交替配对：中位 2,566.8 → 650.1 ms、观测最大 2,600.6 → 671.3 ms，HTML 完全一致、文件检查仍为 207 次。默认资源更新不再因旧版复制出的只读属性而失败，采用原子替换；定制和删除选择保留，失败保留旧内容并可重试（14 项）。旧资源更新逻辑的负对照失败，未归为测试通过。

连续发布实验重复复现 PDF 版本记录写入“拒绝访问”。Windows 原子重命名失败最多重试四次，每次等待 20 ms，重试前完整核对原始编译快照和认证依赖，不使用直接覆盖。真实编译下短/持续读锁及重试期间外部更新 31 项通过：短占用成功发布，持续占用保留完整旧 PDF/SyncTeX/记录并可再试，外部修改拒绝认证。旧逻辑两项负对照失败。等待、认证、回退合计耗时不能等同于 80 ms 等待上限。

同机、同论文副本、相同私有初始设置的三个交替实际编译配对：首次最长 GUI 心跳停顿中位 1,857.3 → 1,221.2 ms、最大 1,875.3 → 1,362.2；连续编译中位 1,237.4 → 995.7 ms、最大 1,471.3 → 1,089.4。首次请求到结束中位 4,536.0 → 3,941.6 ms，连续 3,404.0 → 3,203.3；连续整体耗时最大值 3,643.2 → 3,795.9 ms，未声称所有长尾都改善。40 MiB 依赖项目首次停顿 1,002.0 → 1,119.8 ms，复用 875.6 → 876.7 ms，未改善。输入认证、依赖扫描和 PDF 复核仍阻塞 GUI；启动/连续打开目标及外部逐处审核与自定义合并仍需推进。

最终候选 19 次隐藏桌面运行、616 项检查通过，含编译/取消/无编辑误报/外部依赖、有效 100/125/150/200% 及英文 200% 专注输入。原型夹具的 JS 动态属性、对象所有权、临时 initializer-list、WSL 路径与接口错误均保留并排除；已有发布失败也保留。隐藏测试不代表物理鼠标、输入法、前台任务栏或双屏验收。9 项原稿/文献/图件及其他编辑器配置内容哈希与上轮观察基线一致，`.bbl` 仍缺失；个人 INI 与上轮基线不同，归因未验证，未恢复或改写，安装以当前配置另行核验。

## 2026-10-13 自主提升第五小轮：后台编译准备

Windows x64 候选 65,450,434 字节，SHA-256 `c8d01838db158bc4cfdb6d82546198585532cbc2a690879ad4c544651dda4dfa`。安装结果以 `.local/fixes/2026-10-13-build-flow/install-final.json` 为准；完整目标仍在推进，不能称作排版全程无阻塞。

编译在 GUI 捕获不可变源码快照，依赖扫描和输入指纹准备交给单个空闲过期工作线程；后台不读取文档控件。保存、主文件/引擎选择保持原流程，项目立即预留，准备中可中止或关闭；请求失效后停止扫描，完成结果只能回到仍有效的窗口，再从 GUI 启动编译器。保留后续输入版本校验、一次有界重新编译、PDF/SyncTeX 完整提交及失败保留旧 PDF。

冻结原逻辑的准备/取消负对照 7 项失败；同源码提供的输入绘制对照 2 项失败。三组同机同论文副本、同初始设置交替配对：典型论文首次请求中位 625.8 → 10.9 ms，最大 725.7 → 15.4 ms；连续请求中位 79.3 → 14.8 ms；合成 40 MiB 项目首次请求 355.5 → 17.7 ms、连续请求 354.9 → 14.6 ms。这是请求回到事件循环的耗时，不是排版总耗时。预定 20 ms 的合成输入在旧版约 362.2 ms、新版约 30.0 ms 完成实际字形绘制；四档新版本约 30–41 ms，源码像素与撤销均核验。

典型论文首次整个编译期间最大心跳间隔中位 1,656.5 → 1,715.5 ms、连续 1,199.5 → 1,205.6 ms；完成阶段没有明显改善，保留回归与退步数据。阶段诊断指向输入认证/发布、PDF 打开/重载、默认日志脚本及预览版本复核；下一轮继续处理。诊断候选有一次直接发布 I/O 失败，保留证据，最终三个正式配对均通过完整发布。

最终 16 次候选原生运行、313 项通过，包括真实编译/无改动与时间戳重新核对、改变并恢复的中间 PDF 拒绝、取消后重启、窗口关闭、纯工作线程快照、中文外部章节/文献及双向 SyncTeX，以及四档输入绘制、私有英文 200% 专注。未覆盖物理鼠标/输入法/双屏/前台任务栏。十项保护文件哈希不变，原目录 `main-1007.bbl` 末次检查缺失，变化归因未核实；实验未写入或恢复原文件，不能报告十一项全部不变。

初版夹具误用不存在的 2025 编译器目录，另一夹具信号签名/头文件及英文状态前缀有错误，均保留并修正；工具失败不计为产品回归。所有详细证据与小补丁位于 `.local/fixes/2026-10-13-build-flow/`。

## 2026-10-13 自主提升第四小轮：引用补全与编辑隔离

Windows x64 候选 65,439,170 字节，SHA-256 `e04c5797db65a469f8171969637f044374f70c18b628a91c062b88bda9b08244`。安装结果以 `.local/fixes/2026-10-13-reference-mode/install-final.json` 为准；四项完整目标仍在推进。

引用补全与命令补全共用现有关闭/手动/自动设置，默认关闭且不写新偏好；300 ms 自动等待、Alt+/ 手动触发、Ctrl+Enter 确认，普通 Enter/Tab、移动光标、组合输入和取消各自保留。实际输入解除 Esc 的旧前缀抑制，模式切换立即取消旧候选和请求。补充 biblatex 引用形式和多行参数；注释、已闭合与未闭合代码环境、行内代码通过同一遮罩与索引范围处理，保留 UTF-16 位置及换行。

引用列表按源窗口、屏幕与光标可用空间放置，空间不足时减少可见行，仍可滚动。旧几何在普通及专注小窗口越界；中间候选四档均复现 Esc 后同前缀重新输入仍被抑制，已保留失败版本。冻结原逻辑同夹具负对照记录 13 项失败，源代码覆盖和编译对象身份另存；不可将负对照 EXE 当作原安装 EXE 的逐字节复制。初版夹具未保证 Qt 焦点，保留为工具前提问题；补齐焦点和脏缓冲前提后再验。

旧式缩写开启时还复现引用参数 Tab 被错误扩展，现复用有界引用上下文跳过参数内的缩写循环，保留其他缩写和占位符。旧命令夹具的两项预期与当时项目约定的统一关闭/Tab 缩进要求冲突，已改为共用模式、手动引用、Ctrl+Enter 和撤销检查；新增旧式缩写开启的引用 Tab 检查。

最终 9 次相关原生运行、410 项通过，四档有效 100/125/150/200% 和私有英文 200% 专注的引用检查均通过；PNG 的物理尺寸与逻辑窗口比值核验缩放，不扩大为物理鼠标、真实输入法、双屏或前台验收。原始数据、相关回归、性能、源码身份、安装与回退保存在 `.local/fixes/2026-10-13-reference-mode/`。

同论文副本、同设置、八个交替配对、48 个窗口，冷启动首屏中位 1,798.7 → 1,801.8 ms，首笔输入 1,911.8 → 1,903.5 ms；连续打开首屏 316.9 → 311.5 ms，首笔输入 404.4 → 400.4 ms，观测最大 448.1 → 421.4 ms。本补丁不构成明显加载加速，实验目标仍未达成；不以窗口出现或文本状态变化代替绘制就绪。11 项受保护原稿和个人配置哈希均未变化。

## 2026-10-13 自主提升第三小轮：论文导航与只读检查

Windows x64 候选 65,434,562 字节，SHA-256 `887a228c41d2ae868e60bee5ab6ae70229bb5a9e7ed076ccdcc07c2d1cddf75b`；安装结果以 `.local/fixes/2026-10-13-navigation/install-final.json` 为准。四项完整目标仍在推进。

在现有论文导航中加入“检查标签与文献”：定位重复标签的每处定义、未找到的字面引用和文献条目，以及缺失文献文件；宏生成标签和不完整文献范围明确提示需编译确认，不自动修改论文。章节、定理、证明、公式和外部章节导航及返回阅读位置继续保留。导航打开期间通过文件/目录事件和实际文档修改刷新，关闭后取消索引，不引入常驻轮询。

旧逻辑的八项新增检查负对照失败。导航打开时关闭所属文档另复现旧实现堆损坏退出 `0xC0000374`，候选正常返回（18 项通过）。默认有效 100/125/150/200% 下，新检查和外部同大小/同时间戳索引回归均通过；私有英文专注首轮出现失败，但测试章节未写入预定更新，原夹具漏校验原子写入成功，保留为工具问题；补齐原子写入校验和阶段证据后，同条件通过。最终 18 次相关原生运行、501 项检查通过；失败运行保留，未归为产品刷新失败。隐藏桌面模拟不代表物理鼠标、真实输入法、双屏或前台任务栏验收；源码检查不能替代完整 TeX 编译。

同论文副本、相同私有设置的八个交替配对、48 个窗口：冷启动首屏中位 1,826.3 → 1,792.1 ms、首笔输入 1,935.8 → 1,904.3 ms；连续打开首屏 312.7 → 312.3 ms、首笔输入 396.3 → 398.3 ms（观测最大 444.9 → 434.0 ms）。本补丁不构成明显打开加速，冷启动和连续打开目标仍未达成。新复制 EXE 首次执行单列，不混入典型值。11 项原稿及个人配置哈希均未变化。相关功能、源码和依赖一致性、原稿保护与回退证据保存在 `.local/fixes/2026-10-13-navigation/`。

## 2026-10-13 自主提升第二小轮：有界主文件查询

候选 Windows x64 Release，65,387,970 字节，SHA-256 `3c7c7a80f2634b59ddfe49aa0397185dad8dab0848561906e856d37e7a7faa50`。安装状态以 `.local/fixes/2026-10-12-goal-root/install-final.json` 为准；四项完整目标继续进行。

普通论文和有效手动主文件选择只读取前 4,096 个字符，避免修改后每次查询都物化完整文本；一次调用只核验一次规范路径。显式模型行保持优先，复杂、子文件和较晚声明仍走完整解析，未缩减判断范围。冻结原源码对照的两项完整快照检查失败，候选通过，脚本读写、撤销、外部章节/文献及编译无改动回归继续核验。

同机同设置、三组前后交替独立副本：十万行修改后的主文件查询 36 样本中位 8.22 → 1.05 ms，最大 23.66 → 1.23 ms；实际脚本每组 12 次写入、主文件读取和界面让步，9 组中位 213 → 145 ms，最大 245 → 163 ms。2,500 行对应查询 1.81 → 1.08 ms，脚本组 89 → 67 ms。这些是 API/脚本时长，不能作为物理打字或首次可编辑时长。普通论文打开仍另外测量，冷启动与连续打开的实验目标未据此宣布达成。

同论文副本与设置、八个交替配对的打开测量：冷启动首屏中位 1,754.6 → 1,817.1 ms，首笔输入 1,865.5 → 1,889.9 ms；连续打开首屏 318.2 → 318.3 ms，首笔输入 405.9 → 401.6 ms。冷启动首屏有约 62.5 ms 的观测退步，不能声称本补丁提升启动性能；后续继续定位窗口和字体准备。12 次候选原生回归/342 项及三个标准套件/154 条目通过（1 项跳过），物理验收范围没有因此扩大。

只使用隐藏桌面、独立副本和私有设置；物理鼠标、输入法、双屏验收未覆盖。源码/候选身份、原始样本、相关回归、工具修正与回退记录保存在 `.local/fixes/2026-10-12-goal-root/`。

## 2026-10-12 自主提升第一小轮：后台索引可靠性

候选 Windows x64 Release，65,386,946 字节，SHA-256 `a7590cbd6ccf4558e5a5e6a35c81dbc080e2c6741bfe47723098fe7557e04875`。这是四项持续提升的基础补丁，不能视为所有目标已完成；安装状态以 `.local/fixes/2026-10-12-goal/install-final.json` 为准。

导航和引用索引在文件/条目边界检查请求是否失效，关闭或后续编辑使旧工作提前停止，取消结果不进入缓存。缓存核对实际读取的文件内容，并避免用读取后才获得的新哈希认证旧解析。旧逻辑负对照漏掉同大小、同时间戳的外部章节标签更新，且四项取消检查失败；修复后均通过。原逻辑对照只加了用于同夹具链接的未使用取消参数，不可安装。

普通论文同机同设置八个交替配对、48 个窗口，冷启动首屏中位 1,791.8 → 1,701.2 ms、首笔输入 1,897.6 → 1,783.5 ms；连续打开首屏 306.5 → 308.0 ms、首笔输入 393.2 → 391.7 ms，首笔观测最大 427.5 → 467.2 ms。索引在普通打开时不工作，不能将冷启动差值归因于此补丁；打开就绪目标仍需继续处理。取消扫描耗时也不能冒充输入延迟。

默认四档有效缩放和私有 200% 专注导航回归通过，另核验脚本编辑、中文外部章节/文献和工作流。只使用隐藏桌面、独立副本和私有设置，不代表物理鼠标、输入法或双屏验收。详细负对照、原始数据、工具问题、源码身份和剩余工作在 `.local/fixes/2026-10-12-goal/`。

## 2026-10-12 普通论文首屏与首笔输入候选

Windows x64 Release，65,372,610 字节，SHA-256 `297f4e0ac6f04784aa4abfc14111b98cd73d72d98ea6e756c0d927403351a080`。安装结果以本轮交付记录为准，不能把候选构建成功当作安装成功。

文件打开的第二进程在发送请求前跳过完整初始化；窗口初建只查询 Windows 剪贴板格式元数据，实际粘贴仍由 Qt 完成；普通论文先核验首屏和有限前瞻布局；已有文件不先建立临时最大化窗口。撤下上轮未通过实际论文性能验收的字形缓存，恢复已验证的 F8 布局依赖，保留恢复快照、保存和专注切换修复。

117,177 字节、2,559 行典型论文副本，同机同设置、前后交替，每版 8 次新进程及 16 次已运行打开。请求到实际首屏绘制完成中位：冷启动 2,220.2 → 1,742.2 ms，已运行 855.1 → 298.5 ms；请求到首笔输入实际绘制完成：2,287.0 → 1,828.9 ms、937.1 → 381.6 ms。保留一次新版已运行打开的首笔输入 750.0 ms 长停顿，原因尚未完整定位。未清除系统缓存，新复制 EXE 的首次执行另列；不以窗口出现或文本缓冲区变化当作就绪。

测量使用文件启动与第二进程 IPC、隐藏桌面 Qt 绘制及源码像素核对，未测物理双击的关联查找、真实输入法、合成器或双屏。Windows 拒绝创建独立剪贴板窗口站，本地 MIME 回归不代表系统剪贴板完整往返验收。冷启动仍约 1.7 秒，不能称为体感无延迟。完整回归、源码/依赖身份、安装状态、原始样本与审查补丁在 `.local/fixes/2026-10-12-first-edit/`。

## 2026-10-12 完整布局、恢复快照与专注过渡候选（未安装）

候选 Windows x64 Release，65,378,703 字节，SHA-256 `d2b13083b3daafe7a6e6fcd1dc1116b2c2ae8e2c0d7417c4b6fdbeafae1eaa34`。日常安装仍为下节的 `6a3b67c0…`，本轮候选因实际论文性能退步未安装，不能视为性能目标已完成。

修复周期恢复快照在界面线程编码/写盘引起的停顿、有效 200% 快速专注切换后的旧画面残留，以及短读占用释放前外部改动可能被后续保存覆盖的已复现情形。定期快照后台处理并在保存/关闭时使旧任务失效；500 ms 内模式连切直接露出最终布局；保存先有界探测可替换性再核对磁盘内容，未引入持久锁或直接覆盖写入。字形缓存保留原 HarfBuzz 结果和完整有效上下文，不跳过复杂文字的字形处理。

两个交替配对、同机同设置独立副本，性能测量不与构建或压力测试并行。10 万行重复文本首次完整布局中位 3,134.9 → 1,372.5 ms，非重复文本 3,357.3 → 2,682.8 ms；实际论文扩展副本却为 2,954.2 → 3,561.6 ms（慢 20.6%），100 次持久脚本修改及保存 2.341 → 2.865 s（慢 22.4%）。文首删除 240 样本中位 67.09 → 62.40 ms，观测最大 143.52 → 131.51 ms；大块粘贴撤销中位仍为 1.38 s。不能依据重复文本改善宣称论文全面加速。

同候选 66 次原生回归、2,157 项检查通过；四档有效 100/125/150/200%，另有十次独立 200% 快速切换及五次保存竞态复测。四次单元套件运行共 157 个条目、一个跳过，标准套件以相同二进制身份复用；真实论文新鲜编译文字一致并另验双向 SyncTeX。仅使用未激活隐藏桌面和私有设置，物理鼠标、真实输入法、双屏及前台任务栏实际可见性未验收。

十个原稿/图表/其他编辑器配置哈希不变；个人 TeXline INI 在本轮发生一次已记录的变化，归因未证实，未回写或恢复。所有实验使用私有 INI。详细数据、失败版本、原问题证据、候选源码身份和剩余事项保存在 `.local/fixes/2026-10-12-layout-tail/`。

## 2026-10-12 保存读锁与专注过渡补修

Windows x64 Release，EXE **65,340,303 字节**，SHA-256：`6a3b67c0f6ff2675da64e1bdd6a8a97bf54ffaca453e0ba885fb3925821bff3b`。先完成第一轮交付（CDF7C568…），再按本轮实测继续修复；这份报告与最终候选对应。

保留第一轮的按需源码布局、未变高亮格式去重、正则范围/零长度查找和全部替换修复。新增两项小补丁：

- Windows 当前已打开文件的原子替换遇短暂读锁时，只在 RenameError 上有界重试，失败后等待预算约100 ms，每次提交前重新核对磁盘内容；不处理重入 GUI 事件，不使用直接覆盖写入，不重试未核对的另存目的地。持续占用仍停止保存，草稿/磁盘版本保留，提示附具体文件系统错误。
- 专注模式快速反转时，隐藏桌面的动画时钟曾在77 ms墙钟时间只走17 ms，260 ms后仍保留旧过渡层及4,590,000字节快照。增加一次性180 ms结束期限，正常动画仍保留；反转、取消、关闭及尺寸失配会停止计时并释放快照，不增加常驻轮询。

原问题与修复证据：旧安装版本在60 ms读锁释放后仍报保存失败，16项中两项失败；新版17项验证短占用成功、持续占用安全失败、重试中真实外部改动不被覆盖、本地草稿保留且随后确实收到外部更新。原150%快速反转曾失败，受控停帧时旧版22项中两项失败；修复后受控停帧和完整四档22项专注换行均通过。受控停帧属于模拟故障，不能视为物理动画验收。

最终同机同副本同设置、交替两个配对；构建与其他压力测试不和性能测量并行。约10万行、JetBrains Mono NL 15、128%行距、有效125%缩放；打字/删除/等长修改各位置48样本。跳转、保存等只有两个样本，P95/最大值仅为观测值，不是保证上限。

| 场景（ms） | 中位数：旧 → 新 | P95：旧 → 新 | 实测最大值：旧 → 新 |
| --- | --- | --- | --- |
| 文首打字 | 348.91 → 6.40 | 452.08 → 20.28 | 474.10 → 24.84 |
| 文首删除 | 595.85 → 15.28 | 714.17 → 35.56 | 767.51 → 182.73 |
| 文首等长修改 | 860.13 → 8.23 | 1064.57 → 11.34 | 1324.20 → 12.30 |
| 撤销打字 | 461.67 → 23.59 | 472.68 → 25.02 | 472.68 → 25.02 |
| 重做打字 | 469.82 → 7.33 | 481.62 → 7.46 | 481.62 → 7.46 |
| 文首粘贴原语 | 230.71 → 109.09 | 240.13 → 109.80 | 240.13 → 109.80 |
| 撤销粘贴 | 717.00 → 16.05 | 731.65 → 16.21 | 731.65 → 16.21 |
| 跳到中部 | 866.62 → 79.40 | 887.76 → 79.87 | 887.76 → 79.87 |
| 跳到文末 | 65.47 → 128.02 | 69.12 → 146.26 | 69.12 → 146.26 |
| 首次完整末尾跳转 | 3109.00 → 3212.17 | 3139.82 → 3344.26 | 3139.82 → 3344.26 |
| 查找尾部文字 | 130.54 → 144.96 | 168.43 → 186.30 | 175.64 → 225.70 |
| 保存 | 550.84 → 582.78 | 576.59 → 596.68 | 576.59 → 596.68 |

论文扩展副本用相同Consolas 15设置：仅载入确认 **5.782 → 5.212 s**；100次持久脚本修改、当前文本/主文件读取、yield、保存并读盘确认，**10.497 → 2.322 s**，随后完整还原。先后顺序交替，没有清除系统缓存；不把源码钩子确认当成物理首帧。基线是冻结初始安装e629…源码与其QtGui重建的a1e279…，不是字节相同的原安装EXE。

内存仍有取舍，完整原生开文档/操作后分布见daily-performance-final.json。论文载入静置私有提交 **199.58 → 200.26 MiB**；脚本完成静置 **194.27 → 198.25 MiB**。不宣称全面降内存或长期无泄漏。首次完整布局约3秒、少数删除/撤销停顿及后移的尾部布局工作仍需改善；较慢项目也保留在表中。

同候选 **1,551项原生检查/40次运行通过**：默认/专注、中英文、源码/PDF、有效100/125/150/200%，连续打开、第一行、选择/撤销、半屏、整个HWND工作区边界及退出；编译无改动/仅时间戳变化/改后还原/连续编译不误报，真实改动受保护；中文、空格及补充平面字符的外部目录、章节/文献、实际latexmk/BibTeX、PDF新鲜度及双向定位通过。新29页论文PDF提取文本与同日旧版一致，保持原三条未定义引用；使用这次新PDF完成240次SyncTeX往返。

三个标准单元套件重新配置/构建后EXE哈希完全相同，复用第一轮已通过结果；它们不编译本轮修改的TeXDocumentWindow/ResearchAppearance。Document普通运行136通过/1跳过（未指定真实论文），真实论文项随后单独通过；Scripting14通过，Dependencies3通过。源、SDK、候选、夹具和安装版本逐项核对。

原稿、图稿、其他编辑器配置及个人INI共11个文件哈希未变。全部UI仅在不激活的私有桌面运行，用户进程关闭数为0，没有前台输入或桌面切换。物理鼠标、真实输入法、第二块显示器和当前桌面任务栏实际可见性未验收。

历史一次独立保存弹窗的全部原因仍未确定；这里只修复已复现的短读锁情形，不能称所有保存错误均已排除。共享删除读句柄原型失败，已撤回；未解释的中间构建/夹具失败均保留。后续应继续定位剩余启动/窗口构造时间、首次完整布局与偶发长停顿，不用重复测试填满5小时。

证据：`.local/fixes/2026-10-12-save/`。

## 2026-10-12 长文档输入与搜索替换改进

Windows x64 Release，EXE **65,338,767 字节**，相对已安装 e629d4c8… 增加 **7,680 字节**。SHA-256：`cdf7c5681e1e55dedba0f6591a70cf7510cfa3dec45b8cc6f3641dde9e558a23`。

修复长文档完全排版后，文首每次修改又遍历整段后续内容的问题。源码文档在真实小幅文本变化时按需更新布局，复用未改变的行；等长替换也按修订号识别。窗口宽度变化清除旧行布局，字体及语法格式变化仍更新正确。仅对经过哈希核对的修正 QtGui 开启此路径，其他依赖保持原有保护；QtGui 补丁可从固定源码公开复现，仅更换一个归档对象。语法高亮在格式未变化时不再产生重复布局通知。

修复正则全部替换只扩大第一处、缩短替换挂住、向后查找范围越界循环和零长度匹配停滞。先在固定快照内取匹配，再反向应用，一次撤销；保留捕获替换、前后文断言、Unicode 与范围限定。

同机、同项目副本、同设置，两个前后交替配对；性能测量期间没有构建或其他压力测试。10 万行原生文档使用 JetBrains Mono NL 15、128% 行距、有效 125% 缩放；打字/删除/等长替换每个位置共 48 个样本：

| 场景 | 旧版 → 本版中位数 | 旧版 → 本版实测最大值 |
| --- | --- | --- |
| 文首打字（ms） | 344.20 → 6.32 | 570.83 → 23.73 |
| 文首删除（ms） | 586.62 → 17.78 | 814.69 → 185.87 |
| 文首等长替换（ms） | 850.14 → 9.13 | 1094.98 → 16.05 |
| 文首打字撤销（ms） | 456.32 → 16.24 | 小样本，不作为上限保证 |
| 跳到中部（ms） | 868.82 → 71.79 | 小样本，不作为上限保证 |
| 跳到末尾（ms） | 87.10 → 159.67 | 后移了部分布局工作，变慢 |
| 首次完整末尾跳转（s） | 3.056 → 3.012 | 仍约 3 秒 |
| 保存（ms） | 539.85 → 539.75 | 基本不变 |

另一组约 10 万行论文扩展副本采用相同 Consolas 15 设置，每个版本两次：仅载入的源码确认 **6.222 → 4.812 s**，内部载入函数 **0.929 → 0.865 s**；100 次持久脚本写入，穿插读取当前文本/主文件、yield、保存并读盘确认，**10.219 → 2.344 s**。先后顺序交替，没有清除系统文件缓存；小样本不能保证所有项目同比提升。脚本先真实保存改变后的文件，再独立还原，首次末尾跳转和还原另计。脚本模式的 LoadFile 钩子包含编辑实验，不能把该模式下的函数总时长当成纯启动时间。

内存没有全面改善：原生开文档私有提交 **197.473 → 197.926 MiB**，完整操作后 **244.652 → 238.727 MiB**；论文载入静置 **199.033 → 200.973 MiB**，脚本完成静置 **194.121 → 198.656 MiB**。保留原始分布及峰值，不宣称长期无泄漏。按键处理和事件排空、源码钩子确认均不等于物理输入到显示延迟；粘贴测的是编辑原语，不是系统剪贴板。

同候选 **1,525 项原生检查/39 次运行通过**；三个标准测试套件通过（Document 136/0/1，Scripting 14/0/0，Dependencies 3/0/0，分别为通过/失败/跳过）。Document 的真实论文项因普通运行未指定论文而跳过，随后用本候选实际编译的 29 页新 PDF 单独完成 **240 次 SyncTeX 往返**，该项通过。新 PDF 与 SyncTeX 哈希、源码身份均核对，提取文本与同日旧版一致；保留论文原有三条未定义引用，不修改原稿。

覆盖默认/专注、中英文、源码/PDF、有效 100/125/150/200%，连续打开、第一行、半屏、整个 HWND 工作区边界、还原与退出；没有实际改动/仅时间戳变化/改后还原/连续编译不误报，真正改动被保护；中文、空格及补充平面字符的外部目录实际 latexmk/BibTeX、外部章节/宏包、watcher 原子修改、双向定位均通过。

仍有一次旧版独立保存出现“写文件错误”弹窗，原始部分报告及私有窗口诊断保留，不能归因于撤销或布局，也未宣称已解决。Windows 普通只读句柄会阻挡 QSaveFile 原子替换；增加共享删除的原型仍失败，已撤回至私有证据，未进入产品。外部审核夹具原先一次写入失败后仍直接送入未提交文本；现在外部写入有 500 ms 有界重试、准确磁盘字节核对，原失败保留，本轮七次写入均第一次成功。该修正不代表产品保存错误已修复。

只有一块实际显示器。所有原生窗口只在从未激活的私有桌面运行，未抢输入、切换桌面或关闭用户进程。物理鼠标、真实输入法、第二屏及当前桌面任务栏的实际可见性未验收。十个原稿/图稿/其他编辑器配置及个人 INI 共 11 个文件哈希未变。

证据：`.local/fixes/2026-10-12-night/`。

## 2026-10-12 长文档、实写脚本与中文外部目录修复

Windows x64 Release，EXE **65,331,087 字节**，相对 612ae439… 变化 **-1,024 字节**。SHA-256：`e629d4c87798bb45f7b01e6a88d58565feefdadbab404be1db04b00f28b2a1d2`。

修正 Qt 尚未排版段落的空布局复用后启用安全的按需布局，其他依赖版本保留完整布局保护。脚本与分析共享当前文本快照，保留 NBSP 语义及撤销/重做失效；有界 modeline 读取避免空事务改变修订号。明确的主文件声明快速确认，复杂宏、长前言、literal 和 subfiles 仍完整解析，手动主文件优先。

已有显式 TEXINPUTS/BIBINPUTS/BSTINPUTS Unicode 外部目录在必要时使用稳定、缓存拥有的 NTFS junction，保留搜索顺序、递归标志和默认空项；不复制或改写原稿。依赖与 SyncTeX 路径映射回原文件。映射创建与目标校验使用扩展 Windows 路径，采用128位键并移至缓存公共层，避开TeX Live及其Perl的路径限制；普通同步定位避免每个包输入的额外强制磁盘查询。

同机独立副本、Consolas 15、128% 行距、换行/当前行高亮、有效 125% 缩放，旧版与本版交替各两次：

| 场景 | 旧版 → 本版中位数 |
| --- | --- |
| 约10万行源码载入确认（s） | 8.545 → 5.859 |
| 内部载入函数（s，不等于全部启动等待） | 4.092 → 0.911 |
| 100次实写、当前文本/主文件读取、yield、保存及读盘确认（s） | 37.668 → 10.276 |
| 首次跳至末尾并返回，单独计时（s） | 3.096 → 3.111 |
| 长文档空闲私有提交内存（MiB） | 186.605 → 199.982 |

补充外部脚本直接写盘后，watcher合并并确认当前文本：旧版1.558秒、本版1.327秒，各一次，两个副本均完整还原；这是探索性测量，不能据此保证普遍提升。共享快照增加约13.38 MiB空闲提交内存，首次末尾跳转约3.11秒，尚未消除完整几何计算成本。

9 次最终运行全部有效，期间没有并行构建或原生回归。实写确实插入100个字符并保存改变后的磁盘文件，随后独立还原副本；插入后立即删除的旧基准不能替代此流程。首次末尾跳转及还原另计。源码确认不等于物理首帧，未测物理打字/输入法延迟；首次完整几何计算仍有开销，两个配对样本不保证所有项目同比提升。

同候选 **1,198 项原生检查/33次运行通过**，核心362、UI836，三个标准单元套件及真实论文240次 SyncTeX往返通过，保持原90秒限制。四档有效100/125/150/200%、默认/专注、中英文、源码/PDF，连续打开第二文件、专注第一行、半屏和退出。中文、空格及补充平面字符的外部目录通过实际latexmk/BibTeX、外部章节、宏输入学习、原子替换与watcher清理、双向跳转、陈旧构建保护及共享元数据检查。独立29页论文真实编译的提取文本与同日旧版完全一致，保留原有三条未定义引用。

十个原稿/图稿/其他编辑器配置哈希未变。正式TeXline INI在测试期间观测到更新（03:21:04，894d…→a68e…），保留当前设置，未恢复旧快照；测试使用隔离设置，安装另核对当前INI前后哈希。只有一块物理显示器，隐藏桌面从未激活，不关闭用户程序；物理鼠标、真实输入法、第二屏及当前桌面可见任务栏未验收。

失败、修补和原始测量位于 `.local/fixes/2026-10-12-deep/`。v7长路径失败后未安装，v12在同样长路径完整重验；中间v5测量与最终样本分开保留。另有一次中间候选脚本保存等待480秒，原因仍未确定；新增弹窗诊断后在新旧隔离配置各通过39项检查，最终回归亦要求无意外弹窗。受控中间候选仅换回原QtGui会丢失94,799行布局，最终候选通过相同长文档检查。最终核心首次有一轮pdfTeX在checkpoint后异常结束，未产生完整日志；仅增加控制台诊断后，同候选相同长路径两次通过全部32项编译检查，原异常原因未确定，未放宽断言或超时。交付及回退身份另见install-final.json。

## 2026-10-12 脚本只读操作与外部依赖改进

Windows x64 Release，EXE **65,332,111 字节**，比已安装 `CE13C3…` 增加 **8,704 字节**。SHA-256：`612AE43986B09E11461DE395C630AC0914F0EBAC9400C81EC8FC47BF4FDEB6D0`。

脚本仅选择文本时不再开启空编辑事务，避免无内容变化却增加文档修订号、重建整份源码快照。首次实际写入才开始事务，保留读取、保存、yield、脚本结束处的提交与撤销边界。相同源码分析和主文件缓存复用当前快照，减少同时保留的整份副本；零长度通知不再重解析 modeline。

TeX Live 子进程的 `TEXINPUTS/BIBINPUTS/BSTINPUTS` 中，已有 Unicode 绝对目录只有在可转换为等价 ASCII 相对目录时才转换，保留递归标志、目录顺序与默认搜索空项。修复中文父目录下外部宏包、章节与文献的一种失败情况。只改本次子进程环境，不改系统、项目或个人设置。DOS 短路径方案因真实编译失败已移除。外部目录自身含中文、跨盘 Unicode 等情况仍未解决，不能概括为完整 Unicode 路径支持。

同机同副本、同设置与字体、有效 125% 缩放，前后交替各两次：

| 场景 | 旧版 → 本版中位数 |
| --- | --- |
| 普通论文载入至脚本读取确认 | 3.69 → 3.39 s |
| 102,558 行源码载入至脚本读取确认 | 7.14 → 7.04 s |
| 长文档 100 次选择并查询主文件 | 1.56 → 0.25 s |
| 长文档 100 次写入，含 yield／读取／保存 | 0.80 → 0.82 s |
| 长文档空闲私有提交内存 | 187.11 → 187.30 MiB |
| 长文档 100 次写入后私有提交内存 | 203.96 → 187.59 MiB |

另测本版 1,000 次写入，含相同提交边界共 **0.91 s**，结束后源码字节还原。上述是源码确认及脚本流程计时，不是物理首帧延迟；17 次运行均完整有效，测量期间不并行运行构建或原生回归。内存为静置采样，不证明长期无泄漏。本次不能声称载入全面加快。新增 opt-in `TEXLINE_STARTUP_PROFILE` 分阶段诊断；未设置时不写日志。本轮 `TWApp::init` 约 119–127 ms（字体约 4 ms，脚本约 89–95 ms）；它不包含 QApplication／窗口构造，不能把剩余载入时间全归因于脚本。长文档首次完整布局约 3 秒，仍待另行改善。

最终同候选 **1,185 项原生检查通过**：核心 349，默认／专注、中英文及有效 100/125/150/200% 窗口回归 836。另外三个标准测试套件通过，补跑真实论文 SyncTeX 的 240 次往返。经编辑器实际 latexmk 编译的 29 页独立论文副本与同日旧版输出提取文本完全一致；旧参考输出只因 `\today` 日期跨天而不一致，该失败记录保留。测试原稿和个人设置 11 个文件哈希未变。

仍只有一块实际显示器，测试桌面从未激活；物理鼠标、真实输入法、第二屏和当前桌面的任务栏可见性未验收。原始报告、配对样本、失败诊断、安装与回退记录位于 `.local/fixes/2026-10-12-improve/`。交付仅替换验证过的程序与源码包，不关闭用户程序或覆盖个人设置。

## 2026-10-11 载入与长文档脚本改进

上一安装基线 SHA-256：`CE13C35C4FFE390FF385DCCCFF4FA67A9EFFE0EA8D0B68F0934DAC0219639309`，EXE **65,323,407 字节**。初次载入保留一次完整布局，纠正语法更新长度，缓存有界源码分析与文档快照，合并脚本编辑事务并修复无效当前行绘制。1,221 项原生检查通过；29 页独立论文输出提取文本一致。该轮普通／长源码确认中位数 3.21→2.55 s／12.51→6.12 s，100 次脚本写入完整流程 8.81→0.69 s。这些属于上一轮环境，不与上表直接合并。长文档内存仍有增长，外部 Unicode 搜索路径失败保留。证据在 `.local/fixes/2026-10-11-load/`。

## 2026-10-11 首次使用引导与单一 PDF 入口

Windows x64 Release，EXE **65,286,031 字节**，比安装基线增加 **45,568 字节**。SHA-256：`886CF7C7C9BCF79A090926BDB64934F6B80F830ED831E0EE79D254D688139142`。685 项源码/资源/构建文件与 3 项修正依赖核对，所有本轮最终测试对应同一候选。

新增独立引导模块，首次选择中文/English 后进入四页，可跳过并从设置菜单重开。中英文共八段实际应用窗口录制，含真实排版、完整专注菜单、公式预览及同一公式双向定位、实际文件改动的冲突审核。外置文案、样式、布局与 GIF 可单独更新，重新打开生效，不重编译主程序。GIF 共 **1200178 字节**，只解码当前段，关闭后释放。

合并重复 PDF 控件；原有 PDF 入口同时显示待排版状态，并保留打开预览和独立排版。

**749 项检查通过**：引导 244、菜单 96、写作 UI 248、保存/恢复/审核 23、发行自检 96、最终录制 42。默认/专注、中英文、源码/PDF、有效 100/125/150/200% 缩放。失败夹具、无效执行与取景修正记录保留，详见 `.local/fixes/2026-10-11-onboarding/修复验证.md`。

仅使用不激活的私有桌面，只有一块实际显示器；实际双屏、物理鼠标、真实输入法与当前桌面合成器未验收。本轮没有严格配对性能测试，不能据动画小或 EXE 增量小宣称性能改善。

## 2026-10-11 最大化任务栏遮挡补修

候选 SHA-256：`0CDBA21B531AC32B9942C61E5E779246924201448F87ADE4C712BC04C9445B2B`，EXE **65,240,463 字节**，与上轮同尺寸。

用户截图确认上轮仍遮挡底部任务栏。加强后的回归在旧版 `AC5292…` 复现十条失败：客户区等于工作区，但整个无边框 HWND 仍为 `[-7,-7,2567,1447]`，跨过底部工作区边界 `1392`。上轮把外层超出误归为不可见边框，单独放宽为客户区断言是不充分的；下条历史验证结论不能作为任务栏可见的证据。

修复 `WM_GETMINMAXINFO` 的最大化位置和尺寸，使整个无边框窗口限制在所属显示器工作区，同时让 Qt 继续处理最小/最大拖动尺寸。回归同时核对原生整个窗口、客户区、Qt/Windows 最大化状态，并覆盖源码/PDF、默认/专注、按钮/系统最大化、还原和有效 100%/125%/150%/200% 缩放。保留真正 PDF 全屏原有功能。

最终候选 **598 项检查通过**，四档缩放共 40 组整个窗口/客户区/工作区矩形完全一致。旧版对照 62 项中 10 项失败，独立保留；发行自检 96 项已包含在 598 项中。

本轮仍只使用不激活的隐藏桌面，不操作当前窗口。隐藏桌面没有用户当前桌面的 Explorer 任务栏；检查整个 HWND 排除任务栏区域，比客户区检查更严格，但仍不包装为当前桌面的可见性验收。安装及核验结果见 `.local/fixes/2026-10-11-taskbar/修复验证.md`；只替换程序和源码包，保留回退及个人设置，不关闭用户会话。

## 2026-10-11 最大化按钮、长文档与 PDF 响应修复

Windows x64 Release，EXE **65,240,463 字节**，比上一版增加 **9,729 字节**。SHA-256：`AC529227C8C507835530008F411A86D44A9293095FFCE9C9B71C03E434544B4C`。最终源码与构建端 197 项源码/构建文件、3 项依赖归档逐项核对；测试清单对应同一候选。

用户所说“全屏”按 Windows 最大化理解。修复无边框窗口右上角移动鼠标无法唤出关闭/还原按钮、同位置再次进入不显示，以及 PDF 退出真正全屏后丢失跟踪/工具栏状态。直接处理本窗口的原生移动消息，保留第一行正文选择的安全区。**任务栏结论随后被用户反馈否定**：仅核对最大化客户区不足以排除外层窗口遮挡，见上条补修。

普通输入、方向键和引号不再复制整份文档；括号匹配按文本块读取并用迭代栈处理深层嵌套。PDF 注释在工作线程加载，完整结果一次发布，关闭窗口时注销等待者；避免隐藏字体窗口反复扫描全书。修正内容边界坐标、空白页与不可用渲染的缓存处理，有可选图层时不缓存边界。另修正 Poppler 程序/资源目录的 UTF-8 路径，覆盖中文与四字节字符。

最终候选 **942 项检查通过**，另有 **133 项旧版对照检查**。覆盖原生窗口按钮/最大化/任务栏客户区、首行、默认/专注、100%/125%/150%/200% 缩放、连续打开与布局、PDF 工作线程/边界、外部修改审核三次、补全性能和完整目录、中文/表情资源目录及 96 项发行自检。后台私有桌面原生 DPR 为 1，测试因子为 `1/1.25/1.5/2`。此前中间候选的真实编译、双向 SyncTeX、真实论文和 171 页多文件书籍、恢复等测试保留独立记录，不混算最终候选检查数。

配对测量：10 万行、5,700,005 字符，前后交替各两次，普通输入/方向键/智能输入的处理时间中位数分别由 **17.23/14.62/31.68 ms** 降至 **0.89/0.92/1.18 ms**。726 页 PDF 阅读时主线程心跳间隔 P95 由 **282 ms** 降至 **105 ms**。前者是按键处理耗时，后者是响应间隔，均不是完整显示延迟，也不是所有操作的统一加速倍率。

**边界**：用户要求不使用 computer use，本轮恢复后所有测试在从未切换到前台的私有桌面运行，没有完成物理鼠标、真实输入法或屏幕合成器验收。只有一块物理显示器。PDF 打开仍有最长 1.15 秒心跳间隔，切换阶段本次比旧版慢（P95 174→351 ms），不能声称全面更快或内存增长改善。早期一次外部修改审核失败仍未解释，最终同断言三次通过不等于排除偶发问题。失败和夹具修正记录均保留。

交付仅替换 `D:\TeXworks-Research\TeXline.exe` 和源码包；安装前旧版与设置快照保留，不覆盖个人设置。安装核验、原始报告和回退位置见 `.local/fixes/2026-10-10-maturity3/修复验证.md`。

## 2026-10-10 连续打开、首行与半屏位置修复

Windows x64 Release，EXE **65,230,734 字节**，比上一版本增加 **2,956 字节**。SHA-256：`5693EAEDC0BC4AA21C85D16692004BCD44D4B37FED1706A8D956631A8085FE72`。发布构建与本轮原生回归候选哈希一致。

Windows 文件打开接收端统一使用 Unicode 的无装饰消息窗口，复制消息数据后交给正常事件循环加载文件。专注模式源码第一行保留完整的控件安全间距，正文移动及拖选不再唤出覆盖文本的顶栏；PDF 保留原有行为。半屏使用真实 Windows 工作区，在首次显示后落实自动摆放，防止设计器尺寸覆盖原生位置；保存位置恢复后校正 Qt 额外留下的标题栏空隙，保留自由摆放的窗口。

独立副本验证连续第二次启动、中文路径、最小化恢复、双语第一行选择、新文件首次自动半屏、两种模式左右半屏及关闭重开。菜单深度和完整写作 UI（含真实编译、预览刷新、中止）覆盖四档；发行 EXE 96 项自检通过。本轮显示器实际 DPR 为 1.5，最终因子 `.6666667/.8333333/1/1.3333333` 的有效缩放为 **100%/125%/150%/200%**。早期 `.8/1/1.2/1.6` 执行的是 120%/150%/180%/240%，不能沿用上轮 125% 屏幕的换算。

**边界**：只有一块物理显示器，双屏测试保留缺失第二屏的失败前提。快速连切过渡计时测试仍有偶发失败，原始记录和旧版对照存于 `.local/fixes/2026-10-10-open-focus/`；正文、撤销及窗口句柄检查通过。本轮不据计时回归声称性能改善。安装前回退及设置快照保存在 `D:\TeXworks-Research\validation\open-focus-2026-10-10\installed-before`，只替换 EXE 和源码包。

## 2026-10-10 留白、换行与过渡修复

Windows x64 Release，EXE **65,227,778 字节（62.206 MiB）**；比下列回退版本增加 **4,608 字节**。SHA-256：`31A75C3D12915CB48D003341FD370E1BBB693849BD292E059AE2A275FBBAAE38`。发布构建与所有最终测试候选哈希一致；安装记录见私有修复报告。

底部留白统一为 12 逻辑像素；编辑器两个 `…` 一级菜单提供自动换行／Word wrap，修复开启状态误存为关闭并保持折行切换阅读位置。模式切换保持同一窗口／材质，完整客户区作 180 ms 过渡，保留阅读锚点并及时释放快照。

最终 19 次成功执行、816 项检查：四档有效 100%／125%／150%／200% 的原生留白／折行／动画、编辑器与 PDF 窗口、写作 UI、菜单深度，以及补全、编译提示和 96 项发行 EXE 自检。详见 `.local/fixes/2026-10-10-focus-wrap/修复验证.md` 与 validation-summary.json。

**结论边界**：当前只有一块物理显示器；桌面控制工具故障，未完成物理鼠标、真实输入法及系统合成器录像。首次极限连切曾有一条未解释失败，保留原记录；诊断版保持同一断言四档重跑通过，不能据此证明已排除偶发失败。中文程序／Poppler 资源目录下原生 PDF 夹具初始化中止尚需单独核验，现有 D 盘位置的 PDF 回归通过。本轮未做严格配对性能实验，不能继承上一版本性能数值为新版本结论。

旧版 EXE／源码包及安装前设置快照保存在 `D:\TeXworks-Research\validation\focus-wrap-2026-10-10\installed-before`；个人设置不参与覆盖。这里不把未完成的视觉验收包装成“完全稳定”。

## 修复前已验证的回退基线

2026-10-10 安装版本为 Windows x64，EXE **65,223,170 字节（62.202 MiB）**。

SHA-256：`650456B038A8C8CAB1D56514DC24B577667DC90FF4F881CFA4A0FC2A80E0BCAD`。

上轮修复：片段占位符误插入、换行候选混淆、数学命令遗漏、常用片段排序、窗口移动后候选框滞留。

验证包括 4,755 个命令、208 个原有片段、25 种参数模板，39 次测试执行/2,001 个检查批次，安装后 96 项自检；实际双屏为 150%/125%，另覆盖有效缩放比例、默认/专注、中英文和真实论文/多文件书籍副本。

缓存后的补全中位约 4.1 ms，首次唤出约 55 ms。298 页 PDF 反复重新打开约 0.8 s，压力下最长主线程心跳间隔约 1.1 s；不能据此声称始终没有卡顿。

边界：真实 Windows 输入法切换与系统合成器闪帧因桌面工具故障未完成验收；模拟 IME 事件不等于真实输入法测试。完整项目宏/包语义仍超出轻量本地补全的范围。

完整核验及截图在 `.local/validation/2026-10-10/`。原始实验、文档副本和旧版回退保留在 `D:\TeXworks-Research\validation\dual-completion-2026-10-10`。这里记录的是已经验证的版本，后续修改不能自动继承“通过”结论。
