/* Bridge between a sandboxed QA lesson page and the Learning Dashboard shell (parent window).
   The lesson frame has an opaque origin (no localStorage), so lesson state is kept by the parent under one key per track.
   Protocol (all messages carry embed:'learning'): lesson->parent hello | set{k,v} | del{k} | go{section} | open{url};
   parent->lesson state{state:{k:v}}. Anything that cannot reach a parent (page opened directly) falls back to in-memory state. */
(function () {
  var q = new URLSearchParams(location.search), mem = {}, SKIP = /^qaPortal\.(theme|mode)$/, started = false;
  document.documentElement.dataset.theme = q.get('t') === 'dark' ? 'dark' : 'light';
  var send = function (m) { try { parent.postMessage(Object.assign({ embed: 'learning' }, m), '*'); } catch (e) {} };
  var store = {
    getItem: function (k) { return SKIP.test(k) || !(k in mem) ? null : mem[k]; },
    setItem: function (k, v) { if (SKIP.test(k)) return; mem[k] = String(v); send({ type: 'set', k: k, v: mem[k] }); },
    removeItem: function (k) { delete mem[k]; send({ type: 'del', k: k }); },
    clear: function () { Object.keys(mem).forEach(store.removeItem); },
    key: function (i) { return Object.keys(mem)[i] || null; },
    get length() { return Object.keys(mem).length; }
  };
  try { Object.defineProperty(window, 'localStorage', { value: store, configurable: true }); } catch (e) {}
  window.__qaGo = function (section) { send({ type: 'go', section: section }); };
  var start = function () { if (started) return; started = true; var s = document.createElement('script'); s.src = window.__QA_SCRIPT__; document.body.appendChild(s); };
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || e.data.embed !== 'learning' || e.data.type !== 'state') return;
    mem = Object.assign({}, e.data.state || {}); start();
  });
  // external and code links cannot open from a sandboxed frame: ask the shell to open them in a new tab
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]'); if (!a) return;
    var h = a.getAttribute('href'); if (!/^(https?:\/\/|\/code\/)/.test(h)) return;
    e.preventDefault(); send({ type: 'open', url: a.href });
  });
  send({ type: 'hello' }); setTimeout(start, 1200);
})();
