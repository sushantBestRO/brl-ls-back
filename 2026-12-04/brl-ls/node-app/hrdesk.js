// BRL LS App · HR Desk + ERP-entry mail robot (23 Nov 2026)
// 1) /hr — one login per HR person (mobile + 6-digit PIN, view+edit or view-only): today's attendance, monthly register
//    for salary, supervisor day log with selfies, Supervisors master, LR / CN register with ERP-entry status, CSV exports,
//    My account, and a token feed for the HR Register Google Sheet. Admin (LS admin PIN) manages HR logins in Settings.
// 2) Robot: every new LR made in the app is mailed to its branch mailbox at once (LR PDF attached):
//    "this LR exists only in the app, not in the ERP — enter it in the ERP now under the same MOB number".
//    The mail has an "Entered in ERP" button; if nobody presses it within REMIND_HOURS, one reminder goes.
//
// RJ science: F.M.S step with planned vs actual (BMP-S s.201+) — step "ERP entry", doer = branch, plan = immediately,
// actual = the button press; negative MIS (BMP-S s.484+) — HR sees only who is absent / IN-without-OUT / ERP pending.
// Salary rule (Director, 23 Nov 2026): from December 2026 salary, loading supervisors are paid on app attendance only.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto'); const tls = require('tls');

module.exports = function mountHr(app, ctx) {
  const { db, authAdmin, nowStr, dayStr, haversine } = ctx;
  const SECRET = process.env.SESSION_SECRET || 'brl-ls';
  db.exec(`CREATE TABLE IF NOT EXISTS lr_erp (
    lr_id INTEGER PRIMARY KEY, cn_no TEXT, branch TEXT, to_addr TEXT, mailed_ts TEXT, mail_status TEXT, reminded_ts TEXT,
    erp_done_ts TEXT, erp_by TEXT, erp_note TEXT)`);
  const getS = (k, d) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : d; };
  const setS = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
    if (!getS('LR_MAIL_FROM_ID')) { const m = db.prepare('SELECT COALESCE(MAX(id),0) m FROM lrs').get().m; setS('LR_MAIL_FROM_ID', m); } // only LRs made after install are mailed
  const PUBLIC = () => (process.env.LS_PUBLIC_URL || process.env.BASE_URL || 'https://ls.auto-pilot.best').replace(/\/+$/, '');
  const REMIND_HOURS = () => Number(getS('LR_REMIND_HOURS', '3'));
  const sign = s => crypto.createHmac('sha256', SECRET).update(String(s)).digest('base64url').slice(0, 22);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const isoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const isoToDay = iso => { const [y, m, d] = iso.split('-'); return d + '-' + MON[+m - 1] + '-' + y; };
  const dayToIso = s => { const m = String(s || '').match(/(\d{1,2})-([A-Za-z]{3})-(\d{4})/); if (!m) return ''; return m[3] + '-' + String(MON.findIndex(x => x.toLowerCase() === m[2].toLowerCase()) + 1).padStart(2, '0') + '-' + m[1].padStart(2, '0'); };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------------- HR login — each HR person has their own login (mobile + 6-digit PIN) ----------------
     24 Nov 2026: the shared HR PIN is retired. Admin (LS admin PIN) adds HR users in Settings; every sign-in and
     every change HR makes is written to hr_log with the person's name. Admin cookie still opens /hr. */
  db.exec(`CREATE TABLE IF NOT EXISTS hr_users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, mobile TEXT UNIQUE NOT NULL, email TEXT,
    pin_hash TEXT NOT NULL, can_edit INTEGER DEFAULT 1, active INTEGER DEFAULT 1, created_ts TEXT, last_login_ts TEXT);
    CREATE TABLE IF NOT EXISTS hr_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, who TEXT, action TEXT)`);
  if (!getS('HR_FEED_TOKEN')) setS('HR_FEED_TOKEN', crypto.randomBytes(18).toString('base64url'));
  const pinHash = (mobile, pin) => crypto.createHmac('sha256', SECRET).update('hrpin:' + mobile + ':' + pin).digest('hex');
  const normMob = m => String(m || '').replace(/\D/g, '').slice(-10);
  const hrLog = (who, action) => { try { db.prepare('INSERT INTO hr_log(ts,who,action) VALUES(?,?,?)').run(nowStr(), who, String(action).slice(0, 300)); } catch (e) {} };
  function isAdmin(req) { let ok = false; authAdmin(req, { status: () => ({ json: () => {} }) }, () => { ok = true; }); return ok; }
  function hrUser(req) {
    const c = String((req.cookies && req.cookies.hr) || ''); const [id, sig] = c.split('.'); if (!id || !sig) return null;
    const u = db.prepare('SELECT * FROM hr_users WHERE id=? AND active=1').get(Number(id)); if (!u) return null;
    return sig === sign('hru:' + u.id + ':' + u.pin_hash) ? u : null;
  }
  const whoOf = req => { const u = hrUser(req); return u ? u.name : (isAdmin(req) ? 'Admin' : ''); };
  function authHr(req, res, next) { const u = hrUser(req); if (u) { req.hr = u; return next(); } if (isAdmin(req)) { req.hr = { name: 'Admin', can_edit: 1, admin: 1 }; return next(); } res.status(401).json({ error: 'Sign in with your mobile number and HR PIN.' }); }
  function authHrEdit(req, res, next) { authHr(req, res, () => { if (req.hr.can_edit) return next(); res.status(403).json({ error: 'Your HR login is view-only. Ask the Director\'s office for edit rights.' }); }); }
  const tries = {};
  app.post('/api/hr/login', (req, res) => {
    // nginx sets X-Real-IP / appends the real client to X-Forwarded-For (last entry); without it every caller is 127.0.0.1.
    const ip = String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.ip || 'x'); const t = tries[ip] || { n: 0, until: 0 };
    const g = tries._all || (tries._all = { n: 0, since: Date.now() }); if (Date.now() - g.since > 3600000) { g.n = 0; g.since = Date.now(); }
    if (Date.now() < t.until || g.n >= 60) return res.status(429).json({ error: 'Too many wrong tries. Wait 15 minutes.' });
    const mob = normMob(req.body.mobile), pin = String(req.body.pin || '');
    const u = db.prepare('SELECT * FROM hr_users WHERE mobile=? AND active=1').get(mob);
    if (!u || u.pin_hash !== pinHash(mob, pin)) { t.n++; g.n++; if (t.n >= 5) { t.until = Date.now() + 15 * 60000; t.n = 0; } tries[ip] = t; return res.status(401).json({ error: 'Mobile number or PIN is wrong.' }); }
    tries[ip] = { n: 0, until: 0 };
    db.prepare('UPDATE hr_users SET last_login_ts=? WHERE id=?').run(nowStr(), u.id); hrLog(u.name, 'Signed in');
    res.cookie('hr', u.id + '.' + sign('hru:' + u.id + ':' + u.pin_hash), { httpOnly: true, sameSite: 'lax', secure: req.secure || req.headers['x-forwarded-proto'] === 'https', maxAge: 30 * 86400000 });
    res.json({ ok: true, name: u.name });
  });
  app.post('/api/hr/logout', (req, res) => { res.clearCookie('hr'); res.json({ ok: true }); });
  app.post('/api/hr/my-pin', authHr, (req, res) => { // HR person changes own PIN
    if (!req.hr.id) return res.status(400).json({ error: 'Admin PIN is changed in the server .env, not here.' });
    const oldP = String(req.body.old || ''), newP = String(req.body.pin || ''); if (!/^\d{6}$/.test(newP)) return res.status(400).json({ error: 'New PIN must be 6 digits.' });
    if (req.hr.pin_hash !== pinHash(req.hr.mobile, oldP)) return res.status(400).json({ error: 'Current PIN is wrong.' });
    const h = pinHash(req.hr.mobile, newP); db.prepare('UPDATE hr_users SET pin_hash=? WHERE id=?').run(h, req.hr.id); hrLog(req.hr.name, 'Changed own PIN');
    res.cookie('hr', req.hr.id + '.' + sign('hru:' + req.hr.id + ':' + h), { httpOnly: true, sameSite: 'lax', secure: req.secure || req.headers['x-forwarded-proto'] === 'https', maxAge: 30 * 86400000 }); res.json({ ok: true });
  });
  // Admin: HR users
  app.get('/api/hr/users', authAdmin, (req, res) => res.json({ users: db.prepare('SELECT id,name,mobile,email,can_edit,active,created_ts,last_login_ts FROM hr_users ORDER BY active DESC, name').all(), log: db.prepare('SELECT ts,who,action FROM hr_log ORDER BY id DESC LIMIT 100').all() }));
  app.post('/api/hr/users', authAdmin, (req, res) => {
    const b = req.body || {}; const mob = normMob(b.mobile); if (!b.name || mob.length !== 10) return res.status(400).json({ error: 'Name and 10-digit mobile are needed.' });
    const ex = db.prepare('SELECT * FROM hr_users WHERE mobile=?').get(mob); let pin = null;
    if (!ex || b.resetPin) pin = String(crypto.randomInt(100000, 999999));
    if (ex) db.prepare('UPDATE hr_users SET name=?, email=?, can_edit=?, active=?' + (pin ? ', pin_hash=?' : '') + ' WHERE id=?').run(...[String(b.name).trim(), String(b.email || '').trim(), b.canEdit === false ? 0 : 1, b.active === false ? 0 : 1].concat(pin ? [pinHash(mob, pin)] : []), ex.id);
    else db.prepare('INSERT INTO hr_users(name,mobile,email,pin_hash,can_edit,active,created_ts) VALUES(?,?,?,?,?,?,?)').run(String(b.name).trim(), mob, String(b.email || '').trim(), pinHash(mob, pin), b.canEdit === false ? 0 : 1, 1, nowStr());
    hrLog('Admin', (ex ? 'Updated' : 'Added') + ' HR login ' + b.name + ' (' + mob + ')' + (pin && ex ? ' · PIN reset' : '') + (b.active === false ? ' · switched off' : ''));
    res.json({ ok: true, pin }); // PIN is shown once to the admin, never stored in clear
  });

  /* ---------------- attendance data ---------------- */
  const people = () => db.prepare("SELECT code,name,mobile,branch,division,role,active FROM supervisors WHERE active=1 AND (role IS NULL OR role='' OR lower(role) LIKE '%supervisor%') ORDER BY branch,name").all();
  const branchPos = () => { const o = {}; db.prepare('SELECT name,lat,lng FROM branches').all().forEach(b => { o[String(b.name).toUpperCase()] = b; }); return o; };
  function siteOf(row, bp) { const b = bp[String(row.branch || '').toUpperCase()]; if (!b || !b.lat || !row.lat) return ''; const km = haversine(row.lat, row.lng, b.lat, b.lng) / 1000; return km <= 1 ? 'ON-SITE' : 'OFF-SITE ' + (km < 10 ? km.toFixed(1) : Math.round(km)) + ' km'; }
  // Duty = one check-in + one check-out (24 Nov 2026 rule). A check-out within SHIFT_MAX_H hours after a check-in (and before the
  // next check-in) closes that duty, even after midnight — so a 22:00 → 06:00 night shift is ONE present day (the check-in day).
  const SHIFT_MAX_H = () => Number(getS('SHIFT_MAX_H', '18'));
  const tsMs = ts => { const iso = dayToIso(ts); return iso ? Date.parse(iso + 'T' + String(ts).slice(12, 20) + '+05:30') : NaN; };
  function shifts(code, fromIso, toIso) { // { 'YYYY-MM-DD': { i: inRow, o: outRow|null } } keyed by the check-in day
    const days = []; for (let d = new Date(fromIso + 'T00:00:00Z'); d <= new Date(toIso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) days.push(isoToDay(d.toISOString().slice(0, 10)));
    const nx = new Date(toIso + 'T00:00:00Z'); nx.setUTCDate(nx.getUTCDate() + 1); days.push(isoToDay(nx.toISOString().slice(0, 10)));
    const rows = db.prepare('SELECT * FROM attendance WHERE code=? AND day IN (' + days.map(() => '?').join(',') + ')').all(code, ...days).map(r => ({ ...r, ms: tsMs(r.ts) })).sort((x, y) => x.ms - y.ms);
    const out = {}; const max = SHIFT_MAX_H() * 3600000;
    rows.forEach((r, k) => {
      if (r.type !== 'IN') return; const iso = dayToIso(r.day); if (iso < fromIso || iso > toIso) return;
      if (out[iso]) return; // first check-in of the day opens the duty
      let o = null; for (let j = k + 1; j < rows.length; j++) { if (rows[j].ms - r.ms > max) break; if (rows[j].type === 'IN' && dayToIso(rows[j].day) !== iso) break; if (rows[j].type === 'OUT') o = rows[j]; }
      out[iso] = { i: r, o };
    });
    return out;
  }
  function dayRows(iso) {
    const day = isoToDay(iso); const bp = branchPos();
    return people().map(p => {
      const sh = shifts(p.code, iso, iso)[iso] || {}; const i = sh.i, o = sh.o;
      const hrs = i && o ? Math.max(0, (o.ms - i.ms) / 3600000) : null;
      const lrs = db.prepare('SELECT COUNT(*) c FROM lrs WHERE code=? AND ts LIKE ?').get(p.code, day + '%').c;
      const onDuty = i && !o ? Math.round((Date.now() - i.ms) / 360000) / 10 : null;
      return { ...p, in_ts: i ? i.ts.slice(12, 17) : '', out_ts: o ? (o.day !== i.day ? o.ts.slice(0, 6) + ' ' : '') + o.ts.slice(12, 17) : '', in_site: i ? siteOf(i, bp) : '', out_site: o ? siteOf(o, bp) : '', in_addr: i ? i.address : '', in_photo: i ? i.photo : '', out_photo: o ? o.photo : '', hours: hrs == null ? null : Math.round(hrs * 10) / 10, lrs,
        on_duty_h: onDuty, out_fixed: o && /^HR fix/.test(o.note || '') ? o.note : '',
        status: i && o ? 'P' : i ? 'IN ONLY' : 'A' };
    });
  }
  app.get('/api/hr/today', authHr, (req, res) => { const iso = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : isoToday(); res.json({ date: iso, rows: dayRows(iso), admin: isAdmin(req) }); });

  // Month register: P = duty closed (check-in + check-out); I = check-in only; A = no check-in; WO = Sunday (weekly off, not counted)
  function month(ym) {
    const [y, m] = ym.split('-').map(Number); const days = new Date(y, m, 0).getDate(); const today = isoToday();
    const ps = people(); const from = ym + '-01', to = ym + '-' + String(days).padStart(2, '0');
    const cols = []; for (let d = 1; d <= days; d++) { const iso = ym + '-' + String(d).padStart(2, '0'); cols.push({ iso, d, sun: new Date(iso + 'T00:00:00Z').getUTCDay() === 0, future: iso > today }); }
    const rows = ps.map(p => {
      const sh = shifts(p.code, from, to); let P = 0, I = 0, A = 0;
      const cells = cols.map(c => {
        if (c.future) return ''; const s = sh[c.iso];
        if (s && s.o) { P++; return 'P'; } if (s) { I++; return 'I'; } if (c.sun) return 'WO'; A++; return 'A';
      });
      return { code: p.code, name: p.name, branch: p.branch, mobile: p.mobile, cells, P, I, A };
    });
    return { ym, from, to, cols, rows };
  }
  // HR closes a missed check-out (reason + HR name are stored on the punch; no selfie). Only for a day that has a check-in.
  app.post('/api/hr/fix-out', authHrEdit, (req, res) => {
    const code = String(req.body.code || ''), iso = String(req.body.date || ''), time = String(req.body.time || ''), why = String(req.body.reason || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Date and time (HH:MM) are needed.' });
    if (why.length < 5) return res.status(400).json({ error: 'Write the reason (who confirmed the out time).' });
    const p = db.prepare('SELECT * FROM supervisors WHERE code=?').get(code); if (!p) return res.status(404).json({ error: 'Supervisor not found.' });
    const sh = shifts(code, iso, iso)[iso]; if (!sh) return res.status(400).json({ error: 'No check-in on that day — an absent day cannot be fixed here.' });
    if (sh.o) return res.status(400).json({ error: 'That duty already has a check-out.' });
    let outIso = iso; if (Date.parse(iso + 'T' + time + ':00+05:30') <= sh.i.ms) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); outIso = d.toISOString().slice(0, 10); }
    const ts = isoToDay(outIso) + ' ' + time + ':00'; if ((tsMs(ts) - sh.i.ms) / 3600000 > SHIFT_MAX_H()) return res.status(400).json({ error: 'Out time is more than ' + SHIFT_MAX_H() + ' hours after the check-in.' });
    db.prepare('INSERT INTO attendance(ts,day,code,name,branch,division,type,lat,lng,accuracy,address,photo,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(ts, isoToDay(outIso), code, p.name, p.branch, p.division || '', 'OUT', null, null, null, '', '', 'HR fix by ' + req.hr.name + ': ' + why);
    hrLog(req.hr.name, 'Missed check-out closed for ' + p.name + ' (' + code + ') ' + iso + ' at ' + time + ' — ' + why); res.json({ ok: true });
  });
  app.get('/api/hr/month', authHr, (req, res) => { const ym = /^\d{4}-\d{2}$/.test(req.query.ym || '') ? req.query.ym : isoToday().slice(0, 7); res.json(month(ym)); });
  app.get('/api/hr/person', authHr, (req, res) => {
    const code = String(req.query.code || ''); const p = db.prepare('SELECT code,name,mobile,branch,division FROM supervisors WHERE code=?').get(code); if (!p) return res.status(404).json({ error: 'Not found' });
    const bp = branchPos(); const rows = db.prepare('SELECT * FROM attendance WHERE code=? ORDER BY id DESC LIMIT 200').all(code).map(a => ({ ts: a.ts, type: a.type, address: a.address, photo: a.photo, note: a.note, site: siteOf(a, bp), acc: a.accuracy }));
    const lrs = db.prepare('SELECT id, ts, cn_no, vehicle_no, consignor, consignee, delivery_station FROM lrs WHERE code=? ORDER BY id DESC LIMIT 60').all(code);
    res.json({ person: p, rows, lrs });
  });

  /* ---------------- LR / CN register with ERP status ---------------- */
  function lrRows(q) {
    const where = [], args = []; if (q.branch) { where.push('upper(l.branch)=upper(?)'); args.push(q.branch); }
    if (q.status === 'pending') where.push('e.erp_done_ts IS NULL'); if (q.status === 'done') where.push('e.erp_done_ts IS NOT NULL');
    const rows = db.prepare('SELECT l.id, l.ts, l.cn_no, l.branch, l.supervisor, l.code, l.vehicle_no, l.consignor, l.consignee, l.loading_station, l.delivery_station, l.ewb_no, l.invoice_no, l.consignee_pdf, e.mailed_ts, e.mail_status, e.to_addr, e.reminded_ts, e.erp_done_ts, e.erp_by FROM lrs l LEFT JOIN lr_erp e ON e.lr_id=l.id' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY l.id DESC LIMIT ' + Math.min(2000, Number(q.limit) || 500)).all(...args);
    return rows.filter(r => !q.from || dayToIso(r.ts) >= q.from).filter(r => !q.to || dayToIso(r.ts) <= q.to);
  }
  app.get('/api/hr/lrs', authHr, (req, res) => res.json({ rows: lrRows(req.query), branches: db.prepare('SELECT DISTINCT branch FROM lrs WHERE branch IS NOT NULL ORDER BY branch').all().map(r => r.branch), mail: mailState() }));

  /* ---------------- CSV ---------------- */
  const csv = (rows, cols) => { const e = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; return [cols.join(','), ...rows.map(r => cols.map(c => e(r[c])).join(','))].join('\n'); };
  app.get('/api/hr/export/:t.csv', authHr, (req, res) => {
    let out = '';
    if (req.params.t === 'month') { const M = month(/^\d{4}-\d{2}$/.test(req.query.ym || '') ? req.query.ym : isoToday().slice(0, 7)); const cols = ['code', 'name', 'branch', 'mobile', ...M.cols.map(c => String(c.d)), 'present_P', 'in_only_I', 'absent_A'];
      out = csv(M.rows.map(r => { const o = { code: r.code, name: r.name, branch: r.branch, mobile: r.mobile, present_P: r.P, in_only_I: r.I, absent_A: r.A }; M.cols.forEach((c, i) => { o[String(c.d)] = r.cells[i]; }); return o; }), cols); }
    else if (req.params.t === 'attendance') { const rows = db.prepare('SELECT ts, day, code, name, branch, division, type, lat, lng, accuracy, address, photo, note FROM attendance ORDER BY id DESC LIMIT 20000').all().filter(r => (!req.query.from || dayToIso(r.day) >= req.query.from) && (!req.query.to || dayToIso(r.day) <= req.query.to)); out = csv(rows, ['ts', 'day', 'code', 'name', 'branch', 'division', 'type', 'lat', 'lng', 'accuracy', 'address', 'photo', 'note']); }
    else if (req.params.t === 'lrs') { out = csv(lrRows(req.query), ['ts', 'cn_no', 'branch', 'supervisor', 'vehicle_no', 'consignor', 'consignee', 'loading_station', 'delivery_station', 'ewb_no', 'invoice_no', 'mailed_ts', 'to_addr', 'erp_done_ts', 'erp_by', 'consignee_pdf']); }
    else return res.status(404).end();
    res.setHeader('Content-Type', 'text/csv'); res.setHeader('Content-Disposition', 'attachment; filename=hr-' + req.params.t + '.csv'); res.send(out);
  });

  /* ---------------- Supervisors master (HR keeps it right: new joiner, left, branch change) ---------------- */
  app.get('/api/hr/supervisors', authHr, (req, res) => res.json({
    rows: db.prepare("SELECT s.code,s.name,s.mobile,s.branch,s.division,s.role,s.active,s.created_at,(SELECT MAX(ts) FROM attendance a WHERE a.code=s.code) last_punch FROM supervisors s ORDER BY s.active DESC, s.branch, s.name").all().sort((a, b) => b.active - a.active || String(b.created_at || '').localeCompare(String(a.created_at || ''))),
    branches: db.prepare('SELECT name FROM branches ORDER BY name').all().map(b => b.name), divisions: db.prepare('SELECT code,name FROM divisions WHERE active=1 ORDER BY code').all() }));
  app.post('/api/hr/supervisor', authHrEdit, (req, res) => {
    const s = req.body || {}; const code = String(s.code || '').toUpperCase().trim(); const mob = normMob(s.mobile);
    if (!code || !s.name || !s.branch || !s.division) return res.status(400).json({ error: 'Employee code, name, mobile, branch and division are all needed.' });
    if (mob.length !== 10) return res.status(400).json({ error: 'Mobile must be 10 digits — it is the supervisor\'s login.' });
    const dup = db.prepare('SELECT code,name FROM supervisors WHERE mobile=? AND code<>?').get(mob, code); if (dup) return res.status(400).json({ error: 'This mobile is already used by ' + dup.name + ' (' + dup.code + ').' });
    const ex = db.prepare('SELECT * FROM supervisors WHERE code=?').get(code);
    db.prepare('INSERT INTO supervisors(code,name,mobile,branch,division,role,active) VALUES(?,?,?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name,mobile=excluded.mobile,branch=excluded.branch,division=excluded.division,active=excluded.active')
      .run(code, String(s.name).trim(), mob, String(s.branch).toUpperCase(), s.division, (ex && ex.role) || 'Supervisor', s.active === false || s.active === 0 ? 0 : 1);
    hrLog(req.hr.name, (ex ? 'Updated' : 'Added') + ' supervisor ' + code + ' ' + s.name + ' · ' + s.branch + ' · ' + mob + (s.active === false || s.active === 0 ? ' · INACTIVE (left)' : ''));
    res.json({ ok: true });
  });
  app.get('/api/hr/my-log', authHr, (req, res) => res.json({ rows: db.prepare('SELECT ts,who,action FROM hr_log ORDER BY id DESC LIMIT 100').all() }));

  /* ---------------- Google Sheet feed (HR register sheet pulls this every 30 min) ----------------
     Token-protected JSON; no cookies. Sheet tabs: Today · Month register · Punch log · LRs pending ERP · Supervisors. */
  app.get('/api/hr/feed', (req, res) => {
    const tok = String(req.query.token || req.headers['x-feed-token'] || ''); const want = getS('HR_FEED_TOKEN');
    if (!tok || !want || tok.length !== want.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(want))) return res.status(401).json({ error: 'bad token' });
    const abs = u => (u && String(u).startsWith('/') ? PUBLIC() + u : u || '');
    const iso = isoToday(); const ym = /^\d{4}-\d{2}$/.test(req.query.ym || '') ? req.query.ym : iso.slice(0, 7);
    const days = Math.min(62, Math.max(1, Number(req.query.days) || 35)); const since = new Date(Date.now() + 5.5 * 3600000 - days * 86400000).toISOString().slice(0, 10);
    const bp = branchPos();
    const punches = db.prepare('SELECT * FROM attendance ORDER BY id DESC LIMIT 20000').all().filter(a => dayToIso(a.day) >= since)
      .map(a => ({ ts: a.ts, day: a.day, code: a.code, name: a.name, branch: a.branch, division: a.division, type: a.type, site: siteOf(a, bp), address: a.address, gps: a.lat ? a.lat + ',' + a.lng : '', accuracy: a.accuracy ? Math.round(a.accuracy) : '', photo: abs(a.photo), note: a.note || '' }));
    res.json({ generated: nowStr(), today: { date: iso, rows: dayRows(iso).map(r => Object.assign({}, r, { in_photo: abs(r.in_photo), out_photo: abs(r.out_photo) })) },
      month: month(ym), punches,
      lrsPending: lrRows({ status: 'pending', limit: 1000 }).map(r => Object.assign({}, r, { consignee_pdf: abs(r.consignee_pdf) })),
      supervisors: db.prepare("SELECT code,name,mobile,branch,division,active,created_at FROM supervisors ORDER BY active DESC, branch, name").all() });
  });

  /* ---------------- settings (admin only) ---------------- */
  app.get('/api/hr/settings', authHr, (req, res) => res.json({ admin: isAdmin(req), me: { name: req.hr.name, mobile: req.hr.mobile || '', canEdit: !!req.hr.can_edit }, feedToken: isAdmin(req) ? getS('HR_FEED_TOKEN') : undefined, feedUrl: PUBLIC() + '/api/hr/feed', mail: mailState(), remindHours: REMIND_HOURS(), extraCc: getS('LR_MAIL_CC', ''), branches: db.prepare('SELECT name, email FROM branches ORDER BY name').all() }));
  app.post('/api/hr/settings', authAdmin, (req, res) => {
    const b = req.body || {};
    if (b.newFeedToken) setS('HR_FEED_TOKEN', crypto.randomBytes(18).toString('base64url'));
    if (b.mailOn != null) setS('LR_MAIL_ON', b.mailOn ? '1' : '0');
    if (b.remindHours != null) setS('LR_REMIND_HOURS', Math.max(1, Math.min(24, Number(b.remindHours) || 3)));
    if (b.extraCc != null) setS('LR_MAIL_CC', String(b.extraCc).replace(/\s/g, ''));
    res.json({ ok: true });
  });
  app.post('/api/hr/testmail', authAdmin, async (req, res) => { try { await sendMail({ to: [String(req.body.to || '')], subject: 'LS App mail test', html: '<p>LS App mail is working.</p>', text: 'LS App mail is working.' }); res.json({ ok: true }); } catch (e) { res.status(500).json({ error: e.message }); } });

  /* ---------------- minimal SMTP client (smtp.gmail.com:465, fms@ app password) ---------------- */
  function smtpCfg() { return { host: process.env.SMTP_HOST || 'smtp.gmail.com', port: Number(process.env.SMTP_PORT || 465), user: process.env.SMTP_USER || 'fms@bestroadways.com', pass: process.env.SMTP_PASS || '', fromName: process.env.SMTP_FROM_NAME || 'BEST Auto Pilot' }; }
  function mailState() { const c = smtpCfg(); return { configured: !!c.pass, on: getS('LR_MAIL_ON', '1') === '1', from: c.user, lastError: getS('LR_MAIL_LAST_ERROR', '') }; }
  function sendMail({ to, cc, subject, html, text, attachments }) {
    const c = smtpCfg(); if (!c.pass) return Promise.reject(new Error('SMTP_PASS not set in .env'));
    const rcpt = [...(to || []), ...(cc || [])].filter(Boolean); if (!rcpt.length) return Promise.reject(new Error('no recipient'));
    const enc = s => '=?UTF-8?B?' + Buffer.from(s).toString('base64') + '?=';
    const b64 = buf => buf.toString('base64').replace(/(.{76})/g, '$1\r\n');
    const mixed = 'm' + crypto.randomBytes(8).toString('hex'), alt = 'a' + crypto.randomBytes(8).toString('hex');
    let msg = 'From: ' + enc(c.fromName) + ' <' + c.user + '>\r\nTo: ' + (to || []).join(', ') + '\r\n' + (cc && cc.length ? 'Cc: ' + cc.join(', ') + '\r\n' : '') +
      'Subject: ' + enc(subject) + '\r\nDate: ' + new Date().toUTCString() + '\r\nMessage-ID: <' + crypto.randomBytes(10).toString('hex') + '@bestroadways.com>\r\nMIME-Version: 1.0\r\n' +
      'Content-Type: multipart/mixed; boundary="' + mixed + '"\r\n\r\n--' + mixed + '\r\nContent-Type: multipart/alternative; boundary="' + alt + '"\r\n\r\n' +
      '--' + alt + '\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(Buffer.from(text || '')) + '\r\n' +
      '--' + alt + '\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(Buffer.from(html || '')) + '\r\n--' + alt + '--\r\n';
    (attachments || []).forEach(a => { msg += '--' + mixed + '\r\nContent-Type: ' + a.type + '; name="' + a.name + '"\r\nContent-Disposition: attachment; filename="' + a.name + '"\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(a.data) + '\r\n'; });
    msg += '--' + mixed + '--\r\n';
    msg = msg.replace(/\r\n\./g, '\r\n..');
    return new Promise((resolve, reject) => {
      const steps = [null, 'EHLO bestroadways.com', 'AUTH LOGIN', Buffer.from(c.user).toString('base64'), Buffer.from(c.pass).toString('base64'), 'MAIL FROM:<' + c.user + '>', ...rcpt.map(r => 'RCPT TO:<' + r + '>'), 'DATA', msg + '\r\n.', 'QUIT'];
      const want = [220, 250, 334, 334, 235, 250, ...rcpt.map(() => 250), 354, 250, 221];
      let i = 0, buf = '', done = false;
      const sock = tls.connect({ host: c.host, port: c.port, servername: c.host, rejectUnauthorized: process.env.SMTP_INSECURE !== '1' }, () => {});
      const fail = e => { if (!done) { done = true; sock.destroy(); reject(e); } };
      sock.setTimeout(30000, () => fail(new Error('SMTP timeout')));
      sock.on('error', fail);
      sock.on('data', d => {
        buf += d.toString(); const lines = buf.split('\r\n'); if (!lines.slice(0, -1).some(l => /^\d{3} /.test(l))) return;
        const last = lines.slice(0, -1).filter(l => /^\d{3} /.test(l)).pop(); buf = '';
        const code = Number(last.slice(0, 3)); if (code !== want[i]) return fail(new Error('SMTP ' + (steps[i] || 'greeting').slice(0, 12) + ': ' + last));
        i++; if (i >= steps.length) { done = true; sock.end(); return resolve(true); }
        sock.write(steps[i] + '\r\n');
      });
    });
  }

  /* ---------------- ERP-entry robot ---------------- */
  // every copy made for this LR (consignee, driver, consignor …): storage/lr/LR_<cn>_*.pdf
  function lrFiles(l) { const dir = path.join(__dirname, 'storage', 'lr'); const safe = String(l.cn_no).replace(/[^A-Za-z0-9]+/g, '-');
    let names = []; try { names = fs.readdirSync(dir).filter(f => f.startsWith('LR_' + safe + '_') && f.endsWith('.pdf')).sort(); } catch (e) {}
    if (!names.length) { const f = pdfFile(l.consignee_pdf); if (f) names = [path.basename(f)]; }
    return names.map(n => ({ name: n.replace(/^LR_/, '').replace(/\.pdf$/, '') + '.pdf', type: 'application/pdf', data: fs.readFileSync(path.join(dir, n)) })); }
  const pdfFile = url => { if (!url) return null; const f = path.join(__dirname, 'storage', String(url).replace(/^\/files\//, '').split('?')[0]); return fs.existsSync(f) ? f : null; };
  function lrMail(l, reminder) {
    const lrDate = String(l.ts).slice(0, 11), link = PUBLIC() + '/erp-done?id=' + l.id + '&t=' + sign('erp:' + l.id);
    const subj = (reminder ? 'REMINDER · ERP entry pending · ' : 'ERP ENTRY NOW · ') + l.cn_no + ' (' + lrDate + ') · ' + (l.vehicle_no || '') + ' · made in LS App, not in ERP';
    const row = (k, v) => '<tr><td style="padding:6px 10px;border:1px solid #d9d9d9;color:#555;width:38%">' + k + '</td><td style="padding:6px 10px;border:1px solid #d9d9d9;color:#1c1c1e"><b>' + esc(v || '—') + '</b></td></tr>';
    const html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1c1c1e;width:100%"><div style="border-top:6px solid #c8102e;padding-top:12px"></div>' +
      '<p>Dear ' + esc(l.branch) + ' branch team,</p>' +
      '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin:6px 0 12px"><tr><td style="border:1px solid #d9d9d9;border-left:5px solid #c8102e;padding:10px 12px;color:#1c1c1e">' +
      '<b style="color:#c8102e">' + (reminder ? 'Still not entered in the ERP.' : 'This LR was generated only in the Loading Supervisor App. It is NOT in the ERP.') + '</b><br>' +
      'Please enter it in the ERP <b>now</b>, under the same LR no. <b>' + esc(l.cn_no) + '</b>, and then press the button below.</td></tr></table>' +
      '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">' + row('LR no.', l.cn_no) + row('LR date', lrDate) + row('Vehicle no.', l.vehicle_no) + row('From → To', (l.loading_station || '') + ' → ' + (l.delivery_station || '')) + row('Consignor', l.consignor) + row('Consignee', l.consignee) + row('E-way bill no.', l.ewb_no) + row('Invoice no.', l.invoice_no) + row('Made by', (l.supervisor || '') + ' (' + l.code + ')') + '</table>' +
      '<p style="margin:16px 0"><a href="' + link + '" style="display:inline-block;background:#c8102e;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border:2px solid #c8102e">Entered in ERP ✓</a>&nbsp; <span style="color:#555">(' + esc(link) + ')</span></p>' +
      '<p style="color:#555">All LR copies (consignee, driver, consignor) are attached. ' + (reminder ? '' : 'If the button is not pressed within ' + REMIND_HOURS() + ' hours, a reminder is sent and HR sees it as pending.') + '</p>' +
      '<p style="padding:8px 12px;border-left:5px solid #c8102e;color:#1c1c1e">यह LR सिर्फ़ ऐप में बना है, ERP में नहीं। तुरंत इसी LR नंबर से ERP में एंट्री करें और फिर ऊपर का बटन दबाएँ।</p>' +
      '<p>Regards,<br><b>LS App · BEST Auto Pilot</b><br>Best Roadways Limited</p></div>';
    const text = (reminder ? 'REMINDER: ' : '') + 'LR ' + l.cn_no + ' (' + lrDate + ', ' + (l.vehicle_no || '') + ') was made only in the LS App, not in the ERP. Enter it in the ERP now under the same LR no., then open: ' + link;
    return { subj, html, text };
  }
  function recipients(branch) {
    const b = db.prepare('SELECT email FROM branches WHERE upper(name)=upper(?)').get(branch || '');
    const to = String((b && b.email) || '').split(/[,;\s]+/).filter(x => /@/.test(x));
    const cc = String(getS('LR_MAIL_CC', '')).split(/[,;]+/).filter(x => /@/.test(x));
    if (String(branch).toUpperCase() === 'DRONAGIRI') cc.push('p.c.dronagiri@bestroadways.com');
    const banned = /^(sg|ea|ruuchi\.gupta|vinod\.saharan)@bestroadways\.com$/i; // standing rules: never on robot mails
    return { to: to.filter(x => !banned.test(x)), cc: [...new Set(cc)].filter(x => !banned.test(x) && !to.includes(x)) };
  }
  let busy = false;
  async function tick() {
    if (busy || getS('LR_MAIL_ON', '1') !== '1' || !smtpCfg().pass) return; busy = true;
    try {
      const fromId = Number(getS('LR_MAIL_FROM_ID', '0'));
      const fresh = db.prepare('SELECT l.* FROM lrs l LEFT JOIN lr_erp e ON e.lr_id=l.id WHERE l.id>? AND e.lr_id IS NULL ORDER BY l.id LIMIT 20').all(fromId);
      for (const l of fresh) {
        const r = recipients(l.branch);
        if (!r.to.length) { db.prepare('INSERT OR REPLACE INTO lr_erp(lr_id,cn_no,branch,to_addr,mail_status) VALUES(?,?,?,?,?)').run(l.id, l.cn_no, l.branch, '', 'NO BRANCH EMAIL'); continue; }
        const m = lrMail(l, false);
        try { await sendMail({ to: r.to, cc: r.cc, subject: m.subj, html: m.html, text: m.text, attachments: lrFiles(l) });
          db.prepare('INSERT OR REPLACE INTO lr_erp(lr_id,cn_no,branch,to_addr,mailed_ts,mail_status) VALUES(?,?,?,?,?,?)').run(l.id, l.cn_no, l.branch, r.to.concat(r.cc).join(', '), nowStr(), 'SENT'); setS('LR_MAIL_LAST_ERROR', '');
        } catch (e) { setS('LR_MAIL_LAST_ERROR', nowStr() + ' ' + e.message); console.error('LR mail', l.cn_no, e.message); break; }
      }
      const due = db.prepare("SELECT l.*, e.mailed_ts FROM lr_erp e JOIN lrs l ON l.id=e.lr_id WHERE e.mail_status='SENT' AND e.erp_done_ts IS NULL AND e.reminded_ts IS NULL").all()
        .filter(x => (Date.now() - Date.parse(dayToIso(x.mailed_ts) + 'T' + x.mailed_ts.slice(12, 20) + '+05:30')) / 3600000 >= REMIND_HOURS());
      for (const l of due.slice(0, 20)) { const r = recipients(l.branch); const m = lrMail(l, true);
        try { await sendMail({ to: r.to, cc: r.cc, subject: m.subj, html: m.html, text: m.text, attachments: lrFiles(l) }); db.prepare('UPDATE lr_erp SET reminded_ts=? WHERE lr_id=?').run(nowStr(), l.id); } catch (e) { setS('LR_MAIL_LAST_ERROR', nowStr() + ' ' + e.message); break; } }
    } finally { busy = false; }
  }
  setInterval(() => tick().catch(e => console.error('hr tick', e.message)), 60000); setTimeout(() => tick().catch(() => {}), 5000);

  // "Entered in ERP" button from the mail (signed link, no login needed)
  const page = (body) => '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ERP entry · LS App</title><link rel="stylesheet" href="/app.css"></head><body><div class="top"><div><div class="k">Best Roadways · LS App</div><div class="muted">ERP entry</div></div></div><div class="wrap"><div class="card">' + body + '</div></div></body></html>';
  app.get('/erp-done', (req, res) => {
    const id = Number(req.query.id); if (!id || req.query.t !== sign('erp:' + id)) return res.status(403).send(page('<div class="msg err">This link is not valid.</div>'));
    const l = db.prepare('SELECT * FROM lrs WHERE id=?').get(id); const e = db.prepare('SELECT * FROM lr_erp WHERE lr_id=?').get(id) || {};
    if (!l) return res.status(404).send(page('<div class="msg err">LR not found.</div>'));
    if (e.erp_done_ts) return res.send(page('<div class="h">' + esc(l.cn_no) + '</div><div class="msg ok">Already marked as entered in ERP on ' + esc(e.erp_done_ts) + ' by ' + esc(e.erp_by) + '.</div>'));
    res.send(page('<div class="h">' + esc(l.cn_no) + '<br><span class="r">' + esc(String(l.ts).slice(0, 11)) + ' · ' + esc(l.vehicle_no) + '</span></div><p>' + esc(l.consignor) + ' → ' + esc(l.consignee) + '</p>' +
      '<form method="post" action="/erp-done"><input type="hidden" name="id" value="' + id + '"><input type="hidden" name="t" value="' + esc(req.query.t) + '"><label>Your name (who entered it in ERP)</label><input name="by" required maxlength="60"><label>Note (optional)</label><input name="note" maxlength="200"><button class="btn" type="submit">Confirm: entered in ERP under ' + esc(l.cn_no) + '</button></form>'));
  });
  app.post('/erp-done', require('express').urlencoded({ extended: false }), (req, res) => {
    const id = Number(req.body.id); if (!id || req.body.t !== sign('erp:' + id)) return res.status(403).send(page('<div class="msg err">This link is not valid.</div>'));
    const by = String(req.body.by || '').trim().slice(0, 60); if (!by) return res.status(400).send(page('<div class="msg err">Write your name.</div>'));
    const l = db.prepare('SELECT cn_no, branch FROM lrs WHERE id=?').get(id); if (!l) return res.status(404).send(page('<div class="msg err">LR not found.</div>'));
    db.prepare('INSERT INTO lr_erp(lr_id,cn_no,branch) VALUES(?,?,?) ON CONFLICT(lr_id) DO NOTHING').run(id, l.cn_no, l.branch);
    db.prepare('UPDATE lr_erp SET erp_done_ts=COALESCE(erp_done_ts,?), erp_by=COALESCE(erp_by,?), erp_note=? WHERE lr_id=?').run(nowStr(), by, String(req.body.note || '').slice(0, 200), id);
    res.send(page('<div class="h">' + esc(l.cn_no) + '</div><div class="msg ok">Thank you. Marked as entered in ERP by ' + esc(by) + '.</div>'));
  });
  // Admin / HR can also mark it from the register
  app.post('/api/hr/erp-done', authHrEdit, (req, res) => {
    const id = Number(req.body.id); const by = String(req.body.by || req.hr.name || '').trim(); const l = db.prepare('SELECT cn_no, branch FROM lrs WHERE id=?').get(id); if (!l || !by) return res.status(400).json({ error: 'LR and name needed.' });
    db.prepare('INSERT INTO lr_erp(lr_id,cn_no,branch) VALUES(?,?,?) ON CONFLICT(lr_id) DO NOTHING').run(id, l.cn_no, l.branch);
    db.prepare('UPDATE lr_erp SET erp_done_ts=COALESCE(erp_done_ts,?), erp_by=COALESCE(erp_by,?) WHERE lr_id=?').run(nowStr(), by + ' (HR desk)', id); hrLog(req.hr.name, 'Marked ' + l.cn_no + ' entered in ERP (by ' + by + ')'); res.json({ ok: true });
  });

  app.get('/hr', (req, res) => res.sendFile(path.join(__dirname, 'public', 'hr.html')));
  try { require('./branchdesk')(app, { db, authAdmin, authHr, authHrEdit, hrLog, sign, PUBLIC, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS, setS }); } catch (e) { console.error('Branch desk NOT loaded:', e.message); } /* BRANCH_HOOK */
  try { require('./lrblock')(app, { db, nowStr, isoToday, isoToDay, dayToIso, authHr, esc }); } catch (e) { console.error('LR blocking NOT loaded:', e.message); } /* LRBLOCK_HOOK */
  try { require('./lsremind')(app, { db, authAdmin, authHr, people, shifts, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS, setS, PUBLIC }); } catch (e) { console.error('Daily reminders NOT loaded:', e.message); } /* REMIND_HOOK */
  try { require('./lseod')(app, { db, authAdmin, authHr, people, shifts, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS, setS }); } catch (e) { console.error('EOD robot 227 NOT loaded:', e.message); } /* EOD_HOOK */
  try { require('./lsticket')(app, { db, authHr, sendMail, smtpCfg, nowStr, esc, getS, PUBLIC }); } catch (e) { console.error('Help tickets NOT loaded:', e.message); } /* TICKET_HOOK */
  try { require('./lsregular')(app, { db, authAdmin, authHr, authHrEdit, hrLog, people, shifts, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS, setS, PUBLIC }); } catch (e) { console.error('Attendance regularisation NOT loaded:', e.message); } /* REGULAR_HOOK */
  try { require('./lrkit')(app, { db, nowStr }); } catch (e) { console.error('Billing kit NOT loaded:', e.message); } /* LRKIT_HOOK */
  console.log('HR desk ready (/hr) · LR ERP mail ' + (smtpCfg().pass ? 'ON' : 'waiting for SMTP_PASS'));
};
