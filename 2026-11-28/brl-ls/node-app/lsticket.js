// 134 · LS App — Help Ticket (H.T.) for loading supervisors · v1.0 · 26 Nov 2026 (Director)
// Same pattern as the Hub Desk help ticket (131): two kinds — "need help" / "report a problem".
// Ticket no. LS-HT-0001… at once; mail from fms@ to the Director (help tickets are the exception to "no robot mail to sg@"),
// CC the branch mailbox + HR users. Raiser sees "My tickets" and taps Solved ✓ (RJ: P.C takes the doer's confirmation).
// HR / admin list: /tickets (HR login) — can write the reply and mark solved.
// RJ H.T. sheet columns (BMP slides 240–241): date, H.T. no., raised by, branch, type, about, issue, LR, urgent,
// planned resolution (urgent 4 h, normal next working day), actual resolved, status.
const fs = require('fs'); const path = require('path');

module.exports = function mountTickets(app, ctx) {
  const { db, authHr, sendMail, smtpCfg, nowStr, esc, getS, PUBLIC } = ctx;
  const authSup = (req, res, next) => app.locals.authSup ? app.locals.authSup(req, res, next) : res.status(503).json({ error: 'Not ready' });
  db.exec(`CREATE TABLE IF NOT EXISTS ls_tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_no TEXT UNIQUE, ts TEXT, ms INTEGER, code TEXT, name TEXT,
    mobile TEXT, branch TEXT, kind TEXT, about TEXT, text TEXT, ref TEXT, urgent INTEGER DEFAULT 0, callback TEXT, photo TEXT,
    plan_ms INTEGER, status TEXT DEFAULT 'Open', reply TEXT, reply_by TEXT, reply_ts TEXT, solved_ts TEXT, solved_by TEXT, mail_status TEXT)`);
  const banned = /^(ea|ruuchi\.gupta|vinod\.saharan)@bestroadways\.com$/i;
  const fmt = ms => { const d = new Date(ms + 5.5 * 3600000); const M = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return String(d.getUTCDate()).padStart(2, '0') + '-' + M[d.getUTCMonth()] + '-' + d.getUTCFullYear() + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
  // planned resolution: urgent 4 h; normal = next working day 6 PM (Sunday skipped)
  function planOf(ms, urgent) {
    if (urgent) return ms + 4 * 3600000;
    const d = new Date(ms + 5.5 * 3600000); d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(18, 0, 0, 0); return d.getTime() - 5.5 * 3600000;
  }
  const view = t => ({ id: t.id, no: t.ticket_no, ts: t.ts, name: t.name, mobile: t.mobile, branch: t.branch, kind: t.kind, about: t.about, text: t.text, ref: t.ref,
    urgent: !!t.urgent, callback: t.callback, photo: t.photo ? PUBLIC() + t.photo : '', plan: t.plan_ms ? fmt(t.plan_ms) : '',
    status: t.status === 'Open' && t.plan_ms && Date.now() > t.plan_ms ? 'Open · past plan' : t.status, reply: t.reply || '', reply_by: t.reply_by || '', reply_ts: t.reply_ts || '',
    solved_ts: t.solved_ts || '', solved_by: t.solved_by || '' });

  async function mail(t) {
    const c = smtpCfg(); if (!c.pass) return 'NO SMTP';
    const to = String(getS('LS_HT_MAIL_TO', 'sg@bestroadways.com')).split(/[,;\s]+/).filter(Boolean);
    const bm = (db.prepare('SELECT email FROM branches WHERE upper(name)=upper(?)').get(t.branch || '') || {}).email || '';
    let hr = []; try { hr = db.prepare("SELECT email FROM hr_users WHERE active=1 AND email<>''").all().map(h => h.email); } catch (e) { }
    const cc = [...new Set([bm, ...hr, ...String(getS('LS_HT_MAIL_CC', '')).split(/[,;\s]+/)].filter(Boolean))].filter(x => !banned.test(x) && !to.includes(x));
    const kind = t.kind === 'issue' ? 'Problem' : 'Need help';
    const subj = (t.urgent ? 'URGENT – ' : '') + 'Help Ticket ' + t.ticket_no + ' – LS App – ' + t.branch + ' – ' + kind + ' – ' + t.about + ' – ' + t.name;
    const row = (k, v) => v ? '<tr><td style="padding:4px 10px;color:#666">' + k + '</td><td style="padding:4px 10px"><b>' + esc(v) + '</b></td></tr>' : '';
    const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' +
      '<p>A loading supervisor has raised a help ticket in the LS App.</p><table style="border-collapse:collapse">' +
      row('Ticket', t.ticket_no) + row('Raised', t.ts) + row('By', t.name + ' (' + t.code + ')') + row('Branch', t.branch) + row('Type', kind + (t.urgent ? ' · URGENT' : '')) +
      row('About', t.about) + row('Problem / question', t.text) + row('LR / e-way bill', t.ref) + row('Call back on', t.callback) + row('Planned resolution', fmt(t.plan_ms)) + '</table>' +
      (t.photo ? '<p><a href="' + PUBLIC() + t.photo + '">Open the screenshot / photo</a></p>' : '') +
      '<p>Call the supervisor on <b>' + esc(t.callback) + '</b>. Reply and mark it solved at <a href="' + PUBLIC() + '/tickets">' + PUBLIC() + '/tickets</a> (HR login).</p>' +
      '<p style="color:#777;font-size:12px">Automatic mail from the LS App (robot 134). The supervisor has no email — please call or WhatsApp.</p></div>';
    const text = subj + '\n' + t.text + '\nCall back: ' + t.callback + '\n' + PUBLIC() + '/tickets';
    await sendMail({ to, cc, subject: subj, html, text });
    return 'SENT';
  }

  /* ---------------- supervisor side ---------------- */
  app.post('/api/ht', authSup, async (req, res) => {
    const b = req.body || {}; const s = req.sup;
    const kind = b.kind === 'issue' ? 'issue' : 'help';
    const about = String(b.about || '').trim().slice(0, 80); const text = String(b.text || '').trim().slice(0, 600);
    if (!about) return res.status(400).json({ error: 'Choose what it is about.' });
    if (text.length < 3) return res.status(400).json({ error: 'Write one line about the problem.' });
    const cb = String(b.callback || '').replace(/\D/g, '').slice(-10) || String(s.mobile || '').replace(/\D/g, '').slice(-10);
    const ms = Date.now(); const urgent = kind === 'issue' && b.urgent ? 1 : 0;
    let photo = '';
    if (b.photo) { try { const buf = Buffer.from(String(b.photo).split(',').pop(), 'base64'); if (buf.length > 50 && buf.length < 6e6) { const dir = path.join(__dirname, 'storage', 'tickets'); fs.mkdirSync(dir, { recursive: true }); const fn = 'HT_' + s.code + '_' + ms + '.jpg'; fs.writeFileSync(path.join(dir, fn), buf); photo = '/files/tickets/' + fn; } } catch (e) { photo = ''; } }
    const id = db.prepare('INSERT INTO ls_tickets(ts,ms,code,name,mobile,branch,kind,about,text,ref,urgent,callback,photo,plan_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(nowStr(), ms, s.code, s.name, s.mobile || '', s.branch || '', kind, about, text, String(b.ref || '').trim().slice(0, 60), urgent, cb, photo, planOf(ms, urgent)).lastInsertRowid;
    const no = 'LS-HT-' + String(id).padStart(4, '0'); db.prepare('UPDATE ls_tickets SET ticket_no=? WHERE id=?').run(no, id);
    const t = db.prepare('SELECT * FROM ls_tickets WHERE id=?').get(id);
    let st; try { st = await mail(t); } catch (e) { st = 'ERROR ' + e.message; }
    db.prepare('UPDATE ls_tickets SET mail_status=? WHERE id=?').run(st, id);
    res.json({ ok: true, ticket: view(t), mailed: st === 'SENT' });
  });
  app.get('/api/ht/mine', authSup, (req, res) => res.json({ rows: db.prepare('SELECT * FROM ls_tickets WHERE code=? ORDER BY id DESC LIMIT 20').all(req.sup.code).map(view) }));
  app.post('/api/ht/:id/solved', authSup, (req, res) => {
    const t = db.prepare('SELECT * FROM ls_tickets WHERE id=? AND code=?').get(Number(req.params.id), req.sup.code); if (!t) return res.status(404).json({ error: 'Not your ticket' });
    db.prepare("UPDATE ls_tickets SET status='Solved', solved_ts=?, solved_by=? WHERE id=?").run(nowStr(), t.name + ' (supervisor)', t.id); res.json({ ok: true });
  });

  /* ---------------- HR / admin side ---------------- */
  app.get('/tickets', (req, res) => res.sendFile(path.join(__dirname, 'public', 'tickets.html')));
  app.get('/api/hr/tickets', authHr, (req, res) => res.json({ me: req.hr.name, rows: db.prepare('SELECT * FROM ls_tickets ORDER BY (status=\'Solved\'), id DESC LIMIT 300').all().map(view) }));
  app.post('/api/hr/tickets/:id', authHr, (req, res) => {
    const t = db.prepare('SELECT * FROM ls_tickets WHERE id=?').get(Number(req.params.id)); if (!t) return res.status(404).json({ error: 'No such ticket' });
    const b = req.body || {}; const reply = String(b.reply || '').trim().slice(0, 600);
    if (reply) db.prepare('UPDATE ls_tickets SET reply=?, reply_by=?, reply_ts=? WHERE id=?').run(reply, req.hr.name, nowStr(), t.id);
    if (b.solved) db.prepare("UPDATE ls_tickets SET status='Solved', solved_ts=?, solved_by=? WHERE id=?").run(nowStr(), req.hr.name, t.id);
    if (b.reopen) db.prepare("UPDATE ls_tickets SET status='Open', solved_ts=NULL, solved_by=NULL WHERE id=?").run(t.id);
    res.json({ ok: true, ticket: view(db.prepare('SELECT * FROM ls_tickets WHERE id=?').get(t.id)) });
  });
  console.log('Help tickets ready (supervisor button · /tickets)');
};
