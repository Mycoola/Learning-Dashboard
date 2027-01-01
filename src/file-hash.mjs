// Hashes of LOCAL files only (never used to download anything). `blob` is the git blob SHA-1, identical to the sha GitHub's tree API
// lists for a file, so a local copy can be matched to a repo-hosted catalog entry without downloading the repo's copy.
import { createHash } from 'node:crypto';
import { createReadStream, statSync, readdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export function hashFile(path) {
  const size = statSync(path).size, s256 = createHash('sha256'), s1 = createHash('sha1').update(`blob ${size}\0`);
  return new Promise((ok, fail) => createReadStream(path).on('data', (d) => { s256.update(d); s1.update(d); }).on('error', fail).on('end', () => ok({ sha256: s256.digest('hex'), blob: s1.digest('hex'), size })));
}
export function hashFileSync(path) {
  const buf = readFileSync(path);
  return { sha256: createHash('sha256').update(buf).digest('hex'), blob: createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex'), size: buf.length };
}

// Index of the private books dir: name -> { sha256, blob, size }. Persisted in books/.hash-cache.json (gitignored with the books),
// recomputed only for files whose size/mtime changed. Returns a Map.
export function localHashIndex(booksDir) {
  const cachePath = join(booksDir, '.hash-cache.json'); let cache = {}; try { cache = JSON.parse(readFileSync(cachePath, 'utf8')); } catch { /* none yet */ }
  const out = new Map(), next = {}; let dirty = false;
  for (const e of readdirSync(booksDir, { withFileTypes: true })) {
    if (!e.isFile() || e.name.startsWith('.')) continue;
    const st = statSync(join(booksDir, e.name)), c = cache[e.name];
    const h = c && c.size === st.size && c.mtime === st.mtimeMs ? c : { ...hashFileSync(join(booksDir, e.name)), mtime: st.mtimeMs };
    if (h !== c) dirty = true; next[e.name] = h; out.set(e.name, h);
  }
  if (dirty || Object.keys(cache).length !== out.size) { const t = `${cachePath}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(next)); renameSync(t, cachePath); }
  return out;
}
