# TeXline Support & Privacy

[Website](https://texline.dev/) · [Latest Releases](https://github.com/novak382/TeXline/releases) · [Pairing Guide (中文)](IPAD_REMOTE.md) · [Report an issue](https://github.com/novak382/TeXline/issues)

## Where your work goes

- **Local files first**: TeXline edits plain `.tex` files on your computer and requires no account. Local typesetting uses your own TeX Live, MiKTeX or MacTeX installation.
- **Optional AI & lookup services**: When you choose a hosted AI provider or literature lookup service, only the text or query you send goes to that provider. API credentials are stored in Windows DPAPI or macOS Keychain.
- **iPad & iPhone local copies**: TeXline Remote imports a local copy of a PDF on the device. Removing that copy removes its local notes and bookmarks. QR code recognition runs locally on the device, and saved pairing credentials stay in Keychain.
- **Local network sharing**: Quick Connect gives a paired iPad or iPhone permission to read, write and compile files inside the shared project folder over an unencrypted LAN connection. Use a trusted private network and a dedicated project folder, and keep pairing QR codes and links private. Stop sharing and forget the pairing if a code is exposed.
- **Non-destructive annotations**: Sending Apple Pencil markup from iPad saves a separate `*-review-*.pdf` copy beside the original on your computer. On iPhone, export an annotated copy through the system share sheet.

## Troubleshooting

- Verify your downloaded installer or DMG against the release `SHA256SUMS` before launching.
- For macOS first-launch Gatekeeper prompts on the unnotarized preview, open **System Settings → Privacy & Security → Open Anyway**.
- If iPad or iPhone cannot connect after scanning the QR code, check that both devices are on the same private Wi-Fi (campus/guest Wi-Fi often isolates peers) and verify the selected network interface under **More options**.
- Please reproduce bugs with a minimal public sample before opening an issue. Never include private manuscripts, API keys, pairing QR codes, pairing links or personal paths.

---

## 隐私说明与故障排查

- **本地优先**：TeXline 直接读写本机 `.tex` 文件，无需注册账号；本地编译调用你本机已安装的 TeX Live、MiKTeX 或 MacTeX。
- **可选 AI 与文献查询**：仅在你主动启用云端模型或文献检索时，所发送的正文或检索词会交给对应服务商；凭据由 Windows DPAPI 或 macOS 钥匙串保管。
- **移动端本地副本**：iPhone 与 iPad 会导入本机 PDF 副本；移除该副本会同步移除对应批注和书签。二维码识别在本机完成，记住的配对凭据存于系统钥匙串。
- **局域网共享边界**：快捷联动默认采用局域网明文连接，配对设备拥有共享目录的读写与编译权限。请仅在可信私有网络中共享独立项目目录，切勿公开二维码或配对链接；若怀疑泄露，请立即停止共享并忘记配对。
- **问题反馈**：请在 [GitHub Issues](https://github.com/novak382/TeXline/issues) 提供平台、版本号与复现步骤。请用公开小样稿复现，勿上传论文原稿、密钥、二维码或个人路径。
