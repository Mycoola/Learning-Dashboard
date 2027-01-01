// Evidence-based judgement of one review-queue item against the catalog entry it may duplicate (pure; used by scripts/resolve-review.mjs).
import { titleKey, mainKey, editionOf, surnames, isbnOf } from './catalog-import.mjs';

const toks = (t) => new Set(titleKey(t).split(' ').filter((w) => w.length > 1));
const jacc = (a, b) => { const x = toks(a), y = toks(b), i = [...x].filter((t) => y.has(t)).length; return i / (x.size + y.size - i || 1); };

const collapse = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
const GROUP = /goalkicker|stack ?overflow/i;   // "Compiled from StackOverflow Documentation" and "GoalKicker.com" are the same publisher
const single = (a) => a && !/[,&;]|\band\b|et al/i.test(a); // exactly one named author (lists are often truncated, so they never support "different")
const sigTokens = (t) => titleKey(t).split(' ').filter((w) => w.length > 2 && !['the', 'and', 'for', 'with'].includes(w));
export function judge(c, m) { // c: queue item (candidate), m: catalog entry -> { decision?, recommendation, confidence, signals[] }
  const sA = surnames(c.author), sB = surnames(m.author), known = sA.length > 0 && sB.length > 0;
  const agree = known && (sA.some((s) => sB.includes(s) || (collapse(s).length >= 4 && collapse(m.author).includes(collapse(s)))) || sB.some((s) => collapse(s).length >= 4 && collapse(c.author).includes(collapse(s))) || (GROUP.test(c.author) && GROUP.test(m.author)));
  const eC = editionOf(c.title), eM = editionOf(m.title) ?? m.edition ?? null, edOk = eC === eM, edOneSided = (eC == null) !== (eM == null);
  const tEq = titleKey(c.title) === titleKey(m.title), mEq = mainKey(c.title) === mainKey(m.title), j = jacc(c.title, m.title);
  const sig = [`title ${tEq ? 'identical' : mEq ? 'same main title' : `${Math.round(j * 100)}% tokens`}`, `author ${known ? (agree ? 'agrees' : 'differs') : 'unknown on one side'}`, `edition ${eC ?? '-'} vs ${eM ?? '-'}${edOneSided ? ' (one side unknown)' : ''}`].filter(Boolean);
  const generic = sigTokens(tEq || !mEq ? c.title : mainKey(c.title)).length <= 2; // "Calculus", "Linear Algebra": many unrelated books share these titles
  if (agree && edOk && (tEq || mEq)) return { decision: 'merge', confidence: 'high', recommendation: 'merge', signals: sig };
  if (known && !agree && single(c.author) && single(m.author) && edOk && (tEq || mEq) && generic) return { decision: 'separate', confidence: 'high', recommendation: 'separate', signals: [...sig, 'generic title, one named author each, different people'] };
  if (agree && edOneSided && (tEq || mEq)) return { confidence: 'medium', recommendation: eC == null ? 'merge' : 'separate', signals: [...sig, eC == null ? 'candidate names no edition: likely the current one' : 'existing entry names no edition: may be another edition'] };
  if (agree) return { confidence: 'low', recommendation: 'keep both until checked', signals: [...sig, 'same author but different titles (series or companion book?)'] };
  if (!known && tEq && sigTokens(c.title).length >= 3 && edOk) return { confidence: 'medium', recommendation: 'merge', signals: [...sig, 'long distinctive title, author missing on one side'] };
  if (known && !agree) return { confidence: 'medium', recommendation: 'separate', signals: [...sig, 'authors differ (may be a truncated co-author list)'] };
  return { confidence: 'low', recommendation: 'keep both until checked', signals: sig };
}

