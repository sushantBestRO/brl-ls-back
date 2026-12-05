// BRL LS App · Branch Head Desk (24 Nov 2026) — /branch
// Stakeholders: loading supervisor (claims) → BRANCH HEAD (approves + makes the voucher, marks paid) → HR (sees all) → Directors' office (admin).
// 1) Own login per branch head (mobile + 6-digit PIN), set up by HR / Admin in the HR Desk → Branch heads. One head can hold several branches.
// 2) Expense claims of the head's branches: open each line with its proof photo and system flags, OK / reject, then
//    "Approve & make voucher" → voucher no. VCH/<BR>/<YYMM>/<nnn> + debit voucher PDF (all proofs) → mailed to the branch mailbox + head.
//    Then "Mark paid" (cash voucher no. / UTR). Return sends the claim back to the supervisor with a reason.
// 3) Robot mails (every 60 s): new claim → branch head(s) + branch mailbox with the claim PDF and the /branch link; reminder after 24 h.
// 4) LRs made in the app for the head's branches with their ERP-entry status; "Mark entered".
//
// RJ science: F.M.S step with doer + planned time (BMP-S s.201+): Submit (supervisor, same day) → Approve & voucher (branch head, 1 day)
// → Pay (branch, weekly pay day, FIFO — BMP-S s.190); "every rupee budgeted, sanctioned & approved" (BMP W1 p.69);
// maker ≠ checker: the claimant can never approve his own claim; negative MIS (BMP-S s.484+): the head's first screen shows only what waits on him.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');

