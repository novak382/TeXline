"""Ad-hoc or Developer ID signing for Direct builds."""
import subprocess


def sign(path, identity="-", entitlements=None):
    flags = ["--timestamp"] if identity != "-" else ["--timestamp=none"]
    if entitlements:
        flags += ["--entitlements", str(entitlements)]
    subprocess.run(["codesign", "--force", "--options", "runtime", "--sign", identity, *flags, path], check=True)
