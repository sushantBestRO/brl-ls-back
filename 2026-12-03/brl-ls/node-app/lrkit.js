// 135 · LS App — billing kit at the time of loading · v1.0 · 26 Nov 2026 (Director)
// "Check the kit items required for loading supervisors at the time of loading, and include that in the LS App."
// Source: Shivshankar Javalgi's kit master = rule cards in Procure2Pay · POD to Bill on this server (P2B_URL + P2B_KEY).
// The New LR form shows, for the billing party: bill made on, what to write on the LR, papers to collect at loading,
// what the POD must carry, and the documents the bill needs (tick each). Ticks go back to POD to Bill against the CN,
// so branch-owned items count as Received and are never chased. RJ: full kitting (BMP W14) — kit checked at the source.
module.exports = function mountLrKit(app, ctx) {
  const { db, nowStr } = ctx; const axios = require('axios');
  const authSup = (req, res, next) => app.locals.authSup ? app.locals.authSup(req, res, next) : res.status(503).json({ error: 'Not ready' });
  const URL_ = String(process.env.P2B_URL || '').replace(/\/+$/, ''), KEY = process.env.P2B_KEY || '';
  db.exec(`CREATE TABLE IF NOT EXISTS lr_kit (cn_no TEXT PRIMARY KEY, ts TEXT, code TEXT, branch TEXT, party TEXT, found INTEGER, ok INTEGER, items TEXT, note TEXT, sent TEXT);
    CREATE TABLE IF NOT EXISTS lr_docs (id INTEGER PRIMARY KEY AUTOINCREMENT, cn_no TEXT, ts TEXT, code TEXT, kind TEXT, url TEXT);`);
  try { db.exec('ALTER TABLE lr_kit ADD COLUMN extra TEXT'); } catch (e) { }
  const fs = require('fs'), path = require('path');
  // Polycab (Daman / Halol), Director 26 Nov 2026: unit number(s), weighing slip from the plant weighbridge (photo + net weight)
  // and the loading documents are compulsory on the LR — Polycab bills unit-wise and pays on the plant weight.
  app.post('/api/kit/docs', authSup, (req, res) => {
    const b = req.body || {}; const cn = String(b.cn_no || '').trim().toUpperCase().replace(/[^A-Z0-9/-]/g, ''); if (!cn) return res.status(400).json({ error: 'cn_no needed' });
    const own = db.prepare('SELECT 1 FROM lrs WHERE upper(cn_no)=? AND code=?').get(cn, req.sup.code); if (!own) return res.status(403).json({ error: 'Not your LR' });
    const dir = path.join(__dirname, 'storage', 'lrdocs'); fs.mkdirSync(dir, { recursive: true });
    const out = [];
    (Array.isArray(b.files) ? b.files : []).slice(0, 10).forEach((f, i) => {
      try {
        const m = String(f.data || '').match(/^data:([\w/+.-]+);base64,(.*)$/); if (!m) return;
        const ext = /pdf/.test(m[1]) ? 'pdf' : 'jpg'; const buf = Buffer.from(m[2], 'base64'); if (buf.length < 50 || buf.length > 6e6) return;
        const kind = String(f.kind || 'DOC').replace(/[^A-Z_]/gi, '').toUpperCase().slice(0, 20) || 'DOC';
        const fn = cn.replace(/[^A-Z0-9]+/g, '-') + '_' + kind + '_' + Date.now() + '_' + i + '.' + ext;
        fs.writeFileSync(path.join(dir, fn), buf); const url = '/files/lrdocs/' + fn;
        db.prepare('INSERT INTO lr_docs(cn_no,ts,code,kind,url) VALUES(?,?,?,?,?)').run(cn, nowStr(), req.sup.code, kind, url); out.push({ kind, url });
      } catch (e) { }
    });
    if (b.extra) db.prepare('UPDATE lr_kit SET extra=? WHERE cn_no=?').run(JSON.stringify(b.extra).slice(0, 4000), cn);
    res.json({ ok: true, saved: out.length, files: out });
  });
  app.get('/api/kit', authSup, async (req, res) => {
    if (!URL_ || !KEY) return res.json({ found: false, off: true });
    try { const r = await axios.get(URL_ + '/api/ls/kit', { params: { party: String(req.query.party || ''), branch: req.sup.branch }, headers: { 'x-api-key': KEY }, timeout: 8000 }); res.json(r.data); }
    catch (e) { res.json({ found: false, error: 'Billing kit not reachable right now.' }); }
  });
  app.post('/api/kit/confirm', authSup, async (req, res) => {
    const b = req.body || {}; const cn = String(b.cn_no || '').trim().toUpperCase(); if (!cn) return res.status(400).json({ error: 'cn_no needed' });
    const items = b.items && typeof b.items === 'object' ? b.items : {}; const note = String(b.note || '').slice(0, 500), party = String(b.party || '').slice(0, 150);
    const by = req.sup.name + ' (' + req.sup.code + ')';
    db.prepare('INSERT OR REPLACE INTO lr_kit(cn_no,ts,code,branch,party,found,ok,items,note,sent) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(cn, nowStr(), req.sup.code, req.sup.branch, party, b.found ? 1 : 0, b.ok ? 1 : 0, JSON.stringify(items), note, '');
    let sent = 'not sent (billing link off)';
    if (URL_ && KEY) {
      try { await axios.post(URL_ + '/api/ls/confirm', { cn_no: cn, party, by, note: (b.ok ? '' : 'NOT CONFIRMED · ') + note, items: b.ok ? items : {} }, { headers: { 'x-api-key': KEY }, timeout: 10000 }); sent = 'sent ' + nowStr(); }
      catch (e) { sent = 'ERROR ' + e.message; }
    }
    db.prepare('UPDATE lr_kit SET sent=? WHERE cn_no=?').run(sent, cn);
    res.json({ ok: true, sent });
  });
  // Director 26 Nov 2026: "billing parties as per the dump, dump as per the CN branch" — each branch's billing parties
  // (ERP Dump, last 60 days, by LR office) so the supervisor picks the billing party of his own branch and its kit comes up.
  const PFILE = path.join(__dirname, 'data', 'kit_parties.json');
  const BKEY = b => { const s = String(b || '').toUpperCase(); return /HALOL/.test(s) ? 'VADODARA' : /DRONAGIRI/.test(s) ? 'DRONAGIRI' : s.replace(/[^A-Z]/g, ''); };
  app.get('/api/kit/parties', authSup, (req, res) => {
    let d = {}; try { d = JSON.parse(fs.readFileSync(PFILE, 'utf8')); } catch (e) { }
    const br = BKEY(req.sup.branch); res.json({ branch: br, at: d.at || '', parties: ((d.branches || {})[br]) || [] });
  });
  app.post('/api/kit/parties', (req, res) => {   // refresh from the ERP feed (same token as the HR feed)
    const tok = String(req.query.token || req.headers['x-feed-token'] || ''), want = (db.prepare("SELECT value FROM settings WHERE key='HR_FEED_TOKEN'").get() || {}).value;
    if (!want || tok !== want) return res.status(401).json({ error: 'bad token' });
    const b = req.body || {}; if (!b.branches || typeof b.branches !== 'object') return res.status(400).json({ error: 'branches needed' });
    fs.mkdirSync(path.dirname(PFILE), { recursive: true }); fs.writeFileSync(PFILE, JSON.stringify({ at: String(b.at || nowStr()), source: String(b.source || 'feed'), branches: b.branches }));
    res.json({ ok: true, branches: Object.keys(b.branches).length });
  });
  console.log('Billing kit at LR time ' + (URL_ && KEY ? 'ON' : 'waiting for P2B_URL / P2B_KEY'));
};
