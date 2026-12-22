"""Run the actual page controller in a temporary, headless Edge profile."""
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
BUILD = r"""
const esbuild = require('esbuild');
esbuild.build({
  entryPoints: ['src/pdf/pdfViewer.ts'], outfile: process.argv[1],
  platform: 'browser', format: 'iife', globalName: 'viewer', bundle: true,
  plugins: [{name: 'vite-worker-url', setup(b) {
    b.onResolve({filter: /\?url$/}, args => ({path:args.path, namespace:'asset'}));
    b.onLoad({filter: /.*/,namespace:'asset'}, () => ({contents:'export default "worker.mjs"'}));
  }}],
}).catch(() => process.exit(1));
"""


def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        bundle = Path(tmp) / "viewer.js"
        subprocess.run(["node", "-e", BUILD, str(bundle)], cwd=ROOT, check=True)
        browser = pw.chromium.launch(channel="msedge")
        page = browser.new_page()
        page.set_content('<div id="scroll"><div id="paper"></div></div>')
        page.add_script_tag(path=str(bundle))
        page.evaluate("""() => {
          window.calls = [];
          window.controller = new viewer.PdfViewerController(
            document.querySelector('#paper'), document.querySelector('#scroll'), {
              onInverseSync: (...args) => calls.push(args),
              onPointToCite: () => calls.push('cite'),
              isOverlaySuppressed: () => !!window.blocked,
            });
          const {wrap} = controller.createPageNode(7, 800, 600, 2, 400, 300);
          wrap.innerHTML = '<div class="pdf-text-layer"><span>Harmonic orbits</span></div>' +
            '<a class="pdf-link-hot">Link</a>';
          document.querySelector('#paper').append(wrap);
        }""")
        text = page.locator(".pdf-text-layer span")
        text.dblclick()
        assert page.evaluate("calls.length === 1 && calls[0][0] === 7")
        page.locator(".pdf-page-wrap").dblclick(position={"x": 240, "y": 180})
        assert page.evaluate("calls.length === 2 && calls[1].join() === '7,120,90'")
        page.locator(".pdf-link-hot").dblclick()
        text.click()
        page.evaluate("window.blocked = true")
        text.dblclick()
        page.evaluate("window.blocked = false; controller.setMouseTool('grab')")
        text.dblclick()
        page.evaluate("controller.setMouseTool('select')")
        assert page.evaluate("calls.length === 2")
        text.click(modifiers=["Control"])
        text.click(modifiers=["Control", "Shift"])
        assert page.evaluate("calls.length === 4 && calls[2][0] === 7 && calls[3] === 'cite'")
        page.evaluate("controller.pointToCiteArmed = true")
        text.dblclick()
        assert page.evaluate("calls.slice(4).every(x => x === 'cite')")
        browser.close()
        print("PASS text and canvas inverse sync, scale, links, selection, overlays, grab, modifiers, citation")


if __name__ == "__main__":
    main()
