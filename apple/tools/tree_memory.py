"""Finite hosted tests only. No process inspection ships in TeXline."""
from pathlib import Path
import ctypes as c
import json
import os
import statistics
import subprocess as sp
import sys
import time

MIB = 1024 * 1024


def classify(rows, root, earlier, group, owner):
    """Include descendants and individually attributed XPC services only."""
    tree = {root}
    while True:
        found = {pid for pid, (parent, _, _) in rows.items() if parent in tree} - tree
        if not found:
            break
        tree.update(found)
    reasons = {p: 'child' for p in tree if p in rows}
    if root in reasons:
        reasons[root] = 'host'
    unassigned = []
    coal = group(root)
    for pid, (_, _, name) in rows.items():
        if pid in reasons or pid in earlier or 'webkit' not in name.lower():
            continue
        if owner(pid) == root:
            reasons[pid] = 'responsible'
        elif coal and group(pid) == coal:
            reasons[pid] = 'coalition'
        else:
            unassigned.append(pid)
    return reasons, unassigned


def census():
    ps = sp.check_output(['/bin/ps', '-axo', 'pid=,ppid=,rss=,comm='], text=True, errors='replace')
    result = {}
    for line in ps.splitlines():
        vals = line.strip().split(None, 3)
        if len(vals) == 4 and all(x.isdigit() for x in vals[:3]):
            pid, pp, rss = map(int,vals[:3])
            result[pid] = (pp,rss*1024,Path(vals[3]).name)
    return result


def sample(binary, root, env):
    assert sys.platform == 'darwin' and env.get('RUNNER_ENVIRONMENT') == 'github-hosted'
    lib = c.CDLL('/usr/lib/libSystem.B.dylib')
    responsible = getattr(lib, 'responsibility_get_pid_responsible_for_pid', lambda pid: -1)

    def group(pid):
        # XNU proc_info_private.h PROC_PIDCOALITIONINFO. No assumption on
        # unsupported systems: report unresolved helpers separately.
        coalitions = (c.c_uint64 * 8)()
        n = lib.proc_pidinfo(pid,20,0,coalitions,c.sizeof(coalitions))
        return coalitions[0] if n >= 8 else 0

    def info(pid, relation):
        # XNU sys/resource.h rusage_info_v0: 16 byte UUID + ten uint64s
        raw = (c.c_uint64 * 12)()
        ok = lib.proc_pid_rusage(pid,0,c.byref(raw)) == 0
        pp, rss, name = rows[pid]
        return dict(pid=pid,ppid=pp,name=name,attribution=relation,
                    footprint=raw[9] if ok else None,resident=raw[8] if ok else rss,
                    start=raw[10] if ok else None)

    samples = []
    folder = Path(env['TEXLINE_SHOTS'])
    earlier = set(census())
    start = time.monotonic()
    log = root/'smoke.log'
    phase, lines = 'launch', []
    with sp.Popen([binary],cwd=root,env=env) as app:
        try:
            while app.poll() is None:
                now = time.monotonic()
                if now-start > 200:
                    raise TimeoutError('isolated footprint fixture')
                if log.exists():
                    lines = log.read_text().splitlines()
                    phase = next((s[5:] for s in reversed(lines) if s.startswith('TREE ')),phase)
                rows = census()
                tracked, unknown = classify(rows,app.pid,earlier,group,responsible)
                if app.pid in tracked:
                    samples.append(dict(seconds=round(now-start,3),phase=phase,
                        processes=[info(pid,reason) for pid,reason in sorted(tracked.items())],
                        unassigned=[info(pid,'unassigned') for pid in unknown]))
                time.sleep(.055 if phase in ('compile','previewTex') else .14)
        finally:
            if app.poll() is None:
                app.kill()
                app.wait()
            (folder/'samples.json').write_text(json.dumps(samples))
            if log.exists():
                lines=log.read_text().splitlines()
                (folder/'observations.txt').write_text('\n'.join(s for s in lines if
                    s.startswith(('FRAMES ','COMPILE ','TREE ','FAIL','PASS '))))
            report(samples)
        if app.returncode or 'TREE finished' not in lines:
            raise RuntimeError('incomplete test, partial measurements saved')
        included = {p['name'] for s in samples for p in s['processes']}
        if not any('WebContent' in n for n in included) or not any('GPU' in n for n in included):
            raise RuntimeError('WebKit attribution incomplete, inspect unassigned helpers')
        if not any('tex' in n.lower() and 'texline' not in n.lower() for n in included):
            raise RuntimeError('no TeX processes observed')
        def contents(phase):
            return [{p['pid'] for p in row['processes'] if 'WebContent' in p['name']}
                    for row in samples if row['phase'] == phase]
        active = contents('threeWindows')
        idle = contents('idleEnd')
        if not active or len(active[-1]) < 3 or not idle:
            raise RuntimeError('missing window process coverage')
        if env.get('TEXLINE_EXPECT_RELEASE') == '1':
            editor = contents('editor')[-1]
            if len(editor) != 1 or not editor.issubset(active[-1]) or any(pids != editor for pids in idle):
                raise RuntimeError('auxiliary window processes still active or editor restarted')
            print('PASS three active WebContent processes, only the original editor remains after closure')


def total(sample, field='footprint'):
    vals = [p[field] for p in sample['processes']]
    return sum(vals)/MIB if None not in vals else None


def report(samples):
    print('Tree memory MiB: last 5 samples median / simultaneous sample peak / resident peak')
    for phase in dict.fromkeys(s['phase'] for s in samples):
        rows = [s for s in samples if s['phase']==phase]
        fps = [total(s) for s in rows if total(s) is not None]
        high = max(rows,key=lambda s:total(s) or 0)
        desc = ','.join('%s=%s' % (p['name'], round(p['footprint']/MIB,1) if p['footprint'] is not None else '?')
                        for p in high['processes'])
        print('TREE-MIB',phase,len(rows),len(fps),
              round(statistics.median(fps[-5:]),2) if fps else '?',round(max(fps),2) if fps else '?',
              round(max(total(s,'resident') for s in rows),2),desc)
    print('UNASSIGNED new WebKit processes excluded:',sorted({(p['pid'],p['name']) for s in samples for p in s['unassigned']}))


if __name__ == '__main__':
    if len(sys.argv)>1:
        report(json.loads(Path(sys.argv[1]).read_text()))
    else:
        rows={1:(0,0,'launchd'),2:(1,0,'host'),3:(2,0,'parent'),4:(3,0,'tex'),
              5:(1,0,'WebKit.GPU'),6:(1,0,'WebKit.WebContent'),7:(1,0,'WebKit.Networking'),8:(1,0,'WebKit.old')}
        reasons,unknown=classify(rows,2,{1,8},lambda p:77 if p in (2,5,8) else 0,lambda p:2 if p==6 else 1)
        assert reasons=={2:'host',3:'child',4:'child',5:'coalition',6:'responsible'} and unknown==[7]
        assert total({'processes':[{'footprint':MIB},{'footprint':None}]}) is None
        print('PASS descendant closure, launchd helper ownership, old and unrelated processes excluded, missing metrics')
