// Workflow guards (commit message, branch start, catalog integrity), golden duplicate-decision cases, and the coverage parsers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { problems } from '../scripts/check-commit-msg.mjs';
import { judge } from '../src/review-judge.mjs';
import { parseMarkdown, candidatesFromFccBlocks, candidatesFromRoadmapTopics, applyReviewDecisions, validReplacement, normalizeUrls } from '../src/catalog-import.mjs';

const root = new URL('..', import.meta.url).pathname;

test('commit message check: 72-char subject and no attribution trailers', () => {
  assert.deepEqual(problems('Add thing\n\nbody text'), []);
  assert.equal(problems(`${'x'.repeat(73)}\n`).length, 1);
  assert.equal(problems('Add thing\n\nCo-Authored-By: Claude <n@a.com>').length, 1);
  assert.equal(problems('Add thing\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)').length, 1);
  assert.deepEqual(problems('## Summary\n- a very long first bullet '.padEnd(120, 'x'), { body: true }), []); assert.equal(problems('## Summary\n\nCo-' + 'Authored-By: C <c@d.e>', { body: true }).length, 1);
  assert.deepEqual(problems('Merge pull request #1 from a/b-very-long-branch-name-that-keeps-going-and-going-forever-and-ever'), []);
});
test('check-library passes on the committed catalog (integrity, references, queue drift)', () => {
  const out = execFileSync('node', ['scripts/check-library.mjs'], { cwd: root, encoding: 'utf8' }); assert.match(out, /: OK/);
});
test('start-branch.sh carries uncommitted edits to the new branch and never restores files', () => {
  const sh = (c, cwd) => execSync(c, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), base = mkdtempSync(join(tmpdir(), 'sb-')), remote = join(base, 'remote.git'), work = join(base, 'work');
  sh(`git init -q --bare -b main ${remote} && git clone -q ${remote} ${work}`, base);
  sh('git config user.email t@t && git config user.name t && git checkout -q -b main', work); writeFileSync(join(work, 'f.txt'), 'v1\n'); sh('git add f.txt && git commit -q -m init && git push -q -u origin main', work);
  writeFileSync(join(work, 'g.txt'), 'g1\n'); sh('git add g.txt && git commit -q -m g && git push -q origin main', work);
  sh('git checkout -q -b old', work); writeFileSync(join(work, 'f.txt'), 'old-committed\n'); sh('git commit -qam old', work);
  writeFileSync(join(work, 'g.txt'), 'uncommitted-edit\n');                                   // work in progress on a file the two branches agree on
  sh(`sh ${join(root, 'scripts/start-branch.sh')} next`, work);
  assert.equal(sh('git branch --show-current', work).trim(), 'next'); assert.equal(readFileSync(join(work, 'g.txt'), 'utf8'), 'uncommitted-edit\n'); // edit carried, not restored over
  assert.equal(readFileSync(join(work, 'f.txt'), 'utf8'), 'v1\n'); assert.match(sh('git log --oneline -1', work), /g$/m);                      // branched from origin/main, not from `old`
  // a conflicting edit is refused by git, and nothing is overwritten
  sh('git checkout -q old', work); writeFileSync(join(work, 'f.txt'), 'precious\n');
  assert.throws(() => sh(`sh ${join(root, 'scripts/start-branch.sh')} other`, work)); assert.equal(readFileSync(join(work, 'f.txt'), 'utf8'), 'precious\n'); assert.equal(sh('git branch --show-current', work).trim(), 'old');
});

