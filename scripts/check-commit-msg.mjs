#!/usr/bin/env node
// Checks a commit message / PR body against this repo's rules BEFORE running git: subject <= 72 characters, no attribution trailers
// (Co-Authored-By, "Generated with Claude Code"). A user-level hook denies the same things at commit time; this tells you first.
//   node scripts/check-commit-msg.mjs [--body] <file>   (--body: PR description, attribution check only)   or        printf '%s' "$MSG" | node scripts/check-commit-msg.mjs
// Also usable as a git hook: cp/link to .githooks/commit-msg (enable with `git config core.hooksPath .githooks`).
import { readFileSync } from 'node:fs';
export function problems(msg, { body = false } = {}) { // body: a PR description (markdown headings allowed, no subject limit)
  const lines = String(msg).split(/\r?\n/).filter((l) => body || !l.startsWith('#')), subject = (lines.find((l) => l.trim()) || '').trim(), out = [];
  if (!subject) out.push('empty message');
  if (!body && subject.length > 72 && !/^Merge /.test(subject)) out.push(`subject is ${subject.length} characters (max 72): move detail into the body`);
  if (lines.some((l) => /^\s*(co-authored-by:|(?:\u{1F916}\s*)?generated with \[?claude code)/iu.test(l))) out.push('remove Co-Authored-By / "Generated with Claude Code" lines');
  return out;
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const body = process.argv.includes('--body'), file = process.argv.slice(2).find((a) => !a.startsWith('--')), p = problems(file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8'), { body });
  if (p.length) { for (const x of p) console.error(`commit message: ${x}`); process.exit(1); } console.log('commit message OK');
}
