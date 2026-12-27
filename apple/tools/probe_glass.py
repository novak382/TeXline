"""Capture only the disposable glass probe window or simulator, never the desktop."""
import json, os, platform, plistlib, shutil, signal, subprocess as sp, sys, tempfile, time
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

root = Path(__file__).resolve().parents[1]
mobile = sys.argv[1] == 'ipad'
out = Path('evidence') / sys.argv[1]
out.mkdir(exist_ok=True, parents=True)
out = out.resolve()
ident = 'dev.texline.disposable.glass'
def sim(*args):
    return sp.check_output(['xcrun', 'simctl', *args], text=True, timeout=330 if args[0]=='bootstatus' else 180).strip()

def wait(flag):
    end = time.monotonic()+135
    while not flag():
        if time.monotonic() > end: raise TimeoutError("probe handshake")
        time.sleep(.18)

def capture(folder, device=None):
    state = folder/'state'
    movie = None
    try:
        for name in ['control', 'red', 'blue', 'closed','PASS']:
            wait(lambda:state.exists() and state.read_text().startswith((name,'FAIL')))
            assert state.read_text() == name, state.read_text()
            if name == 'PASS': break
            dst = out/(name+'.png')
            shutil.copy2(folder/(name+'-web.png'),out)
            if device:
                sim('io',device,'screenshot',dst)
                if name=='control':
                    movie=sp.Popen(['xcrun','simctl','io',device,'recordVideo','--codec=h264',out/'probe.mov'])
                    time.sleep(1.6)
            else:
                number = str(int((folder/'window').read_text()))
                sp.run(['screencapture','-x','-o','-l',number,dst],check=True, timeout=20)
            (folder/name).touch()
    finally:
        if movie:
            movie.send_signal(signal.SIGINT)
            movie.wait(timeout=60)
    display=(folder/'display').read_text()
    print(display)
    backend=(folder/'backend').read_text()
    print('backend',backend, 'PASS hit testing and release')
    def region(name):
        img=Image.open(out/(name+'.png')).convert('RGB')
        x,y=img.width//2,img.height//2
        return img.crop((x-94,y-31,x-34,y+31))
    diff=lambda a,b:sum(ImageStat.Stat(ImageChops.difference(a,b)).mean)/3
    control,red,blue,closed=map(region,['control','red','blue','closed'])
    values=dict(effect=diff(control,red),live=diff(red,blue),removed=diff(blue,closed))
    print(values)
    # Require that swapping the red and blue halves also reverses the colour
    # bias inside the pane. An arbitrary change in luminance cannot pass.
    def warmth(region):
        r, _, b = ImageStat.Stat(region).mean
        return r-b
    values.update(redBias=warmth(red), blueBias=warmth(blue))
    print('live background red-blue channel differences', values['redBias'], values['blueBias'])
    web = [region(name+'-web') for name in ['control','red','blue','closed']]
    values['recapture'] = max(diff(web[0],web[1]),diff(web[2],web[3]))
    print('unmodified WebKit ink delta',values['recapture'])
    (out/'probe.json').write_text(json.dumps(dict(backend=backend,display=display,**values)))
    assert values['recapture'] < 1, 'native host leaked into WebKit foreground'
    assert backend=='glassEffect' and min(values[k] for k in ['effect','live','removed'])>4 and values['redBias']>0>values['blueBias'], 'check the compositor captures'

with tempfile.TemporaryDirectory() as tmp:
    tmp=Path(tmp)
    sdk='iphonesimulator' if mobile else 'macosx'
    target=platform.machine()+'-apple-'+('ios17.0-simulator' if mobile else 'macosx14.0')
    app=tmp/'Probe.app'
    app.mkdir()
    binary=app/'Probe'
    args=['xcrun','--sdk',sdk,'swiftc','-swift-version','6','-parse-as-library','-target',target,'-sdk',
          sp.check_output(['xcrun','--sdk',sdk,'--show-sdk-path'],text=True).strip()]
    sp.run([*args,root/'Shared/LiquidGlassSurface.swift',root/'Shared/RpcProtocol.swift',root/'Shared/PaperMotion.swift',
            root/'Shared/PaperSurface.swift',root/'Shared/PaperSurfaceBridge.swift',root/'tools/GlassProbe.swift','-o',binary],check=True)
    if mobile:
        (app/'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=ident,CFBundleName='Probe',
            CFBundleExecutable='Probe',CFBundleShortVersionString='1.0',CFBundleVersion='1',CFBundlePackageType='APPL',
            UIDeviceFamily=[2],MinimumOSVersion='17.0',UILaunchScreen={},CFBundleSupportedPlatforms=['iPhoneSimulator'])))
        sp.run(['codesign','--sign','-','--force',app],check=True)
        data=json.loads(sim('list','-j'))
        rt=next(r for r in reversed(data['runtimes']) if r['isAvailable'] and r['name'].startswith('iOS 26'))
        i=next(d for d in rt['supportedDeviceTypes'] if d['name'].startswith('iPad Pro 13'))
        device=sim('create','TeXline-Glass-Probe',i['identifier'],rt['identifier'])
        try:
            sim('boot',device)
            sim('bootstatus',device,'-b')
            sim('install',device,app)
            folder=Path(sim('get_app_container',device,ident,'data'))/'Documents'
            sim('launch',device,ident)
            capture(folder,device)
        finally:
            try: sim('shutdown',device)
            finally: sim('delete',device)
    else:
        with sp.Popen([binary],cwd=tmp) as proc:
            try: capture(tmp)
            finally:
                if proc.poll() is None: proc.terminate()
