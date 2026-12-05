// 133 · LS App daily reminders — v1.0 · 26 Nov 2026 (Director)
// Every working day (Mon–Sat, default 10:30 IST), about the previous working day:
//   1) WhatsApp to each loading supervisor through DoubleTick (BRL relay, approved templates only):
//        - no check-in that day            → template ls_punch_missing   ({{1}} name, {{2}} day)
//        - check-in but no check-out       → template ls_checkout_missing ({{1}} name, {{2}} day)
//        - app LRs still not in the ERP    → template ls_lr_erp_pending  ({{1}} name, {{2}} LR numbers)
//      People with a closed duty (P) and no pending LR get nothing.
//   2) One mail to each branch (branch mailbox + branch heads, HR in CC): absent / check-in only / present,
//      month to date, and the app LRs still pending in the ERP.
// Dronagiri is left out (Director, 26 Nov 2026) — setting RM_SKIP_BRANCHES.
// ERP check: the HR Register sheet posts the MOB… CN numbers it finds in the ERP dump to /api/hr/erp-seen;
//            those LRs are marked "entered in ERP" (by "ERP dump (auto)") and are never chased again.
// RJ science: negative MIS (BMP-S s.484+) — only exceptions are messaged; F.M.S planned vs actual — LR → ERP step.
// Relay key: env WA_RELAY_KEY, else read from /var/www/wa-relay/config.js on this server. Never sent anywhere else.
const fs = require('fs'); const crypto = require('crypto');

