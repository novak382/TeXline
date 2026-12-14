# TeXline for Mac and TeXline Remote

[Install or build](README.md) · [配对与使用](../docs/IPAD_REMOTE.md) · [Report an issue](https://github.com/novak382/TeXline/issues)

## Where your work goes

- **Mac** reads and saves files in locations you authorize. Install MacTeX separately for local typesetting. When you choose to use a hosted AI service, it receives the content sent to that service. Literature searches can send query terms to external services.
- **iPhone and iPad** import a local copy of a PDF. Removing that copy also removes its local notes and bookmarks. Removing a saved connection leaves local papers in place. QR recognition runs on the device. Saved pairing credentials are stored in Keychain.
- **Local sharing** gives a paired client permission to read, write and compile files throughout the shared directory. The default desktop connection is unencrypted. Use a private network and a dedicated folder. Keep pairing links and QR codes secret. If a code was exposed, stop sharing and forget the pairing on the computer before starting a new session.
- **Annotations** stay with the original revision. On iPad, sending annotations creates a separate file on the desktop. On iPhone, share an annotated copy using the system share sheet. The app does not automatically transfer local annotations to a new PDF revision.

## Troubleshooting

Start with a copy of [the example project](sample). Check that the chosen main file compiles locally, Node.js 24 or later is available on the computer, both devices are on the same trusted network and local network access is allowed. If an iPhone cannot find the PDF, share the finished PDF directly. Use the pairing link if the camera is unavailable. Avoid closing an unsaved iPad editing session while reconnecting.

## 反馈问题

请在 [GitHub Issues](https://github.com/novak382/TeXline/issues) 提供设备类型、系统版本、应用构建号和复现步骤。请用公开样稿复现。请勿提交论文原件、密钥、配对链接、二维码、个人路径或未经检查的日志。

在自己的 Mac、iPad 或 iPhone 上可直接打开文稿，无需 TeXline 账户。开启电脑共享前先选择独立的项目文件夹。默认局域网连接是明文，已配对的客户端有整个文件夹的读写和编译权限。若配对码意外公开，请在电脑上停止共享并忘记配对，再重新建立连接。

从本机文稿列表移除副本时，对应的本机批注和书签也会移除。移除配对仍保留本机文稿。使用外部 AI、文献查询或系统分享时，请先确认目标服务和发送内容。
