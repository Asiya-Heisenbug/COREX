/* ==========================================================================
   Gate Pass widgets (2/2): gate scanner, live board, movement log,
   GPS tracker (student), geo-fence admin, users admin, settings admin.
   ========================================================================== */
(function (global) {
  'use strict';
  var GP = global.GP, U = GP.ui, E = U.GPElement, esc = U.esc, def = U.define;
  // Where vendor/jsQR.js lives, derived from this script's own URL so it works under any sub-path.
  var SELF = document.currentScript && document.currentScript.src;
  var JSQR_URL = SELF ? new URL('../vendor/jsQR.js', SELF).href : '/vendor/jsQR.js';
  var jsqrPromise = null;
  function loadJsQR() {
    if (global.jsQR) return Promise.resolve();
    if (!jsqrPromise) jsqrPromise = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = JSQR_URL; s.onload = res; s.onerror = function () { rej(new Error('Could not load the QR decoder')); };
      document.head.appendChild(s);
    });
    return jsqrPromise;
  }

  /* ------------------------------------------------------------------ */
  /* <gp-gate-scanner gate="Main Gate" auto-confirm>  (security, admin) */
  def('gp-gate-scanner', class extends E {
    static get roles() { return 'security admin'; }
    static get live() { return false; }
    async load() {
      if (this.querySelector('[data-gp-video]')) return; // already built; don't restart the camera
      var gate = this.getAttribute('gate') || GP.ui._gate || (function () { try { return localStorage.getItem('gp.gate'); } catch (_) { return null; } })() || 'Main Gate';
      this.innerHTML = '<div class="gp-card gp-stack">' +
        '<div class="gp-card-head"><h3>' + esc(this.getAttribute('title') || 'Gate scanner') + '</h3><div class="gp-row"><label class="gp-small gp-muted" for="gp-gate-name">Gate</label><input class="gp-input" id="gp-gate-name" style="width:150px" data-gp-gate maxlength="60" value="' + esc(gate) + '"></div></div>' +
        '<div class="gp-scan-box"><video playsinline muted data-gp-video></video><div class="gp-scan-idle" data-gp-idle>Camera is off.<br>Press “Start camera” to scan a student’s QR code.</div></div>' +
        '<div class="gp-actions" style="justify-content:center"><button class="gp-btn gp-btn-primary" type="button" data-gp-action="cam">Start camera</button></div>' +
        '<form class="gp-row" data-gp-submit="manual"><input class="gp-input" name="code" style="flex:1;min-width:180px" placeholder="…or type the pass number, e.g. GP-20260101-AB12" autocomplete="off" autocapitalize="characters"><button class="gp-btn" type="submit">Look up</button></form>' +
        '<div data-gp-result></div></div>' +
        '<div class="gp-card" data-gp-recent-box><h4>Your recent scans</h4><div data-gp-recent><span class="gp-muted gp-small">Loading…</span></div></div>';
      this.loadRecent();
    }
    cleanup() { this.stopCam(); }
    /* ---------- camera ---------- */
    async startCam() {
      var video = this.querySelector('[data-gp-video]'), idle = this.querySelector('[data-gp-idle]');
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { U.toast('Camera is not available here. Camera access needs https:// (or http://localhost). You can still type the pass number.', 'error', 8000); return; }
      try {
        this._stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
      } catch (e) { U.toast('Could not open the camera: ' + (e.name === 'NotAllowedError' ? 'permission denied' : e.message), 'error', 7000); return; }
      video.srcObject = this._stream; await video.play(); idle.classList.add('gp-hide');
      this._detector = null;
      if ('BarcodeDetector' in global) { try { this._detector = new global.BarcodeDetector({ formats: ['qr_code'] }); } catch (_) { this._detector = null; } }
      if (!this._detector) await loadJsQR();
      this.querySelector('[data-gp-action="cam"]').textContent = 'Stop camera';
      this._canvas = document.createElement('canvas');
      this.tick();
    }
    stopCam() {
      clearTimeout(this._tickT);
      if (this._stream) { this._stream.getTracks().forEach(function (t) { t.stop(); }); this._stream = null; }
      var v = this.querySelector && this.querySelector('[data-gp-video]'); if (v) v.srcObject = null;
      var i = this.querySelector && this.querySelector('[data-gp-idle]'); if (i) i.classList.remove('gp-hide');
      var b = this.querySelector && this.querySelector('[data-gp-action="cam"]'); if (b) b.textContent = 'Start camera';
    }
    tick() {
      if (!this._stream) return;
      var self = this, video = this.querySelector('[data-gp-video]');
      var next = function () { self._tickT = setTimeout(function () { self.tick(); }, 140); };
      if (video.readyState < 2 || this._processing) return next();
      if (this._detector) {
        this._detector.detect(video).then(function (codes) { if (codes && codes[0]) self.onCode(codes[0].rawValue); }).catch(function () {}).then(next);
      } else {
        var w = Math.min(640, video.videoWidth), h = Math.round(video.videoHeight * (w / video.videoWidth));
        this._canvas.width = w; this._canvas.height = h;
        var ctx = this._canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(video, 0, 0, w, h);
        var img = ctx.getImageData(0, 0, w, h), r = global.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
        if (r && r.data) this.onCode(r.data);
        next();
      }
    }
    onCode(value) {
      value = String(value || '').trim();
      if (!value || this._processing) return;
      if (value === this._lastCode && Date.now() - this._lastAt < 4000) return;
      this._lastCode = value; this._lastAt = Date.now();
      this.handleCode(value);
    }
    /* ---------- verify + confirm ---------- */
    gateName() { var g = this.querySelector('[data-gp-gate]'); var v = g ? g.value.trim() : ''; try { localStorage.setItem('gp.gate', v); } catch (_) { /* ignore */ } return v; }
    async handleCode(code) {
      var box = this.querySelector('[data-gp-result]');
      this._processing = true;
      var input = /^GP1\./.test(code) ? { token: code } : { pass_no: code.toUpperCase() };
      box.innerHTML = '<div class="gp-loading"><span class="gp-spinner"></span> Checking…</div>';
      try {
        var v = await GP.gate.verify(input);
        this._pending = { input: input, v: v };
        box.innerHTML = this.verdictHtml(v);
        U.beep(v.evaluation.ok);
        this.fire('gate-verified', v);
        if (this.hasAttribute('auto-confirm') && v.evaluation.ok && !v.evaluation.late && v.method === 'qr') await this.confirm();
      } catch (e) {
        U.beep(false);
        box.innerHTML = '<div class="gp-verdict gp-v-bad"><div class="gp-verdict-title">❌ ' + esc(e.status === 422 ? 'Invalid code' : 'Not found') + '</div><p>' + esc(e.message) + '</p></div>';
      } finally { this._processing = false; }
    }
    verdictHtml(v) {
      var p = v.pass, ev = v.evaluation;
      var cls = ev.ok ? (ev.late ? 'gp-v-warn' : 'gp-v-ok') : 'gp-v-bad';
      var title = ev.ok ? (ev.action === 'exit' ? '✅ Allow EXIT' : (ev.late ? '⚠️ Return — LATE' : '✅ Allow RETURN')) : '❌ Do NOT allow';
      return '<div class="gp-verdict ' + cls + '"><div class="gp-verdict-title">' + title + '</div>' +
        '<div class="gp-row" style="margin-bottom:8px"><span class="gp-avatar">' + esc(U.initials(p.student_name)) + '</span><div><div class="gp-strong" style="font-size:16px">' + esc(p.student_name) + '</div><div class="gp-muted gp-small">' + esc([p.reg_no, p.department, p.hostel].filter(Boolean).join(' · ')) + '</div></div></div>' +
        '<dl class="gp-kv"><div><dt>Pass</dt><dd>' + esc(p.pass_no) + ' ' + U.chip(p.status) + '</dd></div><div><dt>Destination</dt><dd>' + esc(p.destination || '-') + '</dd></div>' +
        '<div><dt>Valid</dt><dd>' + esc(U.dt(p.from_time)) + ' → ' + esc(U.dt(p.to_time)) + '</dd></div><div><dt>Approved by</dt><dd>' + esc(p.approver_name || '-') + '</dd></div></dl>' +
        (ev.late ? '<div class="gp-error">Returned ' + esc(U.duration(ev.late_minutes)) + ' after the allowed time.</div>' : '') +
        (!ev.ok ? '<div class="gp-error">' + ev.reasons.map(esc).join('<br>') + '</div>' : '') +
        (v.method === 'manual' ? '<div class="gp-note">Typed lookup — please check the student’s ID card.</div>' : '') +
        '<div class="gp-actions" style="margin-top:8px">' + (ev.ok ? '<button class="gp-btn gp-btn-success gp-btn-lg" data-gp-action="confirm">Confirm ' + (ev.action === 'exit' ? 'exit' : 'return') + '</button>' : '') + '<button class="gp-btn" data-gp-action="clear">' + (ev.ok ? 'Cancel' : 'Dismiss') + '</button></div></div>';
    }
    async confirm() {
      var pend = this._pending; if (!pend) return;
      var box = this.querySelector('[data-gp-result]');
      var body = Object.assign({}, pend.input, { gate: this.gateName() });
      try { var pos = await GP.geo.getPosition({ timeout: 6000, maximumAge: 30000 }); body.lat = pos.lat; body.lng = pos.lng; } catch (_) { /* server decides if location is mandatory */ }
      try {
        var r = await GP.gate.confirm(body);
        this._pending = null;
        var exit = r.action === 'exit';
        U.beep(true);
        box.innerHTML = '<div class="gp-verdict ' + (r.late ? 'gp-v-warn' : 'gp-v-ok') + '"><div class="gp-verdict-title">' + (exit ? '👋 EXIT recorded' : (r.late ? '⚠️ RETURN recorded (late)' : '🏠 RETURN recorded')) + '</div><p><strong>' + esc(r.pass.student_name) + '</strong> · ' + esc(r.pass.pass_no) + (r.late ? '<br>' + esc(U.duration(r.late_minutes)) + ' late' : '') + '</p></div>';
        this.fire('gate-confirmed', r); this.loadRecent();
      } catch (e) {
        U.beep(false);
        box.innerHTML = '<div class="gp-verdict gp-v-bad"><div class="gp-verdict-title">❌ Not recorded</div><p>' + esc(e.message) + '</p></div>';
      }
    }
    async loadRecent() {
      var box = this.querySelector('[data-gp-recent]'); if (!box) return;
      try {
        var d = await GP.gate.recent();
        box.innerHTML = !d.items.length ? '<span class="gp-muted gp-small">Nothing scanned yet.</span>' :
          '<div class="gp-table-wrap"><table class="gp-table"><tbody>' + d.items.slice(0, 8).map(function (m) {
            return '<tr><td class="gp-small">' + esc(U.timeOnly(m.at)) + '</td><td>' + esc(m.student_name) + '<div class="gp-muted gp-small">' + esc(m.pass_no) + '</div></td><td><span class="gp-chip ' + (m.type === 'exit' ? 'gp-chip-out' : 'gp-chip-returned') + '">' + esc(m.type) + '</span>' + (m.is_late ? ' <span class="gp-chip gp-chip-late">late</span>' : '') + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      } catch (_) { /* ignore */ }
    }
    onAction(a) {
      if (a === 'cam') { if (this._stream) this.stopCam(); else this.startCam(); }
      else if (a === 'confirm') this.confirm();
      else if (a === 'clear') { this._pending = null; this.querySelector('[data-gp-result]').innerHTML = ''; this._lastCode = null; }
      else super.onAction(a);
    }
    onSubmit(n, form) { var c = form.code.value.trim(); if (c) { this._lastCode = null; this.handleCode(c); form.code.value = ''; } }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-live-board show-map>  - who is outside right now  (security, staff, admin) */
  def('gp-live-board', class extends E {
    static get roles() { return 'security staff admin'; }
    static get refreshSeconds() { return 30; }
    async load() {
      var res = await Promise.all([GP.gate.board(), this.hasAttribute('show-map') ? GP.geo.fences() : Promise.resolve({ items: [] })]);
      var d = res[0];
      var items = d.items.map(function (p) {
        var gps = p.last_inside === null ? 'No GPS data' : (p.last_inside ? 'On campus' : 'Off campus');
        return Object.assign({}, p, { gps_label: gps, gps_state: p.last_inside === null ? 'unknown' : p.last_inside ? 'inside' : 'outside' });
      });
      var summary = '<div class="gp-card-head"><h3>' + esc(this.getAttribute('title') || 'Students currently outside') + '</h3><div class="gp-row"><span class="gp-chip gp-chip-out">' + items.length + ' out</span>' + (d.overdue ? '<span class="gp-chip gp-chip-overdue">' + d.overdue + ' overdue</span>' : '') + '</div></div>';
      var body;
      if (!items.length) body = '<div class="gp-empty">' + esc(this.emptyText('Everyone is on campus.')) + '</div>';
      else if (this._tpl) body = this.itemsHtml(items);
      else body = '<div class="gp-table-wrap"><table class="gp-table"><thead><tr><th>Student</th><th>Destination</th><th>Due back</th><th>Last GPS</th></tr></thead><tbody>' + items.map(function (p) {
        return '<tr data-gp-id="' + p.id + '" class="' + (p.overdue ? 'gp-row-alert' : '') + '"><td><strong>' + esc(p.student_name) + '</strong><div class="gp-muted gp-small">' + esc([p.reg_no, p.hostel].filter(Boolean).join(' · ')) + '</div>' +
          (p.student_phone ? '<div class="gp-small"><a href="tel:' + esc(p.student_phone) + '">' + esc(p.student_phone) + '</a></div>' : '') + '</td>' +
          '<td>' + esc(p.destination || '-') + '<div class="gp-muted gp-small">' + esc(p.pass_no) + '</div></td>' +
          '<td>' + esc(U.dt(p.to_time)) + '<br>' + (p.overdue ? '<span class="gp-chip gp-chip-overdue">' + esc(U.duration(p.minutes_overdue)) + ' overdue</span>' : '<span class="gp-muted gp-small">' + esc(U.duration(p.minutes_remaining || 0)) + ' left</span>') + '</td>' +
          '<td><span class="gp-chip gp-chip-' + p.gps_state + '">' + esc(p.gps_label) + '</span>' + (p.last_seen ? '<div class="gp-muted gp-small">' + esc(U.rel(p.last_seen)) + '</div>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
      var map = '';
      if (this.hasAttribute('show-map')) {
        map = U.mapSvg(res[1].items, items.filter(function (p) { return p.last_lat != null; }).map(function (p) { return { lat: p.last_lat, lng: p.last_lng, label: p.student_name.split(' ')[0], state: p.gps_state }; }));
        if (map) map = '<div style="margin-top:12px">' + map + '</div>';
      }
      this.innerHTML = '<div class="gp-card">' + summary + body + map + '</div>';
      this.fire('board', d);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-movement-log page-size="20" no-filters>  (everyone; students see only their own) */
  def('gp-movement-log', class extends E {
    static get refreshSeconds() { return 60; }
    init() { this._offset = 0; this._f = { type: '', q: '', from: '', to: '', late: '' }; }
    async load(user) {
      if (!this.querySelector('[data-gp-results]')) {
        var f = this._f, staff = user.role !== 'student';
        this.innerHTML = '<div class="gp-card-head"><h3>' + esc(this.getAttribute('title') || 'Exit & return log') + '</h3>' + (staff ? '<button class="gp-btn gp-btn-sm" data-gp-action="csv">Export CSV</button>' : '') + '</div>' +
          (this.hasAttribute('no-filters') ? '' : '<form class="gp-filters" data-gp-submit="filter"><div class="gp-field"><label>Type</label><select class="gp-input" name="type"><option value="">All</option><option value="exit">Exits</option><option value="return">Returns</option></select></div>' +
            (staff ? '<div class="gp-field"><label>Search</label><input class="gp-input" name="q" placeholder="Name, reg no, pass no"></div>' : '') +
            '<div class="gp-field"><label>From</label><input class="gp-input" type="date" name="from"></div><div class="gp-field"><label>To</label><input class="gp-input" type="date" name="to"></div>' +
            '<label class="gp-check"><input type="checkbox" name="late"> Late only</label><button class="gp-btn gp-btn-primary" type="submit">Filter</button></form>') + '<div data-gp-results></div>';
      }
      var size = this.attrNum('page-size', 20);
      var d = await GP.movements.list(Object.assign({}, this.query(), { limit: size, offset: this._offset }));
      var box = this.querySelector('[data-gp-results]');
      if (!d.items.length) { box.innerHTML = '<div class="gp-empty">' + esc(this.emptyText('No movements recorded.')) + '</div>'; return; }
      var body = this._tpl ? this.itemsHtml(d.items) :
        '<div class="gp-table-wrap"><table class="gp-table"><thead><tr><th>Time</th><th>Type</th><th>Student</th><th>Pass</th><th>Gate</th><th>By</th></tr></thead><tbody>' + d.items.map(function (m) {
          return '<tr data-gp-id="' + m.id + '"><td class="gp-small">' + esc(U.dt(m.at)) + '</td><td><span class="gp-chip ' + (m.type === 'exit' ? 'gp-chip-out' : 'gp-chip-returned') + '">' + esc(m.type) + '</span>' + (m.is_late ? ' <span class="gp-chip gp-chip-late">late</span>' : '') + '</td>' +
            '<td>' + esc(m.student_name) + '<div class="gp-muted gp-small">' + esc(m.reg_no || '') + '</div></td><td>' + esc(m.pass_no) + '<div class="gp-muted gp-small">' + esc(m.destination || '') + '</div></td>' +
            '<td>' + esc(m.gate || '-') + '<div class="gp-muted gp-small">' + esc(m.method) + '</div></td><td class="gp-small">' + esc(m.guard_name || '-') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      var from = this._offset + 1, to = Math.min(this._offset + size, d.total);
      box.innerHTML = body + '<div class="gp-pager"><span>' + from + '–' + to + ' of ' + d.total + '</span><button class="gp-btn gp-btn-sm" data-gp-action="prev"' + (this._offset <= 0 ? ' disabled' : '') + '>Prev</button><button class="gp-btn gp-btn-sm" data-gp-action="next"' + (to >= d.total ? ' disabled' : '') + '>Next</button></div>';
    }
    query() {
      var f = this._f;
      return { type: f.type, q: f.q, late: f.late ? 1 : '', from: f.from ? new Date(f.from + 'T00:00:00').toISOString() : '', to: f.to ? new Date(f.to + 'T23:59:59').toISOString() : '' };
    }
    onSubmit(n, form) {
      this._f = { type: form.type.value, q: form.q ? form.q.value.trim() : '', from: form.from.value, to: form.to.value, late: form.late.checked ? '1' : '' };
      this._offset = 0; this.refresh(true);
    }
    async onAction(a, el) {
      var size = this.attrNum('page-size', 20);
      if (a === 'next') { this._offset += size; this.refresh(true); }
      else if (a === 'prev') { this._offset = Math.max(0, this._offset - size); this.refresh(true); }
      else if (a === 'csv') await this.guard(el, () => GP.movements.downloadCsv(this.query()));
      else super.onAction(a, el);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-geo-status auto>  (students) - shares GPS with the server and shows inside/outside campus */
  def('gp-geo-status', class extends E {
    static get roles() { return 'student'; }
    static get live() { return false; }
    async load() {
      var res = await Promise.all([GP.geo.fences(), GP.geo.status(), GP.meta()]);
      this._fences = res[0].items; this._status = res[1]; this._interval = res[2].ping_interval_seconds || 30;
      if (!this._last && this._status.location) this._last = { inside: this._status.location.inside, updated_at: this._status.location.updated_at, configured: true, pass: this._status.pass, message: '' };
      this.paint();
      if (this.hasAttribute('auto') && !this._tracker) this.start();
    }
    cleanup() { this.stop(true); }
    start() {
      if (this._tracker) return;
      this._err = null; this._waiting = true;
      this._tracker = GP.geo.watch({
        intervalSec: this._interval,
        onPosition: (p) => { this._pos = p; this._waiting = false; this.paint(); },
        onUpdate: (r) => { this._last = r; this.paint(); this.fire('geo-update', r); },
        onError: (e) => { this._err = e.message; if (e.data && e.data.denied) this.stop(true); this.paint(); }
      });
      this.paint();
    }
    stop(silent) { if (this._tracker) { this._tracker.stop(); this._tracker = null; } this._waiting = false; if (!silent) this.paint(); }
    paint() {
      if (!this.isConnected || !GP.auth.user) return;
      var l = this._last || {}, on = !!this._tracker, pos = this._pos;
      var state = l.inside === true ? 'inside' : l.inside === false ? 'outside' : 'unknown';
      var label = state === 'inside' ? 'Inside campus' : state === 'outside' ? 'Outside campus' : (l.configured === false ? 'No boundary set' : 'Location unknown');
      var pass = (l.pass || this._status.pass);
      var points = pos ? [{ lat: pos.lat, lng: pos.lng, label: 'You', state: state }] : (this._status.location && this._status.location.lat != null ? [{ lat: this._status.location.lat, lng: this._status.location.lng, label: 'Last seen', state: state }] : []);
      this.innerHTML = '<div class="gp-card gp-stack"><div class="gp-card-head"><h3>' + esc(this.getAttribute('title') || 'Campus location') + '</h3><span class="gp-chip gp-chip-' + state + '">' + esc(label) + '</span></div>' +
        (this._err ? '<div class="gp-error">' + esc(this._err) + '</div>' : '') +
        '<p class="gp-muted">' + esc(on ? (this._waiting && !l.message ? 'Getting your location…' : (l.message || 'Sharing your location with the college.')) : 'Location sharing is off. Switch it on so the college can confirm you are within the campus boundary.') + '</p>' +
        (pass ? '<div class="gp-note">Pass <strong>' + esc(pass.pass_no) + '</strong> · ' + esc(U.statusLabel(pass.status)) + (pass.status === 'out' ? ' · be back by ' + esc(U.dt(pass.to_time)) : '') + '</div>' : '') +
        (l.events && l.events.length ? '<div class="gp-error">The warden/security has been alerted: ' + esc(l.events.join(', ').replace(/_/g, ' ')) + '.</div>' : '') +
        U.mapSvg(this._fences, points) +
        '<div class="gp-muted gp-small">' + (l.updated_at ? 'Last update ' + esc(U.rel(l.updated_at)) : '') + (pos && pos.accuracy ? ' · GPS accuracy ±' + Math.round(pos.accuracy) + ' m' : '') + '</div>' +
        '<div class="gp-actions"><button class="gp-btn ' + (on ? '' : 'gp-btn-primary') + '" data-gp-action="toggle">' + (on ? 'Stop sharing' : 'Start sharing location') + '</button></div>' +
        '<div class="gp-muted gp-small">Your location is only sent while this is on, and is deleted after 30 days. GPS needs https:// (or localhost).</div></div>';
    }
    onAction(a) { if (a === 'toggle') { if (this._tracker) this.stop(); else this.start(); } else super.onAction(a); }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-geofence-admin>  (admin) - define campus / gate boundaries */
  def('gp-geofence-admin', class extends E {
    static get roles() { return 'admin'; }
    static get live() { return false; }
    init() {
      this._edit = null;
      this.addEventListener('change', (e) => { if (e.target.name === 'shape') this.syncShape(); });
    }
    async load() {
      this._fences = (await GP.geo.fences(true)).items;
      this.paint();
    }
    paint() {
      var f = this._edit || { name: '', kind: 'campus', shape: 'circle', center_lat: '', center_lng: '', radius_m: 300, active: true, polygon: null };
      var poly = f.polygon ? f.polygon.map(function (v) { return v[0] + ', ' + v[1]; }).join('\n') : '';
      var rows = this._fences.length ? '<div class="gp-table-wrap"><table class="gp-table"><thead><tr><th>Name</th><th>Type</th><th>Shape</th><th></th></tr></thead><tbody>' + this._fences.map(function (x) {
        return '<tr data-gp-id="' + x.id + '"><td><strong>' + esc(x.name) + '</strong>' + (x.active ? '' : ' <span class="gp-chip">off</span>') + '</td><td>' + esc(x.kind) + '</td><td class="gp-small">' + (x.shape === 'circle' ? 'Circle · ' + Math.round(x.radius_m) + ' m<br>' + Number(x.center_lat).toFixed(5) + ', ' + Number(x.center_lng).toFixed(5) : 'Polygon · ' + x.polygon.length + ' points') + '</td>' +
          '<td><button class="gp-btn gp-btn-sm" data-gp-action="edit">Edit</button> <button class="gp-btn gp-btn-sm gp-btn-danger" data-gp-action="delete">Delete</button></td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="gp-empty">No boundaries yet. Add the campus boundary below.</div>';
      this.innerHTML = '<div class="gp-grid-2"><div class="gp-card"><div class="gp-card-head"><h3>Boundaries</h3></div>' + rows + '<div style="margin-top:12px">' + U.mapSvg(this._fences.filter(function (x) { return x.active; }), []) + '</div>' +
        '<div class="gp-muted gp-small" style="margin-top:6px">Solid = campus boundary · dashed = gate zone. Students are “inside” if they are within any active campus boundary.</div></div>' +
        '<form class="gp-card gp-stack" data-gp-submit="save" novalidate><h3>' + (this._edit ? 'Edit boundary' : 'Add boundary') + '</h3>' +
        '<div class="gp-form"><div class="gp-field"><label>Name</label><input class="gp-input" name="name" value="' + esc(f.name) + '" maxlength="80"></div>' +
        '<div class="gp-field"><label>Type</label><select class="gp-input" name="kind"><option value="campus"' + (f.kind === 'campus' ? ' selected' : '') + '>Campus boundary</option><option value="gate"' + (f.kind === 'gate' ? ' selected' : '') + '>Gate zone (guard must be here)</option></select></div>' +
        '<div class="gp-field"><label>Shape</label><select class="gp-input" name="shape"><option value="circle"' + (f.shape === 'circle' ? ' selected' : '') + '>Circle (centre + radius)</option><option value="polygon"' + (f.shape === 'polygon' ? ' selected' : '') + '>Polygon (corner points)</option></select></div>' +
        '<label class="gp-check" style="align-self:end"><input type="checkbox" name="active"' + (f.active ? ' checked' : '') + '> Active</label>' +
        '<div class="gp-field" data-gp-circle><label>Centre latitude</label><input class="gp-input" name="center_lat" value="' + esc(f.center_lat) + '" inputmode="decimal"></div>' +
        '<div class="gp-field" data-gp-circle><label>Centre longitude</label><input class="gp-input" name="center_lng" value="' + esc(f.center_lng) + '" inputmode="decimal"></div>' +
        '<div class="gp-field" data-gp-circle><label>Radius (metres)</label><input class="gp-input" name="radius_m" value="' + esc(f.radius_m) + '" inputmode="numeric"></div>' +
        '<div class="gp-field gp-wide gp-hide" data-gp-poly><label>Corner points — one “latitude, longitude” per line (at least 3)</label><textarea class="gp-input" name="polygon" rows="5" placeholder="12.9720, 77.5940">' + esc(poly) + '</textarea></div>' +
        '<div class="gp-field gp-wide gp-error gp-hide" data-gp-err></div>' +
        '<div class="gp-actions"><button class="gp-btn gp-btn-primary" type="submit">' + (this._edit ? 'Save changes' : 'Add boundary') + '</button><button type="button" class="gp-btn" data-gp-action="here">Use my location</button>' + (this._edit ? '<button type="button" class="gp-btn gp-btn-ghost" data-gp-action="cancel">Cancel</button>' : '') + '</div></div>' +
        '<hr style="border:0;border-top:1px solid var(--gp-border);width:100%"><h4>Test a point</h4><div class="gp-row"><input class="gp-input" style="width:130px" data-gp-tlat placeholder="latitude"><input class="gp-input" style="width:130px" data-gp-tlng placeholder="longitude"><button type="button" class="gp-btn" data-gp-action="test">Check</button></div><div data-gp-test></div></form></div>';
      this.syncShape();
    }
    syncShape() {
      var form = this.querySelector('form'); if (!form) return;
      var poly = form.shape.value === 'polygon';
      this.querySelectorAll('[data-gp-circle]').forEach(function (n) { n.classList.toggle('gp-hide', poly); });
      this.querySelectorAll('[data-gp-poly]').forEach(function (n) { n.classList.toggle('gp-hide', !poly); });
    }
    async onAction(a, el) {
      var id = this.itemId(el), form = this.querySelector('form');
      if (a === 'edit') { this._edit = this._fences.filter(function (f) { return f.id === id; })[0]; this.paint(); this.scrollIntoView({ block: 'nearest' }); }
      else if (a === 'cancel') { this._edit = null; this.paint(); }
      else if (a === 'delete') {
        if (!confirm('Delete this boundary?')) return;
        await this.guard(el, () => GP.geo.deleteFence(id)); U.toast('Boundary deleted', 'success'); this._edit = null; this.refresh(true);
      } else if (a === 'here' || a === 'test') {
        try {
          var p = await GP.geo.getPosition();
          if (a === 'here') { form.center_lat.value = p.lat.toFixed(6); form.center_lng.value = p.lng.toFixed(6); U.toast('Filled in your current location (±' + Math.round(p.accuracy) + ' m)', 'success'); }
        } catch (e) { if (a === 'here') { U.toast(e.message, 'error'); return; } }
        if (a === 'test') {
          var la = parseFloat(this.querySelector('[data-gp-tlat]').value), ln = parseFloat(this.querySelector('[data-gp-tlng]').value);
          var out = this.querySelector('[data-gp-test]');
          if (!isFinite(la) || !isFinite(ln)) { out.innerHTML = '<div class="gp-error">Enter a latitude and longitude to test.</div>'; return; }
          var r = await GP.geo.check(la, ln, 'campus');
          out.innerHTML = '<div class="' + (r.inside ? 'gp-ok' : 'gp-note') + '">' + (!r.configured ? 'No campus boundary configured.' : r.inside ? 'Inside “' + esc(r.fence.name) + '”.' : 'Outside' + (r.distance_m != null ? ' — about ' + r.distance_m + ' m beyond the boundary.' : '.')) + '</div>';
        }
      } else super.onAction(a, el);
    }
    async onSubmit(n, form) {
      var err = form.querySelector('[data-gp-err]'); err.classList.add('gp-hide');
      var body = { name: form.name.value.trim(), kind: form.kind.value, shape: form.shape.value, active: form.active.checked };
      if (body.shape === 'circle') { body.center_lat = form.center_lat.value.trim(); body.center_lng = form.center_lng.value.trim(); body.radius_m = form.radius_m.value.trim(); }
      else {
        body.polygon = form.polygon.value.split(/\n+/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) { return l.split(/[\s,]+/).map(Number); });
      }
      try {
        if (this._edit) await GP.geo.updateFence(this._edit.id, body); else await GP.geo.createFence(body);
        U.toast('Boundary saved', 'success'); this._edit = null; this.refresh(true);
      } catch (e) { err.textContent = e.message; err.classList.remove('gp-hide'); }
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-users-admin>  (admin) */
  def('gp-users-admin', class extends E {
    static get roles() { return 'admin'; }
    static get live() { return false; }
    init() { this._f = { role: '', q: '' }; this._form = false; }
    async load() {
      var d = await GP.users.list({ role: this._f.role, q: this._f.q });
      var f = this._f;
      var roles = ['', 'student', 'staff', 'security', 'admin'];
      this.innerHTML = '<div class="gp-card-head"><h3>' + esc(this.getAttribute('title') || 'Users') + '</h3><button class="gp-btn gp-btn-primary gp-btn-sm" data-gp-action="toggle-form">' + (this._form ? 'Close' : 'Add user') + '</button></div>' +
        (this._form ? this.formHtml() : '') +
        '<form class="gp-filters" data-gp-submit="filter"><div class="gp-field"><label>Role</label><select class="gp-input" name="role">' + roles.map(function (r) { return '<option value="' + r + '"' + (r === f.role ? ' selected' : '') + '>' + (r || 'All') + '</option>'; }).join('') + '</select></div>' +
        '<div class="gp-field"><label>Search</label><input class="gp-input" name="q" value="' + esc(f.q) + '" placeholder="Name, email, reg no"></div><button class="gp-btn" type="submit">Search</button></form>' +
        '<div class="gp-table-wrap"><table class="gp-table"><thead><tr><th>Name</th><th>Role</th><th>Contact</th><th>Details</th><th></th></tr></thead><tbody>' + d.items.map(function (u) {
          return '<tr data-gp-id="' + u.id + '"><td><strong>' + esc(u.name) + '</strong>' + (u.active ? '' : ' <span class="gp-chip gp-chip-rejected">disabled</span>') + '<div class="gp-muted gp-small">' + esc(u.email) + '</div></td><td><span class="gp-chip">' + esc(u.role) + '</span></td>' +
            '<td class="gp-small">' + esc(u.phone || '-') + (u.guardian_phone ? '<br>Guardian: ' + esc(u.guardian_phone) : '') + '</td><td class="gp-small">' + esc([u.reg_no, u.department, u.year && 'Yr ' + u.year, u.hostel].filter(Boolean).join(' · ') || '-') + '</td>' +
            '<td><button class="gp-btn gp-btn-sm" data-gp-action="toggle-active">' + (u.active ? 'Disable' : 'Enable') + '</button> <button class="gp-btn gp-btn-sm" data-gp-action="reset-pw">Reset password</button></td></tr>';
        }).join('') + '</tbody></table></div>';
      this._users = d.items;
    }
    formHtml() {
      return '<form class="gp-card gp-stack" data-gp-submit="create" novalidate style="margin-bottom:12px"><div class="gp-form">' +
        '<div class="gp-field"><label>Role</label><select class="gp-input" name="role"><option value="student">Student</option><option value="staff">Staff / Warden / HOD</option><option value="security">Security guard</option><option value="admin">Admin</option></select></div>' +
        '<div class="gp-field"><label>Full name</label><input class="gp-input" name="name"></div><div class="gp-field"><label>Email</label><input class="gp-input" name="email" type="email"></div>' +
        '<div class="gp-field"><label>Temporary password (min 8)</label><input class="gp-input" name="password" type="text" autocomplete="off"></div>' +
        '<div class="gp-field"><label>Register no. (students)</label><input class="gp-input" name="reg_no"></div><div class="gp-field"><label>Department</label><input class="gp-input" name="department"></div>' +
        '<div class="gp-field"><label>Year</label><input class="gp-input" name="year"></div><div class="gp-field"><label>Hostel / block</label><input class="gp-input" name="hostel"></div>' +
        '<div class="gp-field"><label>Phone</label><input class="gp-input" name="phone"></div><div class="gp-field"><label>Guardian phone</label><input class="gp-input" name="guardian_phone"></div>' +
        '<div class="gp-field gp-wide gp-error gp-hide" data-gp-err></div><div class="gp-actions"><button class="gp-btn gp-btn-primary" type="submit">Create user</button></div></div></form>';
    }
    async onSubmit(n, form) {
      if (n === 'filter') { this._f = { role: form.role.value, q: form.q.value.trim() }; return this.refresh(true); }
      var err = form.querySelector('[data-gp-err]'); err.classList.add('gp-hide');
      var body = {}; Array.prototype.forEach.call(form.elements, function (el) { if (el.name) body[el.name] = el.value.trim(); });
      try { var r = await GP.users.create(body); U.toast('Created ' + r.user.name, 'success'); this._form = false; this.refresh(true); }
      catch (e) { err.textContent = e.message; err.classList.remove('gp-hide'); }
    }
    async onAction(a, el) {
      var id = this.itemId(el);
      if (a === 'toggle-form') { this._form = !this._form; this.refresh(true); }
      else if (a === 'toggle-active') {
        var u = this._users.filter(function (x) { return x.id === id; })[0];
        await this.guard(el, () => GP.users.update(id, { active: !u.active })); this.refresh(true);
      } else if (a === 'reset-pw') {
        var pw = prompt('New temporary password (min 8 characters):');
        if (!pw) return;
        await this.guard(el, () => GP.users.update(id, { password: pw })); U.toast('Password updated', 'success');
      } else super.onAction(a, el);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-settings-admin>  (admin) - business rules */
  def('gp-settings-admin', class extends E {
    static get roles() { return 'admin'; }
    static get live() { return false; }
    async load() {
      var s = (await GP.settings.get()).settings;
      var num = function (k, label, hint) { return '<div class="gp-field"><label>' + esc(label) + '</label><input class="gp-input" type="number" name="' + k + '" value="' + esc(s[k]) + '"><span class="gp-muted gp-small">' + esc(hint) + '</span></div>'; };
      var chk = function (k, label, hint) { return '<label class="gp-check gp-wide"><input type="checkbox" name="' + k + '"' + (s[k] ? ' checked' : '') + '> <span><strong>' + esc(label) + '</strong><br><span class="gp-muted gp-small">' + esc(hint) + '</span></span></label>'; };
      this.innerHTML = '<form class="gp-card gp-stack" data-gp-submit="save" novalidate><h3>' + esc(this.getAttribute('title') || 'Gate pass rules') + '</h3><div class="gp-form">' +
        num('grace_minutes', 'Grace period (minutes)', 'Late returns within this are not flagged') +
        num('early_exit_minutes', 'Early exit allowance (minutes)', 'Student may leave this long before the start time') +
        num('max_pass_hours', 'Longest pass (hours)', 'Requests longer than this are refused') +
        num('overdue_escalation_minutes', 'Escalate after (minutes)', 'Extra minutes overdue before the admin is alerted') +
        num('min_trip_seconds', 'Double-scan guard (seconds)', 'A 2nd scan sooner than this after exit is ignored') +
        num('ping_interval_seconds', 'GPS update interval (seconds)', 'How often student phones send location') +
        num('max_gps_accuracy_m', 'Ignore GPS worse than (metres)', 'Inaccurate fixes never trigger alerts') +
        chk('require_gate_geofence', 'Guard must be at the gate', 'Exit/return can only be confirmed from a device inside a gate/campus boundary') +
        chk('require_on_campus_to_request', 'Student must be on campus to request', 'Uses GPS when a pass is requested') +
        '<div class="gp-field gp-wide"><label>Reason choices (one per line)</label><textarea class="gp-input" name="reason_types" rows="6">' + esc((s.reason_types || []).join('\n')) + '</textarea></div>' +
        '<div class="gp-field gp-wide gp-error gp-hide" data-gp-err></div><div class="gp-actions"><button class="gp-btn gp-btn-primary" type="submit">Save settings</button></div></div></form>';
    }
    async onSubmit(n, form) {
      var err = form.querySelector('[data-gp-err]'); err.classList.add('gp-hide');
      var body = {};
      ['grace_minutes', 'early_exit_minutes', 'max_pass_hours', 'overdue_escalation_minutes', 'min_trip_seconds', 'ping_interval_seconds', 'max_gps_accuracy_m'].forEach(function (k) { body[k] = Number(form[k].value); });
      body.require_gate_geofence = form.require_gate_geofence.checked; body.require_on_campus_to_request = form.require_on_campus_to_request.checked;
      body.reason_types = form.reason_types.value.split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
      try { await GP.settings.update(body); U.toast('Settings saved', 'success'); await GP.meta(true); }
      catch (e) { err.textContent = e.message; err.classList.remove('gp-hide'); }
    }
  });
})(window);
