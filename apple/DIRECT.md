# TeXline for Mac · DirectRelease

[Build 11 DMG and checksums](https://github.com/novak382/TeXline/releases/tag/macos-v2.2.0-build.11) · [License](../LICENSE)

This is an ad hoc preview for macOS 14 or later. Apple has not notarized it. Gatekeeper rejected it during testing. Keep Gatekeeper enabled. A Developer ID build must pass the assessments below before switching the production download.

TeXline 2.2.0 ships separate arm64 and x86_64 HFS+ ULMO images. Choose the matching architecture. Compare the DMG SHA-256 with SHA256SUMS. Open the image, drag TeXline to Applications and eject the volume. Keep an older copy separately if needed. The ZIP contains the same application. The app includes six offline SVG guides in English and Chinese, the project license and third-party notices. Use MacTeX for local typesetting.

## Build from a clean checkout

Use full Xcode, XcodeGen, Python 3.9+, Node.js 24 and npm on the build host. Use a new empty output location. Node.js is used for frontend builds and protocol tests only.

```sh
set -eu
work=$(mktemp -d)
python3 -m venv "$work/venv"
"$work/venv/bin/python" -m pip install dmgbuild==1.6.5
mkdir "$work/package"
for arch in arm64 x86_64; do
  python3 apple/build.py --direct --arch "$arch" --output "$work/mac-$arch"
  "$work/venv/bin/python" apple/tools/make_dmg.py "$work/mac-$arch/TeXline.app" "$work/pkg-$arch" --arch "$arch"
  cp "$work/pkg-$arch/"*.dmg "$work/pkg-$arch/"*.zip "$work/package/"
done
python3 apple/tools/test_loopback_tls.py "$work/mac-arm64/TeXline.app"
(cd "$work/package" && shasum -a 256 *.dmg *.zip > SHA256SUMS)
```

Local Agent Control defaults to off. Enable it under Settings → AI Linkage in DirectRelease to use `TeXline --mcp` or `TeXline ctl state` on loopback. Direct and Store builds use the same Swift Network.framework [Swift listener](macOS/NativeCompanionServer.swift). The packager rejects a legacy helper or companion resource directory.

For an **authorized** Developer ID build, run the build step with a fresh output and --identity "$SIGNING_IDENTITY". Pass the same option plus --profile "$NOTARY_PROFILE" to make_dmg.py only with submission authorization. The profile must already exist in Keychain. The packager verifies signed timestamps, submits a temporary ZIP, staples and assesses the app, creates the final ZIP and DMG, signs and submits the DMG and validates the copied app again. Regenerate hashes only after success. Do not put keys or passwords in arguments or version control.

## Verification

```sh
npm ci
npm run build
python3 apple/tools/sync_dist_to_apple.py
(cd apple && xcodegen generate)
xcodebuild -project apple/TeXlineApple.xcodeproj -scheme TeXlineMacDirect -configuration DirectRelease -showBuildSettings
xcodebuild -project apple/TeXlineApple.xcodeproj -scheme TeXlineMac -configuration Release -showBuildSettings
python3 apple/tools/check_apple.py
python3 apple/tools/verify_rpc_parity.py
for mode in services smoke sandbox; do python3 apple/tools/test_mac.py "$mode"; done
python3 apple/tools/test_mac.py direct
node apple/tools/test_bridge.mjs
node apple/tools/test_companion_e2e.mjs
python3 apple/tools/test_agent.py
python3 apple/tools/test_ipad.py
python3 apple/tools/test_phone.py
"$work/venv/bin/python" -m pip install PyYAML websockets==13.1
"$work/venv/bin/python" apple/tools/package_mobile.py "$work/mobile"
"$work/venv/bin/python" apple/tools/test_native.py
python3 apple/tools/test_mac.py direct --cli "$work/mac-arm64/TeXline.app/Contents/MacOS/TeXline"
python3 apple/tools/archive_store.py "$work/store"
```

Use an idle loopback port 17921. The direct test uses a disposable profile, synthetic CLI response and hidden windows. MacSmoke tests the in-process listener. The TLS test checks the reference protocol with only an ephemeral local certificate and an isolated reverse proxy. It does not configure Tailscale or change system trust.

Release keeps the sandbox and TEXLINE_STORE. It uses the original user-selected project access rules. Store exports and TestFlight require separate distribution signing and approval. See [pairing](../docs/IPAD_REMOTE.md).
