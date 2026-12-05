// 179 · LS App — attendance regularisation + daily attendance WhatsApp to every supervisor · v1.0 · 28 Nov 2026 (Director)
// 1) REGULARISATION (F.M.S: Request → Approve → Register corrected)
//    A supervisor who missed a punch asks for correction in the app within REG_DAYS days (default 3):
//      absent day (no check-in)  → gives in + out time and the reason
//      check-in without check-out → gives the out time and the reason
//    The BRANCH HEAD of his branch approves or rejects (maker ≠ checker). More than REG_MAX (default 3) requests in a
//    month → only HR can decide. On approval the missing punch(es) are written to the attendance table with the note
//    "Regularised LS-AR-0001 · approved by …", so the month register turns P by itself and every correction is traceable.
// 2) DAILY WHATSAPP to EVERY loading supervisor (Mon–Sat, about the previous working day): his status + month to date,
//    one approved DoubleTick template (setting RG_TPL_DAY; blank = off). Where it is sent, the older exception
//    templates (no check-in / no check-out) of robot 133 are marked as covered, so nobody gets two messages.
//    The LRs-not-in-ERP reminder of robot 133 is untouched. Branches in RM_SKIP_BRANCHES are left out, as in 133.
// RJ science: F.M.S step with a named doer and planned time (BMP-S s.201+) — approve within 1 working day;
//             negative MIS (BMP-S s.484+) — approver sees only what waits on him; maker ≠ checker (BMP W1 p.69).
const path = require('path');

