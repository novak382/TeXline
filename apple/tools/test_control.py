"""Exercise the signed CLI against an isolated hidden editor using the production bridge."""
import select, base64, http.client, json, subprocess, time
from pathlib import Path


def exercise(binary, root, env, main, cli):
    marker = root/'finish'
    home = root/'home'
    originals = {'codex': ('.codex/config.toml', '# preserve\n[mcp_servers.other]\ncommand = "other"\n'),
                 'cursor': ('.cursor/mcp.json', '{"mcpServers":{"other":{"command":"other"}}}\n')}
    for path, data in originals.values():
        (home/path).parent.mkdir()
        (home/path).write_text(data)
    discovery = home/'Library/Application Support/TeXline/local-agent.json'
    before = main.read_bytes()
    env.update(TEXLINE_CONTROL_TEST='1')
    with subprocess.Popen([binary], cwd=root, env=env) as editor:
        try:
            deadline = time.monotonic()+55
            while not discovery.exists():
                assert editor.poll() is None and time.monotonic() < deadline, 'editor startup'
                time.sleep(.15)
            for key, (path, original) in originals.items():
                installed = (root/(key+'-true')).read_text()
                assert '--mcp' in installed and 'other' in installed
                assert (root/(key+'-true.bak')).read_text() == original
                assert (root/(key+'-false.bak')).read_text() == installed
                removed = (home/path).read_text()
                assert removed.strip() == original.strip() if key=='codex' else json.loads(removed)==json.loads(original)
            print('PASS client config, original entries and backups')
            assert discovery.stat().st_mode & 0o777 == 0o600
            info = json.loads(discovery.read_text())
            assert info['pid']==editor.pid
            def status(**headers):
                conn = http.client.HTTPConnection('127.0.0.1',info['port'],timeout=5)
                headers.setdefault('Authorization','Bearer '+info['token'])
                conn.request('POST','/rpc',json.dumps(dict(tool='get_structure',args=dict(file='../../outside.tex'))),headers)
                response = conn.getresponse()
                conn.close()
                return response.status
            assert status(Authorization='Bearer wrong') == 401
            assert status(Host='invalid.example') == status(Origin='https://invalid.example') == status() == 403
            print('PASS 0600, auth, Host, Origin and workspace')
            with subprocess.Popen([cli,'--mcp'],env=env,cwd=root,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as mcp:
                try:
                    def request(method, **params):
                        mcp.stdin.write(json.dumps(dict(jsonrpc='2.0', id=1, method=method, params=params))+'\n')
                        mcp.stdin.flush()
                        assert select.select([mcp.stdout],[],[],40)[0], method
                        return json.loads(mcp.stdout.readline())['result']
                    def call(name, **arguments):
                        result=request('tools/call',name=name,arguments=arguments)
                        blocks=result['content']
                        assert not result['isError'], blocks[0]['text'][:180]
                        print('PASS',name)
                        return blocks
                    assert request('initialize',protocolVersion='2024-11-05')['serverInfo']['version']
                    names = [tool['name'] for tool in request('tools/list')['tools']]
                    assert len(names) == 11 and names[-1] == 'get_paper_map'
                    call('get_workspace_state')
                    call('get_structure')
                    paper = json.loads(call('get_paper_map', view='outline')[0]['text'])
                    assert paper['inferred_included'] is False and paper['nodes'][0]['kind'] == 'document'
                    call('compile',engine='pdflatex')
                    png=base64.b64decode(call('inspect_pdf_region',line=3)[1]['data'],validate=True)
                    assert png.startswith(b'\x89PNG\r\n\x1a\n') and len(png)>100
                    result=call('propose_edit',hunks=[dict(old_text='A small calculation',new_text='A test calculation')])
                    assert json.loads(result[0]['text'])['mode']=='queued_for_review'
                    call('navigate',line=3)
                    assert main.read_bytes()==before
                finally:
                    mcp.stdin.close()
                    assert mcp.wait(10)==0
            assert json.loads(subprocess.check_output([cli,'ctl','state'],env=env,cwd=root,timeout=15))
            print('PASS ctl state, PNG, EOF and untouched source')
        finally:
            marker.touch()
            try: editor.wait(6)
            except subprocess.TimeoutExpired: editor.kill()
