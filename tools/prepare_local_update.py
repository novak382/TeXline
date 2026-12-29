"""Stage a pinned local upgrade. Does not install, stop processes or change user data."""
import argparse
import json
import re
from pathlib import Path
from windows_release import ROOT, build_info, digest, require, verify


def stage(args):
    verify(args.release, args.manifest, args.pin)
    info = build_info(args.release)
    require(info == json.loads(args.manifest.read_bytes()), "Build does not match manifest")
    require(digest(args.previous) == args.previous_pin.lower(), "Unexpected installed baseline")
    before = json.loads(args.previous.read_bytes().decode('utf-8-sig'))["after"]
    for key, value in before.items():
        require(key and not Path(key).drive and not Path(key).is_absolute() and '..' not in Path(key).parts
                and not any(c in key for c in '*?:\\') and re.fullmatch('[a-fA-F0-9]{64}',value),
                'Unsafe previous entry')
    files=info['files']
    require(before['WebView2Loader.dll'].lower()==files['WebView2Loader.dll'],'Loader needs a separate update')
    after={k:v for k,v in before.items() if not k.startswith('dist/')}
    after.update({k:v for k,v in files.items() if k.startswith('dist/')})
    after["TeXline.exe"]=files["TeXline-v2.exe"]
    # Render the previously rehearsed two-part exchange with immutable pins.
    template=(ROOT/"tools/update_reader17.ps1").read_text("utf8")
    dest=args.output.resolve()
    dest.mkdir(parents=True,exist_ok=False)
    plan=dest/'transition.json'
    plan.write_text(json.dumps({'before':before,'after':after},sort_keys=True,indent=2),encoding='utf8',newline='\n')
    version=info['version']
    require(re.fullmatch(r'\d+\.\d+\.\d+',version),'Invalid version')
    key=version+'-'+info['source'][:12]
    script=template.replace('2.3.3 local UI transition',version+' local build transition')
    script=script.replace('TeXline-Backup-Reader17','TeXline-Backup-'+key).replace('update_reader17.ps1','update.ps1')
    script,count=re.subn(r"(?m)^\$pin = '[a-f0-9]{64}'$", "$pin = '"+digest(plan)+"'",script)
    require(count==1 and 'TeXline-Backup-'+key in script,'Installer template changed')
    (dest/'update.ps1').write_text(script,encoding='utf8',newline='\n')
    for key, sha in files.items():
        if key=='WebView2Loader.dll':continue
        dst=dest/('TeXline.exe' if key=='TeXline-v2.exe' else key)
        dst.parent.mkdir(exist_ok=True,parents=True)
        with dst.open('xb') as target:
            target.write((args.release/key).read_bytes())
        require(digest(dst)==sha,'Candidate changed '+key)
    print('Staged',len(before),'->',len(after),'transition',digest(plan),'script',digest(dest/'update.ps1'))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('release','manifest','previous','output'):
        parser.add_argument(name,type=Path)
    parser.add_argument('--pin',required=True)
    parser.add_argument('--previous-pin',required=True)
    stage(parser.parse_args())
