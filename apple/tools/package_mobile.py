"""Create and rebuild the standalone iOS source archive. Requires PyYAML and XcodeGen."""
from pathlib import Path
import argparse, hashlib, json, subprocess, tempfile, zipfile
import yaml

apple = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('output', type=Path)
out = parser.parse_args().output.resolve()
out.mkdir(exist_ok=True, parents=True)
project = yaml.safe_load((apple/'project.yml').read_text())
scheme = 'TeXlineiPad'
for key in ('targets', 'schemes'):
    project[key] = {scheme: project[key][scheme]}
for key in ('configs', 'configFiles'):
    del project[key]['DirectRelease']
del project['options']['deploymentTarget']['macOS']
del project['settings']['base']['CURRENT_PROJECT_VERSION']
version = json.loads((apple.parent/'package.json').read_text())['version']
build = project['targets'][scheme]['settings']['base']['CURRENT_PROJECT_VERSION']
archive = out/f'TeXline-Remote-{version}-iOS-{build}-Source.zip'
guide = f"""# TeXline Remote {version} ({build})

For iOS or iPadOS 17 and later. Install full Xcode with the iOS SDK and XcodeGen.
From the extracted folder run

    cd apple
    xcodegen generate && open TeXlineApple.xcodeproj

Select TeXlineiPad, choose a simulator and run. For a physical device, select your own
team and unique bundle identifier in Signing & Capabilities before running.
The offline frontend is included. No npm or Node.js installation is needed.
See apple/Resources/LICENSE for the GNU Affero General Public License v3.0 only.
"""
with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    z.writestr("README.md", guide)
    z.writestr("apple/project.yml", yaml.safe_dump(project, allow_unicode=True, sort_keys=False))
    for base in ('Shared','iPadOS','Resources/dist','Resources/LICENSE','Config/Version.xcconfig'):
        d = apple/base
        for file in sorted(d.rglob('*')) if d.is_dir() else [d]:
            if file.is_symlink(): raise ValueError(file)
            if not file.is_file() or file.name in ('.DS_Store','Info.plist'): continue
            name = file.relative_to(apple.parent)
            if set(name.parts) & {'macOS','native','src','website','.git'}: raise ValueError(name)
            if file.suffix in ('.p12','.pem','.key','.mobileprovision','.map'): raise ValueError(name)
            if any(x in file.read_bytes() for x in (b'/Users/', b'BEGIN PRIVATE KEY', b'ghp_', b'github_pat_')):
                raise ValueError(name)
            z.write(file, name)
with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
    with zipfile.ZipFile(archive) as z:
        z.extractall(tmp)
        print(len(z.namelist()), 'entries')
    cwd = Path(tmp)/'apple'
    subprocess.run(['xcodegen','generate'],cwd=cwd,check=True)
    subprocess.run(['xcodebuild','-quiet','-project','TeXlineApple.xcodeproj','-scheme',scheme,
        '-destination','generic/platform=iOS Simulator','-configuration','Debug','-derivedDataPath','../DD',
        'CODE_SIGNING_ALLOWED=NO','build'],cwd=cwd,check=True)
(out/'SHA256SUMS').write_text(hashlib.sha256(archive.read_bytes()).hexdigest()+'  '+archive.name+'\n')
print('PASS standalone simulator build',archive.stat().st_size)
