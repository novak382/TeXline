# 研究文稿可靠性与回归说明

本轮面向 Windows 版。测试矩阵中的“完整”只针对所列输入和操作，不能推广到任意可执行 TeX 程序。

## 使用边界

| 模块 | 可用范围 | 超出范围时 |
|---|---|---|
| 表格 | 新建时完整布局。已有表格可原位编辑已识别的单元格、长短标题，保留浮动环境、列定义、行距和注释 | 合并、嵌套、未知列和宏按字段锁定或只读。不得借用新建生成器重排 |
| 公式、图组与 TikZ | 可定位的矩阵、分段和对齐式按源区间修改。图组保留星号、选项和各自宽度。TikZ 仅修改已识别的几何参数 | 复杂图形、PGFPlots 和不确定语法进入只读或源码。局部片段不承诺完整计数器上下文 |
| Beamer | 逐步显示、标题、设置和备注只更新指定范围。预览使用原版 TeX | 自定义宏、跨文件拆分帧须核对全稿；冷启动和连续快改不保证一秒 |
| 编码与保存 | 有效 UTF-8、有无 BOM、CRLF/LF 和混合行尾按缓冲区记录。保存检测磁盘冲突 | 非法 UTF-8、GBK 和 UTF-16 拒读，无自动转码。外部编辑器同时写盘的所有交错及断电未穷举 |
| 引文与元数据 | 已知命令支持逐组编辑、前后注和卷号。字段更新保留键名和其他原文 | 无法安全解释的拼接值、冲突项和无法读取的库保留原文。未验证在线服务 |
| 跨文件改键 | 字面宏引用、可静态定位的依赖和文献字段可预览并在内存中整批应用、撤销 | 动态别名或参数、不完整依赖、重复定义和陈旧快照拒绝。逐文件保存不提供跨文件系统原子提交 |
| 索引、地图与 MCP | 全工程与编译范围分开。每项显式关系有引用位置，行级公式有独立目标。未保存缓冲区优先。并发读取按版本和授权范围隔离 | 未解析、未读取、范围不完整、歧义和资源上限可查。未实现任意宏展开，无法从相邻对象判定证明逻辑 |
| 对象预览 | 可确认区域优先使用真实 PDF。其余使用可验证的局部结构 | 不可靠的图表和代码回到原文。SyncTeX 对并排图和公式行可能给出相同区域，源码行列与辅助编号分别核对 |
| 阅读历史和时间轴 | 64 步阅读往返。按同文件身份、上下文和光标锚点恢复。版本恢复前检查磁盘和缓冲区 | 改名拆稿后不盲猜位置。历史 PDF 取当前工程依赖，不保存全工程快照 |
| 外部建议与合并 | 校验变更区间、版本和磁盘身份。拒绝残缺补丁及损坏的审阅记录 | 未模拟全部系统故障、网络驱动器语义和多个独立进程的极端竞态 |

## 三层独立核对

1. 编辑缓冲区以人工写定的期望片段比对改前、未改应用、局部修改、撤销、重做、外部更改后的源码。检查选区外的前后缀和源区间，禁止用生成器自证。
2. 落盘另验字节、BOM、各行分隔符、未修改的内容和失败后的原文件。`test_source_bytes.mjs` 与 `verify_document_continuity.py` 分别经过编辑器状态与原生文件桥。
3. 编译另验原版工具的退出状态、辅助文件、PDF 文字、页号、截图、SyncTeX 范围和撤销后结果。稿件或文献变化时另测旧 PDF 保护。编译成功本身不能证明数据正确。

## 可复测入口

在装有本项目依赖、TeX Live、Poppler 与 FFmpeg 的独立工程副本中执行。原生回归使用隐藏桌面、临时样稿与私有用户数据。不要用个人论文作输入。

```powershell
node tools/test_counterexample_doctoral.mjs --verify-tex
node tools/test_table_fidelity.mjs
node tools/test_graph_runtime.mjs
node tools/test_project_structure.mjs --tex
node tools/test_public_tex_corpus.mjs --strict --edits
node tools/test_graph_semantics.mjs
node tools/test_bib_refactor_transaction.mjs
node tools/test_review_fidelity.mjs
node tools/test_timeline_reliability.mjs
python -B tools/verify_document_continuity.py --release release
python -B tools/verify_bib_rename.py --release release
python -B tools/verify_citations.py --release release --ui-only
python -B tools/verify_fidelity.py --release release --record
python -B tools/verify_paper_map.py --release release --cycles 12 --record
python -B tools/verify_paper_map.py --release release --cycles 100 --stress-only
python -B tools/verify_reading_history.py --release release
python -B tools/verify_continuity_stage.py --release release --reliability
```

公开材料的版本、校验和与使用条件见 `tools/public_tex_live_2023.json`。未随仓库存入外部论文正文。`tools/paper_map_samples.py`、`tools/doctoral_samples_a.py` 和 `tools/doctoral_samples_b.py` 生成的 55 份样稿均为构造工程。真实工具链排版与公开论文来源分列统计。
