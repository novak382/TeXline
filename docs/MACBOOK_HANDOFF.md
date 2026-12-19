# 三端源码与复验

Windows 快捷联动提交 `92371d0`、macOS 预览版和 iPadOS Remote 已合入同一源码树。原有 macOS 前端覆盖目录已移除。请直接修改根目录 `src`。下载和构建入口见[项目首页](../README.zh-CN.md)、[Apple 构建说明](../apple/README.md)和[联动说明](IPAD_REMOTE.md)。

- Windows 原生入口在 `native/src/ipad_companion.h`，Mac 入口在 `apple/macOS/IPadSharing.swift`。Windows 使用进程内 Winsock2 服务，Mac 使用 Network.framework。仓库里的 `apple/companion/*.mjs` 仅用于协议对照和测试。
- 电脑本地控制和 iPad 网络请求有独立边界。请勿将 `ipad.control` 加入网络服务，或提交真实密钥、配对链接、截图与个人签名材料。
- 先在独立副本运行以下命令，再按各平台说明构建。Mac 测试使用回环地址和合成文稿，临时模拟器测试不会操作个人设备。模拟器未覆盖真实相机、局域网、Pencil 压感、外接键盘和系统首次授权。

```sh
npm ci
npm run build
node apple/tools/test_bridge.mjs
node apple/tools/test_companion_e2e.mjs
python3 apple/tools/verify_rpc_parity.py
python3 apple/tools/sync_dist_to_apple.py
python3 apple/build.py --test --output "$(mktemp -d)/macOS"
python3 apple/tools/test_ipad.py
```
