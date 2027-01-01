// Evidence-based judgement of one review-queue item against the catalog entry it may duplicate (pure; used by scripts/resolve-review.mjs).
// judge(c, m) -> { decision?: 'merge'|'separate', confidence: 'high'|'medium'|'low', recommendation, signals[], explanation }
//   c = the candidate: { title, author, url, type, lang, sourceName, path, formats }   m = the existing catalog entry.
// A `decision` is returned ONLY when the evidence is strong; everything else stays a recommendation for a human.
import { titleKey, mainKey, editionOf, surnames, canonUrl } from './catalog-import.mjs';

const toks = (t) => new Set(titleKey(t).split(' ').filter((w) => w.length > 1));
const jacc = (a, b) => { const x = toks(a), y = toks(b), i = [...x].filter((t) => y.has(t)).length; return i / (x.size + y.size - i || 1); };
const collapse = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
const GROUP = /goalkicker|stack ?overflow/i;   // "Compiled from StackOverflow Documentation" and "GoalKicker.com" are the same publisher
const single = (a) => a && !/[,&;]|\band\b|et al/i.test(a); // exactly one named author (lists are often truncated, so they never support "different")
const sigTokens = (t) => titleKey(t).split(' ').filter((w) => w.length > 2 && !['the', 'and', 'for', 'with'].includes(w));
// Sites that host many unrelated resources: two different URLs on them are different resources, whatever their titles say.
const MANY = /(^|\.)(wikipedia\.org|wikibooks\.org|youtube\.com|youtu\.be|vimeo\.com|medium\.com|dev\.to|github\.com|gitlab\.com|coursera\.org|udemy\.com|edx\.org|udacity\.com|khanacademy\.org|amazon\.[a-z.]+|goodreads\.com|stackoverflow\.com|stackexchange\.com|leanpub\.com|archive\.org|arxiv\.org|docs\.google\.com|drive\.google\.com|slideshare\.net|scribd\.com|ocw\.mit\.edu|freecodecamp\.org|baeldung\.com|geeksforgeeks\.org|w3schools\.com|tutorialspoint\.com|javatpoint\.com|oreilly\.com|packtpub\.com|springer\.com|acm\.org|ieee\.org)$/i;
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const regDomain = (h) => { const p = (h || '').split('.'); return p.length > 2 && /^(co|com|org|ac|gov|edu)$/.test(p[p.length - 2]) ? p.slice(-3).join('.') : p.slice(-2).join('.'); };
const digitsOnlyDiffer = (a, b) => { const sa = titleKey(a), sb = titleKey(b); return sa !== sb && sa.replace(/\d+|\b[ivx]+\b/g, '#') === sb.replace(/\d+|\b[ivx]+\b/g, '#') && sa.replace(/[^\d]/g, '') !== sb.replace(/[^\d]/g, ''); };
const NONBOOK = new Set(['course', 'roadmap', 'talk', 'exercise', 'reference']);

export function judge(c, m) {
  const sA = surnames(c.author), sB = surnames(m.author), known = sA.length > 0 && sB.length > 0;
  const agree = known && (sA.some((s) => sB.includes(s) || (collapse(s).length >= 4 && collapse(m.author).includes(collapse(s)))) || sB.some((s) => collapse(s).length >= 4 && collapse(c.author).includes(collapse(s))) || (GROUP.test(c.author) && GROUP.test(m.author)));
  const eC = editionOf(c.title), eM = editionOf(m.title) ?? m.edition ?? null, edOk = eC === eM, edOneSided = (eC == null) !== (eM == null);
  const tEq = titleKey(c.title) === titleKey(m.title), mEq = mainKey(c.title) === mainKey(m.title), j = jacc(c.title, m.title);
  const hC = hostOf(c.url), hM = hostOf(m.url), sameUrl = c.url && m.url && canonUrl(c.url) === canonUrl(m.url);
  const sig = [`title ${tEq ? 'identical' : mEq ? 'same main title' : `${Math.round(j * 100)}% tokens`}`, `author ${known ? (agree ? 'agrees' : 'differs') : 'unknown on one side'}`, `edition ${eC ?? '-'} vs ${eM ?? '-'}${edOneSided ? ' (one side unknown)' : ''}`];
  const out = (decision, confidence, recommendation, why) => ({ ...(decision ? { decision } : {}), confidence, recommendation, signals: [...sig, why], explanation: why });
  const generic = sigTokens(tEq || !mEq ? c.title : mainKey(c.title)).length <= 2; // "Calculus", "Linear Algebra": many unrelated books share these titles
  const cLang = c.lang || 'en', mLang = m.language || 'en', cType = c.type || 'book', mType = m.type || 'book';

  if (cLang !== mLang) return out('separate', 'high', 'separate', `different languages (${cLang} vs ${mLang}): a translation is its own resource`);
  if (agree && edOk && (tEq || mEq)) return out('merge', 'high', 'merge', 'same author(s), same title and edition');
  if (!sameUrl && hC && hC === hM && MANY.test(hC)) return out('separate', 'high', 'separate', `different pages on ${hC}, a site that hosts many unrelated resources`);
  if (c.sourceName && c.sourceName === (m.source && m.source.name) && !sameUrl && !(c.formats && m.formats && c.formats.length && m.formats.length && c.formats.join() !== m.formats.join()) && !agree) return out('separate', 'high', 'separate', 'the same source list names both as distinct entries with different URLs');
  if (digitsOnlyDiffer(c.title, m.title)) return out('separate', 'high', 'separate', 'titles differ only by number or volume (series members)');
  if (cType !== mType && (NONBOOK.has(cType) || NONBOOK.has(mType)) && !sameUrl) return out('separate', 'high', 'separate', `different resource types (${cType} vs ${mType})`);
  if (tEq && sigTokens(c.title).length >= 2 && hC && hM && regDomain(hC) === regDomain(hM) && !MANY.test(hC) && cType === mType && edOk && !(known && !agree)) return out('merge', 'high', 'merge', `identical title on the same site (${regDomain(hC)}) with no author conflict`);
  if (known && !agree && single(c.author) && single(m.author) && edOk && (tEq || mEq) && generic) return out('separate', 'high', 'separate', 'generic title, one named author each, different people');
  if (agree && edOneSided && (tEq || mEq)) return out(null, 'medium', eC == null ? 'merge' : 'separate', eC == null ? 'same author and title; candidate names no edition, so likely the current one' : 'same author and title; the existing entry names no edition and may be another edition');
  if (agree) return out(null, 'low', 'keep both until checked', 'same author but different titles (series or companion book?)');
  if (!known && tEq && sigTokens(c.title).length >= 3 && edOk) return out(null, 'medium', 'merge', 'long distinctive identical title; author missing on one side');
  if (known && !agree) return out(null, 'medium', 'separate', 'authors differ (may be a truncated co-author list)');
  return out(null, 'low', 'keep both until checked', 'not enough evidence either way');
}
