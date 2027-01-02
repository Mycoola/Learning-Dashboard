// SSRF-safe HTTP(S) fetcher for feeds. Every hop (including redirects) is validated: scheme, port, credentials, and the RESOLVED address, which is
// checked inside the socket's own `lookup` so DNS rebinding cannot swap in a private address between check and connect. Bodies are size-capped
// (also after decompression), requests time out, and only the validators (ETag / Last-Modified) are sent, so unchanged feeds cost one 304.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

const PORTS = new Set(['', '80', '443', '8080', '8443']);
export const UA = 'LearningDashboard-Feeds/1.0 (personal feed reader)';
const fail = (msg, extra = {}) => Object.assign(new Error(msg), extra);

// true when an address must never be contacted: loopback, private, link-local, CGNAT, multicast, reserved, unspecified, v4-mapped v6 of those.
export function isBlockedIp(ip) {
  ip = ip.replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 0 && c === 2) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase(), m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l) || /^::(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    if (m) return isBlockedIp(m[1]);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(l); if (hex) { const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16); return isBlockedIp([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255].join('.')); }
    return l === '::' || l === '::1' || /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || /^ff/.test(l) || l.startsWith('64:ff9b:') || l.startsWith('2001:db8') || l.startsWith('2002:') || l.startsWith('100::');
  }
  return true; // not an address at all
}

// Syntactic check used at import time and before each hop. Throws with a user-readable reason.
export function checkFeedUrl(raw) {
  let u; try { u = new URL(String(raw).trim()); } catch { throw fail('invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw fail(`unsupported scheme ${u.protocol}`);
  if (u.username || u.password) throw fail('URLs with credentials are not allowed');
  if (!PORTS.has(u.port)) throw fail(`port ${u.port} is not allowed`);
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || (!h.includes('.') && !net.isIP(h) && !h.includes(':'))) throw fail('local or internal hosts are not allowed');
  if (net.isIP(h) && isBlockedIp(h)) throw fail('private or reserved addresses are not allowed');
  return u;
}

const safeLookup = (hostname, opts, cb) => dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
  if (err) return cb(err);
  const bad = addrs.find((a) => isBlockedIp(a.address)); if (bad) return cb(fail(`host resolves to a blocked address (${bad.address})`, { code: 'EBLOCKED' }));
  if (opts && opts.all) return cb(null, addrs);
  cb(null, addrs[0].address, addrs[0].family);
});

const inflate = (buf, enc, max) => {
  const o = { maxOutputLength: max };
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf, o);
  if (enc === 'deflate') { try { return zlib.inflateSync(buf, o); } catch { return zlib.inflateRawSync(buf, o); } }
  if (enc === 'br') return zlib.brotliDecompressSync(buf, o);
  return buf;
};

// One request, no redirect following. Resolves { status, headers, body:Buffer }.
function once(u, { headers, timeout, max, allowPrivate }) {
  return new Promise((ok, no) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: 'GET', headers, timeout, lookup: allowPrivate ? undefined : safeLookup, agent: false }, (res) => {
      const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim(), chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n > max) { req.destroy(fail(`response larger than ${Math.round(max / 1e6)} MB`)); } else chunks.push(c); });
      res.on('end', () => { try { ok({ status: res.statusCode, headers: res.headers, body: res.statusCode === 304 || res.statusCode >= 300 ? Buffer.alloc(0) : inflate(Buffer.concat(chunks), enc, max) }); } catch (e) { no(fail(`could not decompress response (${e.code || e.message})`)); } });
      res.on('error', no);
    });
    req.on('timeout', () => req.destroy(fail('request timed out')));
    req.on('error', no); req.end();
  });
}

// Fetch with manual redirects (max 5, every hop re-validated). `validators` = { etag, lastModified }.
export async function fetchFeed(url, { validators = {}, timeout = 20000, max = 5 * 1024 * 1024, allowPrivate = false, maxRedirects = 5 } = {}) {
  let cur = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = allowPrivate ? new URL(cur) : checkFeedUrl(cur);
    const headers = { 'user-agent': UA, accept: 'application/atom+xml, application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5', 'accept-encoding': 'gzip, deflate, br' };
    if (validators.etag) headers['if-none-match'] = validators.etag; if (validators.lastModified) headers['if-modified-since'] = validators.lastModified;
    let r; try { r = await once(u, { headers, timeout, max, allowPrivate }); } catch (e) { throw fail(e.code === 'EBLOCKED' ? e.message : e.code === 'ENOTFOUND' ? 'host not found' : e.code === 'ECONNREFUSED' ? 'connection refused' : e.message || String(e), { temporary: e.code !== 'EBLOCKED' }); }
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) { cur = new URL(r.headers.location, u).href; continue; }
    return { status: r.status, headers: r.headers, body: r.body, url: u.href, moved: hop > 0 && [301, 308].includes(r.status) ? cur : null };
  }
  throw fail('too many redirects');
}

// Retry-After: seconds or HTTP date -> ms (capped at 24 h), or 0 when absent/invalid.
export const retryAfterMs = (v) => { if (!v) return 0; const s = Number(v); const ms = Number.isFinite(s) ? s * 1000 : Date.parse(v) - Date.now(); return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 864e5) : 0; };
