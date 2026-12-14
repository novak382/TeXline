# TeXline for Mac · DirectRelease

[Build 10 DMG and checksums](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.10) · [License](../LICENSE)

This is an ad hoc preview for macOS 14 or later. Apple has not notarized it. Gatekeeper rejected it during testing. Keep Gatekeeper enabled. A Developer ID build must pass the assessments below before switching the production download.

The installer uses a Finder disk image. Compare the DMG SHA-256 with SHA256SUMS. Open the image, drag TeXline to Applications and eject the volume. Keep an older copy separately if needed. The ZIP contains the same application. The app includes six offline guides in English and Chinese, the project license and third-party notices. Use MacTeX for local typesetting.

## Build from a clean checkout

Use full Xcode, XcodeGen, Python 3.9+, Node.js 24 and npm on the build host. Use a new empty output location. The pinned Node runtime is required only for direct distribution. The standalone Xcode archive is an intermediate, without its helper.

```sh
set -eu
work=$(mktemp -d)
for arch in arm64 x64; do
  file="node-v24.24.0-darwin-$arch.tar.xz"
  curl -fL "https://nodejs.org/dist/v24.24.0/$file" -o "$work/$file"
done
python3 -m venv "$work/venv"
"$work/venv/bin/python" -m pip install dmgbuild==1.6.5
python3 apple/build.py --direct-runtime "$work" --output "$work/mac"
"$work/venv/bin/python" apple/tools/make_dmg.py "$work/mac/TeXline.app" "$work/package"
python3 apple/tools/test_loopback_tls.py "$work/mac/TeXline.app"
(cd "$work/package" && shasum -a 256 *.dmg *.zip > SHA256SUMS)
```

The build checks both [upstream digests](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt), extracts only the executables and their matching license, checks linked libraries and signs the universal helper before signing the app. No global Node installation, npm, shell startup script, JIT entitlement or sandbox exception is required on the recipient's Mac. Node runs the existing Companion with --jitless, using pipes only while sharing. This preserves the common RPC implementation, file guards and connection lifecycle. A separate NWListener implementation would need a second implementation of the file service, compile queue and WebSocket handling. The tradeoff is a larger download. Update both hashes and rerun the tests when updating Node.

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
python3 apple/tools/test_mac.py direct --runtime-cache "$work"
node apple/tools/test_bridge.mjs
node apple/tools/test_companion_e2e.mjs
python3 apple/tools/test_agent.py
python3 apple/tools/test_ipad.py
python3 apple/tools/test_phone.py
python3 apple/tools/archive_store.py "$work/store"
```

Use an idle loopback port 17921. The direct test uses a disposable profile, synthetic CLI response and hidden windows. Run the fetch-based Companion test client under regular Node. Its HTTP client requires WebAssembly, which is unavailable under --jitless. The desktop service uses Node HTTP and works without WebAssembly. The packaged TLS test uses only an ephemeral local certificate and an isolated reverse proxy. It does not configure Tailscale or change system trust.

Release keeps the sandbox and TEXLINE_STORE. It omits the direct helper and uses the original user-selected project access rules. Store exports and TestFlight require separate distribution signing and approval. See [pairing](../docs/IPAD_REMOTE.md).
