// 227 · LS App — same-day alerts + END-OF-DAY report · v1.0 · 30 Nov 2026 (Director)
// Director, 30 Nov 18:20: notify the loading supervisor (personal WhatsApp) AND the branch (mail) when
//   · he has not marked present / absent properly (no check-in, or check-in without check-out)
//   · his app LR is not created in the ERP (checked against the ERP dump, not a button)
//   · he is not using the app (branch loads by the old method: ERP CNs that day that are not app LRs)
// plus a day report and an end-of-the-day report.
//
// What runs (Mon–Sat; Sunday off; branches in RM_SKIP_BRANCHES left out, same as robot 133):
//   MIDDAY  (EOD_MID_TIME, default 11:30) — about TODAY: WhatsApp to every supervisor with no check-in yet.
//   EOD     (EOD_TIME, default 19:30)     — about TODAY:
//            WhatsApp to each supervisor: no check-in · check-in without check-out · app LRs not in the ERP ·
//              (optional, template EOD_TPL_NOUSE) checked in but no LR in the app while his branch made ERP CNs
//            ONE mail per branch (branch mailbox + branch heads, HR in CC): status of every supervisor, LRs made in the
//              app today, ERP dump today (all CNs of the LR office vs app MOB… CNs = loadings outside the app),
//              app LRs still not in the ERP, supervisors who never used the app.
//            ONE summary mail to HR (all branches in one table).
//   The morning report about the previous day stays with robots 133 (10:30) and 179 (10:20).
// ERP data: the HR Register robot (133b) posts per LR office per day {total CNs, MOB CNs} to /api/hr/erp-day.
// RJ science: negative MIS (BMP-S s.484+) — only exceptions go to the doer; F.M.S planned vs actual (BMP-S s.201+) —
//   step "LR in app → ERP", actual confirmed from the ERP dump; same-day feedback to the doer (BMP W11, P.C follow-up).
const crypto = require('crypto');

