"""A stand-in for GitHub Pages on penpaper0878.github.io, served on 127.0.0.1.

  /My-Writings/...  the project site, served from DEPLOYED: a copy of the
                    repository as GitHub Pages last built it (tests change it
                    to simulate a deploy, so it can lag behind the fake API).
                    Missing files get the project's own 404.html.
  anything else     the user site (the redirect repository) and its 404.html.

Like GitHub: Cache-Control max-age=600, ETag + If-None-Match -> 304.

state.json (re-read on every request):
  projectDown  true -> every /My-Writings/ path answers GitHub's
               "There isn't a GitHub Pages site here" (what happened in Nov 2026)
  userSite     false -> the user site does not exist either
"""
import hashlib, json, mimetypes, os, sys, time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlsplit, unquote

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.environ.get('SIM_STATE') or os.path.join(HERE, 'state.json')
PORT, DEPLOYED, USER_SITE = int(sys.argv[1]), sys.argv[2], sys.argv[3]
PROJECT = 'My-Writings'
NO_SITE = (b"<!DOCTYPE html><html><head><title>Site not found &middot; GitHub Pages</title></head>"
           b"<body><div><h1>404</h1><p><strong>There isn't a GitHub Pages site here.</strong></p>"
           b"</div></body></html>")


def state():
    try:
        return json.load(open(STATE))
    except Exception:
        return {}


def resolve(root, rel):
    root = os.path.realpath(root)
    path = os.path.realpath(os.path.join(root, rel))
    if path != root and not path.startswith(root + os.sep):
        return None
    if os.path.isdir(path):
        if rel and not rel.endswith('/'):
            return 'redirect'
        path = os.path.join(path, 'index.html')
    return path if os.path.isfile(path) else None


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def send(self, code, body, ctype='text/html; charset=utf-8', extra=None):
        etag = '"' + hashlib.md5(body).hexdigest() + '"'
        if code == 200 and self.headers.get('If-None-Match') == etag:
            code, body = 304, b''
        self.send_response(code)
        if code != 304:
            self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'max-age=600')
        self.send_header('ETag', etag)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def serve(self, root, rel, not_found):
        hit = resolve(root, rel)
        if hit == 'redirect':
            return self.send(301, b'', extra={'Location': urlsplit(self.path).path + '/'})
        if not hit:
            return not_found()
        ctype = mimetypes.guess_type(hit)[0] or 'application/octet-stream'
        if ctype.startswith('text/') or ctype.endswith(('javascript', 'json')):
            ctype += '; charset=utf-8'
        return self.send(200, open(hit, 'rb').read(), ctype)

    def file_404(self, root):
        page = os.path.join(root, '404.html')
        if os.path.isfile(page):
            return self.send(404, open(page, 'rb').read())
        return self.send(404, b'<h1>404</h1><p>File not found</p>')

    def do_GET(self):
        st = state()
        path = unquote(urlsplit(self.path).path)
        parts = path.split('/')
        if len(parts) > 1 and parts[1] == PROJECT:
            if st.get('projectDown'):
                return self.send(404, NO_SITE)
            if st.get('slowContentMs') and path.endswith('/data/content.json'):
                time.sleep(st['slowContentMs'] / 1000.0)   # a phone on weak mobile data
            if len(parts) == 2:
                return self.send(301, b'', extra={'Location': path + '/'})
            return self.serve(DEPLOYED, '/'.join(parts[2:]), lambda: self.file_404(DEPLOYED))
        if st.get('userSite', True) is False:
            return self.send(404, NO_SITE)
        return self.serve(USER_SITE, path.lstrip('/'), lambda: self.file_404(USER_SITE))

    do_HEAD = do_GET


server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
if len(sys.argv) > 5:                       # cert, key: serve HTTPS as penpaper0878.github.io
    import ssl
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(sys.argv[4], sys.argv[5])
    server.socket = tls.wrap_socket(server.socket, server_side=True)
server.serve_forever()
