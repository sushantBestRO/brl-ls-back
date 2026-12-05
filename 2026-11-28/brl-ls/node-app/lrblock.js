// BRL LS App · LR number blocking (24 Nov 2026)
// Flow (Director): customer asks for our LR no. first → supervisor BLOCKS the next LR no. of his division for that customer →
// customer loads, makes the e-way bill and writes our LR no. in it (Part B "Transporter Doc No.") → hands the e-way bill to us →
// supervisor makes the LR from that e-way bill; the app picks the blocked number by itself (or he picks it from the list).
// A blocked number is taken from the SAME counter as normal LRs (divisions.cn_next), so it can never be given to anyone else.
// It is used once. A block not used is never re-issued: it is cancelled with a reason (series gap explained) — open blocks older
// than BLOCK_DAYS show in red to the branch head and HR (negative MIS, BMP-S s.484+). F.M.S step: Block → LR within 7 days.
module.exports = function mountLrBlock(app, ctx) {
  const { db, nowStr, isoToday, isoToDay, dayToIso, authHr, esc } = ctx;
  const authSup = app.locals.authSup; if (!authSup) { console.error('LR block: supervisor auth not found (expense module) — not loaded'); return; }
  const DAYS = 7, MAX_OPEN = 10;
  db.exec(`CREATE TABLE IF NOT EXISTS lr_blocks (id INTEGER PRIMARY KEY AUTOINCREMENT, cn_no TEXT UNIQUE NOT NULL, division TEXT, branch TEXT, code TEXT, name TEXT,
    customer TEXT NOT NULL, cust_mobile TEXT, vehicle TEXT, note TEXT, blocked_ts TEXT, blocked_iso TEXT, status TEXT DEFAULT 'BLOCKED',
    using_ts TEXT, used_by TEXT, used_lr_id INTEGER, used_ts TEXT, cancel_ts TEXT, cancel_by TEXT, cancel_reason TEXT)`);
  const bad = (res, msg, c) => res.status(c || 400).json({ error: msg });
  const ageDays = b => Math.round((Date.parse(isoToday() + 'T00:00:00Z') - Date.parse((b.blocked_iso || isoToday()) + 'T00:00:00Z')) / 86400000);
  const view = b => ({ ...b, age_days: ageDays(b), overdue: b.status === 'BLOCKED' && ageDays(b) > DAYS });
  const getS = (k, d) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : d; };
  const setS = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
  // same rule as server.js nextCn(): divisions.cn_next for the supervisor's division, else the global CN_NEXT setting
  const takeNext = db.transaction(div => {
    for (let guard = 0; guard < 50; guard++) {
      const d = db.prepare('SELECT * FROM divisions WHERE code=?').get(div || ''); let cn;
      if (d) { db.prepare('UPDATE divisions SET cn_next=cn_next+1 WHERE code=?').run(d.code); cn = (d.cn_prefix || '') + String(d.cn_next).padStart(5, '0'); }
      else { const n = parseInt(getS('CN_NEXT', process.env.CN_START || '1001'), 10); setS('CN_NEXT', n + 1); cn = (process.env.CN_PREFIX || '') + String(n).padStart(5, '0'); }
      if (!db.prepare('SELECT 1 FROM lrs WHERE cn_no=?').get(cn) && !db.prepare('SELECT 1 FROM lr_blocks WHERE cn_no=?').get(cn)) return cn;
    }
    throw new Error('Could not find a free LR number — tell the admin.');
  });
  const sameDiv = (b, sup) => (b.division || '') === (sup.division || '') && (sup.division || String(b.branch).toUpperCase() === String(sup.branch).toUpperCase());

  /* ---------- supervisor ---------- */
  app.post('/api/lrblock', authSup, (req, res) => {
    const s = req.sup, b = req.body || {}; const customer = String(b.customer || '').trim().slice(0, 120);
    if (customer.length < 3) return bad(res, 'Type the customer (consignor) name.');
    const mob = String(b.mobile || '').replace(/\D/g, '').slice(-10); if (b.mobile && mob.length !== 10) return bad(res, 'Customer mobile must be 10 digits (or leave it blank).');
    const open = db.prepare("SELECT COUNT(*) c FROM lr_blocks WHERE code=? AND status IN ('BLOCKED','USING')").get(s.code).c;
    if (open >= MAX_OPEN) return bad(res, 'You already have ' + open + ' blocked LR nos. not used. Use or cancel them first.');
    let cn; try { cn = takeNext(s.division); } catch (e) { return bad(res, e.message); }
    db.prepare('INSERT INTO lr_blocks(cn_no,division,branch,code,name,customer,cust_mobile,vehicle,note,blocked_ts,blocked_iso) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(cn, s.division || '', s.branch || '', s.code, s.name, customer, mob, String(b.vehicle || '').toUpperCase().replace(/\s+/g, '').slice(0, 15), String(b.note || '').slice(0, 200), nowStr(), isoToday());
    res.json({ ok: true, block: view(db.prepare('SELECT * FROM lr_blocks WHERE cn_no=?').get(cn)), days: DAYS });
  });
  app.get('/api/lrblock/mine', authSup, (req, res) => {
    try { reconcile(); } catch (e) {} const s = req.sup;
    const open = db.prepare("SELECT * FROM lr_blocks WHERE status='BLOCKED' AND division=? ORDER BY id DESC").all(s.division || '').filter(b => sameDiv(b, s)).map(view);
    const done = db.prepare("SELECT * FROM lr_blocks WHERE code=? AND status IN ('USED','CANCELLED') ORDER BY id DESC LIMIT 10").all(s.code).map(view);
    res.json({ open, done, days: DAYS });
  });
  app.post('/api/lrblock/cancel', authSup, (req, res) => {
    const b = db.prepare('SELECT * FROM lr_blocks WHERE cn_no=?').get(String(req.body.cn || '')); if (!b || !sameDiv(b, req.sup)) return bad(res, 'Not found.', 404);
    if (b.status !== 'BLOCKED') return bad(res, 'This LR no. is ' + b.status + '.');
    const why = String(req.body.reason || '').trim(); if (why.length < 5) return bad(res, 'Write why it is cancelled (e.g. customer cancelled the load).');
    db.prepare("UPDATE lr_blocks SET status='CANCELLED', cancel_ts=?, cancel_by=?, cancel_reason=? WHERE id=?").run(nowStr(), req.sup.name + ' (' + req.sup.code + ')', why, b.id); res.json({ ok: true });
  });

  /* ---------- hook used by POST /api/lr (server.js LR_BLOCK_HOOK) ---------- */
  app.locals.lrTakeBlocked = (req, L) => {
    const want = String(L.blockedCn || '').trim(); if (!want) return null;
    const b = db.prepare('SELECT * FROM lr_blocks WHERE cn_no=?').get(want);
    if (!b) throw new Error('LR no. ' + want + ' is not a blocked number.');
    if (!sameDiv(b, req.sup)) throw new Error('LR no. ' + want + ' was blocked for another branch / division.');
    if (b.status === 'USED' || db.prepare('SELECT 1 FROM lrs WHERE cn_no=?').get(want)) throw new Error('LR no. ' + want + ' is already used.');
    if (b.status === 'CANCELLED') throw new Error('LR no. ' + want + ' was cancelled: ' + (b.cancel_reason || ''));
    if (b.status === 'USING' && (Date.now() - Date.parse(dayToIso(b.using_ts) + 'T' + String(b.using_ts).slice(12, 20) + '+05:30')) < 10 * 60000) throw new Error('LR no. ' + want + ' is being used right now by ' + (b.used_by || 'someone') + '.');
    db.prepare("UPDATE lr_blocks SET status='USING', using_ts=?, used_by=? WHERE id=?").run(nowStr(), req.sup.name + ' (' + req.sup.code + ')', b.id);
    return want;
  };
  // USING → USED once the LR row exists; back to BLOCKED if the LR was not saved within 10 minutes (PDF error, phone closed)
  function reconcile() {
    db.prepare("SELECT * FROM lr_blocks WHERE status='USING'").all().forEach(b => {
      const l = db.prepare('SELECT id, ts FROM lrs WHERE cn_no=?').get(b.cn_no);
      if (l) db.prepare("UPDATE lr_blocks SET status='USED', used_lr_id=?, used_ts=? WHERE id=?").run(l.id, l.ts, b.id);
      else if (Date.now() - Date.parse(dayToIso(b.using_ts) + 'T' + String(b.using_ts).slice(12, 20) + '+05:30') > 10 * 60000) db.prepare("UPDATE lr_blocks SET status='BLOCKED', using_ts=NULL WHERE id=?").run(b.id);
    });
  }
  setInterval(() => { try { reconcile(); } catch (e) {} }, 60000);

  /* ---------- branch head + HR view ---------- */
  const list = (brs, q) => {
    try { reconcile(); } catch (e) {}
    const st = String(q.status || 'open'); let rows = db.prepare('SELECT * FROM lr_blocks ORDER BY id DESC LIMIT 500').all();
    if (brs) rows = rows.filter(b => brs.includes(String(b.branch).toUpperCase()));
    if (st === 'open') rows = rows.filter(b => b.status === 'BLOCKED' || b.status === 'USING'); else if (st !== 'all') rows = rows.filter(b => b.status === st.toUpperCase());
    return rows.map(view);
  };
  if (authHr) app.get('/api/hr/lr-blocks', authHr, (req, res) => res.json({ rows: list(null, req.query), days: DAYS }));
  if (app.locals.authBh) app.get('/api/bd/lr-blocks', app.locals.authBh, (req, res) => res.json({ rows: list(String(req.bh.branches || '').toUpperCase().split(/\s*,\s*/), req.query), days: DAYS }));
  console.log('LR blocking ready');
};