// Golden duplicate-decision cases: the rules the project must never break (decision undefined = stays pending for a human).
const C = (o) => ({ author: '', url: null, type: 'book', lang: undefined, sourceName: 'x/y', path: 'R.md', formats: [], ...o });
const M = (o) => ({ id: 'm', author: '', url: null, type: 'book', source: { name: 'a/b', path: 'R.md' }, formats: [], ...o });
const golden = [
  ['series members stay distinct (numbers)', C({ title: 'Microsoft Technologies 2', sourceName: 'a/b', url: 'https://a.example/2' }), M({ title: 'Microsoft Technologies 1', url: 'https://a.example/1' }), 'separate'],
  ['series books by one author are not auto-merged', C({ title: 'Think Java: How to Think Like a Computer Scientist', author: 'Allen B. Downey', url: 'https://x.example/j' }), M({ title: 'How to Think Like a Computer Scientist', author: 'Peter Wentworth, Allen B. Downey', url: 'https://y.example/t' }), undefined],
  ['different Wikipedia articles are different resources', C({ title: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/A' }), M({ title: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/B' }), 'separate'],
  ['a translation is its own resource', C({ title: 'Machine Learning', lang: 'vi', url: 'https://vi.example/ml' }), M({ title: 'Machine Learning', url: 'https://en.example/ml' }), 'separate'],
  ['same author/title/edition merges (name variants)', C({ title: 'Cracking the Coding Interview', author: 'Gayle Laakmann Mc Dowell', url: 'https://a.example/c' }), M({ title: 'Cracking the Coding Interview', author: 'Gayle Laakmann McDowell', url: 'https://b.example/c' }), 'merge'],
  ['different editions are not merged', C({ title: 'Algorithms, 4th Edition', author: 'Sedgewick', url: 'https://a.example/4' }), M({ title: 'Algorithms (3rd ed.)', author: 'Sedgewick', url: 'https://b.example/3' }), undefined],
  ['co-author lists never prove "different book"', C({ title: 'Kafka: The Definitive Guide', author: 'Gwen Shapira', url: 'https://a.example/k' }), M({ title: 'Kafka, The definitive Guide', author: 'Neha Narkhede', url: 'https://b.example/k' }), undefined],
  ['a course and a book with the same title stay separate', C({ title: 'Database Systems', type: 'course', url: 'https://a.example/c' }), M({ title: 'Database Systems', type: 'book', url: 'https://b.example/c' }), 'separate'],
  ['the same list naming both with different URLs keeps both', C({ title: 'HTML Tutorial', sourceName: 'a/b', url: 'https://a.example/h' }), M({ title: 'HTML Tutorial', url: 'https://b.example/h' }), 'separate'],
  ['generic title, different single authors: different books', C({ title: 'Calculus', author: 'Kenneth Iverson', url: 'https://a.example/c' }), M({ title: 'Calculus', author: 'Gilbert Strang', url: 'https://b.example/c' }), 'separate'],
  ['identical title on one site with no author conflict merges', C({ title: 'OpenIntro Statistics', url: 'https://www.openintro.org/book/os/' }), M({ title: 'OpenIntro Statistics', author: 'David Diez', url: 'https://openintro.org/stat/' }), 'merge'],
  ['identical generic title, unknown authors, different sites: a human decides', C({ title: 'Assignments', url: 'https://a.example/x' }), M({ title: 'Assignments', url: 'https://b.example/y', source: { name: 'z/z', path: 'R.md' } }), undefined],
];
for (const [name, c, m, want] of golden) test(`golden: ${name}`, () => { const v = judge(c, m); assert.equal(v.decision, want, `${name}: got ${v.decision} (${v.explanation})`); assert.ok(v.confidence && v.explanation); });

