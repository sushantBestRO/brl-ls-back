// BRL LS App · Papers pending for billing (26 Nov 2026, Director: "go ahead")
// Loading supervisors have no mail ID, so the papers their branch owes the billing desk are shown on their home screen
// (and, once the DoubleTick template is approved, on WhatsApp from POD to Bill).
// Source: Procure2Pay · POD to Bill app on this server (P2B_URL + P2B_KEY = its LS_API_KEY).
// The supervisor taps "Given to branch" or "Not available" (with a reason) per paper. The billing desk still marks it
// Received when the paper reaches them; until then the item stays on POD to Bill's follow-ups with the supervisor's note.
// RJ science: full kitting (BMP W14) — one owner per missing item, chased where the owner works.
module.exports = function mountP2bPending(app, ctx) {
  const { authSup, axios } = ctx;
  const URL_ = String(process.env.P2B_URL || '').replace(/\/+$/, ''), KEY = process.env.P2B_KEY || '';
  const on = !!(URL_ && KEY);
  app.get('/api/p2b/pending', authSup, async (req, res) => {
    if (!on) return res.json({ lrs: [], open: 0, off: true });
    try {
      const r = await axios.get(URL_ + '/api/ls/pending', { params: { branch: req.sup.branch }, headers: { 'x-api-key': KEY }, timeout: 8000 });
      res.json(r.data);
    } catch (e) { res.json({ lrs: [], open: 0, error: 'Billing list not reachable right now.' }); }
  });
  app.post('/api/p2b/papers', authSup, async (req, res) => {
    if (!on) return res.status(503).json({ error: 'Billing link is not set on the server.' });
    const b = req.body || {};
    try {
      const r = await axios.post(URL_ + '/api/ls/papers', { cn_no: b.cn_no, item: b.item, state: b.state, note: b.note || '', by: req.sup.name + ' (' + req.sup.code + ')' },
        { headers: { 'x-api-key': KEY }, timeout: 8000 });
      res.json(r.data);
    } catch (e) { res.status((e.response && e.response.status) || 502).json({ error: (e.response && e.response.data && e.response.data.error) || 'Billing list not reachable right now.' }); }
  });
  console.log('Papers pending for billing ' + (on ? 'ON (' + URL_ + ')' : 'waiting for P2B_URL / P2B_KEY in .env'));
};
