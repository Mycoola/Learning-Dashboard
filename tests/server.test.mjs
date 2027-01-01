import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, loadTracks } from '../src/server.mjs';

const base = mkdtempSync(join(tmpdir(), 'learn-'));
mkdirSync(join(base, 'egm', 'lessons'), { recursive: true });
writeFileSync(join(base, 'egm', 'MISSION.md'), '# Mission: Demo\n');
writeFileSync(join(base, 'egm', 'lessons', '0001-a.html'), '<title>Lesson A</title>');

test('loadTracks reads mission title and lessons', () => {
  const [t] = loadTracks(base);
  assert.equal(t.title, 'Demo'); assert.equal(t.lessons[0].title, 'Lesson A');
});
test('serves api, static files, blocks traversal', async () => {
  const s = createApp(base).listen(0); const port = s.address().port, get = (p) => fetch(`http://127.0.0.1:${port}${p}`);
  try {
    assert.equal((await get('/api/tracks')).status, 200);
    assert.equal((await get('/')).status, 200);
    assert.equal((await get('/api/file/egm/lessons/0001-a.html')).status, 200);
    assert.equal((await get('/api/file/egm/lessons/nope.html')).status, 404);
    assert.equal((await get('/..%2fpackage.json')).status, 404);
  } finally { s.close(); }
});
