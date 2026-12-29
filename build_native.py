import io
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = os.path.dirname(os.path.abspath(__file__))
NATIVE_DIR = os.path.join(ROOT, "native")
RELEASE_DIR = os.path.join(ROOT, "release")
SOURCES = (
    "src/main.cpp", "src/companion_server.cpp", "src/local_agent_control.cpp",
    "src/tex_engine.cpp", "src/extra_ops.cpp", "src/credential_store.cpp",
    "src/agent_engine.cpp", "src/lsp_client.cpp", "reader/web_reader.cpp",
)
LIBS = "-lole32 -lshlwapi -lshell32 -ldwmapi -lwinhttp -lcrypt32 -luuid -luser32 -lgdi32 -lcomdlg32 -liphlpapi -lws2_32 -lbcrypt -ladvapi32"


def resources():
    # Keep all three shell icon indices, sharing the seven RT_ICON images.
    # Generating the RT_GROUP_ICON directories avoids embedding the entire
    # multi-resolution ICO three times (windres does not coalesce them).
    src = Path(NATIVE_DIR, "src")
    rc = (src / "app.rc").read_text(encoding="utf-8")
    ico = (src / "texline.ico").read_bytes()
    group = bytearray(ico[:6])
    images = bytearray()

    def record(kind, index, data):
        # Win32 .res, ordinal type and name, language en-US
        flags = 0x1010 if kind == 3 else 0x1030
        images.extend(struct.pack("<IIHHHHIHHII", len(data), 32, 0xffff, kind,
                                  0xffff, index, 0, flags, 0x409, 0, 0))
        images.extend(data)
        images.extend(bytes(-len(data) % 4))

    for index in range(struct.unpack_from("<H", ico, 4)[0]):
        start = 6 + 16 * index
        length, offset = struct.unpack_from("<II", ico, start + 8)
        group.extend(ico[start:start + 12] + struct.pack("<H", index + 1))
        record(3, index + 1, ico[offset:offset + length])
    for icon_id in (101, 102, 103):
        rc = rc.replace(f'{icon_id} ICON "texline.ico"', "")
        record(14, icon_id, group)
    import re,json
    def strings(lang):
        raw=(Path(ROOT)/"src/ui/locales"/(lang+".ts")).read_text("utf8")
        entries=dict(re.findall(r'"reader\.(\w+)": "([^"]+)"',raw))
        # The hosted Reader shares the existing editor annotation strings.
        for name in ("annot.addNote","annot.selectedRegion","annot.delete","pdfPane.undoDeleteAnnotation",
                     "menuSave","timeline.cancel","app.unsavedChanges","annot.documentChanged"):
            match=re.search(r'^\s*"?'+re.escape(name)+r'"?: ("(?:[^"\\]|\\.)*")',raw,re.M)
            if not match: raise KeyError((lang,name))
            entries[name]=json.loads(match.group(1))
        return entries
    zh,en=strings("zh-CN"),strings("en")
    words=["static bool en; static const wchar_t* word(std::string key){"]
    for key in zh:
        words.append(f'if(key=="{key}") return en?L{json.dumps(en[key])}:L{json.dumps(zh[key])};')
    words.append('return L"";}')
    return {"app.rc": rc.encode(), "icons.bin": bytes(images), "reader_words.h":"\n".join(words).encode()}


def build_mxe() -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for name, data in resources().items():
            member = tarfile.TarInfo("src/" + name)
            member.size = len(data)
            tf.addfile(member, io.BytesIO(data))
        for base, _, files in os.walk(NATIVE_DIR):
            for fn in files:
                if fn.lower().endswith((".dll", ".lib", ".exe", ".o", ".res")):
                    continue
                full = os.path.join(base, fn)
                rel = os.path.relpath(full, NATIVE_DIR).replace("\\", "/")
                if rel != "src/app.rc":
                    tf.add(full, arcname=rel)
    buf.seek(0)

    bash_cmd = (
        "set -euo pipefail\n"
        "d=$(mktemp -d /tmp/texline-build.XXXXXXXX)\n"
        "trap 'cd /tmp && rm -rf -- \"$d\"' EXIT\n"
        "cd \"$d\" && tar -xf -\n"
        "/usr/lib/mxe/usr/bin/x86_64-w64-mingw32.static-windres src/app.rc -O res -o app.res\n"
        "cat src/icons.bin >> app.res\n"
        "/usr/lib/mxe/usr/bin/x86_64-w64-mingw32.static-windres -J res app.res -O coff -o app.o\n"
        "/usr/lib/mxe/usr/bin/x86_64-w64-mingw32.static-g++ -std=c++20 -Os -s -ffunction-sections -fdata-sections -Wall -Wextra "
        "-Wno-unused-parameter -Wno-unknown-pragmas -Wno-missing-field-initializers -Wno-cast-function-type "
        "-D_WIN32_WINNT=0x0A00 -DWINVER=0x0A00 -DNTDDI_VERSION=0x0A000005 "
        "-Ivendor/webview2 -Isrc -DTEXLINE_WARM_DOCUMENT "
        f"{' '.join(SOURCES)} app.o "
        "-mwindows -municode -Wl,--gc-sections,--no-insert-timestamp "
        f"{LIBS} -lz "
        "-o TeXline-v2.exe\n"
        "cat TeXline-v2.exe\n"
    )
    p = subprocess.run(
        ["wsl", "-d", "Ubuntu-24.04", "--exec", "bash", "-c", bash_cmd],
        input=buf.read(),
        capture_output=True,
    )
    sys.stderr.write(p.stderr.decode("utf-8", errors="replace"))
    if p.returncode != 0:
        raise SystemExit(p.returncode)

    if not p.stdout.startswith(b'MZ'):
        print("Failed to read built exe from WSL", file=sys.stderr)
        raise SystemExit(1)
    return p.stdout


