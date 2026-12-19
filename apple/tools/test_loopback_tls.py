"""Offline reverse proxy contract test. Does not install a CA or use a tailnet."""
import argparse
import asyncio
import base64
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
from urllib.parse import urlsplit, parse_qs

NAME = "writer.example.ts.net"
LOCAL = "127.0.0.1"

async def test(app, folder):
    # TeXline uses Swift Network.framework in-process. Exercise the proxy
    # contract with the repository protocol baseline. MacSmoke covers the app.
    assert not (app / "Contents/Helpers/TeXlineRuntime").exists()
    assert not (app / "Contents/Resources/companion").exists()
    entry = Path(__file__).resolve().parents[1] / "companion/windows.mjs"
    doc = folder / "paper.tex"
    doc.write_text("Synthetic fixture")
    (folder / "paper.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    tls = folder.parent / "tls"
    tls.mkdir()
    (tls / "openssl.cnf").write_text(f"[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN={NAME}\n[ext]\nsubjectAltName=DNS:{NAME}\n")
    subprocess.run(["/usr/bin/openssl","req","-newkey","rsa:2048","-x509","-nodes","-days","1",
                    "-config","openssl.cnf","-keyout","key.pem","-out","cert.pem"],
                   cwd=tls, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(tls / "cert.pem", tls / "key.pem")
    client = ssl.create_default_context(cafile=str(tls / "cert.pem"))
    proc = await asyncio.create_subprocess_exec(shutil.which("node") or "node", "--jitless", entry, cwd=folder,
        env={"PATH":"/usr/bin:/bin","HOME":str(folder.parent)}, stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        proc.stdin.write((json.dumps(dict(op="start", host=LOCAL, file=str(doc))) + "\n").encode())
        msg = json.loads(await proc.stdout.readline())
        if msg.get("event") != "ready":
            raise RuntimeError("Check availability of the loopback port")
        qr = parse_qs(urlsplit(msg["uri"]).query)
        assert qr["host"] == [LOCAL] and qr["port"] == ["17921"] and qr["tls"] == ["0"]
        port = msg["port"]
        token = qr["token"][0]

        async def proxy(reader, writer):
            # Test only the request and upgrade boundary. Never forward a different Host.
            try:
                req = await reader.readuntil(b"\r\n\r\n")
                if req.split(b"\r\n")[1] != ("Host: " + authority).encode():
                    writer.write(b"HTTP/1.1 421 Misdirected Request\r\n\r\n")
                else:
                    incoming, upstream = await asyncio.open_connection(LOCAL, port)
                    try:
                        upstream.write(req)
                        head = await incoming.readuntil(b"\r\n\r\n")
                        writer.write(head)
                        if head.startswith(b"HTTP/1.1 200"):
                            writer.write(await incoming.read())
                    finally:
                        upstream.close()
                await writer.drain()
            finally:
                writer.close()

        async with await asyncio.start_server(proxy, LOCAL, 0, ssl=server) as listener:
            public_port = listener.sockets[0].getsockname()[1]
            authority = f"{NAME}:{public_port}"

            async def request(host=authority, credential=token, ws=False, sni=NAME):
                r, w = await asyncio.open_connection(LOCAL, public_port, ssl=client, server_hostname=sni)
                try:
                    key = base64.b64encode(os.urandom(16)).decode()
                    upgrade = f"Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
                    path = "/ws" if ws else "/api/pdf?path=paper.pdf"
                    headers = upgrade if ws else "Connection: close\r\n"
                    w.write(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {credential}\r\n{headers}\r\n".encode())
                    return await r.read()
                finally:
                    w.close()

            assert (await request()).endswith(b"%PDF-1.4\n%%EOF\n")
            assert (await request(ws=True)).startswith(b"HTTP/1.1 101")
            assert (await request(host=NAME)).startswith(b"HTTP/1.1 421")
            assert (await request(host="elsewhere.example",ws=True)).startswith(b"HTTP/1.1 421")
            for ws in [True, False]:
                assert b"401" in (await request(credential="invalid",ws=ws)).splitlines()[0]
            try:
                await request(sni="wrong.example")
                raise AssertionError("Accepted incorrect TLS name")
            except ssl.SSLCertVerificationError:
                pass
            print("PASS isolated HTTPS PDF, WSS upgrade, Host/port, invalid credentials and certificate name")
    finally:
        proc.stdin.close()
        try:
            await asyncio.wait_for(proc.wait(), 5)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            raise
    try:
        _, writer = await asyncio.open_connection(LOCAL,port)
        writer.close()
        raise AssertionError("Still listening after stop")
    except ConnectionRefusedError:
        print("PASS private channel close stopped the reference listener")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp).resolve() / "Project"
        folder.mkdir()
        asyncio.run(asyncio.wait_for(test(args.app.resolve(),folder),30))
