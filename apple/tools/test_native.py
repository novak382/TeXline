"""Native companion protocol and preview regression suite. Requires websockets 13."""
from pathlib import Path
import hashlib, http.client, json, os, shutil, socket, subprocess, tempfile, time
from websockets.sync.client import connect
from websockets.exceptions import InvalidStatus

apple = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
    work = Path(tmp)
    project = work/'project'
    project.mkdir()
    shutil.copy2(apple/'sample/cycle.tex',project)
    shutil.copytree(apple/'Resources/dist',work/'dist')
    env = dict(os.environ,HOME=tmp,CFFIXED_USER_HOME=tmp,TMPDIR=tmp)
    subprocess.run(['xcrun','swiftc','-swift-version','6','-module-cache-path',os.getenv('SWIFT_MODULECACHE_PATH',tmp+'/cache'),
        'Shared/RpcProtocol.swift','Shared/AppVersion.swift','macOS/FileAndWatchService.swift',
        'macOS/TexEngineService.swift','macOS/NativeCompanionServer.swift','tools/NativeFixture.swift','-o',work/'host'],cwd=apple,check=True)
    with subprocess.Popen([work/'host',project/'cycle.tex','--control'],stdin=subprocess.PIPE,env=env,cwd=work) as proc:
        try:
            for _ in range(100):
                if (work/'fixture.json').exists(): break
                time.sleep(.1)
            data=json.loads((work/'fixture.json').read_text())
            port, token = data['port'],data['token']
            url=f'ws://127.0.0.1:{port}/ws?token={token}'
            result = subprocess.run(['node',apple.parent/'tools/test_rpc_contract_vectors.mjs','--ws-url',url,'--root',project],
                                    cwd=work,env=env,timeout=100)
            assert result.returncode==0
            def request_http(route, code, body=None, auth=token, **headers):
                conn=http.client.HTTPConnection('127.0.0.1',port,timeout=12)
                headers['Authorization']='Bearer '+auth
                conn.request('POST' if body else 'GET',route,body,headers,encode_chunked=bool(body and not isinstance(body,bytes)))
                res=conn.getresponse()
                assert res.status==code,(route,res.status)
                payload=res.read()
                conn.close()
                return payload
            version = json.loads((apple.parent / 'package.json').read_text())['version']
            health = json.loads(request_http('/api/health',200))
            assert health.get('data', health).get('version') == version, health
            assert request_http('/',200)
            request_http('/api/pdf?path=cycle.pdf',401,auth='wrong')
            request_http('/api/pdf?path=../../outside.pdf',403)
            request_http('/%2e%2e/fixture.json',403)
            pdf=next(project.rglob('*.pdf'))
            original=pdf.read_bytes()
            import urllib.parse
            query='?path='+urllib.parse.quote(str(pdf))
            assert request_http('/api/pdf'+query,200)==original
            assert request_http('/api/pdf'+query,206,Range='bytes=0-4')==b'%PDF-'
            content=original.replace(b'%%EOF',b'%'+b'x'*2097152+b'\n%%EOF')
            headers={'Content-Type':'application/pdf','X-TeXline-Source':hashlib.sha256(original).hexdigest(),
                     'X-TeXline-Content':hashlib.sha256(content).hexdigest()}
            request_http('/api/review'+query,201,content,**headers)
            request_http('/api/review/inbox?name=paper.pdf',201,(content[i:i+8191] for i in range(0,len(content),8191)),**headers)
            assert pdf.read_bytes()==original
            print('PASS HTTP static assets, auth, confinement, PDF range, fixed and chunked reviews')
            try:
                with connect(url,origin='https://invalid.example'): raise AssertionError('Origin')
            except InvalidStatus as e: assert e.response.status_code==403
            with connect(url) as ws:
                def rpc(method,**params):
                    msg=json.dumps(dict(id=1,method=method,params=params))
                    ws.send([msg[:8],msg[8:]])
                    while True:
                        r=json.loads(ws.recv(8))
                        if r.get('id')==1: return r['result']
                assert ws.ping().wait(3)
                assert rpc('app.init')['role']=='editor'
                prep=rpc('tex.preview.prepare',filePath='cycle.tex',engine='pdflatex',generation=1,preamble=r'\documentclass{article}')
                times=[]
                for rev in range(3):
                    start=time.perf_counter()
                    rpc('tex.preview.request',revision=rev+1,generation=1,preambleHash=prep['preambleHash'],source='$x^2$')
                    while True:
                        msg=json.loads(ws.recv(10))
                        if msg.get('event')=='tex.preview.done': break
                    assert msg['data']['outcome']=='ok'
                    assert Path(msg['data']['pdfPath']).read_bytes().startswith(b'%PDF-')
                    times.append(round((time.perf_counter()-start)*1000))
                rpc('tex.preview.release')
                print('PASS fragmented WebSocket, Origin, ping, real TeX preview ms', times)
                assert max(times[1:])<1000
            children = subprocess.run(['pgrep','-P',str(proc.pid)],capture_output=True,text=True)
            assert children.returncode==1, 'TeX child still running'
            proc.stdin.write(b"stop\n")
            proc.stdin.flush()
            for _ in range(50):
                with socket.socket() as probe:
                    if probe.connect_ex(('127.0.0.1',port))!=0: break
                time.sleep(.1)
            else: raise AssertionError('listener still active')
            assert proc.poll() is None, proc.returncode
            print('PASS stop sharing released port while host remained alive, no TeX children')
        finally:
            proc.terminate()
            proc.wait(5)
    with socket.socket() as probe: assert probe.connect_ex(('127.0.0.1',port))!=0
    print('PASS host exit releases port')