def build_zig(zig: str) -> bytes:
    """Optional native Windows build for machines without WSL/MXE."""
    src = Path(NATIVE_DIR, "src")
    with tempfile.TemporaryDirectory(prefix="texline-native-") as temp:
        stage = Path(temp)
        for name, data in resources().items():
            (stage / name).write_bytes(data)
        shutil.copyfile(src / "app.manifest", stage / "app.manifest")
        rc = [zig, "rc"]
        if resinator := os.getenv("TEXLINE_RESINATOR"):
            rc = [resinator, "rc", "/I", str(Path(zig).parent / "lib/libc/include/any-windows-any")]
        subprocess.run([*rc, "/fo", "app.res", "app.rc"], cwd=temp, check=True)
        with (stage / "app.res").open("ab") as res:
            res.write((stage / "icons.bin").read_bytes())
        flags = ["-std=c++20", "-Oz", "-g0", "-Wall", "-Wextra", "-Wno-unused-parameter",
                 "-Wno-unknown-pragmas", "-Wno-missing-field-initializers", "-Wno-cast-function-type",
                 "-D_WIN32_WINNT=0x0a00", "-DWINVER=0x0A00", "-DNTDDI_VERSION=0x0A000005",
                 "-I" + str(stage), "-I" + str(src), "-I" + str(Path(NATIVE_DIR, "vendor/webview2"))]
        objects = []
        for relative in SOURCES:
            source = Path(NATIVE_DIR, relative)
            obj = source.stem + ".obj"
            args = [zig, "c++", *flags, "-c", "-o", obj]
            if source.stem == "companion_server":
                # libc++ path iterators yield a temporary. Bind it as const in
                # this compiler input only, leaving the LAN source untouched.
                code = source.read_bytes().replace(b"for (auto& part : Path(rel))", b"for (const auto& part : Path(rel))")
                subprocess.run([*args, "-x", "c++", "-"], input=code, cwd=temp, check=True)
            else:
                if source.stem == "extra_ops":
                    args.append("-Wno-unused-lambda-capture")
                subprocess.run([*args, str(source)], cwd=temp, check=True)
            objects.append(obj)
        subprocess.run([zig, "c++", "-Oz", "-s", *objects, "app.res", "-mwindows", "-municode",
                        *LIBS.split(), "-o", "TeXline-v2.exe"], cwd=temp, check=True)
        return (stage / "TeXline-v2.exe").read_bytes()


def main() -> int:
    for sync_name in ("sync_version.py", "sync_themes.py"):
        sync_script = os.path.join(ROOT, "tools", sync_name)
        if os.path.isfile(sync_script):
            subprocess.run([sys.executable, "-X", "utf8", sync_script], check=True)
    import hashlib, json
    def identity():
        return json.loads(subprocess.check_output(["node","tools/build_identity.mjs"], cwd=ROOT))["sha256"]
    source = identity()
    zig = os.getenv("TEXLINE_ZIG")
    binary = build_zig(zig) if zig else build_mxe()
    if identity() != source:
        raise RuntimeError("Build inputs changed while compiling")
    os.makedirs(RELEASE_DIR, exist_ok=True)
    exe_out = os.path.join(RELEASE_DIR, "TeXline-v2.exe")
    with open(exe_out, "wb") as f:
        f.write(binary)
    (Path(RELEASE_DIR)/"native-build.json").write_text(
        json.dumps(dict(source=source,exe=hashlib.sha256(binary).hexdigest())),encoding="utf8")
    print(f"Built {exe_out} ({len(binary):,} bytes)")
    if os.getenv("TEXLINE_NATIVE_ONLY") == "1":
        return 0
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
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
