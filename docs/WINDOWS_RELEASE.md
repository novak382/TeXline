# Windows 2.3.6 · Live Writing 与本地构建

## 写作与改稿

按 Alt+K，或在 Ctrl+K 搜索「实时写作」，也可从选区菜单进入。在原文中定位好光标，或选中准备改写的段落。使用本机已登录的 Codex CLI。通过「…」选择项目、对话和审阅方式。选已有对话会从历史分支继续，无法接管 Codex Desktop 正在执行的任务。

新建写作时不预读历史。展开「…」后才获取项目和对话。写作进程只用于文本，关闭应用连接器、插件及 shell 快照，对本次线程禁用能识别的可选 MCP 服务。不会更改全局设置，也不影响其他聊天或 TeXline MCP 的使用。

默认继承当前模型与推理强度。「快速起草」仅请求同一模型的低推理强度，适合短段落和常规 LaTeX 输入。涉及证明或推导时建议保留原推理设置。选择会在本机记住。服务拒绝参数时保留指令，关闭该选项并重连后手动发送。

- 默认只发送指令。改写原文时勾选「附带选区」才会把这段源码放入新请求。已有对话的历史上下文仍可用。发送前核对所选对话和文稿保密要求。
- Enter 发送，Shift+Enter 换行。蓝色光标跟随真实文本增量。生成期间可以追加指令、中止或在其他位置继续写。再次执行「实时写作」会回到进行中的会话。连接失败时检查保留的指令，重新连接后手动发送。
- 生成中只显示临时文字。默认在收到完整终稿、目标仍有效且没有未解决的追加指令时一次写入。检测到常见标签、交叉引用、文献键或环境变化，以及不配对的花括号等情况时，保留原文并转入审阅。这个检查只覆盖所选片段中的常用语法，无法验证宏展开和数学语义。F11 收起控件期间不会自动接受。需要逐次确认可在「…」勾选「先审阅」，偏好保存在本机。
- 改写选区时点「逐处对照」。左右键切换不同的行组，选「保留原文」或「采用改稿」。Ctrl+Enter 将选定的改动作为一个事务写入。长段落超过逐处比较预算时用「编辑」审阅。插入模式还可以只接受结果里选中的片段。
- Ctrl+Z 按时间顺序撤销。已经在别处写了新内容时，用 Ctrl+K 搜索「撤回上次实时写作」，仅撤销最近一次仍可精确追踪的改稿。区间被改动、外部同步或文稿状态失效时停止追踪。仅在内存中记录最近一轮，最多 128 处，前后合计最多 262144 个 UTF-16 码元。超出预算仍可使用常规撤销。
- 「定位上次实时写作」选中首处改动。已经保存的文件可用「编译并定位上次实时写作」生成最新 PDF 并做 SyncTeX 正向定位。已有当前 PDF 时显示「在 PDF 中查看上次实时写作」。文稿、编译状态或目标发生变化时放弃旧定位。

### 2.3.6 · 协作和用量

- 选中源码后，顶部星形菜单的「用 Codex 改写选区」会显式附带选区。单击指令前的选区标识即可取消附带。Alt+K 默认只发指令。连接期间可提前提交一个新请求，确认账号后才发出。停止、失败和重连不会自动重发。
- 点击上一轮被修改的文字可以对照改前与改后，继续修改或者撤回整轮。只有完整范围仍可追踪且不超过 24576 个 UTF-16 码元时才提供整段续改。最多暂存 2048 码元的上轮指令，续改默认只附带当前已接受的片段。勾选附带上轮指令才会一并发送。选择历史对话会引入对话原有上下文。
- 打开「本地对照已有改稿」，把其他工具已生成的 LaTeX 粘贴进来，可切换原位查看、逐处对照，再接受或撤回。这条路径不启动 Codex，不读取系统剪贴板，不调用模型。现有 MCP 提交的补丁继续在本地审阅。
- 优先使用已注册的 Windows x64 Codex 桌面应用内置 CLI，无法启动时尝试本机 npm 安装。新建写作线程使用简短的 LaTeX 指令，请求关闭自动技能说明及无关工具上下文。开始输入后可预先创建空线程，提交前不发送指令和选区，历史会话仍按原上下文派生。不会改动用户全局配置。发起生成或中途追加指令仍可能消耗额度。点改动后展开最近一次请求可查看服务实际返回的输入、缓存命中及输出数。缓存包含在输入中，最后一次请求数据不等于多轮总量或实际费用。服务未返回数据时不估算。无需联网即可进行比较和撤销。

## 从源码构建

本轮使用 Node 24.14.0、npm 11.9.0、Python 3.11.4、WSL MXE 和 NSIS 3.11。以下 PowerShell 7 命令从仓库根目录执行。请用全新目录。只拿到 Windows 源码包时，直接在解压目录从 npm ci 开始，清单和测试目录放在解压目录外。

```powershell
$lab = Join-Path $env:TEMP ("tl-" + [guid]::NewGuid())
python -B tools/fetch_webview2.py
python -B tools/windows_release.py prepare "$lab/src"
Set-Location "$lab/src"
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run build
python -B build_native.py
python -B tools/windows_release.py seal release "$lab/release.json"
$pin = (Get-FileHash "$lab/release.json" -Algorithm SHA256).Hash
python -B tools/windows_release.py verify release "$lab/release.json" $pin
python -B tools/test_windows_release.py release "$lab/release.json" $pin
python -B tools/verify_live2.py release "$lab/replay"
python -B tools/package_windows.py "$lab/setup" --makensis makensis.exe
python -B tools/test_windows_setup.py "$lab/setup/TeXline-2.3.6-Setup-x64.exe" "$lab/setup-test"
```

