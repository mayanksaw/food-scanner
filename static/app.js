/* FoodScan: camera (single shot or LIVE), send frames to /api/scan, show and SPEAK what the food is and its calories. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) {} return null; }

  var LIVE_EVERY_MS = 7000;      /* one scan every 7 s (server allows 10 per minute) */
  var LIVE_MAX_MS = 3 * 60000;   /* live mode stops by itself after 3 minutes to save your free AI quota */
  var stream = null, busy = false, live = false, liveTimer = null, liveStart = 0;
  var lastSig = null, lastSpoken = '', lastScan = null, recog = null, chatHist = [], chatBusy = false;

  function err(msg) { $('camErr').textContent = msg || ''; $('camErr').hidden = !msg; }

  /* ---------- voice ---------- */
  $('voiceOn').checked = store('foodscanVoice') !== '0';
  $('voiceOn').onchange = function () {
    store('foodscanVoice', this.checked ? '1' : '0');
    if (!this.checked && window.speechSynthesis) window.speechSynthesis.cancel();
  };
  function curLang() { return $('langSel').value; }
  $('langSel').value = store('foodscanLang') || 'en';
  if (!$('langSel').value) $('langSel').value = 'en';
  $('langSel').onchange = function () { store('foodscanLang', this.value); if (recog) stopListen(); };

  function say(text) {
    if (!$('voiceOn').checked || !('speechSynthesis' in window) || !text) return;
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      /* Hindi voice for Hindi / Hinglish (it also reads Roman Hinglish well), Indian English otherwise */
      u.lang = (/[\u0900-\u097F]/.test(text) || curLang() !== 'en') ? 'hi-IN' : 'en-IN';
      u.rate = 1;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }
  function sentence(d) {
    var L = curLang();
    if (!d.name || d.name === 'Unknown') {
      return L === 'hi' ? 'मुझे समझ नहीं आया कि यह क्या है। इसे कैमरे के पास लाइए।'
        : L === 'hinglish' ? 'Mujhe samajh nahi aaya yeh kya hai. Ise camera ke paas laiye.'
        : 'I am not sure what this is. Hold it closer to the camera.';
    }
    var hasT = d.type && !/not sure/i.test(d.type);
    var cal = (d.is_food && d.calories_serving !== null && d.calories_serving !== undefined) ? Math.round(d.calories_serving) : null;
    var head = L === 'hi' ? 'यह ' + d.name + ' है' : L === 'hinglish' ? 'Yeh ' + d.name + ' hai' : 'This is ' + d.name;
    var typ = hasT ? (L === 'en' ? ', ' + d.type : ', ' + d.type) : '';
    var calS = cal === null ? '' : L === 'hi' ? ' लगभग ' + cal + ' कैलोरी।' : L === 'hinglish' ? ' Lagbhag ' + cal + ' calories hain.' : ' About ' + cal + ' calories.';
    return head + typ + '. ' + (d.description || '') + calS;
  }

  /* ---------- camera ---------- */
  function setLive(on) {
    live = on;
    clearTimeout(liveTimer);
    $('liveBadge').hidden = !on;
    $('camLive').textContent = on ? 'Stop live scan' : 'Start live scan';
    if (on) { liveStart = Date.now(); lastSig = null; lastSpoken = ''; tick(); }
    else { $('camCap').hidden = true; }
  }

  function stopCam() {
    setLive(false);
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    $('camVideo').srcObject = null;
    $('camBox').hidden = true; $('camSnap').hidden = true; $('camLive').hidden = true; $('camStop').hidden = true; $('camStart').hidden = false;
  }
  window.addEventListener('pagehide', function () { stopCam(); if (window.speechSynthesis) window.speechSynthesis.cancel(); });

  $('camStart').onclick = function () {
    err(''); $('camPreview').hidden = true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      err('Camera is not available in this browser. Use "Upload photo" instead.'); return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then(function (s) {
        stream = s;
        $('camVideo').srcObject = s;
        $('camVideo').play().catch(function () {});
        $('camBox').hidden = false; $('camSnap').hidden = false; $('camLive').hidden = false; $('camStop').hidden = false; $('camStart').hidden = true;
      })
      .catch(function () { err('Could not open the camera. Allow camera access in the browser, or use "Upload photo".'); });
  };
  $('camStop').onclick = stopCam;
  $('camLive').onclick = function () { err(''); setLive(!live); };

  /* shrink the picture so it uploads fast: max 800 px, JPEG */
  function toDataUrl(src, w, h) {
    var max = 800, k = Math.min(1, max / Math.max(w, h));
    var c = $('camCanvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  }
  /* tiny 16x12 grey fingerprint of the video frame, used to skip scans when nothing changed */
  var sigCanvas = document.createElement('canvas');
  function signature(v) {
    sigCanvas.width = 16; sigCanvas.height = 12;
    var x = sigCanvas.getContext('2d');
    x.drawImage(v, 0, 0, 16, 12);
    var d = x.getImageData(0, 0, 16, 12).data, out = [];
    for (var i = 0; i < d.length; i += 4) out.push((d[i] + d[i + 1] + d[i + 2]) / 3);
    return out;
  }
  function changed(a, b) {
    if (!a || !b) return true;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length > 8;
  }

  $('camSnap').onclick = function () {
    var v = $('camVideo');
    if (!v.videoWidth) { err('Camera is still starting. Try again in a second.'); return; }
    var url = toDataUrl(v, v.videoWidth, v.videoHeight);
    stopCam();
    scan(url, false);
  };

  $('camFile').onchange = function () {
    var f = this.files && this.files[0];
    this.value = '';
    if (!f) return;
    if (!/^image\//.test(f.type)) { err('Please choose an image file.'); return; }
    var img = new Image(), u = URL.createObjectURL(f);
    img.onload = function () { var d = toDataUrl(img, img.naturalWidth, img.naturalHeight); URL.revokeObjectURL(u); stopCam(); scan(d, false); };
    img.onerror = function () { URL.revokeObjectURL(u); err('Could not read that image.'); };
    img.src = u;
  };

  /* ---------- live loop ---------- */
  function tick() {
    if (!live) return;
    if (Date.now() - liveStart > LIVE_MAX_MS) {
      setLive(false);
      err('Live scan stopped after 3 minutes to save your free AI quota. Tap "Start live scan" to continue.');
      say('Live scan stopped.');
      return;
    }
    var v = $('camVideo');
    if (!busy && v.videoWidth) {
      var sig = signature(v);
      if (changed(sig, lastSig)) {
        lastSig = sig;
        scan(toDataUrl(v, v.videoWidth, v.videoHeight), true);
      }
    }
    liveTimer = setTimeout(tick, LIVE_EVERY_MS);
  }

  /* ---------- results ---------- */
  function n(v, unit) { return v === null || v === undefined ? '-' : v + (unit || ''); }

  function list(title, arr) {
    return arr && arr.length ? '<div class="sec"><h4>' + title + '</h4><ul>' + arr.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>' : '';
  }

  function show(d) {
    var conf = { high: 'ok', medium: 'warn', low: 'bad' }[d.confidence] || 'warn';
    var hasT = d.type && !/not sure/i.test(d.type);
    var html = '<div class="card">' +
      '<div class="scan-head"><div><h3>' + esc(d.name || 'Unknown') + '</h3>' +
      '<small style="color:var(--muted)">' + esc(d.category || '') + (hasT ? ' &middot; <b>' + esc(d.type) + '</b>' : '') + '</small></div>' +
      '<span class="pill ' + conf + '">' + esc(d.confidence) + ' confidence</span></div>' +
      (d.description ? '<p class="desc">' + esc(d.description) + '</p>' : '');
    if (d.is_food) {
      html += '<div class="kcal"><b>' + n(d.calories_serving) + '</b> kcal <span>for ' + esc(d.serving || 'this serving') + '</span></div>' +
        '<div class="macros">' +
          '<div><b>' + n(d.calories_per_100g) + '</b><small>kcal / 100 g</small></div>' +
          '<div><b>' + n(d.carbs_g, ' g') + '</b><small>Carbs</small></div>' +
          '<div><b>' + n(d.protein_g, ' g') + '</b><small>Protein</small></div>' +
          '<div><b>' + n(d.fat_g, ' g') + '</b><small>Fat</small></div>' +
          '<div><b>' + n(d.fibre_g, ' g') + '</b><small>Fibre</small></div></div>';
    }
    html += list('Key facts', d.key_facts) + list('Common uses', d.uses);
    if (d.other_items && d.other_items.length) {
      html += '<div class="sec"><h4>Also in the photo</h4><div class="chips">' +
        d.other_items.map(function (x) { return '<span>' + esc(x) + '</span>'; }).join('') + '</div></div>';
    }
    if (d.safety) html += '<div class="warnbox">' + esc(d.safety) + '</div>';
    $('scanOut').innerHTML = html + '</div>';
  }

  function scan(dataUrl, fromLive) {
    if (busy) return;
    busy = true; err('');
    if (!fromLive) {
      $('camPreview').src = dataUrl; $('camPreview').hidden = false;
      $('scanOut').innerHTML = '<div class="card"><b>Scanning...</b><small style="display:block;color:var(--muted)">Identifying it and collecting the details.</small></div>';
    } else {
      $('camCap').hidden = false;
      if (!$('camCap').textContent) $('camCap').textContent = 'Looking...';
    }
    fetch('/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: dataUrl, lang: curLang() }) })
      .then(function (r) { return r.json().catch(function () { return { error: 'Something went wrong. Please try again.' }; }); })
      .then(function (j) {
        if (j && j.error) {
          if (!fromLive) $('scanOut').innerHTML = '';
          err(j.error);
          if (fromLive && /too many/i.test(j.error)) lastSig = null;
          return;
        }
        show(j);
        lastScan = j;
        var key = ((j.name || '') + '|' + (j.type || '')).toLowerCase();
        if (fromLive) {
          $('camCap').innerHTML = esc(j.name) + (j.is_food && j.calories_serving != null ? ' &middot; ' + esc(j.calories_serving) + ' kcal' : '') +
            '<small>' + esc((j.type && !/not sure/i.test(j.type)) ? j.type : (j.category || '')) + '</small>';
          if (key === lastSpoken) return;      /* same food as before: do not repeat */
          lastSpoken = key;
        }
        say(sentence(j));
      })
      .catch(function () { if (!fromLive) $('scanOut').innerHTML = ''; err('No internet connection. Please try again.'); })
      .then(function () { busy = false; });
  }

  /* ---------- talk to AI (voice in, voice out) ---------- */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  function logMsg(who, text) {
    var d = document.createElement('div');
    d.className = 'm ' + who; d.textContent = text;
    $('chatLog').appendChild(d); $('chatLog').scrollTop = $('chatLog').scrollHeight;
    return d;
  }
  function status(t) { $('micStatus').textContent = t || ''; }

  function sendChat(text) {
    text = (text || '').trim();
    if (!text || chatBusy) return;
    chatBusy = true;
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    logMsg('me', text);
    chatHist.push({ role: 'user', content: text });
    var typing = logMsg('ai typing', '...');
    fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: chatHist.slice(-8), context: lastScan, lang: curLang() }) })
      .then(function (r) { return r.json().catch(function () { return { reply: 'Something went wrong. Please try again.' }; }); })
      .then(function (j) {
        typing.remove();
        var reply = (j && j.reply) || 'Sorry, I could not answer that.';
        chatHist.push({ role: 'assistant', content: reply });
        logMsg('ai', reply);
        say(reply);
      })
      .catch(function () { typing.remove(); logMsg('ai', 'No internet connection. Please try again.'); })
      .then(function () { chatBusy = false; });
  }

  $('chatForm').onsubmit = function (e) {
    e.preventDefault();
    var v = $('chatInput').value; $('chatInput').value = '';
    sendChat(v);
  };

  function stopListen() {
    if (recog) { try { recog.abort(); } catch (_) {} recog = null; }
    $('micBtn').classList.remove('on');
  }

  if (!SR) {
    $('micBtn').hidden = true;
    $('talkHint').textContent = 'Voice input is not supported in this browser (use Chrome, Edge or Safari). You can still type your question and hear the answer.';
  }
  $('micBtn').onclick = function () {
    if (!SR) return;
    if (recog) { stopListen(); status(''); return; }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    var r = new SR(), got = false;
    r.lang = curLang() === 'en' ? 'en-IN' : 'hi-IN';   /* hi-IN also understands Hinglish */
    r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    r.onstart = function () { $('micBtn').classList.add('on'); status('Listening... speak now'); };
    r.onresult = function (e) {
      var t = '', fin = false;
      for (var i = e.resultIndex; i < e.results.length; i++) { t += e.results[i][0].transcript; if (e.results[i].isFinal) fin = true; }
      status(t);
      if (fin) { got = true; status(''); stopListen(); sendChat(t); }
    };
    r.onerror = function (e) {
      var m = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Microphone is blocked. Allow microphone access in the browser.'
        : e.error === 'no-speech' ? 'I did not hear anything. Tap the mic and try again.'
        : e.error === 'aborted' ? '' : 'Could not hear you (' + e.error + '). You can type instead.';
      status(m);
    };
    r.onend = function () { $('micBtn').classList.remove('on'); recog = null; if (!got && $('micStatus').textContent.indexOf('Listening') === 0) status(''); };
    recog = r;
    try { r.start(); } catch (_) { recog = null; status('Could not start the microphone.'); }
  };
})();