module.exports = function mountRegular(app, ctx) {
  const { db, authAdmin, authHr, authHrEdit, hrLog, people, shifts, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS, setS, PUBLIC } = ctx;
  const authSup = (req, res, next) => app.locals.authSup ? app.locals.authSup(req, res, next) : res.status(503).json({ error: 'Not ready' });
  const authBh = (req, res, next) => app.locals.authBh ? app.locals.authBh(req, res, next) : res.status(401).json({ error: 'Branch desk not installed.' });
  db.exec(`CREATE TABLE IF NOT EXISTS ls_reg (id INTEGER PRIMARY KEY AUTOINCREMENT, req_no TEXT UNIQUE, ts TEXT, ms INTEGER, code TEXT, name TEXT, mobile TEXT, branch TEXT,
    day_iso TEXT, kind TEXT, in_time TEXT, out_time TEXT, why TEXT, reason TEXT, over_limit INTEGER DEFAULT 0, month_n INTEGER DEFAULT 1,
    status TEXT DEFAULT 'Pending', decided_by TEXT, decided_role TEXT, decided_ts TEXT, decide_note TEXT, mail_status TEXT);
    CREATE INDEX IF NOT EXISTS idx_ls_reg ON ls_reg(code, day_iso);
    CREATE TABLE IF NOT EXISTS rm_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, run_day TEXT, kind TEXT, branch TEXT, code TEXT, name TEXT,
    mobile TEXT, template TEXT, detail TEXT, status TEXT)`);

  const R = {
    days: () => Math.max(1, Math.min(10, Number(getS('REG_DAYS', '3')) || 3)),
    max: () => Math.max(1, Math.min(31, Number(getS('REG_MAX', '3')) || 3)),
    shiftMax: () => Number(getS('SHIFT_MAX_H', '18')) || 18,
    tplDay: () => String(getS('RG_TPL_DAY', '') || '').trim(),
    time: () => getS('RG_TIME', '10:20'),
    skip: () => String(getS('RM_SKIP_BRANCHES', 'DRONAGIRI')).toUpperCase().split(/[,;]+/).map(s => s.trim()).filter(Boolean),
    lang: () => getS('RM_TPL_LANG', 'hi'),
    relayUrl: () => getS('RM_RELAY_URL', 'https://wa-relay.auto-pilot.best/send'),
    waMode: () => getS('RM_WA_MODE', 'OFF')
  };
  const bad = (res, msg, code) => res.status(code || 400).json({ error: msg });
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dow = iso => new Date(iso + 'T00:00:00Z').getUTCDay();
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const label = iso => DOW[dow(iso)] + ' ' + isoToDay(iso).slice(0, 6);
  const msOf = (iso, hm) => Date.parse(iso + 'T' + hm + ':00+05:30');
  const normMob = m => String(m || '').replace(/\D/g, '').slice(-10);
  const brList = h => String(h.branches || '').toUpperCase().split(/\s*,\s*/).filter(Boolean);
  const banned = /^(sg|ea|ruuchi\.gupta|vinod\.saharan)@bestroadways\.com$/i; // standing rule: never on robot mails
  const stOf = (code, iso) => { const sh = shifts(code, iso, iso)[iso]; return { sh, st: sh && sh.o ? 'P' : sh ? 'I' : 'A', inT: sh ? String(sh.i.ts).slice(12, 17) : '', outT: sh && sh.o ? String(sh.o.ts).slice(12, 17) : '' }; };
  const monthUsed = (code, iso) => db.prepare("SELECT COUNT(*) c FROM ls_reg WHERE code=? AND substr(day_iso,1,7)=? AND status IN ('Pending','Approved')").get(code, iso.slice(0, 7)).c;
  const view = r => ({ id: r.id, no: r.req_no, ts: r.ts, code: r.code, name: r.name, mobile: r.mobile, branch: r.branch, day: r.day_iso, dayLabel: label(r.day_iso), kind: r.kind,
    in_time: r.in_time, out_time: r.out_time, why: r.why, reason: r.reason, over_limit: !!r.over_limit, month_n: r.month_n, status: r.status,
    decided_by: r.decided_by || '', decided_role: r.decided_role || '', decided_ts: r.decided_ts || '', decide_note: r.decide_note || '' });

  /* ---------------- mail to the approver ---------------- */
  async function mail(r) {
    if (!smtpCfg().pass) return 'NO SMTP';
    let heads = []; try { heads = db.prepare('SELECT email, branches FROM bd_heads WHERE active=1').all().filter(h => h.email && brList(h).includes(String(r.branch).toUpperCase())).map(h => h.email); } catch (e) { }
    const bm = String((db.prepare('SELECT email FROM branches WHERE upper(name)=upper(?)').get(r.branch || '') || {}).email || '').split(/[,;\s]+/).filter(x => /@/.test(x));
    let hr = []; try { hr = db.prepare("SELECT email FROM hr_users WHERE active=1 AND email<>''").all().map(h => h.email).filter(Boolean); } catch (e) { }
    let to = [...new Set(r.over_limit ? hr : heads)].filter(x => !banned.test(x));
    let cc = [...new Set([...(r.over_limit ? heads : hr), ...bm])].filter(x => x && !banned.test(x) && !to.includes(x));
    if (!to.length) { to = cc; cc = []; } if (!to.length) return 'NO APPROVER EMAIL';
    const what = r.kind === 'FULL' ? 'Absent in the app. Says he was on duty ' + r.in_time + ' to ' + r.out_time + '.' : 'Checked in at ' + r.in_time + ', no check-out. Says he left at ' + r.out_time + '.';
    const row = (k, v) => v ? '<tr><td style="padding:4px 10px;color:#666">' + k + '</td><td style="padding:4px 10px"><b>' + esc(v) + '</b></td></tr>' : '';
    const link = PUBLIC() + '/regular';
    const subj = 'Attendance correction to approve · ' + r.req_no + ' · ' + r.name + ' · ' + r.branch + ' · ' + label(r.day_iso) + (r.over_limit ? ' · OVER MONTHLY LIMIT (HR)' : '');
    const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>A loading supervisor has asked for an attendance correction in the LS App.</p><table style="border-collapse:collapse">' +
      row('Request', r.req_no) + row('Supervisor', r.name + ' (' + r.code + ')') + row('Branch', r.branch) + row('Day', label(r.day_iso)) + row('What', what) + row('Reason', r.why + ' — ' + r.reason) +
      row('Requests this month', r.month_n + (r.over_limit ? ' (limit ' + R.max() + ' — only HR can decide)' : ' of ' + R.max() + ' allowed')) + row('Call him on', r.mobile) + '</table>' +
      '<p>' + (r.over_limit ? 'HR: ' : 'Branch head: ') + 'check with the branch that he was really on duty, then Approve or Reject at <a href="' + link + '">' + link + '</a> within 1 working day. ' +
      'On approval the register shows the day as Present. From December 2026 salary is paid on app attendance only.</p>' +
      '<p style="color:#777;font-size:12px">Automatic mail from the LS App (robot 179).</p></div>';
    await sendMail({ to, cc, subject: subj, html, text: subj + '\n' + what + '\nReason: ' + r.why + ' — ' + r.reason + '\n' + link });
    return 'SENT';
  }

  /* ---------------- supervisor side ---------------- */
  app.get('/api/reg/mine', authSup, (req, res) => {
    const s = req.sup, today = isoToday(); const mine = db.prepare('SELECT * FROM ls_reg WHERE code=? ORDER BY id DESC LIMIT 30').all(s.code);
    const days = []; for (let k = 1; k <= 7; k++) {
      const iso = addDays(today, -k); const a = stOf(s.code, iso); const rq = mine.find(r => r.day_iso === iso && r.status !== 'Rejected') || mine.find(r => r.day_iso === iso);
      days.push({ iso, label: label(iso), sun: dow(iso) === 0, st: a.st, inT: a.inT, outT: a.outT, req: rq ? { no: rq.req_no, status: rq.status, note: rq.decide_note || '' } : null,
        can: k <= R.days() && a.st !== 'P' && !(rq && rq.status !== 'Rejected') });
    }
    res.json({ days, rows: mine.map(view), rules: { days: R.days(), max: R.max(), used: monthUsed(s.code, today) } });
  });
  app.post('/api/reg', authSup, async (req, res) => {
    const s = req.sup, b = req.body || {}, today = isoToday(); const iso = String(b.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso >= today) return bad(res, 'Choose a past day.');
    if (iso < addDays(today, -R.days())) return bad(res, 'Correction can be asked only within ' + R.days() + ' days. Speak to HR.');
    const a = stOf(s.code, iso); if (a.st === 'P') return bad(res, 'That day is already Present.');
    if (db.prepare("SELECT 1 FROM ls_reg WHERE code=? AND day_iso=? AND status IN ('Pending','Approved')").get(s.code, iso)) return bad(res, 'A request for that day is already there.');
    const kind = a.st === 'A' ? 'FULL' : 'OUT'; const inT = kind === 'FULL' ? String(b.inTime || '') : a.inT; const outT = String(b.outTime || '');
    if (!/^\d{2}:\d{2}$/.test(inT) || !/^\d{2}:\d{2}$/.test(outT)) return bad(res, kind === 'FULL' ? 'Give both the in time and the out time.' : 'Give the out time.');
    const inMs = kind === 'FULL' ? msOf(iso, inT) : a.sh.i.ms; let outMs = msOf(iso, outT); if (outMs <= inMs) outMs = msOf(addDays(iso, 1), outT);
    if ((outMs - inMs) / 3600000 > R.shiftMax()) return bad(res, 'Out time is more than ' + R.shiftMax() + ' hours after the in time.');
    if (outMs > Date.now()) return bad(res, 'Out time cannot be in the future.');
    const why = String(b.why || '').trim().slice(0, 80), reason = String(b.reason || '').trim().slice(0, 400);
    if (!why) return bad(res, 'Choose the reason.'); if (reason.length < 10) return bad(res, 'Write what happened in one line (at least 10 letters).');
    const n = monthUsed(s.code, iso) + 1; const over = n > R.max() ? 1 : 0;
    const id = db.prepare('INSERT INTO ls_reg(ts,ms,code,name,mobile,branch,day_iso,kind,in_time,out_time,why,reason,over_limit,month_n) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(nowStr(), Date.now(), s.code, s.name, normMob(s.mobile), s.branch || '', iso, kind, inT, outT, why, reason, over, n).lastInsertRowid;
    const no = 'LS-AR-' + String(id).padStart(4, '0'); db.prepare('UPDATE ls_reg SET req_no=? WHERE id=?').run(no, id);
    const r = db.prepare('SELECT * FROM ls_reg WHERE id=?').get(id);
    let st; try { st = await mail(r); } catch (e) { st = 'ERROR ' + e.message; } db.prepare('UPDATE ls_reg SET mail_status=? WHERE id=?').run(st, id);
    res.json({ ok: true, request: view(r), approver: over ? 'HR' : 'branch head' });
  });

  /* ---------------- approver side (branch head for his branches · HR for all) ---------------- */
  const list = brs => db.prepare("SELECT * FROM ls_reg ORDER BY (status<>'Pending'), id DESC LIMIT 400").all().filter(r => !brs || brs.includes(String(r.branch).toUpperCase())).map(view);
  const decide = db.transaction((id, who, b) => {
    const r = db.prepare('SELECT * FROM ls_reg WHERE id=?').get(id); if (!r) throw new Error('No such request.');
    if (who.brs && !who.brs.includes(String(r.branch).toUpperCase())) throw new Error('Not your branch.');
    if (r.status !== 'Pending') throw new Error('This request is already ' + r.status + '.');
    if (who.role === 'branch head' && r.over_limit) throw new Error('Over the monthly limit of ' + R.max() + ' — only HR can decide this one.');
    if (who.mobile && normMob(who.mobile) === normMob(r.mobile)) throw new Error('You cannot decide your own request.'); // maker ≠ checker
    const note = String(b.note || '').trim().slice(0, 300);
    if (!b.approve) {
      if (note.length < 5) throw new Error('Write why it is rejected (the supervisor sees this).');
      db.prepare("UPDATE ls_reg SET status='Rejected', decided_by=?, decided_role=?, decided_ts=?, decide_note=? WHERE id=?").run(who.name, who.role, nowStr(), note, id);
      hrLog(who.name + (who.role === 'HR' ? '' : ' (' + who.role + ')'), 'Rejected attendance correction ' + r.req_no + ' ' + r.name + ' ' + r.day_iso + ' — ' + note); return;
    }
    const p = db.prepare('SELECT * FROM supervisors WHERE code=?').get(r.code); if (!p) throw new Error('Supervisor not found.');
    const a = stOf(r.code, r.day_iso); if (a.st === 'P') throw new Error('That day is already Present in the register.');
    const tag = 'Regularised ' + r.req_no + ' · approved by ' + who.name + ' (' + who.role + ') · ' + r.why + (note ? ' · ' + note : '');
    const ins = db.prepare('INSERT INTO attendance(ts,day,code,name,branch,division,type,lat,lng,accuracy,address,photo,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const inMs = a.sh ? a.sh.i.ms : msOf(r.day_iso, r.in_time);
    if (!a.sh) ins.run(isoToDay(r.day_iso) + ' ' + r.in_time + ':00', isoToDay(r.day_iso), r.code, p.name, p.branch, p.division || '', 'IN', null, null, null, '', '', tag);
    let outIso = r.day_iso; if (msOf(outIso, r.out_time) <= inMs) outIso = addDays(outIso, 1);
    if ((msOf(outIso, r.out_time) - inMs) / 3600000 > R.shiftMax()) throw new Error('Out time is more than ' + R.shiftMax() + ' hours after the check-in — reject it and ask him to send it again.');
    ins.run(isoToDay(outIso) + ' ' + r.out_time + ':00', isoToDay(outIso), r.code, p.name, p.branch, p.division || '', 'OUT', null, null, null, '', '', tag);
    if (stOf(r.code, r.day_iso).st !== 'P') throw new Error('Could not close the day — tell the Director\'s office.');
    db.prepare("UPDATE ls_reg SET status='Approved', decided_by=?, decided_role=?, decided_ts=?, decide_note=? WHERE id=?").run(who.name, who.role, nowStr(), note, id);
    hrLog(who.name + (who.role === 'HR' ? '' : ' (' + who.role + ')'), 'Approved attendance correction ' + r.req_no + ' ' + r.name + ' (' + r.code + ') ' + r.day_iso + ' ' + (a.sh ? 'out ' + r.out_time : r.in_time + '–' + r.out_time) + ' — ' + r.why);
  });
  const act = who => (req, res) => { try { decide(Number(req.params.id), who(req), req.body || {}); res.json({ ok: true, request: view(db.prepare('SELECT * FROM ls_reg WHERE id=?').get(Number(req.params.id))) }); } catch (e) { bad(res, e.message); } };
  const rules = () => ({ days: R.days(), max: R.max() });
  app.get('/api/hr/reg', authHr, (req, res) => res.json({ role: 'HR', me: req.hr.name, canEdit: !!req.hr.can_edit, rows: list(null), rules: rules(), daily: { template: R.tplDay(), time: R.time(), lastRun: getS('RG_LAST_RUN', ''), lastResult: getS('RG_LAST_RESULT', '') } }));
  app.post('/api/hr/reg/:id', authHrEdit, act(req => ({ name: req.hr.name, role: 'HR', mobile: req.hr.mobile || '' })));
  app.get('/api/bd/reg', authBh, (req, res) => res.json({ role: 'branch head', me: req.bh.name, canEdit: true, rows: list(brList(req.bh)), rules: rules() }));
  app.post('/api/bd/reg/:id', authBh, act(req => ({ name: req.bh.name, role: 'branch head', mobile: req.bh.mobile, brs: brList(req.bh) })));
  app.get('/regular', (req, res) => res.sendFile(path.join(__dirname, 'public', 'regular.html')));
  app.post('/api/hr/reg-settings', authAdmin, (req, res) => {
    const b = req.body || {};
    if (typeof b.tplDay === 'string') setS('RG_TPL_DAY', b.tplDay.trim());
    if (b.time && /^\d{2}:\d{2}$/.test(b.time)) setS('RG_TIME', b.time);
    if (b.days) setS('REG_DAYS', Number(b.days) || 3); if (b.max) setS('REG_MAX', Number(b.max) || 3);
    res.json({ ok: true, template: R.tplDay(), time: R.time(), rules: rules() });
  });

  /* ---------------- daily WhatsApp to every supervisor ---------------- */
  const prevWorkDay = iso => { let d = addDays(iso, -1); if (dow(d) === 0) d = addDays(d, -1); return d; };
  const nameOf = p => (!p.name || /FULL NAME/i.test(p.name)) ? 'जी' : String(p.name).replace(/\s+/g, ' ').trim().split(' ').map(w => w[0] + w.slice(1).toLowerCase()).join(' ');
  function relaySend(mobile, template, params) {
    const key = process.env.WA_RELAY_KEY || ''; if (!key) return Promise.resolve({ ok: false, status: 0, body: 'relay key not set (WA_RELAY_KEY)' });
    return fetch(R.relayUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BRL-Relay-Key': key }, body: JSON.stringify({ to: '91' + mobile, templateName: template, language: R.lang(), placeholders: params }), signal: AbortSignal.timeout(20000) })
      .then(async r => { const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (e) { } return { ok: r.ok && j.ok !== false, status: r.status, body: t.slice(0, 300) }; })
      .catch(e => ({ ok: false, status: 0, body: e.message }));
  }
  const had = (run, code, tpl) => db.prepare("SELECT 1 FROM rm_log WHERE run_day=? AND kind='WA' AND code=? AND template=? AND status IN ('SENT','DRY','TEST')").get(run, code, tpl);
  const logRm = (run, p, tpl, detail, status) => db.prepare('INSERT INTO rm_log(ts,run_day,kind,branch,code,name,mobile,template,detail,status) VALUES(?,?,?,?,?,?,?,?,?,?)').run(nowStr(), run, 'WA', p.branch || '', p.code || '', p.name || '', p.mobile || '', tpl, String(detail || '').slice(0, 500), status);
  function dayLine(p, dayIso) {
    const a = stOf(p.code, dayIso); const ym = dayIso.slice(0, 7); const mo = shifts(p.code, ym + '-01', dayIso); let P = 0, I = 0, A = 0;
    for (let d = ym + '-01'; d <= dayIso; d = addDays(d, 1)) { const s = mo[d]; if (s && s.o) P++; else if (s) I++; else if (dow(d) !== 0) A++; }
    const st = a.st === 'P' ? 'उपस्थित (Present) ' + a.inT + ' – ' + a.outT : a.st === 'I' ? 'अधूरी – चेक-इन ' + a.inT + ', चेक-आउट नहीं' : 'अनुपस्थित (Absent) – चेक-इन नहीं';
    return { st: a.st, params: [nameOf(p), label(dayIso), st, 'उपस्थित ' + P + ' · अधूरी ' + I + ' · अनुपस्थित ' + A] };
  }
  let busy = false;
  async function runDaily() {
    if (busy) return { busy: true }; busy = true;
    try {
      const tpl = R.tplDay(), today = isoToday(), dayIso = prevWorkDay(today), skip = R.skip(); const out = { sent: 0, failed: 0, skipped: 0 };
      if (!tpl || R.waMode() !== 'LIVE') return { off: true };
      const abs = getS('RM_TPL_ABS', 'ls_punch_missing'), outT = getS('RM_TPL_OUT', 'ls_checkout_missing');
      for (const p of people().filter(x => !skip.includes(String(x.branch || '').toUpperCase()))) {
        const mob = normMob(p.mobile); if (mob.length !== 10) { out.skipped++; continue; }
        if (had(today, p.code, tpl) || had(today, p.code, abs) || had(today, p.code, outT)) { out.skipped++; continue; } // already told today
        const d = dayLine(p, dayIso); const r = await relaySend(mob, tpl, d.params);
        logRm(today, p, tpl, d.params.join(' | ') + ' → ' + r.status + ' ' + r.body, r.ok ? 'SENT' : 'FAIL');
        if (r.ok) { out.sent++; [abs, outT].forEach(t => logRm(today, p, t, 'covered by ' + tpl, 'DRY')); } else out.failed++; // failed → robot 133 still sends its own
        await new Promise(z => setTimeout(z, 400));
      }
      setS('RG_LAST_RUN', today); setS('RG_LAST_RESULT', nowStr() + ' · ' + label(dayIso) + ' · sent ' + out.sent + ', failed ' + out.failed + ', skipped ' + out.skipped);
      return { ok: true, day: dayIso, ...out };
    } finally { busy = false; }
  }
  setInterval(() => {
    const n = new Date(Date.now() + 5.5 * 3600000); if (n.getUTCDay() === 0) return; const today = n.toISOString().slice(0, 10);
    const hm = String(n.getUTCHours()).padStart(2, '0') + ':' + String(n.getUTCMinutes()).padStart(2, '0');
    if (R.tplDay() && hm >= R.time() && getS('RG_LAST_RUN', '') !== today) runDaily().catch(e => { busy = false; console.error('daily attendance WA', e.message); });
  }, 60000);
  app.get('/api/hr/reg-preview', authHr, (req, res) => { const d = prevWorkDay(isoToday()); const skip = R.skip(); res.json({ day: d, template: R.tplDay(), rows: people().filter(x => !skip.includes(String(x.branch || '').toUpperCase())).map(p => ({ code: p.code, name: p.name, branch: p.branch, text: dayLine(p, d).params })) }); });
  app.post('/api/hr/reg-run', authAdmin, async (req, res) => { try { res.json(await runDaily()); } catch (e) { res.status(500).json({ error: e.message }); } });
  app.locals.regRunDaily = runDaily;
  console.log('Attendance regularisation ready (/regular) · daily attendance WhatsApp ' + (R.tplDay() ? 'template ' + R.tplDay() : 'OFF until the template is set'));
};
