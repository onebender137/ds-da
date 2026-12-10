#!/usr/bin/env python3
"""DSDA dev server — static files from ~/ds-da + proxy /api/* to the board Worker.

Replaces `python3 -m http.server 8897` so cabinet pages on the dsda-dev tailnet
can reach the (staging) board Worker same-origin, exactly like prod where
ds-da.ca/api/* routes to the Worker. Usage:  python3 dev-server.py [port]
"""
import http.server
import socketserver
import os
import sys
import gzip
import re
import posixpath
import urllib.request
import urllib.error

ROOT = os.path.dirname(os.path.abspath(__file__))
API_TARGET = os.environ.get('DSDA_API_TARGET', 'http://127.0.0.1:8787')
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8897
HOST = sys.argv[2] if len(sys.argv) > 2 else '0.0.0.0'


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def _proxy(self):
        url = API_TARGET + self.path
        headers = {k: v for k, v in self.headers.items()
                   if k.lower() not in ('host', 'content-length', 'connection', 'accept-encoding')}
        # Ask the Worker for an identity (uncompressed) body: we forward the raw
        # bytes and drop content-encoding, so a gzip body would reach the browser
        # without the Content-Encoding header and fail to decode.
        headers['Accept-Encoding'] = 'identity'
        # Explicitly forward the auth + content headers on EVERY proxied /api
        # request (GET and POST alike). urllib.request.Request re-capitalises
        # header keys (Content-Type -> Content-type) and the board Worker's
        # /api auth reads Authorization/dsda-token, so re-set them from the
        # incoming request verbatim to guarantee they survive the round-trip.
        for _hk in ('Authorization', 'Content-Type', 'dsda-token'):
            _hv = self.headers.get(_hk)
            if _hv is not None:
                headers[_hk] = _hv
        # The local `wrangler dev` serves a WORKERS PREVIEW: it answers only for
        # the preview host, otherwise the edge returns "Invalid Workers Preview
        # configuration" (1031). Force that host ONLY when targeting the local
        # preview; a public workers.dev URL must keep its own Host or CF 403s.
        _host = os.environ.get('DSDA_API_HOST')
        if _host:
            headers['Host'] = _host
        body = None
        cl = self.headers.get('Content-Length')
        if cl:
            body = self.rfile.read(int(cl))
        req = urllib.request.Request(url, data=body, method=self.command, headers=headers)

        def _cors():
            # Fundy's in-app WebView can treat these as cross-origin; send full
            # CORS so same-origin AND cross-origin (incl. preflight + custom
            # Authorization/dsda-token headers) both work. Harmless if same-origin.
            self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin', '*'))
            self.send_header('Access-Control-Allow-Headers',
                             'Authorization, Content-Type, dsda-token, X-Requested-With')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
            self.send_header('Access-Control-Allow-Credentials', 'true')
            self.send_header('Vary', 'Origin')

        def _decompress(data, resp):
            # The Worker (miniflare) gzips JSON bodies; we drop content-encoding on
            # the way back, so decompress here to keep the browser happy.
            enc = (resp.headers.get('Content-Encoding') if hasattr(resp, 'headers') else '') or ''
            if 'gzip' in enc.lower():
                try:
                    return gzip.decompress(data)
                except Exception:
                    return data
            return data

        try:
            with urllib.request.urlopen(req, timeout=15) as up:
                data = _decompress(up.read(), up)
                self.send_response(up.status)
                for k, v in up.headers.items():
                    if k.lower() in ('transfer-encoding', 'connection', 'content-encoding',
                                     'access-control-allow-origin'):
                        continue
                    self.send_header(k, v)
                _cors()
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
        except urllib.error.HTTPError as e:
            data = _decompress(e.read(), e)
            self.send_response(e.code)
            for k, v in e.headers.items():
                if k.lower() in ('transfer-encoding', 'connection', 'content-encoding',
                                 'access-control-allow-origin'):
                    continue
                self.send_header(k, v)
            _cors()
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:
            msg = ('dev api proxy error: %s' % e).encode()
            self.send_response(502)
            self.send_header('Content-Type', 'text/plain')
            _cors()
            self.send_header('Content-Length', str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)

    def do_OPTIONS(self):
        # CORS preflight for /api/* from the WebView.
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin', '*'))
        self.send_header('Access-Control-Allow-Headers',
                         'Authorization, Content-Type, dsda-token, X-Requested-With')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Credentials', 'true')
        self.send_header('Access-Control-Max-Age', '86400')
        self.send_header('Vary', 'Origin')
        self.end_headers()

    def do_GET(self):
        if self.path.startswith('/api/'):
            return self._proxy()
        # Radio MP3s live in Cloudflare R2 (media.ds-da.ca) since 2026-12-10 —
        # they're out of the repo, so 302 them to R2. Without this the dev site
        # loses its radio the moment ~/ds-da pulls the radio-r2 branch.
        _mp3 = self.path.split('?')[0]
        if re.match(r'^/radio/stations/.+\.mp3$', _mp3):
            self.send_response(302)
            self.send_header('Location', 'https://media.ds-da.ca' + _mp3)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        # Inject the same-origin API base into HTML so every /api/* call — and
        # the `|| 'https://api.ds-da.ca'` fallbacks in account/index.html — hits
        # THIS dev server (-> staging), never prod. Runs before arcade-account.js.
        path = self.path.split('?')[0]
        is_html = path.lower().endswith('.html') or path in ('/', '/index.html')
        # A directory URL (e.g. /account/) serves index.html via the parent
        # handler; route it through _serve_html too so the API-base injection
        # lands (otherwise the page falls back to a dead local worker port).
        if not is_html and path.endswith('/'):
            import os as _os
            if _os.path.isfile(_os.path.join(ROOT, path.lstrip('/'), 'index.html')):
                is_html = True
        if is_html:
            return self._serve_html()
        return super().do_GET()

    def _serve_html(self):
        path = self.path.split('?')[0]
        if path in ('', '/'):
            path = '/index.html'
        fpath = posixpath.normpath(os.path.join(ROOT, path.lstrip('/')))
        try:
            with open(fpath, 'rb') as f:
                data = f.read()
        except (FileNotFoundError, IsADirectoryError):
            return super().do_GET()
        html = data.decode('utf-8', 'replace')
        inject = '<script>window.DSDA_API_BASE=location.origin;</script>'
        m = re.search(r'<head[^>]*>', html, re.IGNORECASE)
        html = (html[:m.end()] + inject + html[m.end():]) if m else (inject + html)
        out = html.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_POST(self):
        if self.path.startswith('/api/'):
            return self._proxy()
        return super().do_POST()

    def log_message(self, fmt, *args):
        import datetime
        ts = datetime.datetime.now().strftime('%H:%M:%S')
        print("[%s] [dev:%d] %s" % (ts, PORT, fmt % args), file=sys.stderr, flush=True)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == '__main__':
    print("DSDA dev server on %s:%d  (root=%s, /api -> %s)" % (HOST, PORT, ROOT, API_TARGET), flush=True)
    Server((HOST, PORT), Handler).serve_forever()
