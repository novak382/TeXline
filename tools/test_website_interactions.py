"""Run with Python Playwright and local Edge. No downloads or system clipboard access."""

from pathlib import Path
from playwright.sync_api import sync_playwright


ROOT = (Path(__file__).resolve().parents[1] / "website").resolve()
SAMPLE = r"""\begin{table*}[t]
    \caption{Effect of \textbf{A} on B}
    \label{tab:main}
    \begin{tabular}{lr}
      甲 & 12 \\[4pt]
      B & 13 \\ % survey
    \end{tabular}
  \end{table*}"""


def verify(browser, width, lang):
    page = browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/*", lambda req: req.continue_() if req.request.url.startswith("file:") else req.abort())
    page.add_init_script("Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.__copied=s}}})")
    page.goto((ROOT / "index.html").as_uri() + "?lang=" + lang)
    page.evaluate("document.fonts.ready")
    loc = page.locator
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert loc(".nav-controls").evaluate("node=>node.getBoundingClientRect().right<=innerWidth")
    if loc(".open-nav").is_visible():
        loc(".open-nav").click()
        loc('#site-links a[href="#table-editor"]').click()
        assert not loc("#site-links").is_visible()
    stage = loc(".map-stage")
    stage.scroll_into_view_if_needed()
    loc(".pm-number").wait_for()
    assert not page.evaluate("performance.getEntriesByType('resource').some(r=>r.name.includes('/assets/map/line-'))")
    assert loc(".pm-number").inner_text() == "137"
    loc(".pm-node").filter(has_text="Rayleigh").first.click()
    assert loc(".pm-number").inner_text() == "22"
    loc(".pm-node").filter(has_text="Operator norm").first.click()
    assert loc(".pm-number").inner_text() == "15"
    loc(".pm-focus").click()
    assert "def:norm" in loc(".map-current").inner_text()
    loc(".map-reset").click()
    for i, name in enumerate(["overview", "relations", "source"]):
        loc(".atlas-pick button").nth(i).click()
        assert stage.get_attribute("data-level") == name
        assert loc(".pm-focus").count() == loc(".pm-lens").count() == 1
        assert loc(".pm-number").inner_text() == "137"
        assert stage.evaluate("""el=>{
          const area=el.getBoundingClientRect();
          const nodes=[...el.querySelectorAll('.pm-node')];
          const path=el.querySelector('[data-pm-link]'), pt=path.getPointAtLength(0);
          const start=new DOMPoint(pt.x,pt.y).matrixTransform(path.getScreenCTM());
          const number=el.querySelector('.pm-number').getBoundingClientRect();
          return Math.abs(start.x-number.right)<1 && Math.abs(start.y-number.bottom+4)<1 &&
            nodes.every(n=>{const r=n.getBoundingClientRect();
              return r.left>=area.left-1&&r.right<=area.right+1&&r.top>=area.top&&r.bottom<=area.bottom});
        }"""), name
    assert loc(".map-current span").inner_text() == "137"
    assert stage.evaluate("""el=>{
      const path=el.querySelector('.map-route path');
      const bounds=path.getBBox();
      const tip=path.getPointAtLength(path.getTotalLength());
      const point=new DOMPoint(tip.x,tip.y).matrixTransform(path.getScreenCTM());
      const port=el.querySelector('.pm-port').getBoundingClientRect();
      return bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=el.clientWidth &&
        Math.hypot(port.left+port.width/2-point.x,port.top+port.height/2-point.y)<1;
    }""")
    loc(".map-code button").first.click()
    assert loc(".map-current span").inner_text() == "19"
    assert "lem:minmax" in loc(".map-current").inner_text()
    page.keyboard.press("Escape")
    loc(".map-reset").click()
    # Desktop captures remain available independently from the interactive map.
    for i, name in enumerate(["outline", "relations", "source"]):
        loc(".atlas-pick button").nth(i).click()
        loc("#open-still").click()
        loc("dialog img").evaluate("node=>node.decode()")
        expected = ["narrow-overview.png", "narrow-relations.png", "line-source.png"]
        file = loc("dialog img").evaluate("img=>img.currentSrc.split('/').pop()")
        assert file == (expected[i] if width <= 600 else f"line-{name}.png")
        if i < 2:
            page.keyboard.press("Escape")
    loc("dialog img").evaluate("node=>node.decode()")
    assert loc("dialog img").get_attribute("src").endswith("line-source.png")
    page.keyboard.press("ArrowLeft")
    assert loc("dialog img").get_attribute("src").endswith("relations.png")
    page.keyboard.press("Escape")
    assert not loc("dialog").is_visible()
    # Verify both edges and actual source targets against the fixture, not
    # merely a successful tab change. Request the text-only example first.
    def choose(subject):
        loc(f'[data-subject="{subject}"]').click()
        loc(f'.map-stage[data-paper="{subject}"] .pm-focus').wait_for()
        assert loc(".pm-lens").count() == 1

    def screenshot(name):
        loc("#open-still").click()
        loc("dialog img").evaluate("img=>img.decode()")
        assert loc("dialog img").get_attribute("src").endswith(name)
        page.keyboard.press("Escape")

    assert not page.evaluate("!!window.TeXlinePapers")
    choose("humanities")
    assert "园冶" in loc(".pm-focus").inner_text() and "计成" in loc(".pm-focus").inner_text()
    assert loc(".pm-connections path[data-pm-edge=cite]").count() >= 3
    assert not page.evaluate("performance.getEntriesByType('resource').some(r=>r.name.endsWith('plot0.webp'))")
    screenshot("garden-desktop.png")
    loc(".pm-node").filter(has_text="借景").first.click()
    loc(".pm-focus").click()
    assert "sec:borrow" in loc(".map-current").inner_text()
    loc(".map-code button").filter(has_text="leisure").first.click()
    assert "@book{leisure" in loc(".map-current").inner_text()
    assert "李渔" in loc(".pm-focus").inner_text()
    assert "garden.bib" in loc(".map-hint").inner_text()
    loc(".map-code button").filter(has_text="things").first.click()
    assert "文震亨" in loc(".pm-focus").inner_text()
    loc(".atlas-pick button").first.click()
    assert loc("[data-pm-spine]").count()
    loc(".atlas-pick button").last.click()
    assert "长物志" in loc(".map-current").inner_text()
    choose("ecology")
    assert stage.get_attribute("data-level") == "overview"
    assert loc(".pm-number").inner_text() == "33"
    assert loc(".pm-focus img").evaluate_all("async imgs=>{await Promise.all(imgs.map(i=>i.decode()));return imgs.map(i=>i.src.split('/').pop())}") == ["plot0.webp","plot1.webp"]
    screenshot("canopy-desktop.png")
    loc(".pm-node[data-kind=table]").first.click()
    assert loc(".pm-number").inner_text() == "13"
    assert loc(".pm-focus td").all_text_contents() == ["A","128","87.4","B","135","82.1","C","119","76.8"]
    loc(".pm-focus").click()
    assert r"\begin{table}" in loc(".map-current").inner_text()
    loc(".map-reset").click()
    loc(".pm-node").filter(has_text="Results").first.click()
    loc(".pm-node").filter(has_text="Biomass").first.click()
    loc(".pm-focus img").evaluate("img=>img.decode()")
    assert loc(".pm-focus img").get_attribute("src").endswith("biomass.webp")
    choose("humanities")
    assert "长物志" in loc(".map-current").inner_text()
    choose("ecology")
    assert loc(".pm-number").inner_text() == "42"
    choose("math")
    assert loc(".pm-number").inner_text() == "137"
    assert stage.get_attribute("data-level") == "source"
    assert loc('script[src$="map-papers.js"]').count() == 1
    loc(".windows button").nth(1).click()
    loc("dialog img").evaluate("node=>node.decode()")
    assert loc("dialog img").get_attribute("src").endswith("triple-pdf.png")
    page.keyboard.press("Escape")

    assert loc("mark[data-before]").count() == 2
    loc("#copy-table").click()
    assert page.evaluate("window.__copied") == loc("#table-code").text_content()
    assert "81.2" not in page.evaluate("window.__copied")
    loc("#load-table").click()
    submit = loc("#table-import button:not([type])")
    loc("#table-input").fill("x" * 12001)
    submit.click()
    assert loc("#table-limit").is_visible()
    loc("#table-input").fill(SAMPLE)
    submit.click()
    field = loc('input[aria-label="B1"]')
    field.fill("34")
    page.keyboard.press("Enter")
    assert page.evaluate("document.activeElement.ariaLabel") == "B2"
    loc("#copy-table").click()
    assert page.evaluate("window.__copied") == SAMPLE.replace("12", "34")
    loc("#undo-table").click()
    assert loc("#table-code").text_content() == SAMPLE
    loc("#redo-table").click()
    assert loc("#table-code").text_content() == SAMPLE.replace("12", "34")
    field.fill("1 & 5")
    assert not loc("#copy-table").is_enabled()
    loc("#sample-table").click()
    for step in ["pdf", "undo"]:
        loc(f'[data-step="{step}"]').click()
        assert loc("#story").get_attribute("data-scene") == step
    loc("[data-replay]").click()
    loc(".shot-stage").scroll_into_view_if_needed()
    page.wait_for_function("document.querySelector('.scene-art').children.length>0")
    for link in loc(".systems a").all():
        link.click()
        target = link.get_attribute("href")
        assert target != "#download" and page.url.endswith(target)
        assert loc(target + " [data-dl]").count() >= 1
    assert loc(".map-stage canvas").count() == 0
    assert not errors, errors
    print(f"PASS {width} {lang}")
    page.close()


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu"])
        try:
            verify(browser, 375, "zh")
            verify(browser, 1366, "en")
        finally:
            browser.close()
