"""Serve Board Lens on this Mac and expose its existing Stockfish engine."""
import argparse
import importlib.util
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import signal
from urllib.parse import urlsplit
from uuid import uuid4


SITE = Path(__file__).resolve().parent
MOVE = re.compile(r"[a-h][1-8][a-h][1-8][qrbn]?")
FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/demo.jpg": ("demo.jpg", "image/jpeg"),
    **{f"/{file}.js": (f"{file}.js", "text/javascript; charset=utf-8")
       for file in ("app", "position", "geometry", "templates", "screen-grid", "duolingo-model",
                    "vision-worker", "engine", "stockfish-worker", "pairing")},
}


def load_analyzer(path):
    spec = importlib.util.spec_from_file_location("board_lens_stockfish", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def handler_for(analyzer, engine, port, approved_origin, public_url):
    local_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    local_origins = {f"http://{host}" for host in local_hosts}
    allowed_origins = local_origins | ({approved_origin} if approved_origin else set())

    class BoardLensHandler(BaseHTTPRequestHandler):
        def authorized(self):
            return (self.headers.get("Host") in local_hosts
                    and self.headers.get("Origin") in {None, *allowed_origins})

        def send_response_body(self, status, body=None, mime=None):
            self.send_response(status)
            origin = self.headers.get("Origin")
            if origin in allowed_origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if body is not None:
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body is not None:
                self.wfile.write(body)

        def json(self, status, data):
            self.send_response_body(status, json.dumps(data).encode(), "application/json")

        def do_OPTIONS(self):
            path = urlsplit(self.path).path
            if (not self.authorized() or self.headers.get("Origin") not in allowed_origins
                    or path not in {"/api/status", "/api/analyze"}):
                self.send_response_body(403)
                return
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Vary", "Origin")
            self.end_headers()

        def do_GET(self):
            path = urlsplit(self.path).path
            if not self.authorized():
                self.send_response_body(403)
                return
            if path == "/api/status":
                self.json(200, {"app": "board-lens", "threads": analyzer.THREADS, "publicUrl": public_url})
                return
            asset = FILES.get(path)
            if not asset or not (SITE / asset[0]).is_file():
                self.send_response_body(404)
                return
            self.send_response_body(200, (SITE / asset[0]).read_bytes(), asset[1])

        def do_POST(self):
            if not self.authorized():
                self.send_response_body(403)
                return
            if urlsplit(self.path).path != "/api/analyze":
                self.send_response_body(404)
                return
            if self.headers.get_content_type() != "application/json":
                self.send_response_body(415)
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 512:
                    raise ValueError("Invalid request size.")
                data = json.loads(self.rfile.read(size))
                position = analyzer.position_command(data)
            except (AttributeError, TypeError, ValueError):
                self.json(400, {"error": "Invalid chess position."})
                return
            search = engine.claim(str(uuid4()))
            if search is None:
                self.json(409, {"error": "Stockfish is busy."})
                return
            try:
                best = None
                for line in engine.search(position, analyzer.THREADS, 220, 1, search):
                    if line.startswith("bestmove "):
                        best = line.split()[1]
                move = best if best and MOVE.fullmatch(best) else None
            except (OSError, RuntimeError, TimeoutError):
                self.json(503, {"error": "Stockfish is unavailable."})
            else:
                self.json(200, {"move": move})
            finally:
                engine.release()

    return BoardLensHandler


def main():
    default_analyzer = SITE.parent / "Local Next Chess Move" / "server.py"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--analyzer", type=Path, default=default_analyzer)
    parser.add_argument("--port", type=int, default=8785)
    parser.add_argument("--public-url", default="")
    args = parser.parse_args()
    if not args.analyzer.is_file():
        parser.error("Point --analyzer at the existing Local Next Chess Move server.py.")
    origin = None
    if args.public_url:
        url = urlsplit(args.public_url)
        if url.scheme != "https" or not url.hostname or not url.hostname.endswith(".github.io"):
            parser.error("--public-url must be an HTTPS GitHub Pages URL.")
        origin = f"{url.scheme}://{url.hostname}"
    analyzer = load_analyzer(args.analyzer.resolve())
    engine = analyzer.Stockfish()
    server = ThreadingHTTPServer(("127.0.0.1", args.port),
                                 handler_for(analyzer, engine, args.port, origin, args.public_url))
    signal.signal(signal.SIGTERM, lambda *_: exit(0))
    print(f"Board Lens listening at http://127.0.0.1:{args.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        engine.close()


if __name__ == "__main__":
    main()
