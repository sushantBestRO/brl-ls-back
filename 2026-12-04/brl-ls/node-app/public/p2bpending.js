/* BRL LS App · Papers pending for billing — card on the supervisor's home screen (26 Nov 2026).
   Loaded after app.js; uses its globals (S, api, app, $, esc, renderHome). Shows only when something is pending. */
(function () {
  if (typeof renderHome !== 'function' || typeof api !== 'function') return;
  const orig = renderHome;
  renderHome = function () { const r = orig.apply(this, arguments); p2bCard(); return r; };
})();
let P2B = null;
function p2bOnHome() { const t = document.getElementById('t-home'); return !t || t.classList.contains('on'); }
async function p2bCard() {
  if (typeof S === 'undefined' || !S) return;
  try { P2B = await api('/p2b/pending'); } catch (e) { return; }
  const old = document.getElementById('p2b'); if (old) old.remove();
  if (!P2B || !P2B.lrs || !P2B.lrs.length || !p2bOnHome()) return;
  const dt = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + '-' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] : ''; };
  const item = (l, i) => '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-top:1px dashed #eee">' +
    '<div><b style="color:' + (i.given ? (i.given.state === 'NA' ? '#8a5300' : '#1b5e20') : '#c8102e') + '">' + esc(i.label) + '</b>' + (i.given ? '<br><span class="muted">' + (i.given.state === 'NA' ? '✗ Not available: ' + esc(i.given.note || '') : '✓ Given to branch ' + esc(String(i.given.at || '').slice(0, 10))) + ' — billing desk will confirm</span>' : '') + '</div>' +
    (i.given ? '' : '<div style="white-space:nowrap"><button class="btn sm" style="width:auto;display:inline-block;margin:0" onclick="p2bTap(\'' + esc(l.cn_no) + '\',\'' + esc(i.key) + '\',\'GIVEN\')">Given</button> ' +
      '<button class="btn ghost sm" style="width:auto;display:inline-block;margin:0" onclick="p2bTap(\'' + esc(l.cn_no) + '\',\'' + esc(i.key) + '\',\'NA\')">Not available</button></div>') + '</div>';
  const html = '<div class="card" id="p2b" style="border-left:5px solid #c8102e"><div class="h">Papers pending for billing<br><span class="r">' + P2B.open + ' paper(s) · ' + P2B.lrs.length + ' LR(s) of ' + esc(P2B.branch) + '</span></div>' +
    '<p class="muted" style="margin-top:0">The bill cannot be made until these papers reach the billing desk. Hand them to your branch today and tap <b>Given</b>. / बिल तभी बनेगा जब ये कागज़ बिलिंग डेस्क तक पहुँचें — आज ही ब्रांच को दें और <b>Given</b> दबाएँ।</p>' +
    P2B.lrs.slice(0, 30).map(l => '<div style="padding:8px 0;border-top:1px solid #e2e2e2"><b>' + esc(l.cn_no) + '</b> <span class="muted">' + dt(l.cn_date) + ' · ' + esc(l.vehicle || '') + '</span><br><span class="muted">' + esc(l.party || '') + '</span>' + l.items.map(i => item(l, i)).join('') + '</div>').join('') +
    (P2B.lrs.length > 30 ? '<p class="muted">+' + (P2B.lrs.length - 30) + ' more LR(s)</p>' : '') + '<div id="p2bm"></div></div>';
  app.insertAdjacentHTML('afterbegin', html);
}
async function p2bTap(cn, key, state) {
  let note = '';
  if (state === 'NA') { note = prompt('Why is this paper not available? (the billing desk sees this) / यह कागज़ क्यों नहीं है?'); if (!note) return; }
  try { await api('/p2b/papers', { cn_no: cn, item: key, state, note }); p2bCard(); }
  catch (e) { const m = document.getElementById('p2bm'); if (m) m.innerHTML = '<div class="msg err">' + esc(e.message) + '</div>'; }
}
