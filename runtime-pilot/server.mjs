import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const defaultDataDir = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || root, 'ProjectFlow', 'RuntimePilot', 'data')
  : path.join(root, 'user-data');
const dataDir = process.env.PROJECTFLOW_DATA_DIR || defaultDataDir;
const dbPath = path.join(dataDir, 'pilot.sqlite');
const host = '127.0.0.1';
const port = Number(process.env.PROJECTFLOW_PORT || 4179);

fs.mkdirSync(dataDir, { recursive: true });
const SQL = await initSqlJs({ locateFile: () => path.join(root, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm') });
const db = fs.existsSync(dbPath) ? new SQL.Database(fs.readFileSync(dbPath)) : new SQL.Database();
db.run('PRAGMA foreign_keys = ON');
db.run('CREATE TABLE IF NOT EXISTS pilot_items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
function persist() {
  const temp = dbPath + '.tmp';
  fs.writeFileSync(temp, Buffer.from(db.export()));
  fs.renameSync(temp, dbPath);
}
if (!fs.existsSync(dbPath)) persist();

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
function safeRequest(req) {
  const hostHeader = req.headers.host || '';
  if (!new RegExp('^127\\.0\\.0\\.1(?::' + port + ')?$').test(hostHeader)) return false;
  const origin = req.headers.origin;
  return !origin || origin === `http://127.0.0.1:${port}`;
}
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 8192) throw new Error('Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}
function listItems() {
  const result = db.exec('SELECT id, title, created_at FROM pilot_items ORDER BY id DESC');
  return result[0] ? result[0].values.map(([id, title, created_at]) => ({ id, title, created_at })) : [];
}
const server = http.createServer(async (req, res) => {
  try {
    if (!safeRequest(req)) return send(res, 403, { error: 'Request origin rejected' });
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/api/health' && req.method === 'GET') {
      return send(res, 200, { ok: true, database: 'sqlite-wasm-file-backed', dataFile: path.basename(dbPath) });
    }
    if (url.pathname === '/api/items' && req.method === 'GET') return send(res, 200, { items: listItems() });
    if (url.pathname === '/api/items' && req.method === 'POST') {
      const body = await readBody(req);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title || title.length > 160) return send(res, 400, { error: 'Title must contain 1–160 characters' });
      db.run('INSERT INTO pilot_items(title) VALUES (?)', [title]);
      persist();
      return send(res, 201, { items: listItems() });
    }
    if (url.pathname.startsWith('/api/items/') && req.method === 'DELETE') {
      const id = Number(url.pathname.slice('/api/items/'.length));
      if (!Number.isSafeInteger(id) || id < 1) return send(res, 400, { error: 'Invalid item id' });
      db.run('DELETE FROM pilot_items WHERE id = ?', [id]);
      persist();
      return send(res, 200, { items: listItems() });
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
    const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(publicDir, requested);
    if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    }
    const ext = path.extname(file);
    const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.js' ? 'text/javascript; charset=utf-8' : 'application/octet-stream';
    return send(res, 200, fs.readFileSync(file), type);
  } catch (error) {
    return send(res, 400, { error: error instanceof Error ? error.message : 'Request failed' });
  }
});
server.listen(port, host, () => {
  console.log(`ProjectFlow runtime pilot: http://${host}:${port}`);
  console.log(`SQLite data: ${dbPath}`);
});
function stop() {
  server.close(() => { persist(); db.close(); process.exit(0); });
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
