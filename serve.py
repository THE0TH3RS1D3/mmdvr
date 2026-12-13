#!/usr/bin/env python3
"""Tiny static server for MMD VR Walker.

  python serve.py            http://localhost:8000   (PC + Quest Link, or `adb reverse` for a standalone Quest)
  python serve.py --https    https://<your-pc-ip>:8443 (self-signed; accept the browser warning once on the Quest)
"""
import argparse, http.server, os, socket, ssl, subprocess, sys, tempfile

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1)); return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        s.close()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=None)
    ap.add_argument('--https', action='store_true')
    a = ap.parse_args()
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    port = a.port or (8443 if a.https else 8000)
    srv = http.server.ThreadingHTTPServer(('0.0.0.0', port), Handler)
    if a.https:
        d = tempfile.mkdtemp()
        cert, key = os.path.join(d, 'c.pem'), os.path.join(d, 'k.pem')
        try:
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
                            '-days', '30', '-subj', '/CN=mmd-vr', '-addext', f'subjectAltName=IP:{lan_ip()},DNS:localhost'],
                           check=True, capture_output=True)
        except (OSError, subprocess.CalledProcessError) as e:
            sys.exit('openssl is needed for --https (%s). Use http://localhost with adb reverse instead.' % e)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(cert, key)
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
        print(f'Open on the Quest browser:  https://{lan_ip()}:{port}   (accept the certificate warning)')
    else:
        print(f'Open  http://localhost:{port}  in Chrome/Edge (Quest Link) — or on the Quest after: adb reverse tcp:{port} tcp:{port}')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass

main()