test('parsers: heading items, section filter, item cap, fCC blocks, roadmap topic links', () => {
  const md = '## Intro\n- [Skip me](https://a.example/skip)\n## Books\n- [One](https://a.example/1)\n- [Two](https://a.example/2)\n- [Three](https://a.example/3)\n';
  assert.deepEqual(parseMarkdown(md, { repo: 'o/r', path: 'R.md', includeHeadingPattern: 'book', maxItems: 2 }).candidates.map((c) => c.title), ['One', 'Two']);
  const h = parseMarkdown('# L\n#### [Title A](https://a.example/a)\n#### Title B [[Amazon]](https://a.example/b)\n', { repo: 'o/r', path: 'R.md', headingLinks: true }).candidates; assert.deepEqual(h.map((c) => c.title), ['Title A', 'Title B']);
  const fcc = candidatesFromFccBlocks([{ slug: 'responsive-web-design', blocks: ['learn-html', 'missing'] }], new Set(['learn-html']), { repo: 'o/r' }); assert.equal(fcc.length, 1); assert.match(fcc[0].url, /blocks\/learn-html$/); assert.equal(fcc[0].type, 'course');
  const rm = candidatesFromRoadmapTopics([{ path: 'roadmaps/frontend/content/accessibility@x.md', text: '- [@article@A1](https://a.example/1)\n- [@video@V1](https://v.example/1)\n- [@official@O1](https://o.example/1)\n' }], { repo: 'o/r', roadmap: 'frontend', title: 'Frontend', category: 'Web & Angular', max: 2 });
  assert.deepEqual(rm.map((c) => [c.title, c.type]), [['A1', 'tutorial'], ['V1', 'talk']]); assert.equal(rm[0].headingPath[1], 'Accessibility');
});
test('review decisions apply to flagged entries even when no candidate produces them; merge refused with progress', () => {
  const mkE = (id, o = {}) => ({ id, title: id, source: { name: 'o/r', url: 'u', path: 'R.md', commit: '1' }, formats: [], ...o });
  const books = [mkE('a', { url: 'https://a.example/a' }), mkE('b', { url: 'https://b.example/b', possibleDuplicateOf: ['a'], formats: ['pdf'] }), mkE('c', { url: 'https://c.example/c', possibleDuplicateOf: ['a'] })];
  const items = [{ key: 'b.example/b', decision: 'merge' }, { key: 'c.example/c', decision: 'separate' }];
  assert.deepEqual(applyReviewDecisions(books, items, { hasProgress: (id) => id === 'b' }), { separated: 1, merged: 0, blocked: 1 }); assert.equal(books.length, 3); assert.equal(books.find((x) => x.id === 'c').possibleDuplicateOf, undefined);
  assert.deepEqual(applyReviewDecisions(books, items), { separated: 0, merged: 1, blocked: 0 }); assert.equal(books.length, 2); assert.ok(books[0].altUrls.includes('https://b.example/b') && books[0].alsoFrom.length === 1 && books[0].formats.includes('pdf'));
});

test('URLs: balanced parentheses survive parsing; only same-resource replacements are valid; cleanup is idempotent', () => {
  const r = parseMarkdown('* [Wikipedia](https://en.wikipedia.org/wiki/Load_balancing_(computing)) - text [x](https://b.example/y)\n', { repo: 'o/r', path: 'R.md' }).candidates[0];
  assert.equal(r.url, 'https://en.wikipedia.org/wiki/Load_balancing_(computing)'); assert.deepEqual(r.altUrls, ['https://b.example/y']);
  assert.ok(validReplacement('http://a.example/x.pdf', 'https://www.a.example/x.pdf'));                                   // scheme/www variant of the same resource
  assert.ok(!validReplacement('https://en.wikipedia.org/wiki/A_(b', 'https://en.wikipedia.org/wiki/Domain_Name_System')); // same site, different page: NOT a replacement
  assert.ok(!validReplacement('https://old.example/a', 'https://other.example/a', 'repeat DNS failure'));
  assert.ok(validReplacement('https://old.example/a', 'https://new.example/b', 'source list o/r/README.md now links here'));
  const mkB = (o) => ({ id: 'x', title: 'X', source: { name: 'o/r', url: 'u', path: 'R.md' }, ...o });
  const books = [mkB({ url: 'https://en.wikipedia.org/wiki/Cache_(computing' }), mkB({ id: 'y', url: 'https://en.wikipedia.org/wiki/Domain_Name_System', urlRepair: { from: 'https://en.wikipedia.org/wiki/Load_(computing', how: 'repeat 429', at: 't' }, altUrls: ['https://en.wikipedia.org/wiki/Load_(computing'] })];
  const first = normalizeUrls(books, 't'); assert.deepEqual(first, { reverted: 1, parens: 2 });
  assert.equal(books[0].url, 'https://en.wikipedia.org/wiki/Cache_(computing)'); assert.ok(books[0].altUrls.includes('https://en.wikipedia.org/wiki/Cache_(computing'));
  assert.equal(books[1].url, 'https://en.wikipedia.org/wiki/Load_(computing)');                                           // wrong repair reverted, then parenthesis restored
  const snapshot = JSON.stringify(books); assert.deepEqual(normalizeUrls(books, 't'), { reverted: 0, parens: 0 }); assert.equal(JSON.stringify(books), snapshot);
});
