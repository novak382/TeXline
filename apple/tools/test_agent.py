"""Test stream and cancellation without credentials or a third-party endpoint."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json, threading, tempfile, subprocess
from pathlib import Path

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        assert self.path == '/api/chat' and not self.headers.get('Authorization')
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"message":{"content":"OK"}}\n')
        self.wfile.flush()
        if request['model'] == 'cancel':
            threading.Event().wait(5)

apple = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as root, ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
    exe = Path(root)/"test"
    subprocess.run(["xcrun","swiftc","-swift-version","6","Shared/RpcProtocol.swift",
                    "macOS/AgentHTTP.swift","tools/AgentTests.swift","-o",exe], cwd=apple, check=True)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        subprocess.run([exe,str(server.server_port)],cwd=root,timeout=12,check=True)
    finally:
        server.shutdown()
