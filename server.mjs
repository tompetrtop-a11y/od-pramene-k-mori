// Jednoduchý místní server pro složku docs/. Dostupný jen z tohoto počítače.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(import.meta.dirname, 'docs');
const port = Number(process.env.PORT) || 8123;
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.pbf': 'application/x-protobuf' };

http.createServer((req, res) => {
  let p;
  try { p = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname)); } catch { res.writeHead(400).end(); return; }
  if (p.endsWith(path.sep)) p += 'index.html';
  if (!p.startsWith(dir + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(p, (err, b) => {
    // prázdná dlaždice (moře) není chyba
    if (err) { res.writeHead(p.endsWith('.pbf') ? 204 : 404).end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(b);
  });
}).listen(port, '127.0.0.1', () => console.log(`Běží na http://localhost:${port}  (ukončení: Ctrl+C)`));
