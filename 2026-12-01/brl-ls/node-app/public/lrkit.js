/* 135 · LS App — billing kit on the New LR form (from Shiva's kit master in POD to Bill). Works next to app.js; no change in it.
   Shows the kit for the billing party; the supervisor ticks the papers collected; the LR cannot be generated until he
   confirms (or writes what is not available). After the LR is made the ticks go to POD to Bill against the CN.
   Polycab (Daman / Halol), Director 26 Nov 2026: unit number(s), weighing slip (photo + net weight) and the loading
   documents are compulsory — Polycab bills unit-wise and pays on the plant weighbridge weight. */
(function () {
  var KIT = null, PARTY = '', timer = null, FILES = { slip: [], docs: [] };
  var PC_UNITS = { DAMAN: [['DD12AS', 'Akash Sawaimun', '7801990136'], ['DD12XS', 'Akash Sawaimun', '7801990136'], ['DD12JS', 'Akash Sawaimun', '7801990136'], ['DD12MS', 'Akash Sawaimun', '7801990136'],
    ['DD12DS', 'Shashi Menon / Pragnesh Patel', '9737134370 / 9898338291'], ['DD12FS', 'Sujit Patel', '9377961184'], ['DD14AS', 'Dharmesh Halpati / Jitesh Mahyavanshi', '9824461380 / 9737792119'],
    ['DD13AS', 'Kishan Pawar / Prashant Bhatt', '9327730812 / 7984162737'], ['DD12HS', 'Dipak Singh / Arvind Patel / Janak Patel', '9904001128 / 7698746476 / 8200090449'],
    ['DD12LS', 'Debasis Behera / Jainvl Bashar', '6359644526 / 9054452619'], ['DD12BS', 'Dukhisyam Swain / Bantiraj Swain', '9173489448 / 7325837832'],
    ['DD17XS', 'Pramod Parida / Sandeep Kesharwani', '8917696035 / 8417958765'], ['DD21DS', 'Nilesh Mahyavanshi / Nirav Patel', '7383808010 / 6355452267'],
    ['DD21CS', 'Nilesh Mahyavanshi / Nirav Patel', '7383808010 / 6355452267'], ['DD21ES', 'Nilesh Mahyavanshi / Nirav Patel', '7383808010 / 6355452267']] };
  var LS_KEYS = { TAXINV: 1, REFNO: 1, WEIGHT: 1, GATEPASS: 1, BOE: 1, EWAY: 1, SUPPORT: 1, OTHER: 1 };   // items the booking branch / supervisor produces (P2B kit.js own: BRANCH)
  var MIN_KIT = [{ key: 'TAXINV', label: 'Client tax invoice copy' }, { key: 'EWAY', label: 'E-way bill copy' }];   // no card yet: minimum kit
  var PARTIES = null;
  function $(id) { return document.getElementById(id); }
  function nm(s) { return String(s || '').toUpperCase().replace(/\[.*?\]/g, ' ').replace(/\(.*?\)/g, ' ').replace(/-\s*[A-Z]{5}\d{4}[A-Z]\.?/g, ' ').replace(/\b(PVT|PRIVATE|LTD|LIMITED|LLP|INC|CO|COMPANY|THE|INDIA|I)\b\.?/g, ' ').replace(/[^A-Z0-9]/g, ''); }
  function guessParty(cnr) {   // the branch's most used billing party for this consignor (ERP Dump)
    var k = nm(cnr); if (!k || !PARTIES) return '';
    for (var i = 0; i < PARTIES.length; i++) { var c = PARTIES[i][2] || []; for (var j = 0; j < c.length; j++) if (c[j] === k || (k.length >= 8 && (c[j].indexOf(k) === 0 || k.indexOf(c[j]) === 0))) return PARTIES[i][0]; }
    return '';
  }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function sess() { try { return JSON.parse(localStorage.getItem('ls_session') || 'null'); } catch (x) { return null; } }
  var _fetch = window.fetch.bind(window);
  function call(p, body) {
    var S = sess(); var h = { 'Content-Type': 'application/json' }; if (S) { h['x-code'] = S.code; h['x-token'] = S.token; }
    return _fetch('/api/kit' + p, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined }).then(function (r) { return r.json(); });
  }
  function isPolycab() { return /polycab/i.test((($('kitParty') || {}).value || '') + ' ' + (($('consignorName') || {}).value || '')); }
  function shrink(file) {
    return new Promise(function (ok) {
      if (/pdf/.test(file.type)) { if (file.size > 5e6) return ok(null); var r = new FileReader(); r.onload = function () { ok(r.result); }; r.readAsDataURL(file); return; }
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () { var m = 1600, rr = Math.min(1, m / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * rr); c.height = Math.round(img.height * rr); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); ok(c.toDataURL('image/jpeg', 0.75)); };
      img.onerror = function () { ok(null); }; img.src = url;
    });
  }
  function pickFiles(input, key, max, out) {
    var fl = Array.prototype.slice.call(input.files || [], 0, max); out.textContent = 'तैयार हो रहा है…';
    Promise.all(fl.map(shrink)).then(function (a) { FILES[key] = a.filter(Boolean); out.textContent = FILES[key].length ? '✓ ' + FILES[key].length + ' फाइल लगी' : 'फाइल नहीं खुली'; });
  }
  /* ---------- the box on the form ---------- */
  function inject() {
    if (!$('consignorName') || $('kitBox')) return;
    var hs = document.querySelectorAll('#app h3'), at = null;
    for (var i = 0; i < hs.length; i++) if (/said to contain/i.test(hs[i].textContent)) at = hs[i];
    if (!at) return;
    FILES = { slip: [], docs: [] };
    var d = document.createElement('div'); d.id = 'kitBox';
    d.innerHTML = '<h3>बिलिंग किट / Billing kit</h3><label>Billing party (बिल किसके नाम बनेगा)</label><input id="kitParty" list="kitPartyList" placeholder="अपनी ब्रांच की पार्टी चुनें / pick from your branch list" autocomplete="off"><datalist id="kitPartyList"></datalist><div id="kitPartyHint" class="muted"></div>' +
      '<div id="pcBox"></div><div id="kitBody" class="muted" style="margin-top:6px"></div>';
    at.parentNode.insertBefore(d, at);
    var fill = function () { var c = ($('consignorName').value || '').trim(); $('kitParty').value = guessParty(c) || c; };
    fill();
    $('kitParty').addEventListener('input', function () { this.dataset.typed = '1'; clearTimeout(timer); timer = setTimeout(load, 600); });
    $('consignorName').addEventListener('change', function () { if (!$('kitParty').dataset.typed) fill(); load(); });
    var list = function () {
      $('kitPartyList').innerHTML = (PARTIES || []).map(function (p) { return '<option value="' + e(p[0]) + '">' + (p[3] ? '✓ kit' : 'kit not set') + ' · ' + p[1] + ' LR</option>'; }).join('');
      $('kitPartyHint').textContent = PARTIES && PARTIES.length ? PARTIES.length + ' billing parties of your branch (ERP, last 60 days). ✓ = Shiva has set the kit.' : '';
    };
    if (PARTIES) { list(); load(); }
    else call('/parties').then(function (r) { PARTIES = (r && r.parties) || []; list(); if (!$('kitParty').dataset.typed) fill(); load(); }).catch(function () { PARTIES = []; load(); });
  }
  function polycabBox() {
    var box = $('pcBox'); if (!box) return;
    if (!isPolycab()) { box.innerHTML = ''; return; }
    if ($('pcUnits')) return;
    box.innerHTML = '<div class="card" style="border:2px solid #c8102e;margin:10px 0;padding:10px"><b style="color:#c8102e">POLYCAB — ज़रूरी / compulsory</b>' +
      '<label>प्लांट / Plant</label><select id="pcPlant"><option value="DAMAN">Daman</option><option value="HALOL">Halol</option></select>' +
      '<label>यूनिट नंबर (इनवॉइस वाला) — जितनी यूनिट का माल, सब टिक करें <span class="req">*</span></label><div id="pcUnits"></div>' +
      '<input id="pcUnitOther" placeholder="और यूनिट / other unit no. (Halol: type it)" style="margin-top:6px">' +
      '<label>Indent / PO no.</label><input id="pcIndent" placeholder="indent no.">' +
      '<label>वज़न पर्ची (प्लांट धर्मकांटा) की फोटो <span class="req">*</span></label><input type="file" id="pcSlip" accept="image/*" capture="environment"><div id="pcSlipOk" class="muted"></div>' +
      '<div class="row"><div><label>Net weight (kg) <span class="req">*</span></label><input id="pcNet" inputmode="decimal" placeholder="e.g. 15020"></div><div><label>Trip / Txn no.</label><input id="pcTxn" placeholder="from the slip"></div></div>' +
      '<label>सभी कागज़ों की फोटो (टैक्स इनवॉइस हर यूनिट की, गेट पास…) <span class="req">*</span></label><input type="file" id="pcDocs" accept="image/*,application/pdf" multiple><div id="pcDocsOk" class="muted"></div>' +
      '<div id="pcWho" class="muted" style="margin-top:6px"></div></div>';
    var units = function () {
      var pl = $('pcPlant').value, list = PC_UNITS[pl] || [];
      $('pcUnits').innerHTML = list.length ? list.map(function (u) { return '<label style="display:inline-flex;align-items:center;margin:3px 10px 3px 0;font-weight:normal"><input type="checkbox" class="pcU" value="' + u[0] + '" style="width:auto;margin-right:5px">' + u[0] + '</label>'; }).join('') : '<span class="muted">Halol: नीचे यूनिट नंबर लिखें</span>';
      $('pcWho').innerHTML = '';
      Array.prototype.forEach.call(document.querySelectorAll('.pcU'), function (c) { c.addEventListener('change', who); });
    };
    var who = function () {
      var pl = $('pcPlant').value, sel = Array.prototype.filter.call(document.querySelectorAll('.pcU'), function (c) { return c.checked; }).map(function (c) { return c.value; });
      $('pcWho').innerHTML = sel.map(function (u) { var x = (PC_UNITS[pl] || []).filter(function (r) { return r[0] === u; })[0]; return x ? 'Polycab ' + u + ': ' + e(x[1]) + ' · ' + e(x[2]) : ''; }).join('<br>');
    };
    $('pcPlant').addEventListener('change', units); units();
    var br = (sess() || {}).branch || ''; if (/VADODARA|HALOL/i.test(br)) { $('pcPlant').value = 'HALOL'; units(); }
    $('pcSlip').addEventListener('change', function () { pickFiles(this, 'slip', 2, $('pcSlipOk')); });
    $('pcDocs').addEventListener('change', function () { pickFiles(this, 'docs', 8, $('pcDocsOk')); });
  }
  function load() {
    polycabBox();
    var p = ($('kitParty') || {}).value || ''; p = p.trim(); PARTY = p; KIT = null;
    if (!$('kitBody')) return;
    if (p.length < 3) { $('kitBody').innerHTML = ''; return; }
    $('kitBody').innerHTML = '<div class="msg info">किट देख रहे हैं… / Checking the billing kit…</div>';
    call('?party=' + encodeURIComponent(p)).then(function (k) {
      if (p !== PARTY) return; KIT = k || { found: false };
      var tick = function (i) { return '<label style="display:flex;align-items:center;font-weight:normal;margin:4px 0"><input type="checkbox" class="kitItem" value="' + e(i.key) + '" style="width:auto;margin-right:8px"> ' + e(i.label) + ' <span class="req">*</span></label>'; };
      var foot = '<label style="display:flex;align-items:center;margin-top:10px;color:#c8102e"><input type="checkbox" id="kitOk" style="width:auto;margin-right:8px"> मैंने ऊपर का LR पर लिखा और सब कागज़ ले लिए / Written on LR, all papers collected <span class="req">*</span></label>' +
        '<input id="kitNote" placeholder="कोई कागज़ पार्टी ने नहीं दिया? कौन सा और क्यों — लिखें / Paper not given? which one and why" style="margin-top:6px">';
      if (!KIT.found) {
        KIT.ls = MIN_KIT;
        $('kitBody').innerHTML = '<div class="msg info">इस पार्टी की किट अभी Shiva ने सेट नहीं की — कम से कम ये कागज़ ज़रूरी हैं:<br><small>Kit not set by Shiva yet — this minimum kit is compulsory:</small></div>' + MIN_KIT.map(tick).join('') + foot;
        return;
      }
      var line = function (t, v) { return v ? '<p style="margin:6px 0"><b>' + t + ':</b><br>' + e(v).replace(/\n/g, '<br>') + '</p>' : ''; };
      KIT.ls = (KIT.items || []).filter(function (i) { return LS_KEYS[i.key]; });
      var office = (KIT.items || []).filter(function (i) { return !LS_KEYS[i.key]; });
      $('kitBody').innerHTML = '<div class="msg ok">' + e(KIT.party) + ' · बिल बनेगा: <b>' + e(KIT.bill_on || '—') + '</b></div>' +
        line('LR पर लिखें / Write on the LR', KIT.write_on_lr) + line('लोडिंग पर कागज़ लें / Collect at loading', KIT.collect_at_loading) + line('POD पर होना चाहिए / POD must carry', KIT.pod_must_carry) +
        (KIT.ls.length ? '<p style="margin:8px 0 4px"><b>आपकी किट — हर कागज़ टिक करना ज़रूरी:</b><br><small>Your kit — every item is compulsory:</small></p>' + KIT.ls.map(tick).join('') : '') +
        (office.length ? '<p class="muted" style="margin:6px 0">ऑफिस / KAM देखेगा (आपको नहीं करना): ' + office.map(function (i) { return e(i.label); }).join(', ') + '</p>' : '') + foot;
    }).catch(function () { KIT = { found: false }; $('kitBody').innerHTML = ''; });
  }
  function state() {
    var items = {}; document.querySelectorAll('.kitItem').forEach(function (c) { items[c.value] = c.checked; });
    var s = { party: PARTY, found: !!(KIT && KIT.found), ok: !!($('kitOk') && $('kitOk').checked), note: (($('kitNote') || {}).value || '').trim(), items: items, pc: null };
    if ($('pcUnits')) {
      var u = Array.prototype.filter.call(document.querySelectorAll('.pcU'), function (c) { return c.checked; }).map(function (c) { return c.value; });
      var o = ($('pcUnitOther').value || '').trim(); if (o) u = u.concat(o.split(/[,;\s]+/).filter(Boolean).map(function (x) { return x.toUpperCase(); }));
      s.pc = { plant: $('pcPlant').value, units: u, indent: ($('pcIndent').value || '').trim(), net: ($('pcNet').value || '').trim(), txn: ($('pcTxn').value || '').trim(), slip: FILES.slip.slice(), docs: FILES.docs.slice() };
    }
    return s;
  }
  function stop(ev, msg) {
    ev.stopImmediatePropagation(); ev.preventDefault();
    var x = $('kitErr'); if (x) x.remove();
    $('kitBox').insertAdjacentHTML('afterbegin', '<div class="msg err" id="kitErr">' + msg + '</div>');
    setTimeout(function () { var y = $('kitErr'); if (y) y.remove(); }, 8000); $('kitBox').scrollIntoView();
  }
  /* ---------- Generate is blocked until the kit (and Polycab fields) are done ---------- */
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest && ev.target.closest('#gen'); if (!b || !$('kitBox')) return;
    var s = state();
    if (s.pc) {
      var miss = [];
      if (!s.pc.units.length) miss.push('यूनिट नंबर / unit no.');
      if (!s.pc.slip.length) miss.push('वज़न पर्ची फोटो / weighing slip photo');
      if (!(parseFloat(s.pc.net) > 0)) miss.push('net weight');
      if (!s.pc.docs.length) miss.push('कागज़ों की फोटो / documents');
      if (miss.length) return stop(ev, 'Polycab के लिए ज़रूरी: ' + miss.join(', '));
    }
    if (!s.party) return stop(ev, 'Billing party चुनें (अपनी ब्रांच की लिस्ट से)।<br><small>Pick the billing party first.</small>');
    if (!KIT) return stop(ev, 'किट लोड हो रही है, 2 सेकंड रुकें। / Kit is loading, wait a moment.');
    if (s.pc) { if (s.pc.slip.length) s.items.WEIGHT = true; if (s.pc.docs.length) s.items.TAXINV = true; }   // Polycab: photos count for these two
    var need = (KIT.ls || []).filter(function (i) { return !s.items[i.key]; }).map(function (i) { return i.label; });
    s.ok = s.ok && !need.length; s.missing = need;
    if (!s.ok && s.note.length < 8) return stop(ev, 'किट पूरी नहीं: ' + (need.length ? e(need.join(', ')) : 'confirm tick') + '<br><small>Tick every item and "Written on LR, all papers collected". If the party did not give a paper, write which one and why — the LR then goes to POD to Bill as KIT INCOMPLETE.</small>');
    window.__kitPending = s;
  }, true);
  /* ---------- after the LR is made: documents, then the kit ticks to POD to Bill ---------- */
  window.fetch = function (url, opt) {
    var p = _fetch(url, opt);
    try {
      if (/\/api\/lr$/.test(String(url)) && opt && opt.method === 'POST' && window.__kitPending) {
        var s = window.__kitPending; window.__kitPending = null;
        p.then(function (r) { return r.clone().json(); }).then(function (j) {
          if (!j || !j.cnNo) return;
          var send = function (urls) {
            var note = s.note;
            if (s.pc) {
              note = ['Polycab ' + s.pc.plant + ' unit ' + s.pc.units.join(', '), s.pc.indent ? 'indent ' + s.pc.indent : '', 'net wt ' + s.pc.net + ' kg', s.pc.txn ? 'txn ' + s.pc.txn : ''].filter(Boolean).join(' · ') +
                (urls.length ? ' · docs: ' + urls.join(' ') : '') + (note ? ' · ' + note : '');
              s.items.WEIGHT = true; if (s.pc.docs.length) s.items.TAXINV = true;
            }
            return call('/confirm', { cn_no: j.cnNo, party: s.party, found: s.found, ok: s.ok, note: (s.missing && s.missing.length ? 'missing: ' + s.missing.join(', ') + ' · ' : '') + note, items: s.items });
          };
          if (s.pc) {
            var files = s.pc.slip.map(function (d) { return { kind: 'WEIGHT_SLIP', data: d }; }).concat(s.pc.docs.map(function (d) { return { kind: 'DOC', data: d }; }));
            call('/docs', { cn_no: j.cnNo, files: files, extra: { plant: s.pc.plant, units: s.pc.units, indent: s.pc.indent, net: s.pc.net, txn: s.pc.txn } })
              .then(function (r) { send(((r && r.files) || []).map(function (f) { return location.origin + f.url; })); })
              .catch(function () { send([]); });
          } else send([]);
        }).catch(function () {});
      }
    } catch (x) {}
    return p;
  };
  new MutationObserver(inject).observe(document.getElementById('app') || document.body, { childList: true, subtree: true });
})();
