/* 179 · LS App — हाजिरी सुधार (attendance correction) button for loading supervisors. Works next to app.js; needs no change in it. */
(function () {
  var WHY = ['चेक-आउट करना भूल गया', 'चेक-इन करना भूल गया', 'फोन / नेटवर्क की दिक्कत', 'App नहीं चला (कैमरा / लोकेशन)', 'ब्रांच से दूर साइट पर ड्यूटी थी', 'और कुछ'];
  var D = null;
  function sess() { try { return JSON.parse(localStorage.getItem('ls_session') || 'null'); } catch (e) { return null; } }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function call(p, body) {
    var S = sess(); var h = { 'Content-Type': 'application/json' }; if (S) { h['x-code'] = S.code; h['x-token'] = S.token; }
    return fetch('/api/reg' + p, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return { error: 'Server error ' + r.status }; }).then(function (j) { if (!r.ok) throw new Error(j.error || ('Error ' + r.status)); return j; }); });
  }
  var css = document.createElement('style');
  css.textContent = '#rgBtn{position:fixed;right:12px;bottom:112px;z-index:20;background:#c8102e;color:#fff;border:0;border-radius:22px;padding:10px 14px;font-size:13px;font-weight:bold;box-shadow:0 2px 6px rgba(0,0,0,.3)}' +
    '#rgBox{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:30;display:none;overflow:auto}#rgBox .in{background:#fff;max-width:480px;margin:24px auto;padding:16px;border-radius:4px}' +
    '#rgBox label{display:block;font-size:12px;color:#555;margin:10px 0 3px}#rgBox select,#rgBox input[type=time],#rgBox textarea{width:100%;box-sizing:border-box;padding:10px;font-size:15px;border:1px solid #ccc;border-radius:3px}' +
    '#rgBox .d{border-top:1px solid #eee;padding:9px 0;font-size:14px}#rgBox .x{float:right;background:none;border:0;font-size:22px}' +
    '#rgBox .b{display:inline-block;min-width:22px;text-align:center;font-weight:bold;padding:1px 6px;border-radius:2px;margin-right:6px}' +
    '#rgBox .b.P{background:#e8f5e9;color:#1b5e20}#rgBox .b.I{background:#fff4e0;color:#8a5300}#rgBox .b.A{background:#fdecea;color:#b71c1c}#rgBox .two{display:flex;gap:8px}#rgBox .two>div{flex:1}';
  document.head.appendChild(css);
  var btn = document.createElement('button'); btn.id = 'rgBtn'; btn.textContent = '🗓 हाजिरी सुधार'; btn.onclick = function () { box.style.display = 'block'; start(); };
  var box = document.createElement('div'); box.id = 'rgBox'; box.innerHTML = '<div class="in" id="rgIn"></div>';
  box.onclick = function (ev) { if (ev.target === box) close(); };
  document.body.appendChild(btn); document.body.appendChild(box);
  setInterval(function () { btn.style.display = sess() ? 'block' : 'none'; }, 1000);
  function $(id) { return document.getElementById(id); }
  function close() { box.style.display = 'none'; }
  window.rgClose = close;
  var ST = { P: 'उपस्थित / Present', I: 'अधूरी – चेक-आउट नहीं', A: 'अनुपस्थित / Absent' };
  var RQ = { Pending: 'रिक्वेस्ट भेजी – मंज़ूरी बाकी', Approved: 'मंज़ूर ✓', Rejected: 'नामंज़ूर ✗' };
  function start(top) {
    $('rgIn').innerHTML = '<button class="x" onclick="rgClose()">×</button><h3 style="margin:0 0 6px">हाजिरी सुधार / Attendance correction</h3><div class="muted">…</div>';
    call('/mine').then(function (j) {
      D = j;
      $('rgIn').innerHTML = '<button class="x" onclick="rgClose()">×</button><h3 style="margin:0 0 6px">हाजिरी सुधार / Attendance correction</h3>' + (top || '') +
        '<p class="muted" style="margin:0 0 8px">पिछले 7 दिन की आपकी हाजिरी। चेक-इन या चेक-आउट छूट गया हो तो ' + j.rules.days + ' दिन के अंदर यहाँ से रिक्वेस्ट भेजें। ब्रांच हेड मंज़ूर करेंगे। इस महीने ' + j.rules.used + ' / ' + j.rules.max + ' रिक्वेस्ट।</p>' +
        j.days.map(function (d) {
          return '<div class="d"><span class="b ' + d.st + '">' + d.st + '</span><b>' + e(d.label) + '</b> · ' + (d.sun && d.st === 'A' ? 'रविवार / Sunday' : ST[d.st]) + (d.inT ? ' · ' + e(d.inT) + (d.outT ? ' – ' + e(d.outT) : '') : '') +
            (d.req ? '<br><span style="color:' + (d.req.status === 'Approved' ? '#1b5e20' : '#c8102e') + '">' + e(d.req.no) + ' · ' + RQ[d.req.status] + (d.req.note ? ' – ' + e(d.req.note) : '') + '</span>' : '') +
            (d.can && !(d.sun && d.st === 'A') ? '<br><button class="btn ghost sm" style="margin-top:6px" onclick="rgForm(\'' + d.iso + '\')">सुधार की रिक्वेस्ट भेजें / Request correction</button>' : '') + '</div>';
        }).join('') + '<p class="muted" style="margin-top:10px">1 दिसंबर 2026 से सैलरी सिर्फ़ App की हाजिरी से बनेगी। गलत रिक्वेस्ट नामंज़ूर होगी।</p>';
    }).catch(function (x) { $('rgIn').innerHTML = '<button class="x" onclick="rgClose()">×</button><div class="msg err">' + e(x.message) + '</div>'; });
  }
  window.rgForm = function (iso) {
    var d = (D.days || []).filter(function (x) { return x.iso === iso; })[0]; if (!d) return; var full = d.st === 'A';
    $('rgIn').innerHTML = '<button class="x" onclick="rgClose()">×</button><h3 style="margin:0">' + e(d.label) + ' · ' + (full ? 'अनुपस्थित दिख रहा है' : 'चेक-आउट नहीं हुआ') + '</h3>' +
      (full ? '<p class="muted">उस दिन ड्यूटी पर थे तो आने और जाने का समय लिखें।</p><div class="two"><div><label>आने का समय / In <span class="req">*</span></label><input type="time" id="rgI"></div><div><label>जाने का समय / Out <span class="req">*</span></label><input type="time" id="rgO"></div></div>'
        : '<p class="muted">चेक-इन ' + e(d.inT) + ' पर हुआ था। जाने का समय लिखें।</p><label>जाने का समय / Out <span class="req">*</span></label><input type="time" id="rgO">') +
      '<label>कारण / Reason <span class="req">*</span></label><select id="rgW"><option value="">— चुनें —</option>' + WHY.map(function (x) { return '<option>' + e(x) + '</option>'; }).join('') + '</select>' +
      '<label>एक लाइन में बताएं क्या हुआ था <span class="req">*</span></label><textarea id="rgR" rows="3" maxlength="400" placeholder="जैसे: गाड़ी लोड हो रही थी, रात 9 बजे निकला, चेक-आउट करना भूल गया"></textarea>' +
      '<div id="rgM"></div><button class="btn" id="rgGo" onclick="rgSend(\'' + iso + '\')">रिक्वेस्ट भेजें / Send</button><button class="btn ghost" onclick="rgBack()">वापस / Back</button>';
  };
  window.rgBack = function () { start(); };
  window.rgSend = function (iso) {
    var body = { date: iso, inTime: $('rgI') ? $('rgI').value : '', outTime: $('rgO').value, why: $('rgW').value, reason: $('rgR').value.trim() };
    $('rgGo').disabled = true; $('rgGo').textContent = 'भेज रहे हैं…';
    call('', body).then(function (j) {
      start('<div class="msg ok"><b>' + e(j.request.no) + '</b> भेज दी गई। ' + (j.approver === 'HR' ? 'इस महीने की सीमा पार हो गई है, इसलिए HR देखेगा।' : 'ब्रांच हेड 1 कामकाजी दिन में मंज़ूर या नामंज़ूर करेंगे।') + '</div>');
    }).catch(function (x) { $('rgGo').disabled = false; $('rgGo').textContent = 'रिक्वेस्ट भेजें / Send'; $('rgM').innerHTML = '<div class="msg err">' + e(x.message) + '</div>'; });
  };
})();
