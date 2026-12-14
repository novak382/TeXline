"""Prepare the two pinned upstream Node executables, without npm or external libraries."""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

VERSION = "24.24.0"
# https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
SHA = {
    "arm64": "b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960",
    "x64": "9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862",
}

def sign(path, identity="-", entitlements=None):
    flags = ["--timestamp"] if identity != "-" else ["--timestamp=none"]
    if entitlements:
        flags += ["--entitlements", str(entitlements)]
    subprocess.run(["codesign", "--force", "--options", "runtime", "--sign", identity, *flags, path], check=True)

def install(contents, cache, identity="-"):
    destination = contents / "Helpers/TeXlineRuntime"
    destination.parent.mkdir(exist_ok=True)
    license_file = contents / "Resources/Node-LICENSE.txt"
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        notice = None
        for arch, sha in SHA.items():
            folder = f"node-v{VERSION}-darwin-{arch}"
            archive = cache / (folder + ".tar.xz")
            if not archive.is_file() or hashlib.sha256(archive.read_bytes()).hexdigest() != sha:
                raise ValueError(f"Obtain {archive.name} from https://nodejs.org/dist/v{VERSION}/ and check its hash")
            dest = Path(tmp) / arch
            with tarfile.open(archive) as source:
                data = source.extractfile(folder + "/LICENSE").read()
                if not data or (notice and data != notice):
                    raise ValueError("Mismatching runtime license")
                notice = data
                with dest.open("xb") as stream:
                    shutil.copyfileobj(source.extractfile(folder + "/bin/node"), stream)
            dest.chmod(0o755)
            # Remove the vendor signature and its JIT entitlements before signing the universal binary.
            if subprocess.run(["codesign", "-d", dest], stderr=subprocess.DEVNULL).returncode == 0:
                subprocess.run(["codesign", "--remove-signature", dest], check=True)
            files.append(dest)
        license_file.write_bytes(notice)
        subprocess.run(["lipo", "-create", *files, "-output", destination], check=True)
    if set(subprocess.check_output(["lipo","-archs",destination],text=True).split()) != {"arm64","x86_64"}:
        raise ValueError("Runtime is not universal")
    deps = subprocess.check_output(["otool", "-arch", "all", "-L", destination], text=True)
    if any(not line.strip().startswith(("/usr/lib/", "/System/Library/")) for line in deps.splitlines() if line.startswith("\t")):
        raise ValueError("Non-system runtime dependency")
    sign(destination, identity)
    subprocess.run(["codesign", "--verify", "--strict", "--all-architectures", destination], check=True)
    result = subprocess.check_output([destination, "--jitless", "-p", "process.versions.node"],
                                     env={"PATH":"/usr/bin:/bin"}, text=True)
    if result.strip() != VERSION:
        raise RuntimeError("Unexpected Node version")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("contents", type=Path)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    install(args.contents, args.cache)