module.exports = function mountEod(app, ctx) {
  const { db, authAdmin, authHr, people, shifts, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS, setS } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS rm_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, run_day TEXT, kind TEXT, branch TEXT, code TEXT, name TEXT,
    mobile TEXT, template TEXT, detail TEXT, status TEXT);
    CREATE TABLE IF NOT EXISTS erp_day (day TEXT, branch TEXT, total INTEGER, mob INTEGER, updated TEXT, PRIMARY KEY(day, branch));`);

  const S = {
    skip: () => getS('RM_SKIP_BRANCHES', 'DRONAGIRI').toUpperCase().split(/[,;]+/).map(s => s.trim()).filter(Boolean),
    on: () => getS('EOD_ON', '1') === '1',
    eod: () => getS('EOD_TIME', '19:30'),
    mid: () => getS('EOD_MID_TIME', '11:30'),
    wa: () => getS('RM_WA_MODE', 'OFF'),
    test: () => String(getS('RM_TEST_MOBILE', '')).replace(/\D/g, '').slice(-10),
    lang: () => getS('RM_TPL_LANG', 'hi'),
    tpl: k => k === 'nouse' ? getS('EOD_TPL_NOUSE', '') : getS('RM_TPL_' + k.toUpperCase(), { abs: 'ls_punch_missing', out: 'ls_checkout_missing', erp: 'ls_lr_erp_pending' }[k]),
    relayUrl: () => getS('RM_RELAY_URL', 'https://wa-relay.auto-pilot.best/send'),
    erpHours: () => Number(getS('RM_ERP_HOURS', '3'))
  };
  const relayKey = () => {
    if (process.env.WA_RELAY_KEY) return process.env.WA_RELAY_KEY;
    try { const c = require('/var/www/wa-relay/config.js'); if (c && c.relay_secret && !/^PASTE_/.test(c.relay_secret)) return c.relay_secret; } catch (e) { }
    return '';
  };
  const banned = /^(sg|ea|ruuchi\.gupta|vinod\.saharan)@bestroadways\.com$/i;   // standing rule: never on robot mails
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dow = iso => new Date(iso + 'T00:00:00Z').getUTCDay();
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const label = iso => DOW[dow(iso)] + ' ' + isoToDay(iso).slice(0, 6);
  const nameOf = p => (!p.name || /FULL NAME/i.test(p.name)) ? 'जी' : String(p.name).replace(/\s+/g, ' ').trim().split(' ').map(w => w[0] + w.slice(1).toLowerCase()).join(' ');
  const nowIst = () => new Date(Date.now() + 5.5 * 3600000);
  const tsMs = ts => { const iso = dayToIso(ts); return iso ? Date.parse(iso + 'T' + String(ts).slice(12, 20) + '+05:30') : 0; };

  /* ---------------- facts for one day ---------------- */
  function pendingLrs(code) {
    const cut = Date.now() - S.erpHours() * 3600000;
    return db.prepare('SELECT l.cn_no, l.ts, l.branch, l.supervisor, l.vehicle_no, l.consignor, l.delivery_station FROM lrs l LEFT JOIN lr_erp e ON e.lr_id=l.id WHERE e.erp_done_ts IS NULL AND l.code=? ORDER BY l.id')
      .all(code).filter(r => tsMs(r.ts) && tsMs(r.ts) <= cut);
  }
  function lrsOn(code, dayIso) {
    return db.prepare('SELECT cn_no, ts, vehicle_no FROM lrs WHERE code=? ORDER BY id').all(code).filter(r => dayToIso(r.ts) === dayIso);
  }
  function build(dayIso) {
    const skip = S.skip(); const ym = dayIso.slice(0, 7);
    return people().filter(p => !skip.includes(String(p.branch || '').toUpperCase())).map(p => {
      const sh = shifts(p.code, dayIso, dayIso)[dayIso]; const st = sh && sh.o ? 'P' : sh ? 'I' : 'A';
      const mo = shifts(p.code, ym + '-01', dayIso); let P = 0, I = 0, A = 0;
      for (let d = ym + '-01'; d <= dayIso; d = addDays(d, 1)) { const s = mo[d]; if (s && s.o) P++; else if (s) I++; else if (dow(d) !== 0) A++; }
      const ever = db.prepare('SELECT COUNT(*) c FROM attendance WHERE code=?').get(p.code).c;
      return { ...p, branch: String(p.branch || '').toUpperCase(), st, P, I, A, ever, inTs: sh ? String(sh.i.ts).slice(12, 17) : '', outTs: sh && sh.o ? String(sh.o.ts).slice(12, 17) : '',
        lrs: lrsOn(p.code, dayIso), erp: pendingLrs(p.code) };
    });
  }
  const erpDay = (dayIso, br) => db.prepare('SELECT total, mob, updated FROM erp_day WHERE day=? AND upper(branch)=?').get(dayIso, br) || null;

  /* ---------------- WhatsApp through the BRL relay (DoubleTick, approved templates) ---------------- */
  function relaySend(mobile, template, params) {
    const key = relayKey(); if (!key) return Promise.resolve({ ok: false, status: 0, body: 'relay key not set (WA_RELAY_KEY)' });
    const body = JSON.stringify({ to: '91' + mobile, templateName: template, language: S.lang(), placeholders: params });
    return fetch(S.relayUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BRL-Relay-Key': key }, body, signal: AbortSignal.timeout(20000) })
      .then(async r => { const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (e) { } return { ok: r.ok && j.ok !== false, status: r.status, body: t.slice(0, 300) }; })
      .catch(e => ({ ok: false, status: 0, body: e.message }));
  }
  const already = (run, kind, code, tpl) => db.prepare("SELECT 1 FROM rm_log WHERE run_day=? AND kind=? AND code=? AND template=? AND status IN ('SENT','DRY','TEST')").get(run, kind, code, tpl);
  const log = (run, kind, p, tpl, detail, status) => db.prepare('INSERT INTO rm_log(ts,run_day,kind,branch,code,name,mobile,template,detail,status) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(nowStr(), run, kind, p.branch || '', p.code || '', p.name || '', p.mobile || '', tpl, String(detail || '').slice(0, 500), status);

  async function sendAll(run, kind, list) {          // list: [{p, k, params}]
    const mode = S.wa(); let testLeft = 3; const out = { sent: 0, failed: 0, dry: 0 };
    for (const m of list) {
      const mob = String(m.p.mobile || '').replace(/\D/g, '').slice(-10); if (mob.length !== 10) continue;
      const tpl = S.tpl(m.k); if (!tpl || already(run, kind, m.p.code, tpl)) continue;
      if (mode === 'OFF') { log(run, kind, m.p, tpl, m.params.join(' | '), 'DRY'); out.dry++; continue; }
      const to = mode === 'TEST' ? S.test() : mob; if (mode === 'TEST' && (!to || testLeft-- <= 0)) continue;
      const r = await relaySend(to, tpl, m.params);
      log(run, kind, m.p, tpl, (mode === 'TEST' ? '[TEST→' + to + '] ' : '') + m.params.join(' | ') + ' → ' + r.status + ' ' + r.body, r.ok ? (mode === 'TEST' ? 'TEST' : 'SENT') : 'FAIL');
      if (r.ok) out.sent++; else out.failed++;
      await new Promise(z => setTimeout(z, 400));
    }
    return out;
  }
  const lrList = l => { const a = l.map(r => r.cn_no); return a.slice(0, 12).join(', ') + (a.length > 12 ? ' +' + (a.length - 12) + ' more' : ''); };

  /* ---------------- mails ---------------- */
  function recips(branch) {
    const b = db.prepare('SELECT email FROM branches WHERE upper(name)=upper(?)').get(branch) || {};
    let heads = []; try { heads = db.prepare('SELECT email, branches FROM bd_heads WHERE active=1').all().filter(h => h.email && String(h.branches).toUpperCase().split(',').map(s => s.trim()).includes(branch)).map(h => h.email); } catch (e) { }
    const to = [...new Set([b.email, ...heads].filter(Boolean))].filter(x => !banned.test(x));
    const cc = [...new Set(hrMails())].filter(x => x && !banned.test(x) && !to.includes(x));
    return { to, cc };
  }
  function hrMails() {
    let hr = []; try { hr = db.prepare("SELECT email FROM hr_users WHERE active=1 AND email<>''").all().map(h => h.email); } catch (e) { }
    return hr.concat(String(getS('RM_MAIL_CC', '')).split(/[,;\s]+/).filter(Boolean)).filter(x => !banned.test(x));
  }
  const TD = 'style="border:1px solid #ddd;padding:5px 8px;font-size:13px"', TH = 'style="border:1px solid #ddd;padding:5px 8px;font-size:13px;background:#f3f3f3;text-align:left"';
  const tbl = (head, data) => data.length ? '<table style="border-collapse:collapse;margin:6px 0 14px">' + '<tr>' + head.map(h => '<th ' + TH + '>' + h + '</th>').join('') + '</tr>' +
    data.map(r => '<tr>' + r.map(c => '<td ' + TD + '>' + esc(c) + '</td>').join('') + '</tr>').join('') + '</table>' : '<p style="color:#1b5e20;margin:4px 0 14px">None ✔</p>';
  const h3 = (t, c) => '<h3 style="margin:16px 0 4px;color:' + (c || '#222') + ';font-size:15px">' + t + '</h3>';
  function branchFacts(br, rows, dayIso) {
    const A = rows.filter(r => r.st === 'A'), I = rows.filter(r => r.st === 'I'), P = rows.filter(r => r.st === 'P');
    const appLrs = rows.reduce((n, r) => n + r.lrs.length, 0), erp = rows.flatMap(r => r.erp.map(l => ({ ...l, sup: r.name })));
    const e = erpDay(dayIso, br); const outside = e ? Math.max(0, e.total - e.mob) : null;
    const noUse = rows.filter(r => r.st !== 'A' && !r.lrs.length && outside > 0);
    const never = rows.filter(r => !r.ever);
    return { A, I, P, appLrs, erp, e, outside, noUse, never };
  }
  function branchMail(br, rows, dayIso) {
    const f = branchFacts(br, rows, dayIso);
    const erpLine = f.e ? 'ERP dump today (LR office ' + br + '): <b>' + f.e.total + ' CNs</b>, of which <b>' + f.e.mob + '</b> made in the app → <b style="color:#c8102e">' + f.outside + ' loadings outside the app</b> <span style="color:#777">(dump as of ' + esc(f.e.updated) + '; counts every CN of the office)</span>'
      : 'ERP dump for today not received yet.';
    const html = '<div style="font-family:Arial,sans-serif;color:#222;max-width:780px">' +
      '<p>Dear ' + esc(br.charAt(0) + br.slice(1).toLowerCase()) + ' team,</p>' +
      '<p><b>End-of-day report · Loading Supervisor App · ' + label(dayIso) + '</b><br>' +
      '<b style="color:#c8102e">' + f.A.length + ' not marked present</b> · <b style="color:#b26a00">' + f.I.length + ' no check-out</b> · ' + f.P.length + ' present · ' +
      f.appLrs + ' LRs made in the app · <b style="color:#c8102e">' + f.erp.length + ' app LRs not in ERP</b></p><p>' + erpLine + '</p>' +
      h3('1 · Not marked present today (no check-in)', '#c8102e') + tbl(['Supervisor', 'Mobile', 'Absent days this month', 'Ever used the app'], f.A.map(r => [r.name, r.mobile, r.A, r.ever ? 'Yes' : 'NO — never'])) +
      h3('2 · Checked in, NOT checked out — close the day in the app', '#b26a00') + tbl(['Supervisor', 'Mobile', 'Check-in'], f.I.map(r => [r.name, r.mobile, r.inTs])) +
      h3('3 · App LRs NOT in the ERP — enter today under the SAME LR no. (checked against the ERP dump)', '#c8102e') + tbl(['LR no.', 'Made on', 'Supervisor', 'Vehicle', 'Consignor', 'To'], f.erp.map(l => [l.cn_no, l.ts, l.sup, l.vehicle_no, l.consignor, l.delivery_station])) +
      h3('4 · Not using the app — on duty, no LR in the app, while the branch made ' + (f.outside == null ? '?' : f.outside) + ' CNs outside the app', '#c8102e') + tbl(['Supervisor', 'Mobile', 'Check-in'], f.noUse.map(r => [r.name, r.mobile, r.inTs])) +
      h3('5 · Today, every supervisor') + tbl(['Supervisor', 'Status', 'In', 'Out', 'LRs in app', 'Month P / I / A'], rows.map(r => [r.name, r.st === 'P' ? 'Present' : r.st === 'I' ? 'Check-in only' : 'Absent', r.inTs, r.outTs, r.lrs.length, r.P + ' / ' + r.I + ' / ' + r.A])) +
      '<p style="margin-top:14px"><b>Rules:</b> from 1 December 2026 attendance counts only from the app (not marked = salary deducted) · every vehicle loaded must have its LR in the app · every app LR must be entered in the ERP under the same number the same day.</p>' +
      '<p style="color:#555">लोडिंग सुपरवाइज़र: ऐप में चेक-इन / चेक-आउट रोज़ करें, हर गाड़ी की LR ऐप से बनाएं, और ब्रांच उसी नंबर से ERP में एंट्री करे।</p>' +
      '<p style="color:#777;font-size:12px">Automatic end-of-day mail from the LS App (robot 227). Each supervisor also got his own WhatsApp.</p></div>';
    const subj = 'LS App · ' + br + ' · End of day ' + label(dayIso) + ' · ' + f.A.length + ' absent · ' + f.I.length + ' no check-out · ' + f.erp.length + ' not in ERP' + (f.outside ? ' · ' + f.outside + ' CNs outside app' : '');
    const text = subj + '. Absent: ' + f.A.map(r => r.name).join(', ') + '. Not in ERP: ' + f.erp.map(l => l.cn_no).join(', ') + '.';
    return { subj, html, text, f };
  }
  function summaryMail(dayIso, rows) {
    const brs = [...new Set(rows.map(r => r.branch))].sort();
    const data = brs.map(br => { const f = branchFacts(br, rows.filter(r => r.branch === br), dayIso); return [br, rows.filter(r => r.branch === br).length, f.P.length, f.I.length, f.A.length, f.appLrs, f.e ? f.e.total : '–', f.outside == null ? '–' : f.outside, f.erp.length, f.never.length]; });
    const html = '<div style="font-family:Arial,sans-serif;color:#222;max-width:900px"><p><b>Loading Supervisor App · all branches · End of day ' + label(dayIso) + '</b></p>' +
      tbl(['Branch', 'Supervisors', 'Present', 'Check-in only', 'Absent', 'App LRs today', 'ERP CNs today', 'CNs outside app', 'App LRs not in ERP', 'Never used app'], data) +
      '<p style="color:#777;font-size:12px">Robot 227. Branch-wise detail went to each branch mailbox. Skipped: ' + esc(S.skip().join(', ')) + '.</p></div>';
    return { subj: 'LS App · All branches · End of day ' + label(dayIso), html, text: 'LS App end of day ' + label(dayIso) };
  }
  async function runMails(run, dayIso, rows) {
    const out = { sent: 0, failed: 0, skipped: [] };
    if (!smtpCfg().pass) return out;
    for (const br of [...new Set(rows.map(r => r.branch))]) {
      const key = { branch: br, code: 'EOD:' + br, name: br };
      if (already(run, 'EOD_MAIL', key.code, 'eod')) continue;
      const r = recips(br); if (!r.to.length) { out.skipped.push(br); log(run, 'EOD_MAIL', key, 'eod', 'no branch mailbox / head mail', 'FAIL'); continue; }
      const m = branchMail(br, rows.filter(x => x.branch === br), dayIso);
      try { await sendMail({ to: r.to, cc: r.cc, subject: m.subj, html: m.html, text: m.text }); log(run, 'EOD_MAIL', key, 'eod', 'to ' + r.to.join(',') + ' cc ' + r.cc.join(','), 'SENT'); out.sent++; }
      catch (e) { log(run, 'EOD_MAIL', key, 'eod', e.message, 'FAIL'); out.failed++; }
    }
    const hr = [...new Set(hrMails())]; const key = { branch: 'ALL', code: 'EOD:ALL', name: 'HR summary' };
    if (hr.length && !already(run, 'EOD_MAIL', key.code, 'eod')) {
      const m = summaryMail(dayIso, rows);
      try { await sendMail({ to: hr, subject: m.subj, html: m.html, text: m.text }); log(run, 'EOD_MAIL', key, 'eod', 'to ' + hr.join(','), 'SENT'); out.sent++; } catch (e) { log(run, 'EOD_MAIL', key, 'eod', e.message, 'FAIL'); out.failed++; }
    }
    return out;
  }

  /* ---------------- the two runs ---------------- */
  let busy = false;
  async function runMid() {
    const today = isoToday(); const rows = build(today); const day = 'आज ' + label(today);
    const wa = await sendAll(today, 'MID_WA', rows.filter(r => r.st === 'A').map(p => ({ p, k: 'abs', params: [nameOf(p), day] })));
    setS('EOD_MID_LAST', today); setS('EOD_MID_RESULT', nowStr() + ' · WA ' + S.wa() + ': sent ' + wa.sent + ', failed ' + wa.failed + ', logged ' + wa.dry);
    return { ok: true, wa };
  }
  async function runEod() {
    const today = isoToday(); const rows = build(today); const day = 'आज ' + label(today); const list = [];
    for (const p of rows) {
      if (p.st === 'A') list.push({ p, k: 'abs', params: [nameOf(p), day] });
      if (p.st === 'I') list.push({ p, k: 'out', params: [nameOf(p), day] });
      if (p.erp.length) list.push({ p, k: 'erp', params: [nameOf(p), lrList(p.erp)] });
    }
    for (const br of [...new Set(rows.map(r => r.branch))]) {
      const f = branchFacts(br, rows.filter(r => r.branch === br), today);
      f.noUse.forEach(p => list.push({ p, k: 'nouse', params: [nameOf(p), day] }));
    }
    const wa = await sendAll(today, 'EOD_WA', list); const mail = await runMails(today, today, rows);
    setS('EOD_LAST', today);
    setS('EOD_RESULT', nowStr() + ' · ' + label(today) + ' · WA ' + S.wa() + ': sent ' + wa.sent + ', failed ' + wa.failed + ', logged ' + wa.dry + ' · mails ' + mail.sent + (mail.failed ? ' (' + mail.failed + ' failed)' : '') + (mail.skipped.length ? ' · no mailbox: ' + mail.skipped.join(',') : ''));
    return { ok: true, day: today, wa, mail };
  }
  const guard = fn => async () => { if (busy) return { busy: true }; busy = true; try { return await fn(); } finally { busy = false; } };
  const doMid = guard(runMid), doEod = guard(runEod);
  setInterval(() => {
    if (!S.on()) return;
    const n = nowIst(); if (n.getUTCDay() === 0) return; const today = n.toISOString().slice(0, 10);
    const hm = String(n.getUTCHours()).padStart(2, '0') + ':' + String(n.getUTCMinutes()).padStart(2, '0');
    if (hm >= S.mid() && hm < S.eod() && getS('EOD_MID_LAST', '') !== today) doMid().catch(e => console.error('227 mid', e.message));
    if (hm >= S.eod() && hm < '23:00' && getS('EOD_LAST', '') !== today) doEod().catch(e => console.error('227 eod', e.message));
  }, 60000);
  if (!getS('EOD_MID_LAST')) setS('EOD_MID_LAST', isoToday());   // first install: no midday blast; tonight's EOD runs

  /* ---------------- ERP dump per LR office per day (posted by the HR Register robot 133b) ---------------- */
  app.post('/api/hr/erp-day', require('express').json({ limit: '1mb' }), (req, res) => {
    const tok = String(req.query.token || req.headers['x-feed-token'] || ''); const want = getS('HR_FEED_TOKEN');
    if (!tok || !want || tok.length !== want.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(want))) return res.status(401).json({ error: 'bad token' });
    const rows = (req.body.rows || []).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.day) && r.branch);
    const st = db.prepare('INSERT INTO erp_day(day,branch,total,mob,updated) VALUES(?,?,?,?,?) ON CONFLICT(day,branch) DO UPDATE SET total=excluded.total, mob=excluded.mob, updated=excluded.updated');
    db.transaction(() => rows.forEach(r => st.run(r.day, String(r.branch).toUpperCase(), Number(r.total) || 0, Number(r.mob) || 0, nowStr())))();
    res.json({ ok: true, rows: rows.length });
  });

  /* ---------------- status / settings / run by hand ---------------- */
  app.get('/api/hr/eod', authHr, (req, res) => res.json({
    on: S.on(), mid: S.mid(), eod: S.eod(), mode: S.wa(), skip: S.skip(), nouseTpl: S.tpl('nouse'), relayKey: !!relayKey(),
    midLast: getS('EOD_MID_LAST', ''), midResult: getS('EOD_MID_RESULT', ''), last: getS('EOD_LAST', ''), result: getS('EOD_RESULT', ''),
    erpDay: db.prepare('SELECT * FROM erp_day ORDER BY day DESC, branch LIMIT 40').all(),
    log: db.prepare("SELECT ts,run_day,kind,branch,name,mobile,template,detail,status FROM rm_log WHERE kind IN ('MID_WA','EOD_WA','EOD_MAIL') ORDER BY id DESC LIMIT 200").all()
  }));
  app.get('/api/hr/eod/preview', authHr, (req, res) => {
    const d = isoToday(); const rows = build(d);
    res.json({ day: d, branches: [...new Set(rows.map(r => r.branch))].map(br => { const f = branchFacts(br, rows.filter(r => r.branch === br), d);
      return { branch: br, absent: f.A.length, noOut: f.I.length, present: f.P.length, appLrs: f.appLrs, notInErp: f.erp.length, erpTotal: f.e ? f.e.total : null, outside: f.outside, notUsing: f.noUse.map(r => r.name) }; }) });
  });
  app.post('/api/hr/eod/settings', authAdmin, require('express').json(), (req, res) => {
    const b = req.body || {};
    if (typeof b.on === 'boolean') setS('EOD_ON', b.on ? '1' : '0');
    if (b.eod && /^\d{2}:\d{2}$/.test(b.eod)) setS('EOD_TIME', b.eod);
    if (b.mid && /^\d{2}:\d{2}$/.test(b.mid)) setS('EOD_MID_TIME', b.mid);
    if (typeof b.tpl_nouse === 'string') setS('EOD_TPL_NOUSE', b.tpl_nouse.trim());
    res.json({ ok: true });
  });
  app.post('/api/hr/eod/run', authAdmin, async (req, res) => {
    try { res.json(req.query.which === 'mid' ? await doMid() : await doEod()); } catch (e) { res.status(500).json({ error: e.message }); }
  });
  console.log('LS end-of-day robot 227 ready');
};
