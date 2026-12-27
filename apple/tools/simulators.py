"""Pick installed iOS runtimes for isolated TeXline phone and tablet smoke tests."""
from pathlib import Path
import json
import subprocess
import sys


def simlist():
    return json.loads(subprocess.check_output(["xcrun", "simctl", "list", "-j"]))


def main():
    if len(sys.argv)>2 and sys.argv[2] not in ("iPad","iPhone"):
        raise SystemExit("Unknown simulator family")
    output = Path(sys.argv[1]).resolve()
    output.mkdir(parents=True, exist_ok=True)
    listing = simlist()
    runtimes = sorted((r for r in listing["runtimes"] if r["isAvailable"]
                       and r["identifier"].split(".")[-1].startswith("iOS-")
                       and int(r["version"].split(".")[0]) >= 17),
                      key=lambda r: tuple(map(int, r["version"].split("."))), reverse=True)
    failures = []
    for family, script, opt, dest in (
        ("iPad", "test_ipad.py", "--screenshot", output / "iPad.png"),
        ("iPhone", "test_phone.py", "--screenshots", output),
    ):
        if len(sys.argv) > 2 and sys.argv[2] != family:
            continue
        for runtime in runtimes:
            choices = [d for d in runtime.get("supportedDeviceTypes", [])
                       if d["name"].startswith(family)]
            if not choices:
                devices = listing["devices"].get(runtime["identifier"], [])
                choices = [d for d in listing["devicetypes"] if d["name"].startswith(family)
                           and any(i.get("deviceTypeIdentifier")==d["identifier"] for i in devices)]
            if choices:
                break
        else:
            failures.append(f"No available simulator for {family}")
            continue
        device = next((d for d in choices if "Pro Max" in d["name"] or "Pro 13" in d["name"]), choices[0])
        print("Testing", device["name"], runtime["version"], flush=True)
        if family == "iPhone":
            dest = output / family
            dest.mkdir(exist_ok=True)
        result = subprocess.run([sys.executable, Path(__file__).with_name(script), "--runtime",
                                 runtime["identifier"], "--device", device["identifier"], opt, dest])
        if result.returncode:
            failures.append(script)
    if failures:
        raise SystemExit(", ".join(failures))


if __name__ == "__main__":
    main()
