// BRL LS App · run the same app under a path of the company website (24 Nov 2026, update 132)
// The website's load balancer sends  bestroadways.com/loadingsupervisor/*  to this server unchanged.
// Here the prefix is cut off so every route works as before, and the pages / scripts / JSON that go back
// get the prefix put in front of their own absolute links (/api, /files, /app.css, href="/hr" …).
// Requests without the prefix (ls.auto-pilot.best) pass through untouched — the old address keeps working.
module.exports = function mountBase(app) {
  const BASE = String(process.env.BASE_PATH || '/loadingsupervisor').replace(/\/+$/, '');
  if (!BASE) return;
  const TEXT = /text\/html|javascript|text\/css|application\/json|manifest/i;
  function fix(s, type) {
    if (/json|manifest/i.test(type)) {
      return s.replace(/"\/(files|api)\//g, '"' + BASE + '/$1/').replace(/("start_url"\s*:\s*")\/"/, '$1' + BASE + '/"');
    }
    return s
      .replace(/((?:href|src|action)\s*=\s*\\?["'])\/(?!\/)/g, '$1' + BASE + '/')            // href="/x"  src="/x"  location.href='/x'
      .replace(/(["'`])\/(api|files)(?=["'`\/])/g, '$1' + BASE + '/$2')                         // '/api' + p   '/files/…'
      .replace(/(location\.origin\)?\s*\+\s*["'`])\/(?!\/)/g, '$1' + BASE + '/')                // location.origin + '/branch'
      .replace(/url\(\s*(["']?)\/(?!\/)/g, 'url($1' + BASE + '/');                              // css url(/…)
  }
  app.use(function basePath(req, res, next) {
    const u = req.url;
    if (!(u === BASE || u.startsWith(BASE + '/') || u.startsWith(BASE + '?'))) return next();
    let rest = u.slice(BASE.length); if (!rest || rest[0] === '?') rest = '/' + rest;
    req.url = rest; req.originalUrl = rest; req.basePath = BASE;
    delete req.headers['if-none-match']; delete req.headers['if-modified-since']; delete req.headers.range;
    const _redirect = res.redirect.bind(res);
    res.redirect = function (a, b) { const fixu = x => (typeof x === 'string' && x[0] === '/' && x[1] !== '/' ? BASE + x : x); return typeof a === 'number' ? _redirect(a, fixu(b)) : _redirect(fixu(a)); };
    const _write = res.write.bind(res), _end = res.end.bind(res);
    let mode = null; const chunks = [];
    const decide = () => { if (mode) return; mode = TEXT.test(String(res.getHeader('content-type') || '')) && req.method !== 'HEAD' ? 'buf' : 'pass'; };
    const buf = (c, enc) => { if (c != null && typeof c !== 'function') chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, typeof enc === 'string' ? enc : 'utf8')); };
    res.write = function (c, enc, cb) { decide(); if (mode === 'pass') return _write(c, enc, cb); buf(c, enc); if (typeof enc === 'function') enc(); else if (typeof cb === 'function') cb(); return true; };
    res.end = function (c, enc, cb) {
      decide(); if (mode === 'pass') return _end(c, enc, cb);
      buf(c, enc);
      let out = Buffer.concat(chunks);
      try { out = Buffer.from(fix(out.toString('utf8'), String(res.getHeader('content-type') || '')), 'utf8'); } catch (e) { console.error('basepath:', e.message); }
      if (!res.headersSent) { res.removeHeader('etag'); res.removeHeader('last-modified'); res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Content-Length', out.length); }
      return _end(out, typeof enc === 'function' ? enc : cb);
    };
    next();
  });
  console.log('Website path ready: ' + BASE);
};