每步须检查退出码，任何失败都应停止交付。上面的 pin 用于本次构建自检。复核第二份构建时使用第一份清单与单独保存的可信摘要。不要从待验证的同目录清单重新生成信任值。verify 核验 EXE、WebView2Loader.dll 与 dist 的完整集合。seal 和打包还会核对构建输入、前后端来源、版本及主题。摘要覆盖构建输入，文档与测试脚本的变动另由源码压缩包哈希记录。

verify_live2 在隔离副本中加入测试脚本，回放流式事件并运行实际 pdfLaTeX 和 SyncTeX。要单独验证真实服务，已有登录且允许向 Codex 发送合成题目时运行 `python -B tools/live9_check.py "$lab" release`，会消耗账号额度。不要传入个人文稿。Windows 安装测试使用独立隐藏桌面与全新目录，校验安装、修复、用户文件保护、卸载与拒绝覆盖非应用目录。

## 本机更新与发布边界

`tools/prepare_local_update.py` 需要本次 release、清单、上次安装的 transition.json、空的输出路径以及两个独立核对过的摘要。脚本只准备副本。先运行生成的 update.ps1 的 rehearse 模式，在 C 盘独立目录完整安装再回退。关闭 TeXline、Reader 和 MCP 后才可用 install，随后从备份目录运行 verify。rollback 验证当前版本和上版备份再交换程序与 dist。脚本会拒绝不同的加载器、未知的旧版本、已占用的备份目录和发生变化的资源。

面向外部发布前，在干净检出目录恢复固定版本的 WebView2 SDK，再运行 `python -B tools/windows_release.py prepare <新目录> --tracked`。除了从 NuGet 恢复并单独核对 SHA-256 的 4 个 SDK 文件，全部构建和验收输入必须已纳入 Git 且与提交一致。再从该副本完整复建、比较产物、复核许可证和安装包。标准安装包未包含本机另外安装的可选引擎。D 盘现有安装的更新和回退使用专用脚本。

## 首字与内存复测

仅在允许使用当前 Codex 订阅时手动运行。每个用例启动独立进程并向模型发送同一合成题目。带加号的用例还会在首个回答前追加一条指令。不要将个人文件放在测试目录。输出目录必须尚不存在。

```powershell
python -B tools/bench_live_cli.py "$lab/original" inherit inherit+
python -B tools/bench_live_cli.py "$lab/scoped" inherit low low+ --text-only --disable features.apps --disable features.plugins --disable features.shell_snapshot
python -B tools/bench_live_editor.py release "$lab/editor"
python -B tools/bench_live_editor.py release "$lab/quick" --quick
python -B tools/bench_live_editor.py release "$lab/steer" --steer
```

首个文本事件延迟用 delta 减 sent，连接等待用 ready 减 open。dom 记录编辑器内容变更，twoFrames 为之后两次浏览器帧回调，均无法证明物理屏幕的显示时间。samples.json 逐条记录相对毫秒、进程树私有提交 MiB、工作集 MiB、各类进程私有提交 KiB、读取失败进程数。峰值为采样下界。比较时区分连接、追加、推理设置和缓存条件，保留失败记录。测试不会记录聊天正文、登录凭据或历史标题。

## 关闭最后一份文稿与重新打开

```powershell
python -B tools/verify_park_wake.py release "$lab/park-wake"
```

该测试仅修改副本中的验证入口，在私有桌面使用独立用户目录，给空白原生窗口发送一次按键消息。分别在关稿约 1、15、62 秒后恢复，打开含空格的中文路径，修改、撤销、逐字节核对磁盘文件。首次按键可能赶在 WebView2 完全退出之前。后两次记录 3 秒附近的进程数与私有提交，并从第 12 秒起检查是否持续只剩原生窗口。保留 tree.jsonl、result.json 和重新打开后的截图。firstWebProcessMs 仅指首次采到 WebView2 进程，可能包含正在退出的旧进程，不能作为首屏时间。

不要把 verify_performance.py 的 --empty-after 当成功能验收。在销毁整个 WebView 的版本上，等待报告的页面会一起消失。常规性能回归保留一个标签，关稿单独用上述外部观察脚本。不要强停浏览器或清空工作集。

## 回归与发布

每个分支提交由 Desktop checks 在 Windows UCRT64 和 macOS 上构建，检查源码、资源、编辑器、RPC 和 Apple 应用。自动化只读仓库，不发布、不签名、不使用 Codex 账号。Windows 正式本地构建仍按上文使用 MXE。预览构建、主分支和公开下载分别管理，只有显式授权才发布正式安装包。

在同一 Windows 主机上，保留新旧版的 verify_live2.py 输出至各自 replay 目录、verify_editor_reader.py --width 1030 输出至 reader 目录，以及三轮或以上的 verify_performance.py --diagnostics --quick --cycles 3 --settle 4 至 perf/01 等目录。使用已装 Pillow 的 Python 运行下面的检查。窗口尺寸必须相同。框选截图等待平滑滚动稳定，并断言拖动期间纸面没有移动。自动比较不能代替手动检查，任何超限都保留报告并阻断无条件放行。

```powershell
python -B tools/guard_desktop.py "$lab/before" "$lab/after" "$lab/comparison.json"
```

新写作路径可用 bench_live_cli.py 的 --lean --text-only 配合 --disable features.apps --disable features.plugins --disable features.shell_snapshot。--task 支持 polish、translate、continue、proof。实机测试 bench_live_editor.py --early 包含连接等待。加 --rewrite 选取含公式的合成英文句，校验确有改写、只替换选区、撤销还原、磁盘字节未变。两者均使用真实订阅，只能在明确允许时运行。
