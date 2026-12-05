/* 134 · LS App — Help Ticket button for loading supervisors (Hindi first). Works next to app.js; needs no change in it. */
(function () {
  var HELP = ['लॉगिन / OTP नहीं आ रहा', 'कैमरा / सेल्फी नहीं खुल रही', 'Check-in / Check-out', 'E-way bill से LR बनाना', 'LR ब्लॉक / Cancel', 'खर्च (Expenses)', 'और कुछ'];
  var ISSUE = ['App नहीं खुल रहा / बहुत धीमा', 'E-way bill नहीं आ रहा', 'LR PDF में गलती', 'लोकेशन / OFF-SITE गलत', 'हाज़िरी गलत दिख रही', 'बटन दबाने पर error', 'और कुछ'];
  var KIND = '', PHOTO = '';
  function sess() { try { return JSON.parse(localStorage.getItem('ls_session') || 'null'); } catch (e) { return null; } }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function call(p, body) {
    var S = sess(); var h = { 'Content-Type': 'application/json' }; if (S) { h['x-code'] = S.code; h['x-token'] = S.token; }
    return fetch('/api/ht' + p, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return { error: 'Server error ' + r.status }; }).then(function (j) { if (!r.ok) throw new Error(j.error || ('Error ' + r.status)); return j; }); });
  }
  var css = document.createElement('style');
  css.textContent = '#htBtn{position:fixed;right:12px;bottom:64px;z-index:20;background:#222;color:#fff;border:0;border-radius:22px;padding:10px 14px;font-size:13px;font-weight:bold;box-shadow:0 2px 6px rgba(0,0,0,.3)}' +
    '#htBox{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:30;display:none;overflow:auto}#htBox .in{background:#fff;max-width:480px;margin:24px auto;padding:16px;border-radius:4px}' +
    '#htBox .two{display:flex;gap:8px}#htBox .two button{flex:1;padding:16px 8px;border:2px solid #ddd;background:#fafafa;border-radius:4px;font-size:15px;font-weight:bold}' +
    '#htBox label{display:block;font-size:12px;color:#555;margin:10px 0 3px}#htBox select,#htBox input[type=text],#htBox input[type=tel],#htBox textarea{width:100%;box-sizing:border-box;padding:10px;font-size:15px;border:1px solid #ccc;border-radius:3px}' +
    '#htBox input[type=checkbox]{width:auto;display:inline;margin:0 6px 0 0;vertical-align:middle}#htBox .urg{display:flex;align-items:center;font-size:14px;color:#c8102e;font-weight:bold;margin-top:12px}#htBox .t{border-top:1px solid #eee;padding:8px 0;font-size:13px}#htBox .x{float:right;background:none;border:0;font-size:22px}';
  document.head.appendChild(css);
  var btn = document.createElement('button'); btn.id = 'htBtn'; btn.textContent = '🎫 मदद / Help'; btn.onclick = function () { open(); };
  var box = document.createElement('div'); box.id = 'htBox'; box.innerHTML = '<div class="in" id="htIn"></div>';
  box.onclick = function (ev) { if (ev.target === box) close(); };
  document.body.appendChild(btn); document.body.appendChild(box);
  setInterval(function () { btn.style.display = sess() ? 'block' : 'none'; }, 1000);
  function $(id) { return document.getElementById(id); }
  function close() { box.style.display = 'none'; }
  window.htClose = close;
  function open() { KIND = ''; PHOTO = ''; box.style.display = 'block'; start(); }
  function start() {
    $('htIn').innerHTML = '<button class="x" onclick="htClose()">×</button><h3 style="margin:0 0 6px">Help Ticket</h3><p class="muted" style="margin:0 0 12px">आपकी बात सीधे हेड ऑफिस तक जाती है।</p>' +
      '<div class="two"><button onclick="htForm(\'help\')">🙋<br>मदद चाहिए<br><small>Need help</small></button><button onclick="htForm(\'issue\')">⚠️<br>समस्या बताएं<br><small>Report a problem</small></button></div>' +
      '<h4 style="margin:16px 0 4px">मेरे टिकट / My tickets</h4><div id="htMine" class="muted">…</div>';
    call('/mine').then(function (j) {
      $('htMine').innerHTML = (j.rows || []).map(function (t) {
        return '<div class="t"><b>' + e(t.no) + '</b> · ' + e(t.about) + ' · <span style="color:' + (t.status === 'Solved' ? '#1b5e20' : '#c8102e') + '">' + e(t.status) + '</span><br><span class="muted">' + e(t.ts) + ' · ' + e(t.text) + '</span>' +
          (t.reply ? '<br>💬 <b>' + e(t.reply) + '</b> <span class="muted">– ' + e(t.reply_by) + '</span>' : '') +
          (t.status !== 'Solved' ? '<br><button class="btn ghost sm" style="margin-top:6px" onclick="htSolved(' + t.id + ')">हो गया / Solved ✓</button>' : '') + '</div>';
      }).join('') || 'अभी कोई टिकट नहीं।';
    }).catch(function (x) { $('htMine').textContent = x.message; });
  }
  window.htSolved = function (id) { call('/' + id + '/solved', {}).then(start).catch(function (x) { alert(x.message); }); };
  window.htForm = function (k) {
    KIND = k; var S = sess() || {}; var list = k === 'issue' ? ISSUE : HELP;
    $('htIn').innerHTML = '<button class="x" onclick="htClose()">×</button><h3 style="margin:0">' + (k === 'issue' ? '⚠️ समस्या बताएं' : '🙋 मदद चाहिए') + '</h3>' +
      '<label>किस बारे में? <span class="req">*</span></label><select id="htAbout"><option value="">— चुनें —</option>' + list.map(function (x) { return '<option>' + e(x) + '</option>'; }).join('') + '</select>' +
      '<label>एक लाइन में बताएं <span class="req">*</span></label><textarea id="htText" rows="3" maxlength="600" placeholder="क्या हुआ / क्या चाहिए?"></textarea>' +
      '<label>LR / E-way bill नंबर (अगर है)</label><input type="text" id="htRef" maxlength="60">' +
      (k === 'issue' ? '<label class="urg"><input type="checkbox" id="htUrg"> बहुत ज़रूरी है (गाड़ी रुकी है) / Urgent</label>' : '') +
      '<label>किस नंबर पर कॉल करें?</label><input type="tel" id="htCb" maxlength="10" inputmode="numeric" placeholder="' + e(S.mobile || 'आपका मोबाइल') + '">' +
      '<label>फोटो / स्क्रीनशॉट (अगर है)</label><input type="file" id="htPh" accept="image/*"><div id="htPhOk" class="muted"></div>' +
      '<div id="htMsg"></div><button class="btn" id="htGo" onclick="htSend()">टिकट भेजें / Send</button><button class="btn ghost" onclick="htBack()">वापस / Back</button>';
    $('htPh').onchange = function () {
      var f = this.files && this.files[0]; PHOTO = ''; if (!f) return; $('htPhOk').textContent = 'फोटो तैयार हो रही है…';
      var img = new Image(); var url = URL.createObjectURL(f);
      img.onload = function () { var m = 1280, w = img.width, h = img.height, r = Math.min(1, m / Math.max(w, h)); var c = document.createElement('canvas'); c.width = Math.round(w * r); c.height = Math.round(h * r); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); PHOTO = c.toDataURL('image/jpeg', 0.7); URL.revokeObjectURL(url); $('htPhOk').textContent = '✓ फोटो लगी'; };
      img.onerror = function () { $('htPhOk').textContent = 'यह फोटो नहीं खुली'; }; img.src = url;
    };
  };
  window.htBack = start;
  window.htSend = function () {
    var about = $('htAbout').value, text = $('htText').value.trim();
    if (!about || text.length < 3) { $('htMsg').innerHTML = '<div class="msg err">“किस बारे में” चुनें और एक लाइन लिखें।</div>'; return; }
    $('htGo').disabled = true; $('htGo').textContent = 'भेज रहे हैं…';
    call('', { kind: KIND, about: about, text: text, ref: $('htRef').value, urgent: $('htUrg') ? $('htUrg').checked : false, callback: $('htCb').value, photo: PHOTO })
      .then(function (j) {
        $('htIn').innerHTML = '<button class="x" onclick="htClose()">×</button><h3 style="margin:0">टिकट बन गया ✓</h3><p style="font-size:20px;margin:10px 0"><b>' + e(j.ticket.no) + '</b></p>' +
          '<p>हेड ऑफिस से <b>' + e(j.ticket.callback) + '</b> पर कॉल आएगा। ' + (j.ticket.urgent ? '4 घंटे के अंदर।' : 'अगले कामकाजी दिन तक।') + '</p><p class="muted">Ticket sent. Head office will call you.</p>' +
          '<button class="btn" onclick="htClose()">ठीक है / OK</button>';
      })
      .catch(function (x) { $('htGo').disabled = false; $('htGo').textContent = 'टिकट भेजें / Send'; $('htMsg').innerHTML = '<div class="msg err">' + e(x.message) + '</div>'; });
  };
})();
