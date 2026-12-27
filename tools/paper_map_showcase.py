"""Build a serverless, movable Paper Map gallery from a local gallery.json array.

python -B tools/paper_map_showcase.py PATH
Example row: {"id":"garden","title":"江南园林","field":"历史学","kind":"reference",
"level":"relations","lang":"zh","image":"garden.png","detail":"overview.png",
"source":"garden/main.tex","pdf":"garden/main.pdf","gif":"garden.gif"}
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
from urllib.parse import quote


IMAGES = {".png", ".webp", ".jpg", ".jpeg", ".gif", ".avif"}
KIND = {
    "document": "论文", "section": "章节", "figure": "插图", "table": "表格",
    "algorithm": "算法", "code": "代码", "footnote": "脚注", "equation": "公式",
    "theorem": "定理", "proof": "证明", "quote": "引文", "reference": "文献",
    "label": "标签", "object": "对象", "beamer": "幻灯片",
}
LEVEL = {"overview": "全文", "relations": "关系", "source": "源码", "windows": "多窗"}


def local_file(root, value, extensions):
    """Only explicit files beneath root may become local links or inline text."""
    if not isinstance(value, str) or not value or ":" in value or any(ord(c) < 32 for c in value):
        return None
    path = Path(value.replace("\\", "/"))
    if path.anchor or ".." in path.parts or path.suffix.lower() not in extensions:
        return None
    try:
        target = (root / path).resolve(strict=True)
        if target.is_relative_to(root) and target.is_file() and target.suffix.lower() in extensions:
            return target
    except (OSError, ValueError, RuntimeError):
        pass
    return None


def read_gallery(root):
    rows = json.loads((root / "gallery.json").read_text(encoding="utf-8-sig"))
    if not isinstance(rows, list):
        raise ValueError("gallery.json must contain a list")

    def url(target):
        return quote(target.relative_to(root).as_posix()) if target else None

    result, identities = [], set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid gallery item")
        image = url(local_file(root, row.get("image"), IMAGES))
        if not image:
            continue
        key = str(row["id"])
        if not key or key in identities:
            raise ValueError(f"Invalid or duplicate id {key!r}")
        identities.add(key)
        level = LEVEL.get(row.get("level"), "全景")
        frames = [{"url": image, "title": level}]
        detail = row.get("detail")
        for item in detail if isinstance(detail, list) else [detail]:
            path = item.get("image") if isinstance(item, dict) else item
            name = item.get("title") if isinstance(item, dict) else None
            src = url(local_file(root, path, IMAGES))
            if src and all(f["url"] != src for f in frames):
                label = "细节" if len(frames) == 1 else f"细节 {len(frames)}"
                frames.append({"url": src, "title": name or label})
        motion = url(local_file(root, row.get("gif"), {".gif"}))
        if motion and motion != image:
            frames.append({"url": motion, "title": "动画"})
        tex = local_file(root, row.get("source"), {".tex", ".bib", ".ltx", ".txt"})
        text = None
        if tex and tex.stat().st_size <= 160 * 1024:
            try:
                text = tex.read_text(encoding="utf-8-sig")
            except UnicodeDecodeError:
                pass
        kind = str(row.get("kind") or "object")
        result.append(dict(id=key, title=str(row.get("title") or key),
                           field=str(row.get("field") or "其他"), kind=KIND.get(kind, kind),
                           lang=row.get("lang"), description=row.get("description") or "",
                           pdf=url(local_file(root, row.get("pdf"), {".pdf"})),
                           source=url(tex), text=text, frames=frames,
                           thumb=url(local_file(root, row.get("thumb"), IMAGES)) or image))
    if not result:
        raise ValueError("No local screenshots in gallery.json")
    return result


PAGE = """<!doctype html>
<html lang="zh-Hans">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'sha256-@@HASH@@'; base-uri 'none'; form-action 'none'">
<title>Paper Map · TeXline</title>
<style>
*{box-sizing:border-box}
:root{--ink:#101318;--soft:#555f70;--blue:#205de0;--paper:#f7f8fa;--hair:#dee3ec}
body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif}
main{width:min(94%,1512px);margin:auto;padding:0 0 16px}
header,section,nav,footer,.group{display:flex;align-items:center;gap:16px}
header{height:60px}
h1,h2,p,figure{margin:0}
h1{font-size:19px;letter-spacing:-.65px;white-space:nowrap;margin-right:auto}
h1 span{font-weight:450;color:var(--soft);margin-right:12px}
h1::after{content:"";display:inline-block;width:.84em;height:2px;background:var(--blue);margin-left:2px;vertical-align:-.12em}
button,select,a{font:inherit;padding:0;cursor:pointer;background:none;border:none;text-decoration:none;color:var(--soft)}
button:hover,a:hover,select:hover,[aria-current=true]{color:var(--blue)}
button:disabled{opacity:.32;cursor:default}
:focus-visible{outline:2px solid var(--blue);outline-offset:3px;border-radius:3px}
select{max-width:165px;height:36px;text-overflow:ellipsis}
header nav{gap:2px}
header button{height:34px;width:34px;display:grid;place-items:center}
svg{width:20px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
#next svg{transform:rotate(180deg)}
#count{font:13px/1.6 Consolas,monospace;color:var(--soft);margin-inline:12px 8px;white-space:nowrap}
#count b{color:var(--blue)}
figure{display:grid;place-items:center;min-width:0}
#zoom{display:grid;place-items:center;max-width:100%;cursor:zoom-in;min-width:0}
#hero{display:block;width:auto;height:auto;max-width:100%;max-height:clamp(370px,calc(100svh - 230px),1000px);
  box-shadow:0 0 0 1px #152b4a0d,0 7px 28px #152b4a0c;border-radius:12px}
section{gap:10px 24px;margin:15px 0 9px;justify-content:space-between;flex-wrap:wrap}
#heading{flex:1 1 320px;min-width:0}
#field{font-size:12px;color:var(--blue);font-weight:500}
h2{font-size:clamp(18px,2vw,23px);line-height:1.33;margin-top:2px;font-weight:600;letter-spacing:-.02em;overflow-wrap:anywhere}
#description{color:var(--soft);margin-top:4px;font-size:13px;overflow-wrap:anywhere}
#description:empty,[hidden]{display:none!important}
footer,#frames{flex-wrap:wrap;gap:0 18px}
footer button,footer a{min-height:34px;display:grid;place-items:center;position:relative}
#frames [aria-current=true]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:var(--blue)}
#strip{overflow-x:auto;gap:12px;align-items:stretch;padding:6px 4px 9px;scrollbar-width:thin;scrollbar-color:#c9d0db transparent}
#strip button{flex:none;width:115px;border-bottom:2px solid transparent;text-align:left;font-size:12px;line-height:23px}
#strip button[aria-current=true]{border-color:var(--blue)}
#strip span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#strip img{display:block;width:100%;height:54px;object-fit:cover;border-radius:6px;border:1px solid var(--hair)}
#strip [aria-current=true] img{border-color:#86aaf8}
dialog{width:100%;height:100%;max-width:none;max-height:none;padding:0;border:none;background:#fff;color:inherit}
dialog[open]{display:flex;flex-direction:column}
dialog header{height:auto;padding:12px 3%;border-bottom:1px solid var(--hair);flex:none}
#dialogTitle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
dialog header button{width:auto;padding:0 6px}
#view{overflow:auto;flex:1}
#view img{display:block;margin:auto;max-width:none;cursor:zoom-out}
pre{font:14px/1.7 Consolas,"Microsoft YaHei",monospace;padding:20px 4%;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
@media(prefers-reduced-motion:no-preference){
  #hero.ready{animation:arrive .23s cubic-bezier(.22,.75,.3,1)}
  @keyframes arrive{from{opacity:.55;transform:translateY(3px)}}
  #strip button{transition:border-color .18s,color .18s}
}
@media(max-width:760px),(orientation:portrait){
  main{width:92%}header{height:auto;flex-wrap:wrap;gap:0;padding:10px 0}h1{font-size:17px}h1 span{margin-right:8px}
  #filters{order:3;width:100%;gap:14px;font-size:13px}select{max-width:46%}
  #count{font-size:12px;margin:0 4px}header button{width:30px}
  figure{height:auto;min-height:100px}#zoom{height:auto}#hero{border-radius:7px;max-height:60svh}
  section{margin:14px 0 6px}footer,#frames{gap:0 14px;font-size:13px}
  #strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(90px,1fr));max-height:42svh;overflow:auto}
  #strip button{width:auto;min-width:0}#strip img{height:auto;aspect-ratio:1.8}
}
@media(max-width:360px){h1 span{display:none}footer,#frames{gap:0 10px;font-size:12px}}
</style>
<main>
  <header>
    <h1><span>TeXline</span>Paper Map</h1>
    <div class="group" id="filters">
      <select id="discipline" aria-label="学科"></select>
      <select id="object" aria-label="对象"></select>
    </div>
    <nav aria-label="切换样稿">
      <span id="count"><b id="index"></b> / <span id="total"></span></span>
      <button id="prev" aria-label="上一篇" title="上一篇 ←"><svg viewBox="0 0 24 24"><path d="M20 12H4m7-7-7 7 7 7"/></svg></button>
      <button id="next" aria-label="下一篇" title="下一篇 →"><svg viewBox="0 0 24 24"><path d="M20 12H4m7-7-7 7 7 7"/></svg></button>
    </nav>
  </header>
  <figure><button id="zoom" aria-label="查看原图"><img id="hero" alt=""></button></figure>
  <section>
    <div id="heading" aria-live="polite"><div id="field"></div><h2 id="title"></h2><p id="description"></p></div>
    <footer>
      <nav id="frames" aria-label="切换画面"></nav>
      <button id="openImage">原图</button>
      <button id="read">源文件</button>
      <a id="file" target="_blank" rel="noopener noreferrer">源文件</a>
      <a id="pdf" target="_blank" rel="noopener noreferrer">PDF ↗</a>
    </footer>
  </section>
  <nav id="strip" aria-label="样稿"></nav>
</main>
<dialog id="viewer" aria-labelledby="dialogTitle">
  <header><strong id="dialogTitle"></strong><a id="download" download>下载源文件</a><button id="close">关闭</button></header>
  <div id="view"></div>
</dialog>
<script id="gallery" type="application/json">@@DATA@@</script>
<script>@@SCRIPT@@</script>
</html>
"""

SCRIPT = r"""'use strict';
const $ = id => document.getElementById(id);
const all = JSON.parse($('gallery').textContent);
const pad = n => String(n).padStart(2,'0');
let list, position, current;
function button(title, run) {
  const el = document.createElement('button');
  el.textContent = title;
  el.onclick = run;
  return el;
}
function selectOptions(el, items, label) {
  el.replaceChildren(new Option(label,''));
  for (const item of new Set(items)) el.add(new Option(item,item));
}
function showFrame(i) {
  const frame = current.frames[i], img = $('hero');
  img.alt = current.title + ' · ' + frame.title;
  img.classList.remove('ready');
  img.onload = () => img.classList.add('ready');
  img.src = frame.url;
  [...$('frames').children].forEach((b,j) => b.setAttribute('aria-current', i === j));
}
function show(index) {
  position = (index + list.length) % list.length;
  current = list[position];
  $('index').textContent = pad(position+1);
  $('total').textContent = pad(list.length);
  $('next').disabled = $('prev').disabled = list.length < 2;
  $('title').textContent = current.title;
  $('title').lang = current.lang === 'en' ? 'en' : 'zh-Hans';
  $('description').textContent = current.description;
  $('field').textContent = current.field + '  /  ' + current.kind;
  $('frames').replaceChildren(...current.frames.map((f,i) => button(f.title, () => showFrame(i))));
  $('frames').hidden = current.frames.length < 2;
  $('read').hidden = !current.text;
  for (const [id, path] of [['file',current.text ? null : current.source],['pdf',current.pdf]]) {
    $(id).hidden = !path;
    if (path) $(id).href = path;
    else $(id).removeAttribute('href');
  }
  showFrame(0);
  const rail = $('strip');
  [...rail.children].forEach((b,j) => b.setAttribute('aria-current',position === j));
  const thumb = rail.children[position];
  const railBox = rail.getBoundingClientRect(), thumbBox = thumb.getBoundingClientRect();
  const left = thumbBox.left - railBox.left;
  if (left < 0 || left + thumb.offsetWidth > rail.clientWidth) {
    rail.scrollLeft += left - (rail.clientWidth - thumb.offsetWidth) / 2;
  }
  if (thumbBox.top < railBox.top || thumbBox.bottom > railBox.bottom) {
    rail.scrollTop += thumbBox.top - railBox.top - (rail.clientHeight - thumb.offsetHeight) / 2;
  }
  const fragment = '#' + encodeURIComponent(current.id);
  if (location.hash !== fragment) location.replace(fragment);
}
function filter(resetKind, id) {
  const field = $('discipline').value;
  list = all.filter(item => !field || item.field === field);
  if (resetKind) selectOptions($('object'), list.map(item => item.kind),'全部对象');
  const kind = $('object').value;
  list = list.filter(item => !kind || item.kind === kind);
  $('strip').replaceChildren(...list.map((item,i) => {
    const b = button('', () => show(i)), img = new Image(), label = document.createElement('span');
    img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.src = item.thumb;
    const short = item.field.length + item.kind.length <= 5;
    label.textContent = pad(i+1) + '  ' + item.field + (short && !kind && item.kind !== item.field ? ' · ' + item.kind : '');
    b.title = item.title;
    b.setAttribute('aria-label', item.title);
    b.append(img,label);
    return b;
  }));
  show(Math.max(0, list.findIndex(item => item.id === id)));
}
function openViewer(code) {
  const el = document.createElement(code ? 'pre' : 'img');
  $('dialogTitle').textContent = code ? current.title : $('hero').alt;
  $('download').hidden = !code;
  if (code) {
    $('download').href = current.source;
    el.textContent = current.text;
  } else {
    el.alt = $('hero').alt;
    el.src = $('hero').src;
    el.onclick = () => $('viewer').close();
  }
  $('view').replaceChildren(el);
  $('viewer').showModal();
  $('view').scrollTo(0,0);
}
$('viewer').onclose = () => $('view').replaceChildren();
$('close').onclick = () => $('viewer').close();
$('read').onclick = () => openViewer(true);
$('zoom').onclick = $('openImage').onclick = () => openViewer(false);
$('discipline').onchange = () => filter(true);
$('object').onchange = () => filter(false);
$('prev').onclick = () => show(position-1);
$('next').onclick = () => show(position+1);
document.addEventListener('keydown', e => {
  if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing || $('viewer').open || e.target.closest('select')) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  const onStrip = $('strip').contains(document.activeElement);
  show(position + (e.key === 'ArrowLeft' ? -1 : 1));
  if (onStrip) $('strip').children[position].focus({preventScroll:true});
});
function navigate() {
  let id;
  try { id = decodeURIComponent(location.hash.slice(1)); } catch {}
  if (current && current.id === id) return;
  $('discipline').value = '';
  filter(true,id);
}
selectOptions($('discipline'),all.map(item => item.field),'全部学科');
window.addEventListener('hashchange',navigate);
navigate();"""


def build(directory):
    root = Path(directory).resolve(strict=True)
    items = read_gallery(root)
    # Insert untrusted data last. Never let a source snippet terminate the script element.
    data = json.dumps(items, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c")
    digest = base64.b64encode(hashlib.sha256(SCRIPT.encode()).digest()).decode()
    html = PAGE.replace("@@HASH@@", digest).replace("@@SCRIPT@@", SCRIPT).replace("@@DATA@@", data)
    (root / "index.html").write_bytes(html.encode("utf-8"))
    return len(items)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    print(f"{build(args.directory)} samples in {args.directory / 'index.html'}")
