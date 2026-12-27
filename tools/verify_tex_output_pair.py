"""Compare disposable outputs with PDF.js text, Poppler pixels and SyncTeX checks."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess


TEXT = r"""
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
const dir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const task = getDocument({
  data: new Uint8Array(fs.readFileSync(process.argv[1])),
  cMapUrl: path.join(dir,'cmaps') + path.sep, cMapPacked: true,
  standardFontDataUrl: path.join(dir,'standard_fonts') + path.sep,
  isEvalSupported: false, useSystemFonts: false, verbosity: 0
});
try {
  const pdf = await task.promise;
  const result = [];
  for (let n = 1; n <= pdf.numPages; ++n) {
    const page = await pdf.getPage(n);
    const text = await page.getTextContent();
    result.push(text.items.map(i => i.str || '').join(''));
    page.cleanup();
  }
  process.stdout.write(JSON.stringify(result));
} finally {
  await task.destroy();
}
"""


def sha(data):
    return hashlib.sha256(data).hexdigest()


def raster(path):
    # Hash each uncompressed page at 144 dpi, never load an entire deck in RAM.
    pages = []
    with subprocess.Popen(["pdftoppm", "-r", "144", str(path)], stdout=subprocess.PIPE) as p:
        while header := p.stdout.readline():
            if header.strip() != b"P6":
                raise ValueError("Unexpected PPM header")
            width, height = map(int, p.stdout.readline().split())
            if p.stdout.readline().strip() != b"255" or min(width, height) <= 0:
                raise ValueError("Unexpected RGB range or page dimensions")
            remaining = width * height * 3
            digest = hashlib.sha256()
            while remaining:
                pixels = p.stdout.read(min(remaining, 65536))
                if not pixels:
                    raise ValueError("Truncated page")
                digest.update(pixels)
                remaining -= len(pixels)
            pages.append([width, height, digest.hexdigest()])
    if p.returncode or not pages:
        raise ValueError("No rendered output")
    return pages


def sync(path):
    data = gzip.decompress(path.read_bytes())
    # Offsets depend on the test folder's name. Validate them against the
    # original stream, then compare mappings with only that prefix removed.
    previous = count = 0
    for marker in re.finditer(br"^!(\d+)\r?$", data, re.M):
        if marker.start() - previous != int(marker[1]):
            raise ValueError("Bad SyncTeX anchor at byte " + str(marker.start()))
        previous = marker.start()
        count += 1
    if not count:
        raise ValueError("Missing SyncTeX anchors")
    data = re.sub(br"^!\d+", b"!", data, flags=re.M)
    return [count, sha(data.replace(path.parent.as_posix().encode(), b"$PROJECT"))]


def inspect(pdf, expected):
    stem = pdf.stem
    work = pdf.parent
    cache = work / ".texline-cache"
    source = pdf.with_suffix(".tex").read_bytes()
    if (cache / (stem + ".built-source.tex")).read_bytes() != source:
        raise ValueError("Input snapshot differs from the compiled manuscript")
    if sha(pdf.read_bytes()) != sha((cache / pdf.name).read_bytes()):
        raise ValueError("Cached and published PDFs differ")
    contents = subprocess.check_output(["node", "--input-type=module", "-e", TEXT, str(pdf)],
                                       cwd=Path(__file__).resolve().parents[1], timeout=60)
    text = "".join(json.loads(contents))
    aux = {p.suffix: sha(p.read_bytes()) for p in cache.glob(stem + ".*")
           if p.suffix in {".aux", ".nav", ".snm", ".out", ".toc", ".lot", ".lof", ".bbl"}}
    if not text.strip() or expected not in re.sub(r"\s+", "", text) or ".aux" not in aux:
        raise ValueError("Missing expected PDF text or auxiliary file")
    return {"source": sha(source), "text": sha(contents), "aux": aux,
            "sync": sync(pdf.with_suffix(".synctex.gz")), "pages": raster(pdf)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--pages", type=int, required=True)
    parser.add_argument("--contains", required=True, help="Expected text after removing whitespace")
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    before, after = inspect(args.before.resolve(), args.contains), inspect(args.after.resolve(), args.contains)
    checks = {k: v == after[k] for k, v in before.items()}
    checks["pageCount"] = len(before["pages"]) == len(after["pages"]) == args.pages
    with args.report.open("x", encoding="utf-8") as f:
        json.dump({"checks": checks, "before": before, "after": after}, f, indent=2)
    print(len(after["pages"]), "pages", checks)
    return int(not all(checks.values()))


if __name__ == "__main__":
    raise SystemExit(main())
