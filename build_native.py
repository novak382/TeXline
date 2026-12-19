import io
import os
import shutil
import subprocess
import sys
import tarfile

ROOT = os.path.dirname(os.path.abspath(__file__))
NATIVE_DIR = os.path.join(ROOT, "native")
RELEASE_DIR = os.path.join(ROOT, "release")


def main() -> int:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for base, _, files in os.walk(NATIVE_DIR):
            for fn in files:
                if fn.lower().endswith((".dll", ".lib", ".exe", ".o", ".res")):
                    continue
                full = os.path.join(base, fn)
                rel = os.path.relpath(full, NATIVE_DIR).replace("\\", "/")
                tf.add(full, arcname=rel)
    buf.seek(0)

    bash_cmd = (
        "set -euo pipefail\n"
        "rm -rf /tmp/texline-v2-native && mkdir -p /tmp/texline-v2-native\n"
        "tar -xf - -C /tmp/texline-v2-native\n"
        "cd /tmp/texline-v2-native\n"
        "/usr/lib/mxe/usr/bin/x86_64-w64-mingw32.static-windres src/app.rc -O coff -o app.res\n"
        "/usr/lib/mxe/usr/bin/x86_64-w64-mingw32.static-g++ -std=c++20 -Os -s -ffunction-sections -fdata-sections -Wall -Wextra "
        "-Wno-unused-parameter -Wno-unknown-pragmas -Wno-missing-field-initializers -Wno-cast-function-type "
        "-D_WIN32_WINNT=0x0A00 -DWINVER=0x0A00 -DNTDDI_VERSION=0x0A000005 "
        "-Ivendor/webview2 -Isrc "
        "src/main.cpp src/companion_server.cpp src/tex_engine.cpp src/extra_ops.cpp src/credential_store.cpp src/agent_engine.cpp src/lsp_client.cpp app.res "
        "-mwindows -municode -Wl,--gc-sections "
        "-lole32 -lshlwapi -lshell32 -ldwmapi -lwinhttp -lcrypt32 -luuid -luser32 -lgdi32 -liphlpapi -lws2_32 -lbcrypt -ladvapi32 "
        "-o TeXline-v2.exe\n"
        "ls -lh TeXline-v2.exe\n"
    )
    p = subprocess.run(
        ["wsl", "-d", "Ubuntu-24.04", "bash", "-c", bash_cmd],
        input=buf.read(),
        capture_output=True,
    )
    sys.stdout.write(p.stdout.decode("utf-8", errors="replace"))
    sys.stderr.write(p.stderr.decode("utf-8", errors="replace"))
    if p.returncode != 0:
        return p.returncode

    os.makedirs(RELEASE_DIR, exist_ok=True)
    cat = subprocess.run(
        ["wsl", "-d", "Ubuntu-24.04", "cat", "/tmp/texline-v2-native/TeXline-v2.exe"],
        capture_output=True,
    )
    if cat.returncode != 0 or not cat.stdout:
        print("Failed to read built exe from WSL", file=sys.stderr)
        return 1
    exe_out = os.path.join(RELEASE_DIR, "TeXline-v2.exe")
    with open(exe_out, "wb") as f:
        f.write(cat.stdout)
    loader_src = os.path.join(NATIVE_DIR, "vendor", "webview2", "WebView2Loader.dll")
    shutil.copy2(loader_src, os.path.join(RELEASE_DIR, "WebView2Loader.dll"))
    for relative in ("runtime", os.path.join("apple", "companion")):
        stale = os.path.join(RELEASE_DIR, relative)
        if os.path.isdir(stale):
            if os.path.realpath(stale) != os.path.join(os.path.realpath(RELEASE_DIR), relative):
                raise ValueError(f"Refusing redirected release directory: {stale}")
            shutil.rmtree(stale)
    dist_src = os.path.join(ROOT, "dist")
    dist_dst = os.path.join(RELEASE_DIR, "dist")
    if os.path.isdir(dist_src):
        if os.path.isdir(dist_dst):
            shutil.rmtree(dist_dst)
        shutil.copytree(dist_src, dist_dst)
        print(f"Synced {dist_src} -> {dist_dst}")
    print(f"Built {exe_out} ({len(cat.stdout):,} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
