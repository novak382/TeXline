"""Check the unpacked Actions artifacts without launching applications or extracting ZIP entries."""
import hashlib
import json
from pathlib import Path
import plistlib
import re
import sys
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]


def require(value, message):
    if not value:
        raise ValueError(message)


def hashes(folder):
    files = []
    for manifest in folder.rglob('SHA256SUMS'):
        for line in manifest.read_text(encoding='utf-8').splitlines():
            digest, name = line.split('  ', 1)
            require(re.fullmatch(r'[A-Za-z0-9_.-]+', name), 'unexpected asset name')
            file = manifest.parent / name
            require(file.is_file() and not file.is_symlink(), f'missing {name}')
            with file.open('rb') as stream:
                require(hashlib.file_digest(stream, 'sha256').hexdigest() == digest, f'checksum mismatch {name}')
            print(digest, name)
            files.append(file)
    return files


def web(archive, prefix):
    require(len(archive.namelist()) == len(set(archive.namelist())), 'duplicate archive entry')
    require(archive.testzip() is None, 'ZIP integrity')
    content = {name[len(prefix):]: hashlib.sha256(archive.read(name)).hexdigest()
               for name in archive.namelist() if name.startswith(prefix) and not name.endswith('/')}
    require('index.html' in content and any(f.startswith('assets/mapWindow-') for f in content),
            'missing editor or Paper Map')
    return content


def main(folder):
    version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
    project = (ROOT / 'apple/project.yml').read_text(encoding='utf-8')
    builds = re.findall(r'^        CURRENT_PROJECT_VERSION: "(\d+)"', project, re.M)
    mac, mobile = builds
    files = hashes(folder)
    expected = [f'TeXline-{version}-macOS-{mac}-Preview.{ext}' for ext in ['zip', 'dmg']]
    expected.append(f'TeXline-Remote-{version}-iOS-{mobile}-Source.zip')
    require(sorted(f.name for f in files) == sorted(expected), 'incomplete or wrong preview set')
    with ZipFile(next(f for f in files if f.name == expected[0])) as z:
        prefix = 'TeXline.app/Contents/'
        info = plistlib.loads(z.read(prefix + 'Info.plist'))
        require(info['CFBundleShortVersionString'] == version and info['CFBundleVersion'] == mac, 'Mac version')
        desktop = web(z, prefix + 'Resources/dist/')
    with ZipFile(next(f for f in files if f.name == expected[2])) as z:
        spec = z.read('apple/project.yml').decode('utf-8')
        require(re.search(r"CURRENT_PROJECT_VERSION: ['\"]?" + mobile + r"['\"]?\s*$", spec, re.M), 'Mobile build')
        require('TARGETED_DEVICE_FAMILY: 1,2' in spec, 'missing device family')
        require(('MARKETING_VERSION = ' + version) in z.read('apple/Config/Version.xcconfig').decode().splitlines(),
                'Mobile version')
        for name in ['ReadingTrail.swift', 'PhoneReader.swift', 'iPadWorkspaceView.swift',
                     'en.lproj/Localizable.strings', 'zh-Hans.lproj/Localizable.strings']:
            require(z.getinfo('apple/iPadOS/' + name).file_size > 0, name)
        tablet = web(z, 'apple/Resources/dist/')
    require(desktop == tablet, 'Mac and mobile editor assets differ')
    print(f'PASS {version} Mac {mac} / Remote {mobile}, {len(desktop)} byte-identical web assets')


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve())
