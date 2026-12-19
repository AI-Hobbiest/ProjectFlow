import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

test('pilot server starts and persists records in a file-backed database', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectflow-pilot-'));
  const port = 43000 + Math.floor(Math.random() * 1000);
  const env = { ...process.env, PROJECTFLOW_DATA_DIR: dir, PROJECTFLOW_PORT: String(port) };
  const start = () => spawn(process.execPath, ['server.mjs'], { cwd: path.resolve('runtime-pilot'), env, stdio: 'ignore' });
  let child = start();
  const base = `http://127.0.0.1:${port}`;
  async function waitReady() {
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(base + '/api/health'); if (r.ok) return; } catch {}
      await delay(100);
    }
    throw new Error('Pilot server did not become ready');
  }
  try {
    await waitReady();
    let response = await fetch(base + '/api/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Persistence check' }) });
    assert.equal(response.status, 201);
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
    assert.ok(fs.existsSync(path.join(dir, 'pilot.sqlite')));
    child = start();
    await waitReady();
    response = await fetch(base + '/api/items');
    const data = await response.json();
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].title, 'Persistence check');
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
