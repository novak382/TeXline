import os,json,sys,shutil,argparse
from pathlib import Path
from types import SimpleNamespace
import verify_reader_plus as qa
parser=argparse.ArgumentParser(description="Only use lab fixtures and the matching verify_reader_plus ink export")
for name in ('release','fixture','annotated','links','output'):
    parser.add_argument(name,type=Path)
parser.add_argument('--cases',default='edit,ask,narrow,links')
parser.add_argument('--term',default='spectral')
parser.add_argument('--pdfium',type=Path,required=True)
args=parser.parse_args()
cases=args.cases.split(',')
qa.check(set(cases)<={'edit','ask','narrow','links'},'invalid tests')
dest=args.output.resolve()
stage=args.release.resolve(strict=True)
qa.check(not dest.is_relative_to(stage),'use independent lab')
dest.mkdir(exist_ok=False)
app=dest/'app'
view=app/'dist'
shutil.copytree(stage/'dist',view)
shutil.copyfile(stage/'WebView2Loader.dll',app/'WebView2Loader.dll')
exe=stage/'TeXline.exe'
if not exe.is_file():exe=stage/'TeXline-v2.exe'
shutil.copyfile(exe,app/'TeXline.exe')
html=view/'reader.html'
html.write_text(html.read_text('utf8').replace('</body>', '<script type="module" src="./verify.js"></script></body>'),'utf8')
js=Path('tools/verify_reader_plus.js').read_text('utf8')
extra=Path(__file__).with_suffix('.js').read_text('utf8')
js=js.replace('async function verify() {',extra+'\nasync function verify() {').replace('default:await organize();','default:await runExtra();')
os.environ['TEXLINE_READER_TEST_OUTPUT']='1'
probe=qa.PdfProbe(args.pdfium.resolve(strict=True))
summary={'exe':qa.digest(app/'TeXline.exe'),'cases':{}}
try:
 for test in args.cases.split(','):
    folder=dest/test
    folder.mkdir()
    src=args.annotated if test=='edit' else args.links if test=='links' else args.fixture
    pdf=folder/'Fixture.pdf'
    shutil.copyfile(src,pdf)
    before=qa.digest(src)
    cfg=dict(test=test,term=args.term,record=False,lang='zh',prune=False)
    (view/'verify.js').write_text('const config='+json.dumps(cfg)+';\n'+js,'utf8')
    print('RUN',test,flush=True)
    try:
        qa.launch(app,pdf,folder,SimpleNamespace(lang='zh',width=620 if test=='narrow' else 0,timeout=42))
        ui=json.loads((folder/'ui.json').read_text('utf8'))
        qa.check(ui['ok'],ui.get('error','JS fail'))
        if test=='edit':
            original=probe.read(pdf.read_bytes(),check_ink=True)
            altered=qa.exported(folder,'*-annotated.pdf')
            output=probe.read(altered.read_bytes())
            kinds=original[0][2].copy();kinds.remove(3)
            qa.check(output==[(original[0][0],original[0][1],kinds)]+original[1:],'different text, rotation, or annotations')
            data=altered.read_bytes();doc=probe.open(data,len(data),None)
            page=probe.page(doc,0)
            try:
                values=[]
                for j in range(probe.annotations(page)):
                    item=probe.annot(page,j)
                    if probe.subtype(item)==1:
                        buf=qa.c.create_string_buffer(512)
                        n=probe.contents(item,b'Contents',buf,len(buf))
                        values.append(buf.raw[:n-2].decode("utf-16le"))
                    probe.end_annot(item)
                qa.check(values==['Edited · 已复核'],'missing edited note')
            finally:
                probe.end(page);probe.close(doc)
        print('PASS',test,flush=True)
        summary['cases'][test]='PASS'
    except Exception as e:
        print('FAIL',test,e,flush=True)
        summary['cases'][test]=str(e)
    finally:
        qa.check(qa.digest(src)==before==qa.digest(pdf),'changed fixture')
        (dest/'summary.json').write_text(json.dumps(summary,indent=2),'utf8')
finally:probe.destroy()
sys.exit(0 if all(s=='PASS' for s in summary['cases'].values()) else 1)
