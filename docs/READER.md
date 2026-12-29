# TeXline Reader · Windows 2.3.3 集成阅读器

## 编辑器中的编译预览

单窗分栏和独立 PDF 预览窗都可以直接使用下面三项。新一轮编译替换 PDF 后，旧页面上的临时内容自动关闭。

- 悬停底部页码，点击斜杠后的总页数，横向浏览缩略图。滚轮或左右方向键切换，点击跳页。
- 在 PDF 查找框中按 Enter，点击命中计数展开带上下文的结果。点选一条定位，Esc 收起列表。
- 在 PDF 的「更多」中选「框选截图」，拖过公式或图表后点击「复制图片」或按 Ctrl+C。使用当前 PDF 重新渲染，复制内容含文件名和页码。目标应用可能只接收图片或文字。Esc 取消。

## 日常阅读

用 TeXline 打开 PDF，或拖入一个或多个 PDF。每份文件使用单独窗口，点击左上角文件名可打开文件或在新窗口中打开同一文档。无需打开 LaTeX 项目。阅读器和编辑器使用同一个 TeXline.exe。

- 右上角保留标注、框选截图、搜索和更多。点击「更多」可分屏、整理页面、打印或另存副本。窗口极窄时，框选截图也移入「更多」。悬停文件名可显示书签按钮。
- 左上角打开导航。依次是缩略图、目录、书签、摘录、批注。缩略图可勾选或按 Ctrl、Shift 多选后整理。按 Ctrl+B 展开侧栏，Ctrl+Shift+B 切换当前页书签。
- Ctrl+F 搜索，点击搜索框右边的列表显示命中摘要，Enter 和 Shift+Enter 前后移动。支持正文文本层，不含 OCR。
- 底部页码悬停展开工具栏。Ctrl+G 跳页，Ctrl 加减缩放，Ctrl+0 切换阅读宽度。页面布局提供单页、双页和连续阅读。Ctrl+[ 和 Ctrl+] 逆向或顺向旋转视图。视图旋转不写入 PDF。
- Ctrl+\ 打开分屏，第二视图有独立页码、缩放及返回。拖动分隔线调宽度，双击平分。窄窗上下排列。F11 进入专注模式，Esc 返回。
- 停在带内部跳转链接的公式、文献、图表或定理引用上方可查看目标。点击跳转，Alt+← 和 Alt+→ 后退及前进。普通文字引用没有可靠目标时不会猜测。

## 标注与摘录

顶部画笔开启标注，支持五色高亮、下划线、删除线、便签、文字批注、笔迹和橡皮。选择工具点击已有标注可修改或删除。Ctrl+Z、Ctrl+Y 或 Ctrl+Shift+Z 撤销或重做。当前窗口至多保留 64 次撤销，随历史大小收缩。

本地书签、摘录和批注与当前 PDF 的路径和文件身份关联。文件移动、另存或更新后，本地记录不会自动迁入新文件。重要内容用 Ctrl+S 保存到新 PDF，或从更多菜单导出摘录与标注 JSON。阅读书签和摘录不会变成 PDF 目录。跨窗修改检测到冲突时重新检查当前记录。

批注副本写入标准 PDF 批注和外观，打开副本后在批注侧栏选择重新编辑 TeXline 批注。仅对可确认来源及外观的自有标注进入编辑状态，其他批注保留在文件中。文字批注的外观使用高分辨率蒙版，正文写入 Unicode Contents。第三方软件修改过的外观、带回复的批注或部分旋转结构不会强行导入。每份文档最多 640 个本地标注、150 万序列化字符。单笔最多 4096 点。

选中文字后，短选区和窄窗只显示一行操作。可直接复制、摘录、高亮或询问 Codex。点「…」查看选文和「复制并附出处」，按 Esc 收起。询问 Codex 会先展示实际选区与问题，只有点击发送后才交给本机 Codex CLI。此操作可能把选中内容和问题发送给模型，请遵守文献使用和保密要求。

框选区域可保存带出处的 PNG，也能生成可回跳的区域摘录。图片最高 360 dpi，受 880 万像素和单边 8192 像素限制。系统剪贴板或目标应用可能不保留 PNG 元数据，保存 PNG 可保留来源。

## 整理、打印与保护原件

整理页面中可以拖动排序、旋转、删除、选页提取、添加其他 PDF 和撤销重做。拆分按页数或多个范围生成 ZIP。要永久旋转页面，请在这里旋转并保存副本。

- 结构编辑和批注写入合计最多 32 份 PDF、5000 页、128 MiB 源文件，拆分最多 50 份，产物也受大小上限约束。未改动的另存使用原生文件复制。
- 输出到本地新文件，拒绝重名覆盖、网络及重解析路径。更改页序时会检查链接和目录目标。移除目标需明确确认。签名、加密、表单、PDF 2.0 或无法安全重写的结构，保留原件，改用无改动复制。
- Ctrl+P 可输入页码范围或留空打印全部。通过 WebView2 打印已栅格化的页面，通常 200 dpi，权限限制下至多 144 dpi 或禁止打印。单次上限 1000 页、128 MiB 压缩图像。需要印前矢量输出时请使用原 PDF。
- 本地阅读记录和草稿不会自动同步到其他设备。另存带批注的副本和整理页面属于不同操作，导出前请先应用正在输入的便签。

## 验证入口

在项目根目录运行 Node 测试。窗口测试使用独立副本及隐藏桌面，打印测试拦截系统调用。所有参数都指向测试材料，不要选择个人论文。

```powershell
node tools/test_reader_layout.mjs
node tools/test_reader_annotation_tools.mjs
node tools/test_reader_region.mjs
node tools/test_reader_writer.mjs
node tools/test_organize_reader.mjs
node tools/reader_links_fixture.mjs "$Lab/links.pdf"
python -B tools/verify_editor_reader.py --release "$Stage" --out "$Lab/editor"
python -B tools/verify_reader_plus.py "$Stage" "$Lab/demo.pdf" "$Lab/main" "spectral gap shrinks quadratically" --lang zh --allow-prune --record --pdfium "$Pdfium"
python -B tools/verify_reader_research.py "$Stage" "$Lab/demo.pdf" "$Lab/main/ink/Spectral notes-annotated.pdf" "$Lab/links.pdf" "$Lab/research" --pdfium "$Pdfium"
```

示例 demo.pdf 为两页中英混排测试文档，第一页含指定短语。可替换成含同样短语的两页合成论文。运行前确认输出路径尚不存在。测试工具通过独立 PDFium 库回读结果，使用 --pdfium 指定本机库。
