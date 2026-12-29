"""Exercise the release gate against disposable copies of actual build outputs."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import shutil
import windows_release as release


def rejected(check, expected):
    try:
        check()
    except ValueError as error:
        if expected not in str(error):
            raise
        print("PASS rejected", expected)
    else:
        raise AssertionError("Accepted invalid input: " + expected)


def run(folder, manifest, pin):
    release.verify(folder, manifest, pin)
    with TemporaryDirectory(prefix="texline-seal-") as tmp:
        tree = Path(tmp) / "release"
        tree.mkdir()
        shutil.copytree(folder / "dist", tree / "dist")
        for name in ("TeXline-v2.exe", "WebView2Loader.dll", "native-build.json"):
            shutil.copyfile(folder / name, tree / name)

        def verify():
            release.verify(tree, manifest, pin)

        release.build_info(tree)
        rejected(lambda: release.verify(tree, manifest, "0" * 64), "Wrong manifest pin")
        for name in ("dist/index.html", "TeXline-v2.exe", "WebView2Loader.dll"):
            target = tree / name
            with target.open("ab") as out:
                out.write(b"!")
            rejected(verify, "Release file mismatch")
            shutil.copyfile(folder / name, target)
        extra = tree / "dist/unexpected.js"
        with extra.open("xb") as out:
            out.write(b"stale")
        rejected(verify, "Release file mismatch")
        extra.unlink()
        reader = tree / "dist/reader.html"
        reader.unlink()
        rejected(verify, "Missing dist/reader.html")
        shutil.copyfile(folder / "dist/reader.html", reader)
        for filename, message in (("native-build.json", "Stale native build"),
                                  ("dist/texline-build.json", "Stale frontend")):
            (tree / filename).write_text("{}", encoding="utf-8")
            rejected(lambda: release.build_info(tree), message)
            shutil.copyfile(folder / filename, tree / filename)
        verify()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("pin")
    run(**vars(parser.parse_args()))