module.exports = function mountBranch(app, ctx) {
  const { db, authAdmin, authHr, authHrEdit, hrLog, sign, PUBLIC, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS } = ctx;
  const SECRET = process.env.SESSION_SECRET || 'brl-ls';
  db.exec(`CREATE TABLE IF NOT EXISTS bd_heads (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, mobile TEXT UNIQUE NOT NULL, email TEXT, branches TEXT NOT NULL,
      pin_hash TEXT NOT NULL, active INTEGER DEFAULT 1, created_ts TEXT, last_login_ts TEXT);
    CREATE TABLE IF NOT EXISTS bd_mail (claim_id INTEGER PRIMARY KEY, mailed_ts TEXT, to_addr TEXT, reminded_ts TEXT, voucher_mailed_ts TEXT, status TEXT)`);
  const hasExp = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='exp_claims'").get();
  if (hasExp) { const cols = db.prepare('PRAGMA table_info(exp_claims)').all().map(c => c.name); if (!cols.includes('voucher_no')) db.exec('ALTER TABLE exp_claims ADD COLUMN voucher_no TEXT'); }
  if (!getS('BD_MAIL_FROM_CLAIM')) { const m = hasExp ? db.prepare('SELECT COALESCE(MAX(id),0) m FROM exp_claims').get().m : 0; db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('BD_MAIL_FROM_CLAIM', String(m)); }
  const normMob = m => String(m || '').replace(/\D/g, '').slice(-10);
  const pinHash = (mobile, pin) => crypto.createHmac('sha256', SECRET).update('bhpin:' + mobile + ':' + pin).digest('hex');
  const brList = h => String(h.branches || '').toUpperCase().split(/\s*,\s*/).filter(Boolean);
  const money = n => Math.round((Number(n) || 0) * 100) / 100;
  const parseFlags = s => { try { return JSON.parse(s || '[]'); } catch (e) { return []; } };
  const bad = (res, msg, code) => res.status(code || 400).json({ error: msg });
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const nextSat = iso => { let d = new Date(iso + 'T00:00:00Z'); for (let i = 0; i < 7 && d.getUTCDay() !== 6; i++) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  const plus = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const expLog = (cid, lid, who, action, note) => { try { db.prepare('INSERT INTO exp_log(ts,claim_id,line_id,by_code,by_name,action,note) VALUES(?,?,?,?,?,?,?)').run(nowStr(), cid || null, lid || null, 'BH' + who.id, who.name + ' (branch head)', action, note || ''); } catch (e) {} };

  /* ---------------- login ---------------- */
  function head(req) {
    const c = String((req.cookies && req.cookies.bh) || ''); const [id, sig] = c.split('.'); if (!id || !sig) return null;
    const h = db.prepare('SELECT * FROM bd_heads WHERE id=? AND active=1').get(Number(id)); if (!h) return null;
    return sig === sign('bh:' + h.id + ':' + h.pin_hash) ? h : null;
  }
  function authBh(req, res, next) { const h = head(req); if (!h) return bad(res, 'Sign in with your mobile number and branch PIN.', 401); req.bh = h; next(); }
  app.locals.authBh = authBh;
  const cookie = (res, req, h) => res.cookie('bh', h.id + '.' + sign('bh:' + h.id + ':' + h.pin_hash), { httpOnly: true, sameSite: 'lax', secure: req.secure || req.headers['x-forwarded-proto'] === 'https', maxAge: 30 * 86400000 });
  const tries = {};
  app.post('/api/bd/login', (req, res) => {
    const ip = String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.ip || 'x'); const t = tries[ip] || { n: 0, until: 0 };
    if (Date.now() < t.until) return bad(res, 'Too many wrong tries. Wait 15 minutes.', 429);
    const mob = normMob(req.body.mobile); const h = db.prepare('SELECT * FROM bd_heads WHERE mobile=? AND active=1').get(mob);
    if (!h || h.pin_hash !== pinHash(mob, String(req.body.pin || ''))) { t.n++; if (t.n >= 5) { t.until = Date.now() + 15 * 60000; t.n = 0; } tries[ip] = t; return bad(res, 'Mobile number or PIN is wrong.', 401); }
    tries[ip] = { n: 0, until: 0 }; db.prepare('UPDATE bd_heads SET last_login_ts=? WHERE id=?').run(nowStr(), h.id); hrLog(h.name + ' (branch head)', 'Signed in to Branch Desk');
    cookie(res, req, h); res.json({ ok: true });
  });
  app.post('/api/bd/logout', (req, res) => { res.clearCookie('bh'); res.json({ ok: true }); });
  app.post('/api/bd/my-pin', authBh, (req, res) => {
    const h = req.bh, np = String(req.body.pin || ''); if (!/^\d{6}$/.test(np)) return bad(res, 'New PIN must be 6 digits.');
    if (h.pin_hash !== pinHash(h.mobile, String(req.body.old || ''))) return bad(res, 'Current PIN is wrong.');
    const nh = pinHash(h.mobile, np); db.prepare('UPDATE bd_heads SET pin_hash=? WHERE id=?').run(nh, h.id); cookie(res, req, { ...h, pin_hash: nh }); res.json({ ok: true });
  });

  /* ---------------- HR / Admin: branch head logins ---------------- */
  app.get('/api/bd/heads', authHr, (req, res) => res.json({ heads: db.prepare('SELECT id,name,mobile,email,branches,active,created_ts,last_login_ts FROM bd_heads ORDER BY active DESC, branches').all(),
    branches: db.prepare('SELECT name, email FROM branches ORDER BY name').all() }));
  app.post('/api/bd/heads', authHrEdit, (req, res) => {
    const b = req.body || {}; const mob = normMob(b.mobile); const brs = String(b.branches || '').toUpperCase().split(/[,;]+/).map(x => x.trim()).filter(Boolean);
    if (!b.name || mob.length !== 10 || !brs.length) return bad(res, 'Name, 10-digit mobile and at least one branch are needed.');
    const known = db.prepare('SELECT upper(name) n FROM branches').all().map(r => r.n); const unknown = brs.filter(x => !known.includes(x)); if (unknown.length) return bad(res, 'Unknown branch: ' + unknown.join(', ') + '. Use the names from the LS App branch list.');
    const ex = db.prepare('SELECT * FROM bd_heads WHERE mobile=?').get(mob); let pin = null; if (!ex || b.resetPin) pin = String(crypto.randomInt(100000, 999999));
    const email = String(b.email || '').trim(); if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Email looks wrong.');
    if (ex) db.prepare('UPDATE bd_heads SET name=?, email=?, branches=?, active=?' + (pin ? ', pin_hash=?' : '') + ' WHERE id=?').run(...[String(b.name).trim(), email, brs.join(','), b.active === false ? 0 : 1].concat(pin ? [pinHash(mob, pin)] : []), ex.id);
    else db.prepare('INSERT INTO bd_heads(name,mobile,email,branches,pin_hash,active,created_ts) VALUES(?,?,?,?,?,1,?)').run(String(b.name).trim(), mob, email, brs.join(','), pinHash(mob, pin), nowStr());
    hrLog(req.hr.name, (ex ? 'Updated' : 'Added') + ' branch head ' + b.name + ' (' + mob + ') for ' + brs.join(', ') + (pin && ex ? ' · PIN reset' : '') + (b.active === false ? ' · switched off' : ''));
    res.json({ ok: true, pin });
  });

  /* ---------------- expense claims ---------------- */
  const claimRow = c => ({ ...c, waiting_days: c.status === 'SUBMITTED' ? Math.max(0, Math.round((Date.now() - Date.parse((c.submitted_iso || isoToday()) + 'T00:00:00+05:30')) / 86400000)) : null });
  function claimsFor(brs, q) {
    if (!hasExp) return [];
    const ph = brs.map(() => '?').join(','); const st = q && q.status ? String(q.status).toUpperCase() : '';
    const order = "CASE status WHEN 'SUBMITTED' THEN 0 WHEN 'VERIFIED' THEN 0 WHEN 'APPROVED' THEN 1 ELSE 2 END, id DESC";
    return db.prepare('SELECT * FROM exp_claims WHERE upper(branch) IN (' + ph + ')' + (st ? ' AND status=?' : '') + ' ORDER BY ' + order + ' LIMIT 300').all(...brs, ...(st ? [st] : [])).map(claimRow);
  }
  function detail(id) {
    const c = db.prepare('SELECT * FROM exp_claims WHERE id=?').get(id); if (!c) return null;
    const lines = db.prepare('SELECT * FROM exp_lines WHERE claim_id=? ORDER BY exp_date, id').all(id).map(l => ({ ...l, flags: parseFlags(l.flags) }));
    const log = db.prepare('SELECT ts, by_name, action, note FROM exp_log WHERE claim_id=? ORDER BY id DESC').all(id);
    const month = String(c.submitted_iso || '').slice(0, 7);
    const mtd = db.prepare("SELECT COALESCE(SUM(approved_amount),0) s FROM exp_claims WHERE code=? AND substr(submitted_iso,1,7)=? AND status NOT IN ('RETURNED')").get(c.code, month).s;
    return { claim: c, lines, log, personMonth: money(mtd) };
  }
  const mine = (h, c) => c && brList(h).includes(String(c.branch || '').toUpperCase());
  app.get('/api/bd/me', authBh, (req, res) => { const h = req.bh; const cl = claimsFor(brList(h));
    res.json({ name: h.name, mobile: h.mobile, branches: brList(h), waiting: cl.filter(c => ['SUBMITTED', 'VERIFIED'].includes(c.status)).length, toPay: cl.filter(c => c.status === 'APPROVED').length,
      lrPending: db.prepare('SELECT COUNT(*) c FROM lrs l LEFT JOIN lr_erp e ON e.lr_id=l.id WHERE upper(l.branch) IN (' + brList(h).map(() => '?').join(',') + ') AND e.erp_done_ts IS NULL').get(...brList(h)).c }); });
  app.get('/api/bd/claims', authBh, (req, res) => res.json({ claims: claimsFor(brList(req.bh), req.query) }));
  app.get('/api/bd/claim/:id', authBh, (req, res) => { const d = detail(+req.params.id); if (!d || !mine(req.bh, d.claim)) return bad(res, 'Not found', 404); res.json(d); });
  app.post('/api/bd/line', authBh, (req, res) => {
    const L = db.prepare('SELECT * FROM exp_lines WHERE id=?').get(+req.body.id); if (!L || !L.claim_id) return bad(res, 'Line not found.');
    const c = db.prepare('SELECT * FROM exp_claims WHERE id=?').get(L.claim_id); if (!mine(req.bh, c)) return bad(res, 'Not your branch.', 403);
    if (!['SUBMITTED', 'VERIFIED'].includes(c.status)) return bad(res, 'This claim is ' + c.status + ' — lines are locked.');
    const ok = !!req.body.ok, why = String(req.body.reason || '').trim(); if (!ok && why.length < 3) return bad(res, 'Write why this line is rejected.');
    db.prepare('UPDATE exp_lines SET check_status=?, check_reason=?, checked_by=?, checked_ts=? WHERE id=?').run(ok ? 'OK' : 'REJECTED', ok ? null : why, req.bh.name, nowStr(), L.id);
    const appr = money(db.prepare("SELECT COALESCE(SUM(amount),0) s FROM exp_lines WHERE claim_id=? AND check_status<>'REJECTED'").get(c.id).s);
    db.prepare('UPDATE exp_claims SET approved_amount=? WHERE id=?').run(appr, c.id); expLog(c.id, L.id, req.bh, ok ? 'LINE OK' : 'LINE REJECTED', why);
    res.json({ ok: true, approved_amount: appr });
  });
  function voucherNo(c) {
    const short = (db.prepare('SELECT short FROM exp_branch WHERE upper(branch)=upper(?)').get(c.branch || '') || {}).short || String(c.branch || 'BR').replace(/[^A-Za-z]/g, '').slice(0, 3);
    const t = isoToday(); const pre = 'VCH/' + String(short).toUpperCase() + '/' + t.slice(2, 4) + t.slice(5, 7) + '/';
    const n = db.prepare('SELECT COUNT(*) c FROM exp_claims WHERE voucher_no LIKE ?').get(pre + '%').c + 1; return pre + String(n).padStart(3, '0');
  }
  app.post('/api/bd/act', authBh, async (req, res) => {
    const h = req.bh, b = req.body || {}; const c = db.prepare('SELECT * FROM exp_claims WHERE id=?').get(+b.id); if (!mine(h, c)) return bad(res, 'Not found', 404);
    const sup = db.prepare('SELECT mobile FROM supervisors WHERE code=?').get(c.code) || {};
    if (normMob(sup.mobile) === h.mobile || normMob(c.mobile) === h.mobile) return bad(res, 'You cannot approve your own claim.', 403); // maker ≠ checker
    const action = String(b.action || '').toUpperCase(); const lines = db.prepare('SELECT * FROM exp_lines WHERE claim_id=?').all(c.id);
    if (action === 'APPROVE') {
      if (!['SUBMITTED', 'VERIFIED'].includes(c.status)) return bad(res, 'Claim is ' + c.status + ' — cannot approve.');
      const open = lines.filter(l => l.check_status === 'PENDING' && parseFlags(l.flags).some(f => f.lvl === 'red'));
      if (open.length) return bad(res, open.length + ' red-flag line(s) need your OK or Reject first.');
      const vno = c.voucher_no || voucherNo(c); const now = nowStr(); const t = isoToday();
      db.prepare("UPDATE exp_lines SET check_status='OK', checked_by=?, checked_ts=? WHERE claim_id=? AND check_status='PENDING'").run(h.name, now, c.id);
      const appr = money(db.prepare("SELECT COALESCE(SUM(amount),0) s FROM exp_lines WHERE claim_id=? AND check_status<>'REJECTED'").get(c.id).s);
      db.prepare("UPDATE exp_claims SET status='APPROVED', approved_amount=?, voucher_no=?, verified_ts=COALESCE(verified_ts,?), verified_by=COALESCE(verified_by,?), verified_code=COALESCE(verified_code,?), approved_ts=?, approved_by=?, approved_code=?, pay_plan=? WHERE id=?")
        .run(appr, vno, now, h.name, 'BH' + h.id, now, h.name, 'BH' + h.id, nextSat(t), c.id);
      expLog(c.id, null, h, 'APPROVED + VOUCHER', vno + ' · Rs ' + appr);
    } else if (action === 'PAY') {
      if (c.status !== 'APPROVED') return bad(res, 'Only an approved claim can be marked paid.');
      const mode = String(b.pay_mode || '').trim(), ref = String(b.pay_ref || '').trim(); if (!mode) return bad(res, 'Pick how it was paid.'); if (!ref) return bad(res, mode === 'Cash' ? 'Type the cash voucher / receipt no.' : 'Type the UTR / transaction no.');
      db.prepare("UPDATE exp_claims SET status='PAID', paid_ts=?, paid_by=?, paid_code=?, pay_mode=?, pay_ref=? WHERE id=?").run(nowStr(), h.name, 'BH' + h.id, mode, ref, c.id);
      db.prepare("UPDATE exp_lines SET status=CASE WHEN check_status='REJECTED' THEN 'REJECTED' ELSE 'PAID' END WHERE claim_id=?").run(c.id); expLog(c.id, null, h, 'PAID', mode + ' ' + ref);
    } else if (action === 'RETURN') {
      if (!['SUBMITTED', 'VERIFIED'].includes(c.status)) return bad(res, 'Only a claim waiting for approval can be returned.');
      const why = String(b.reason || '').trim(); if (why.length < 5) return bad(res, 'Write why the claim is returned.');
      db.prepare("UPDATE exp_claims SET status='RETURNED', returned_ts=?, returned_by=?, return_reason=? WHERE id=?").run(nowStr(), h.name + ' (branch head)', why, c.id);
      db.prepare("UPDATE exp_lines SET status='OPEN', claim_id=NULL, check_status='PENDING', check_reason=NULL WHERE claim_id=? AND check_status<>'REJECTED'").run(c.id);
      db.prepare("UPDATE exp_lines SET status='REJECTED' WHERE claim_id=? AND check_status='REJECTED'").run(c.id); expLog(c.id, null, h, 'RETURNED', why);
    } else return bad(res, 'Unknown action.');
    try { if (app.locals.expBuildPdf) await app.locals.expBuildPdf(c.id); } catch (e) { console.error('voucher pdf', e.message); }
    const fresh = db.prepare('SELECT * FROM exp_claims WHERE id=?').get(c.id);
    if (action === 'APPROVE') voucherMail(fresh).catch(e => console.error('voucher mail', e.message));
    res.json({ ok: true, claim: fresh });
  });

  /* ---------------- LRs of my branches ---------------- */
  app.get('/api/bd/lrs', authBh, (req, res) => {
    const brs = brList(req.bh); const st = String(req.query.status || 'pending');
    const rows = db.prepare('SELECT l.id, l.ts, l.cn_no, l.branch, l.supervisor, l.vehicle_no, l.consignor, l.consignee, l.loading_station, l.delivery_station, l.ewb_no, l.consignee_pdf, l.driver_pdf, e.mailed_ts, e.mail_status, e.reminded_ts, e.erp_done_ts, e.erp_by FROM lrs l LEFT JOIN lr_erp e ON e.lr_id=l.id WHERE upper(l.branch) IN (' + brs.map(() => '?').join(',') + ')' + (st === 'pending' ? ' AND e.erp_done_ts IS NULL' : st === 'done' ? ' AND e.erp_done_ts IS NOT NULL' : '') + ' ORDER BY l.id DESC LIMIT 300').all(...brs);
    res.json({ rows });
  });
  app.post('/api/bd/erp-done', authBh, (req, res) => {
    const l = db.prepare('SELECT id, cn_no, branch FROM lrs WHERE id=?').get(+req.body.id); if (!l || !brList(req.bh).includes(String(l.branch).toUpperCase())) return bad(res, 'Not found', 404);
    const by = String(req.body.by || req.bh.name).trim().slice(0, 60);
    db.prepare('INSERT INTO lr_erp(lr_id,cn_no,branch) VALUES(?,?,?) ON CONFLICT(lr_id) DO NOTHING').run(l.id, l.cn_no, l.branch);
    db.prepare('UPDATE lr_erp SET erp_done_ts=COALESCE(erp_done_ts,?), erp_by=COALESCE(erp_by,?) WHERE lr_id=?').run(nowStr(), by + ' (branch desk)', l.id); res.json({ ok: true });
  });

  /* ---------------- HR / Directors: all claims (view) ---------------- */
  app.get('/api/hr/claims', authHr, (req, res) => {
    if (!hasExp) return res.json({ claims: [], heads: [] });
    const st = String(req.query.status || '').toUpperCase(); const br = String(req.query.branch || '').toUpperCase();
    const rows = db.prepare('SELECT * FROM exp_claims WHERE 1=1' + (st ? ' AND status=?' : '') + (br ? ' AND upper(branch)=?' : '') + ' ORDER BY id DESC LIMIT 500').all(...[st, br].filter(Boolean)).map(claimRow);
    const heads = db.prepare('SELECT name, branches, active FROM bd_heads').all();
    const headOf = b => heads.filter(h => h.active && brList(h).includes(String(b).toUpperCase())).map(h => h.name).join(', ');
    res.json({ claims: rows.map(c => ({ ...c, head: headOf(c.branch) })), noHead: [...new Set(rows.filter(c => !headOf(c.branch)).map(c => c.branch))] });
  });

  /* ---------------- robot mails ---------------- */
  const banned = /^(sg|ea|ruuchi\.gupta|vinod\.saharan)@bestroadways\.com$/i; // standing rules: never on robot mails
  function recips(branch) {
    const heads = db.prepare('SELECT * FROM bd_heads WHERE active=1').all().filter(h => brList(h).includes(String(branch).toUpperCase()) && h.email);
    const bm = (db.prepare('SELECT email FROM branches WHERE upper(name)=upper(?)').get(branch || '') || {}).email || '';
    const to = [...new Set(heads.map(h => h.email))].filter(x => !banned.test(x));
    const cc = String(bm).split(/[,;\s]+/).filter(x => /@/.test(x) && !banned.test(x) && !to.includes(x));
    if (String(branch).toUpperCase() === 'DRONAGIRI' && !to.includes('p.c.dronagiri@bestroadways.com')) cc.push('p.c.dronagiri@bestroadways.com');
    return { to: to.length ? to : cc.splice(0, cc.length), cc, heads };
  }
  const pdfAtt = c => { if (!c.pdf) return []; const f = path.join(__dirname, 'storage', String(c.pdf).replace(/^\/files\//, '')); return fs.existsSync(f) ? [{ name: (c.voucher_no || c.claim_no).replace(/[^A-Za-z0-9]+/g, '-') + '.pdf', type: 'application/pdf', data: fs.readFileSync(f) }] : []; };
  const box = (html) => '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin:6px 0 12px"><tr><td style="border:1px solid #d9d9d9;border-left:5px solid #c8102e;padding:10px 12px;color:#1c1c1e">' + html + '</td></tr></table>';
  const row = (k, v) => '<tr><td style="padding:6px 10px;border:1px solid #d9d9d9;color:#555;width:38%">' + k + '</td><td style="padding:6px 10px;border:1px solid #d9d9d9;color:#1c1c1e"><b>' + esc(v == null || v === '' ? '—' : v) + '</b></td></tr>';
  const btn = (href, label) => '<p style="margin:16px 0"><a href="' + href + '" style="display:inline-block;background:#c8102e;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border:2px solid #c8102e">' + label + '</a>&nbsp; <span style="color:#555">(' + esc(href) + ')</span></p>';
  const wrap = (body, branch) => '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1c1c1e;width:100%"><div style="border-top:6px solid #c8102e;padding-top:12px"></div><p>Dear ' + esc(branch) + ' branch head,</p>' + body + '<p>Regards,<br><b>LS App · BEST Auto Pilot</b><br>Best Roadways Limited</p></div>';
  async function claimMail(c, reminder) {
    const r = recips(c.branch); if (!r.to.length) return 'NO BRANCH HEAD / BRANCH EMAIL';
    const flags = db.prepare('SELECT flags FROM exp_lines WHERE claim_id=?').all(c.id).reduce((a, l) => a + parseFlags(l.flags).filter(f => f.lvl === 'red').length, 0);
    const link = PUBLIC() + '/branch#claim-' + c.id;
    const html = wrap(box('<b style="color:#c8102e">' + (reminder ? 'Still waiting for your approval.' : 'A loading supervisor has submitted an expense claim.') + '</b><br>Open it, check each line with its proof photo, then <b>Approve &amp; make voucher</b> (or return it with a reason). Plan: approve within 1 working day; payment on Saturday.') +
      '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">' + row('Claim no.', c.claim_no) + row('Supervisor', c.name + ' (' + c.code + ')') + row('Period', isoToDay(c.from_date) + ' to ' + isoToDay(c.to_date)) + row('Lines', c.line_count) + row('Amount claimed', 'Rs ' + money(c.amount)) + row('Red flags from system checks', flags) + row('Submitted', c.submitted_ts) + '</table>' +
      btn(link, 'Open &amp; approve') + '<p style="color:#555">The claim PDF with all proofs is attached.</p>' +
      '<p style="padding:8px 12px;border-left:5px solid #c8102e;color:#1c1c1e">सुपरवाइज़र ने खर्चे का क्लेम भेजा है। हर लाइन की फ़ोटो देखकर OK / Reject करें, फिर <b>Approve &amp; make voucher</b> दबाएँ। भुगतान शनिवार को।</p>', c.branch);
    await sendMail({ to: r.to, cc: r.cc, subject: (reminder ? 'REMINDER · ' : '') + 'Expense claim to approve · ' + c.claim_no + ' · ' + c.name + ' · Rs ' + money(c.amount), html, text: 'Expense claim ' + c.claim_no + ' from ' + c.name + ' (Rs ' + money(c.amount) + ') waits for your approval: ' + link, attachments: pdfAtt(c) });
    return 'SENT:' + r.to.concat(r.cc).join(', ');
  }
  async function voucherMail(c) {
    const r = recips(c.branch); if (!r.to.length || !smtpCfg().pass) return;
    const html = wrap(box('<b style="color:#c8102e">Voucher ' + esc(c.voucher_no) + ' is approved.</b><br>Pay ' + esc(c.name) + ' <b>Rs ' + money(c.approved_amount) + '</b> on the pay day, then open the claim and press <b>Mark paid</b> with the cash receipt no. / UTR.') +
      '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">' + row('Voucher no.', c.voucher_no) + row('Claim no.', c.claim_no) + row('Paid to', c.name + ' (' + c.code + ')') + row('Amount', 'Rs ' + money(c.approved_amount) + (c.amount !== c.approved_amount ? ' (claimed Rs ' + money(c.amount) + ')' : '')) + row('Approved by', c.approved_by + ' · ' + c.approved_ts) + row('Pay on', isoToDay(c.pay_plan)) + '</table>' +
      btn(PUBLIC() + '/branch#claim-' + c.id, 'Open voucher / Mark paid') + '<p style="color:#555">The debit voucher PDF with annexure and all proof photos is attached.</p>', c.branch);
    await sendMail({ to: r.to, cc: r.cc, subject: 'Voucher ' + c.voucher_no + ' approved · ' + c.name + ' · Rs ' + money(c.approved_amount) + ' · pay on ' + isoToDay(c.pay_plan), html, text: 'Voucher ' + c.voucher_no + ' approved, Rs ' + money(c.approved_amount) + ' to ' + c.name, attachments: pdfAtt(c) });
    db.prepare('INSERT INTO bd_mail(claim_id) VALUES(?) ON CONFLICT(claim_id) DO NOTHING').run(c.id); db.prepare('UPDATE bd_mail SET voucher_mailed_ts=? WHERE claim_id=?').run(nowStr(), c.id);
  }
  let busy = false;
  async function tick() {
    if (busy || !hasExp || !smtpCfg().pass || getS('BD_MAIL_ON', '1') !== '1') return; busy = true;
    try {
      const from = Number(getS('BD_MAIL_FROM_CLAIM', '0'));
      const fresh = db.prepare("SELECT c.* FROM exp_claims c LEFT JOIN bd_mail m ON m.claim_id=c.id WHERE c.id>? AND c.status='SUBMITTED' AND m.claim_id IS NULL ORDER BY c.id LIMIT 10").all(from);
      for (const c of fresh) { let st; try { st = await claimMail(c, false); } catch (e) { st = 'ERROR ' + e.message; } db.prepare('INSERT OR REPLACE INTO bd_mail(claim_id,mailed_ts,to_addr,status) VALUES(?,?,?,?)').run(c.id, nowStr(), (st.split('SENT:')[1] || ''), st.startsWith('SENT') ? 'SENT' : st); if (st.startsWith('ERROR')) break; }
      const due = db.prepare("SELECT c.*, m.mailed_ts FROM exp_claims c JOIN bd_mail m ON m.claim_id=c.id WHERE c.status IN ('SUBMITTED','VERIFIED') AND m.status='SENT' AND m.reminded_ts IS NULL").all()
        .filter(c => (Date.now() - Date.parse(dayToIso(c.mailed_ts) + 'T' + String(c.mailed_ts).slice(12, 20) + '+05:30')) / 3600000 >= 24);
      for (const c of due.slice(0, 10)) { try { await claimMail(c, true); db.prepare('UPDATE bd_mail SET reminded_ts=? WHERE claim_id=?').run(nowStr(), c.id); } catch (e) { break; } }
    } finally { busy = false; }
  }
  setInterval(() => tick().catch(e => console.error('bd tick', e.message)), 60000); setTimeout(() => tick().catch(() => {}), 8000);

  app.get('/branch', (req, res) => res.sendFile(path.join(__dirname, 'public', 'branch.html')));
  console.log('Branch head desk ready (/branch)' + (hasExp ? '' : ' · expense module not found'));
};