module.exports = function mountRemind(app, ctx) {
  const { db, authAdmin, authHr, people, shifts, sendMail, smtpCfg, nowStr, isoToday, isoToDay, dayToIso, esc, getS, setS, PUBLIC } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS rm_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, run_day TEXT, kind TEXT, branch TEXT, code TEXT, name TEXT,
    mobile TEXT, template TEXT, detail TEXT, status TEXT);
    CREATE INDEX IF NOT EXISTS idx_rm_log ON rm_log(run_day, kind, code, template);`);

  const S = {
    skip: () => getS('RM_SKIP_BRANCHES', 'DRONAGIRI').toUpperCase().split(/[,;]+/).map(s => s.trim()).filter(Boolean),
    time: () => getS('RM_TIME', '10:30'),
    wa: () => getS('RM_WA_MODE', 'OFF'),            // OFF (nothing sent, only logged) | TEST (max 3 to RM_TEST_MOBILE) | LIVE
    mail: () => getS('RM_MAIL_ON', '1') === '1',
    test: () => String(getS('RM_TEST_MOBILE', '')).replace(/\D/g, '').slice(-10),
    lang: () => getS('RM_TPL_LANG', 'hi'),
    tpl: k => getS('RM_TPL_' + k.toUpperCase(), { abs: 'ls_punch_missing', out: 'ls_checkout_missing', erp: 'ls_lr_erp_pending' }[k]),
    relayUrl: () => getS('RM_RELAY_URL', 'https://wa-relay.auto-pilot.best/send'),
    erpHours: () => Number(getS('RM_ERP_HOURS', '3'))
  };
  function relayKey() {
    if (process.env.WA_RELAY_KEY) return process.env.WA_RELAY_KEY;
    try { const c = require('/var/www/wa-relay/config.js'); if (c && c.relay_secret && !/^PASTE_/.test(c.relay_secret)) return c.relay_secret; } catch (e) { }
    return '';
  }
  const banned = /^(sg|ea|ruuchi\.gupta|vinod\.saharan)@bestroadways\.com$/i; // standing rule: never on robot mails
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dow = iso => new Date(iso + 'T00:00:00Z').getUTCDay();
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const prevWorkDay = iso => { let d = addDays(iso, -1); if (dow(d) === 0) d = addDays(d, -1); return d; };
  const label = iso => DOW[dow(iso)] + ' ' + isoToDay(iso).slice(0, 6);
  const nameOf = p => (!p.name || /FULL NAME/i.test(p.name)) ? 'जी' : String(p.name).replace(/\s+/g, ' ').trim().split(' ').map(w => w[0] + w.slice(1).toLowerCase()).join(' ');
  const nowIst = () => new Date(Date.now() + 5.5 * 3600000);
  const tsMs = ts => { const iso = dayToIso(ts); return iso ? Date.parse(iso + 'T' + String(ts).slice(12, 20) + '+05:30') : 0; };

  /* ---------------- who needs what ---------------- */
  function pendingLrs(code) {
    const cut = Date.now() - S.erpHours() * 3600000;
    return db.prepare('SELECT l.cn_no, l.ts, l.branch, l.supervisor, l.vehicle_no, l.consignor, l.consignee, l.delivery_station FROM lrs l LEFT JOIN lr_erp e ON e.lr_id=l.id WHERE e.erp_done_ts IS NULL' + (code ? ' AND l.code=?' : '') + ' ORDER BY l.id')
      .all(...(code ? [code] : [])).filter(r => tsMs(r.ts) && tsMs(r.ts) <= cut);
  }
  function build(dayIso) {
    const skip = S.skip(); const ym = dayIso.slice(0, 7);
    const ps = people().filter(p => !skip.includes(String(p.branch || '').toUpperCase()));
    return ps.map(p => {
      const sh = shifts(p.code, dayIso, dayIso)[dayIso]; const st = sh && sh.o ? 'P' : sh ? 'I' : 'A';
      const mo = shifts(p.code, ym + '-01', dayIso); let P = 0, I = 0, A = 0;
      for (let d = ym + '-01'; d <= dayIso; d = addDays(d, 1)) { const s = mo[d]; if (s && s.o) P++; else if (s) I++; else if (dow(d) !== 0) A++; }
      const ever = db.prepare('SELECT COUNT(*) c FROM attendance WHERE code=?').get(p.code).c;
      return { ...p, st, P, I, A, ever, inTs: sh ? sh.i.ts.slice(12, 17) : '', erp: pendingLrs(p.code) };
    });
  }

  /* ---------------- WhatsApp through the relay ---------------- */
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

  async function runWa(run, dayIso, rows) {
    const mode = S.wa(); let testLeft = 3; const out = { sent: 0, failed: 0, dry: 0 };
    for (const p of rows) {
      const mob = String(p.mobile || '').replace(/\D/g, '').slice(-10); if (mob.length !== 10) continue;
      const msgs = [];
      if (p.st === 'A') msgs.push(['abs', [nameOf(p), label(dayIso)]]);
      if (p.st === 'I') msgs.push(['out', [nameOf(p), label(dayIso)]]);
      if (p.erp.length) { const l = p.erp.map(r => r.cn_no); msgs.push(['erp', [nameOf(p), l.slice(0, 12).join(', ') + (l.length > 12 ? ' +' + (l.length - 12) + ' more' : '')]]); }
      for (const [k, params] of msgs) {
        const tpl = S.tpl(k); if (already(run, 'WA', p.code, tpl)) continue;
        if (mode === 'OFF') { log(run, 'WA', p, tpl, params.join(' | '), 'DRY'); out.dry++; continue; }
        const to = mode === 'TEST' ? S.test() : mob; if (mode === 'TEST' && (!to || testLeft-- <= 0)) continue;
        const r = await relaySend(to, tpl, params);
        log(run, 'WA', p, tpl, (mode === 'TEST' ? '[TEST→' + to + '] ' : '') + params.join(' | ') + ' → ' + r.status + ' ' + r.body, r.ok ? (mode === 'TEST' ? 'TEST' : 'SENT') : 'FAIL');
        if (r.ok) out.sent++; else out.failed++;
        await new Promise(z => setTimeout(z, 400));
      }
    }
    return out;
  }

  /* ---------------- daily branch mail ---------------- */
  function recips(branch) {
    const b = db.prepare('SELECT email FROM branches WHERE upper(name)=upper(?)').get(branch) || {};
    let heads = []; try { heads = db.prepare('SELECT email, branches FROM bd_heads WHERE active=1').all().filter(h => h.email && String(h.branches).toUpperCase().split(',').map(s => s.trim()).includes(String(branch).toUpperCase())).map(h => h.email); } catch (e) { }
    let hr = []; try { hr = db.prepare("SELECT email FROM hr_users WHERE active=1 AND email<>''").all().map(h => h.email); } catch (e) { }
    const extra = String(getS('RM_MAIL_CC', '')).split(/[,;\s]+/).filter(Boolean);
    const to = [...new Set([b.email, ...heads].filter(Boolean))].filter(x => !banned.test(x));
    const cc = [...new Set([...hr, ...extra])].filter(x => x && !banned.test(x) && !to.includes(x));
    return { to, cc };
  }
  function mailFor(branch, dayIso, rows) {
    const A = rows.filter(r => r.st === 'A'), I = rows.filter(r => r.st === 'I'), P = rows.filter(r => r.st === 'P');
    const erp = rows.flatMap(r => r.erp.map(l => ({ ...l, sup: r.name })));
    const td = 'style="border:1px solid #ddd;padding:5px 8px;font-size:13px"', th = 'style="border:1px solid #ddd;padding:5px 8px;font-size:13px;background:#f3f3f3;text-align:left"';
    const tbl = (head, data) => data.length ? '<table style="border-collapse:collapse;margin:6px 0 14px">' + '<tr>' + head.map(h => '<th ' + th + '>' + h + '</th>').join('') + '</tr>' + data.map(r => '<tr>' + r.map(c => '<td ' + td + '>' + esc(c) + '</td>').join('') + '</tr>').join('') + '</table>' : '<p style="color:#1b5e20;margin:4px 0 14px">None ✔</p>';
    const h2 = (t, c) => '<h3 style="margin:16px 0 4px;color:' + (c || '#222') + ';font-size:15px">' + t + '</h3>';
    const html = '<div style="font-family:Arial,sans-serif;color:#222;max-width:760px">' +
      '<p>Dear ' + esc(branch.charAt(0) + branch.slice(1).toLowerCase()) + ' team,</p>' +
      '<p>Loading Supervisor App report for <b>' + label(dayIso) + '</b>: <b style="color:#c8102e">' + A.length + ' no check-in</b> · <b style="color:#b26a00">' + I.length + ' check-in without check-out</b> · ' + P.length + ' present · <b style="color:#c8102e">' + erp.length + ' app LRs not yet in ERP</b>.</p>' +
      h2('1 · No check-in (absent in the app)', '#c8102e') + tbl(['Supervisor', 'Mobile', 'Absent days this month', 'Ever used the app'], A.map(r => [r.name, r.mobile, r.A, r.ever ? 'Yes' : 'NO — never'])) +
      h2('2 · Checked in, no check-out', '#b26a00') + tbl(['Supervisor', 'Mobile', 'Check-in'], I.map(r => [r.name, r.mobile, r.inTs])) +
      h2('3 · App LRs NOT yet entered in the ERP — enter them under the SAME number today', '#c8102e') + tbl(['LR no.', 'Made on', 'Supervisor', 'Vehicle', 'Consignor', 'To'], erp.map(l => [l.cn_no, l.ts, l.sup, l.vehicle_no, l.consignor, l.delivery_station])) +
      h2('4 · Month to date (' + isoToDay(dayIso).slice(3) + ')') + tbl(['Supervisor', 'Present (P)', 'Check-in only (I)', 'Absent (A)'], rows.map(r => [r.name, r.P, r.I, r.A])) +
      '<p style="margin-top:14px"><b>Please note:</b><br>• From 1 December 2026, loading supervisor attendance is taken <b>only from the app</b>. Not marked present in the app = salary deducted.<br>' +
      '• Every vehicle loaded must have its LR made in the app. Loading by the old method (bilty book) is not acceptable.<br>' +
      '• App LRs are not created in the ERP automatically — the branch must enter each one in the ERP under the same LR number.</p>' +
      '<p style="color:#555">कृपया ध्यान दें: 1 दिसंबर 2026 से लोडिंग सुपरवाइज़र की हाज़िरी सिर्फ App से मानी जाएगी — App में Present नहीं तो सैलरी कटेगी। हर गाड़ी की LR App से बनाएं और उसी नंबर से ERP में एंटर करें।</p>' +
      '<p>Supervisors get their own WhatsApp reminder every morning. App: <a href="https://bestroadways.com/loadingsupervisor">bestroadways.com/loadingsupervisor</a> · Branch desk: <a href="https://bestroadways.com/loadingsupervisor/branch">/branch</a></p>' +
      '<p style="color:#777;font-size:12px">Automatic daily mail from the LS App (robot 133).</p></div>';
    const text = 'LS App ' + branch + ' ' + label(dayIso) + ': ' + A.length + ' no check-in, ' + I.length + ' no check-out, ' + P.length + ' present, ' + erp.length + ' app LRs not in ERP. ' +
      (A.length ? 'Absent: ' + A.map(r => r.name).join(', ') + '. ' : '') + (erp.length ? 'Enter in ERP: ' + erp.map(l => l.cn_no).join(', ') + '.' : '');
    const subj = 'Loading Supervisor App · ' + branch + ' · ' + label(dayIso) + ' · ' + A.length + ' absent · ' + I.length + ' no check-out · ' + erp.length + ' LRs not in ERP';
    return { subj, html, text };
  }
  async function runMail(run, dayIso, rows) {
    const out = { sent: 0, failed: 0, skipped: [] };
    if (!S.mail() || !smtpCfg().pass) return out;
    const brs = [...new Set(rows.map(r => r.branch))];
    for (const br of brs) {
      const p = { branch: br, code: 'BRANCH', name: br };
      if (already(run, 'MAIL', 'BRANCH:' + br, 'daily')) continue;
      const r = recips(br); if (!r.to.length) { out.skipped.push(br); log(run, 'MAIL', { ...p, code: 'BRANCH:' + br }, 'daily', 'no branch mailbox / head mail', 'FAIL'); continue; }
      const m = mailFor(br, dayIso, rows.filter(x => x.branch === br));
      try { await sendMail({ to: r.to, cc: r.cc, subject: m.subj, html: m.html, text: m.text }); log(run, 'MAIL', { ...p, code: 'BRANCH:' + br }, 'daily', 'to ' + r.to.join(',') + ' cc ' + r.cc.join(','), 'SENT'); out.sent++; }
      catch (e) { log(run, 'MAIL', { ...p, code: 'BRANCH:' + br }, 'daily', e.message, 'FAIL'); out.failed++; }
    }
    return out;
  }

  let busy = false;
  async function run(force) {
    if (busy) return { busy: true }; busy = true;
    try {
      const today = isoToday(); const dayIso = prevWorkDay(today); const rows = build(dayIso);
      const wa = await runWa(today, dayIso, rows); const mail = await runMail(today, dayIso, rows);
      setS('RM_LAST_RUN', today); setS('RM_LAST_RESULT', nowStr() + ' · ' + label(dayIso) + ' · WA ' + S.wa() + ': sent ' + wa.sent + ', failed ' + wa.failed + ', logged ' + wa.dry + ' · mails ' + mail.sent + (mail.failed ? ' (' + mail.failed + ' failed)' : '') + (mail.skipped.length ? ' · no mailbox: ' + mail.skipped.join(',') : ''));
      return { ok: true, day: dayIso, wa, mail };
    } finally { busy = false; }
  }
  setInterval(() => {
    const n = nowIst(); const today = n.toISOString().slice(0, 10); if (n.getUTCDay() === 0) return;
    const hm = String(n.getUTCHours()).padStart(2, '0') + ':' + String(n.getUTCMinutes()).padStart(2, '0');
    if (hm >= S.time() && getS('RM_LAST_RUN', '') !== today) run().catch(e => { busy = false; console.error('remind', e.message); });
  }, 60000);
  // first install: today's run counts as done, so nothing goes out until the next morning unless run by hand
  if (!getS('RM_LAST_RUN')) setS('RM_LAST_RUN', isoToday());

  /* ---------------- ERP dump → mark app LRs as entered (posted by the HR Register sheet) ---------------- */
  app.post('/api/hr/erp-seen', require('express').json({ limit: '2mb' }), (req, res) => {
    const tok = String(req.query.token || req.headers['x-feed-token'] || ''); const want = getS('HR_FEED_TOKEN');
    if (!tok || !want || tok.length !== want.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(want))) return res.status(401).json({ error: 'bad token' });
    const cns = [...new Set((req.body.cns || []).map(c => String(c).trim().toUpperCase()).filter(c => /^MOB[A-Z]+\d+$/.test(c)))];
    let marked = 0;
    const tx = db.transaction(() => {
      for (const cn of cns) {
        const l = db.prepare('SELECT id, branch FROM lrs WHERE upper(cn_no)=?').get(cn); if (!l) continue;
        db.prepare('INSERT INTO lr_erp(lr_id, cn_no, branch) VALUES(?,?,?) ON CONFLICT(lr_id) DO NOTHING').run(l.id, cn, l.branch);
        marked += db.prepare("UPDATE lr_erp SET erp_done_ts=?, erp_by='ERP dump (auto)', erp_note='found in ERP dump' WHERE lr_id=? AND erp_done_ts IS NULL").run(nowStr(), l.id).changes;
      }
    }); tx();
    setS('RM_ERP_SEEN_LAST', nowStr() + ' · ' + cns.length + ' app CNs in dump · ' + marked + ' newly marked');
    res.json({ ok: true, seen: cns.length, marked });
  });

  /* ---------------- status / settings / run by hand ---------------- */
  app.get('/api/hr/remind', authHr, (req, res) => res.json({
    mode: S.wa(), time: S.time(), skip: S.skip(), mailOn: S.mail(), testMobile: S.test(), templates: { abs: S.tpl('abs'), out: S.tpl('out'), erp: S.tpl('erp') }, lang: S.lang(),
    relayKey: !!relayKey(), lastRun: getS('RM_LAST_RUN', ''), lastResult: getS('RM_LAST_RESULT', ''), erpSeen: getS('RM_ERP_SEEN_LAST', ''),
    log: db.prepare('SELECT ts,run_day,kind,branch,name,mobile,template,detail,status FROM rm_log ORDER BY id DESC LIMIT 200').all()
  }));
  app.get('/api/hr/remind/preview', authHr, (req, res) => { const d = prevWorkDay(isoToday()); res.json({ day: d, rows: build(d).map(r => ({ code: r.code, name: r.name, branch: r.branch, mobile: r.mobile, st: r.st, P: r.P, I: r.I, A: r.A, erp: r.erp.map(l => l.cn_no) })) }); });
  app.post('/api/hr/remind/settings', authAdmin, require('express').json(), (req, res) => {
    const b = req.body || {};
    if (b.mode && /^(OFF|TEST|LIVE)$/.test(b.mode)) setS('RM_WA_MODE', b.mode);
    if (b.time && /^\d{2}:\d{2}$/.test(b.time)) setS('RM_TIME', b.time);
    if (typeof b.skip === 'string') setS('RM_SKIP_BRANCHES', b.skip.toUpperCase());
    if (typeof b.mailOn === 'boolean') setS('RM_MAIL_ON', b.mailOn ? '1' : '0');
    if (typeof b.testMobile === 'string') setS('RM_TEST_MOBILE', b.testMobile.replace(/\D/g, '').slice(-10));
    if (typeof b.mailCc === 'string') setS('RM_MAIL_CC', b.mailCc);
    ['abs', 'out', 'erp'].forEach(k => { if (b['tpl_' + k]) setS('RM_TPL_' + k.toUpperCase(), String(b['tpl_' + k]).trim()); });
    res.json({ ok: true });
  });
  app.post('/api/hr/remind/run', authAdmin, async (req, res) => {
    if (req.query.fresh === '1') db.prepare("DELETE FROM rm_log WHERE run_day=? AND status IN ('DRY','TEST')").run(isoToday());
    try { res.json(await run(true)); } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
