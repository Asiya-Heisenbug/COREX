/* ==========================================================================
   Gate Pass UI core  -  GP.ui + GPElement base class + data-gp-* directives
   --------------------------------------------------------------------------
   You normally never edit this file. What it gives a layout author:

   1. DIRECTIVES - plain attributes you add to YOUR OWN html:
        data-gp-role="student faculty hod" show this element only for those roles
        data-gp-auth="in" | "out"      show only when signed in / signed out
        data-gp-bind="name"            put the user's name/role/email/reg_no/department/initials here
        data-gp-logout                 clicking this element signs the user out
        data-gp-view="queue"           a "page" inside your layout (shown when URL hash is #queue)
        data-gp-nav="queue"            a menu link that switches to that view (gets class gp-active)
        data-gp-default="student"      on a data-gp-view: this view is the landing page for that role
   2. MOUNTING - drop a widget anywhere, either as a tag or via an attribute:
        <gp-my-passes></gp-my-passes>     or     <div data-gp="my-passes" data-limit="5"></div>
   3. TEMPLATES - render list items in YOUR markup instead of ours:
        <gp-my-passes><template data-gp-item> ...{{pass_no}}... </template></gp-my-passes>
   ========================================================================== */
(function (global) {
  'use strict';
  var GP = global.GP;
  if (!GP) { console.error('[GP] gp-sdk.js must be loaded before gp-ui.js'); return; }

  /* ------------------------------ helpers ------------------------------ */
  function esc(v) {
    return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function dt(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function dateOnly(iso) { if (!iso) return ''; var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' }); }
  function timeOnly(iso) { if (!iso) return ''; var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  /** "5 min ago" / "in 2 h" */
  function rel(iso) {
    if (!iso) return '';
    var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    var future = s < 0; s = Math.abs(s);
    var t = s < 45 ? 'a few seconds' : s < 3600 ? Math.round(s / 60) + ' min' : s < 86400 ? Math.round(s / 3600) + ' h' : Math.round(s / 86400) + ' d';
    if (s < 45) return future ? 'in a moment' : 'just now';
    return future ? 'in ' + t : t + ' ago';
  }
  function duration(mins) {
    mins = Math.max(0, Math.round(mins));
    if (mins < 60) return mins + ' min';
    var h = Math.floor(mins / 60), m = mins % 60;
    return h + ' h' + (m ? ' ' + m + ' min' : '');
  }
  function toLocalInput(d) { // Date -> value for <input type="datetime-local">
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function initials(name) { return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join(''); }

  var STATUS = {
    PENDING_MENTOR: 'Waiting for faculty mentor', PENDING_HOD: 'Waiting for HOD',
    APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled',
    OUT: 'Out of campus', CLOSED: 'Returned', EXPIRED: 'Expired',
  };
  function statusLabel(s) { return STATUS[s] || s; }
  function chip(status, text) { return '<span class="gp-chip gp-chip-' + esc(String(status).toLowerCase()) + '">' + esc(text || statusLabel(status)) + '</span>'; }

  /** Add the computed, display-ready fields that templates can use. */
  function decorate(item) {
    var o = Object.assign({}, item);
    Object.keys(item).forEach(function (k) {
      if (/(_time|_at|^at|_seen)$/.test(k) && typeof item[k] === 'string' && /^\d{4}-\d\d-\d\dT/.test(item[k])) {
        o[k + '_fmt'] = dt(item[k]); o[k + '_ago'] = rel(item[k]);
      }
    });
    if (item.status) { o.status_label = statusLabel(item.status); o.status_chip = chip(item.status); }
    if (item.student_name) o.initials = initials(item.student_name);
    if (item.title && item.created_at) o.ago = rel(item.created_at);
    if (item.to_time && item.from_time) o.window_fmt = dt(item.from_time) + ' → ' + dt(item.to_time);
    if (item.overdue !== undefined) o.overdue_label = item.overdue ? duration(item.minutes_overdue) + ' overdue' : (item.minutes_remaining !== null && item.minutes_remaining !== undefined ? duration(item.minutes_remaining) + ' left' : '');
    return o;
  }

  /** {{key}} (escaped) and {{{key}}} (raw html) + data-gp-if / data-gp-if-not conditionals. */
  function fillTemplate(src, data) {
    var get = function (path) { return String(path).split('.').reduce(function (o, k) { return o == null ? o : o[k]; }, data); };
    var html = String(src)
      .replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, function (m, k) { var v = get(k); return v == null ? '' : v; })
      .replace(/\{\{\s*([\w.]+)\s*\}\}/g, function (m, k) { return esc(get(k)); });
    var t = document.createElement('template');
    t.innerHTML = html;
    t.content.querySelectorAll('[data-gp-if]').forEach(function (el) { if (!get(el.getAttribute('data-gp-if'))) el.remove(); });
    t.content.querySelectorAll('[data-gp-if-not]').forEach(function (el) { if (get(el.getAttribute('data-gp-if-not'))) el.remove(); });
    return t.innerHTML;
  }

  /* ------------------------------ toast / modal ------------------------------ */
  var toastHost = null;
  function toast(msg, type, ms) {
    if (!toastHost || !document.body.contains(toastHost)) {
      toastHost = document.createElement('div'); toastHost.className = 'gp-toast-host'; toastHost.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastHost);
    }
    var el = document.createElement('div');
    el.className = 'gp-toast gp-t-' + (type || 'info');
    el.textContent = msg;
    toastHost.appendChild(el);
    setTimeout(function () { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; setTimeout(function () { el.remove(); }, 260); }, ms || 4500);
  }

  function modal(content, opts) {
    opts = opts || {};
    var bg = document.createElement('div'); bg.className = 'gp-modal-bg gp-w'; bg.setAttribute('role', 'dialog'); bg.setAttribute('aria-modal', 'true');
    var box = document.createElement('div'); box.className = 'gp-modal';
    var x = document.createElement('button'); x.className = 'gp-modal-x'; x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.innerHTML = '&times;';
    box.appendChild(x);
    if (opts.title) { var h = document.createElement('h3'); h.textContent = opts.title; box.appendChild(h); }
    if (typeof content === 'string') { var c = document.createElement('div'); c.innerHTML = content; box.appendChild(c); } else box.appendChild(content);
    bg.appendChild(box); document.body.appendChild(bg);
    function close() { document.removeEventListener('keydown', onKey); bg.remove(); if (opts.onClose) opts.onClose(); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    x.addEventListener('click', close);
    bg.addEventListener('click', function (e) { if (e.target === bg) close(); });
    document.addEventListener('keydown', onKey);
    return { el: box, close: close };
  }

  function beep(ok) {
    try {
      var Ctx = global.AudioContext || global.webkitAudioContext; if (!Ctx) return;
      var ctx = new Ctx(), o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = ok ? 880 : 220; o.type = 'sine'; g.gain.value = 0.08;
      o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + (ok ? 0.12 : 0.35));
      setTimeout(function () { ctx.close(); }, 600);
    } catch (_) { /* ignore */ }
  }

  /* ------------------------------ offline mini-map ------------------------------ */
  /** SVG sketch of geo-fences + points (no map tiles / internet needed).
   *  points: [{lat,lng,label,state:'in'|'out'|'unknown'}] */
  function mapSvg(fences, points) {
    fences = (fences || []).filter(function (f) { return f && (f.shape === 'polygon' ? f.polygon && f.polygon.length >= 3 : f.center_lat != null); });
    points = (points || []).filter(function (p) { return p && isFinite(p.lat) && isFinite(p.lng); });
    if (!fences.length && !points.length) return '';
    var W = 420, H = 280, P = 22, M = 111320;
    var lats = [], lngs = [];
    fences.forEach(function (f) {
      if (f.shape === 'polygon') f.polygon.forEach(function (v) { lats.push(v[0]); lngs.push(v[1]); });
      else {
        var dLat = f.radius_m / M, dLng = f.radius_m / (M * Math.cos(f.center_lat * Math.PI / 180));
        lats.push(f.center_lat - dLat, f.center_lat + dLat); lngs.push(f.center_lng - dLng, f.center_lng + dLng);
      }
    });
    points.forEach(function (p) { lats.push(p.lat); lngs.push(p.lng); });
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats), minLng = Math.min.apply(null, lngs), maxLng = Math.max.apply(null, lngs);
    var cosL = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    var dx = Math.max((maxLng - minLng) * cosL, 1e-6), dy = Math.max(maxLat - minLat, 1e-6);
    var s = Math.min((W - 2 * P) / dx, (H - 2 * P) / dy);
    var ox = P + (W - 2 * P - dx * s) / 2, oy = P + (H - 2 * P - dy * s) / 2;
    var X = function (lng) { return ox + (lng - minLng) * cosL * s; };
    var Y = function (lat) { return oy + (maxLat - lat) * s; };
    var out = '<svg class="gp-map" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Geo-fence map">';
    fences.forEach(function (f) {
      var color = f.kind === 'gate' ? 'var(--gp-warning)' : 'var(--gp-primary)';
      var style = 'fill:' + color + ';fill-opacity:.12;stroke:' + color + ';stroke-width:2' + (f.kind === 'gate' ? ';stroke-dasharray:5 4' : '');
      if (f.shape === 'polygon') out += '<polygon points="' + f.polygon.map(function (v) { return X(v[1]).toFixed(1) + ',' + Y(v[0]).toFixed(1); }).join(' ') + '" style="' + style + '"/>';
      else out += '<circle cx="' + X(f.center_lng).toFixed(1) + '" cy="' + Y(f.center_lat).toFixed(1) + '" r="' + Math.max(3, (f.radius_m / M) * s).toFixed(1) + '" style="' + style + '"/>';
      var lx = f.shape === 'polygon' ? X(f.polygon[0][1]) : X(f.center_lng), ly = f.shape === 'polygon' ? Y(f.polygon[0][0]) : Y(f.center_lat);
      var below = f.kind === 'gate'; // gate zones usually sit inside the campus: put their label under the dot so labels don't collide
      out += '<text x="' + (lx + 4).toFixed(1) + '" y="' + (below ? ly + 14 : ly - 4).toFixed(1) + '" style="font:600 10px sans-serif;fill:var(--gp-muted)">' + esc(f.name) + '</text>';
    });
    points.forEach(function (p) {
      var c = p.state === 'in' ? 'var(--gp-success)' : p.state === 'out' ? 'var(--gp-danger)' : 'var(--gp-muted)';
      out += '<circle cx="' + X(p.lng).toFixed(1) + '" cy="' + Y(p.lat).toFixed(1) + '" r="6" style="fill:' + c + ';stroke:#fff;stroke-width:2"/>';
      if (p.label) out += '<text x="' + (X(p.lng) + 9).toFixed(1) + '" y="' + (Y(p.lat) + 4).toFixed(1) + '" style="font:600 10px sans-serif;fill:var(--gp-text)">' + esc(p.label) + '</text>';
    });
    return out + '</svg>';
  }

  /* ============================== base element ============================== */
  class GPElement extends HTMLElement {
    connectedCallback() {
      if (this._gpOn) return;
      this._gpOn = true;
      this.classList.add('gp-w');
      var t = this.querySelector(':scope > template[data-gp-item]');
      if (t) { this._tpl = t.innerHTML; t.remove(); }
      this._offs = [
        GP.on('auth', () => { this._loaded = false; this.refresh(); }),
        // widgets that sit in a hidden page/role-section wait until it is shown (no wasted calls, no GPS in hidden pages)
        GP.on('view', () => { if (this._deferred) { this._deferred = false; this.refresh(); } }),
      ];
      if (this.constructor.live !== false && !this.hasAttribute('no-live')) this._offs.push(GP.on('notification', () => this.softRefresh()));
      if (!this._wired) {
        this._wired = true;
        this.addEventListener('click', (e) => {
          var a = e.target.closest('[data-gp-action]');
          if (a && this.contains(a)) { e.preventDefault(); this.onAction(a.getAttribute('data-gp-action'), a, e); }
        });
        this.addEventListener('submit', (e) => {
          var f = e.target.closest('form[data-gp-submit]');
          if (f && this.contains(f)) { e.preventDefault(); this.onSubmit(f.getAttribute('data-gp-submit'), f, e); }
        });
      }
      var secs = parseInt(this.getAttribute('refresh') || this.constructor.refreshSeconds || 0, 10);
      if (secs > 0) this._timer = setInterval(() => { if (!document.hidden && GP.auth.user) this.softRefresh(); }, secs * 1000);
      if (this.init) this.init();
      this.refresh();
    }
    disconnectedCallback() {
      this._gpOn = false;
      (this._offs || []).forEach(function (f) { f(); });
      clearInterval(this._timer); clearTimeout(this._soft);
      if (this.cleanup) this.cleanup();
    }
    allowedRoles() {
      var attr = this.getAttribute('roles');
      var r = attr !== null ? attr : (this.constructor.roles || '');
      return String(r).split(/[\s,]+/).filter(Boolean);
    }
    softRefresh() { clearTimeout(this._soft); this._soft = setTimeout(() => this.refresh(true), 400); }

    async refresh(silent) {
      if (this._busy) { this._again = true; return; }
      this._busy = true;
      try {
        var user = GP.auth.user;
        if (!user && !this.constructor.anonymous) {
          this._loaded = false;
          if (this.cleanup) this.cleanup();
          this.innerHTML = this.hasAttribute('quiet') ? '' : '<div class="gp-empty">Please sign in to continue.</div>';
          return;
        }
        var roles = this.allowedRoles();
        if (user && roles.length && roles.indexOf(user.role) === -1) { this.innerHTML = ''; this.classList.add('gp-hide'); this._loaded = false; return; }
        this.classList.remove('gp-hide');
        if (this.parentElement && this.parentElement.closest('.gp-hide, .gp-view-off')) { this._deferred = true; return; }
        this._deferred = false;
        if (!silent && !this._loaded) this.innerHTML = '<div class="gp-loading"><span class="gp-spinner"></span> Loading&hellip;</div>';
        await this.load(user, !!silent);
        this._loaded = true;
      } catch (e) {
        if (this._loaded && silent) console.warn('[GP] background refresh failed:', e.message);
        else this.showError(e);
      } finally {
        this._busy = false;
        if (this._again) { this._again = false; this.refresh(true); }
      }
    }
    showError(e) {
      this.innerHTML = '<div class="gp-error">' + esc((e && e.message) || 'Something went wrong') + '</div><button type="button" class="gp-btn gp-btn-sm" data-gp-action="retry">Try again</button>';
    }
    onAction(name) { if (name === 'retry') { this._loaded = false; this.refresh(); } }
    onSubmit() {}
    /** Fire a bubbling DOM event so the host page can react: el.addEventListener('gp:pass-created', ...) */
    fire(name, detail) { this.dispatchEvent(new CustomEvent('gp:' + name, { detail: detail, bubbles: true })); }
    /** Render list items with the user's <template data-gp-item> if present, else with `def(item)`. */
    itemsHtml(items, def) {
      if (this._tpl) {
        var tpl = this._tpl;
        return items.map(function (i) { return '<div class="gp-tpl-item" data-gp-id="' + esc(i.id) + '" style="display:contents">' + fillTemplate(tpl, decorate(i)) + '</div>'; }).join('');
      }
      return items.map(def).join('');
    }
    itemId(el) { var h = el.closest('[data-gp-id]'); return h ? h.getAttribute('data-gp-id') : null; }
    attrNum(name, d) { var v = parseInt(this.getAttribute(name), 10); return isFinite(v) ? v : d; }
    emptyText(d) { return this.getAttribute('empty') || d; }
    async guard(btn, fn) { // disable a button while an async action runs, toast errors
      if (btn) btn.disabled = true;
      try { return await fn(); } catch (e) { toast(e.message || 'Failed', 'error'); throw e; } finally { if (btn) btn.disabled = false; }
    }
  }

  /* ============================== directives ============================== */
  function roleList(el, attr) { return (el.getAttribute(attr) || '').split(/[\s,]+/).filter(Boolean); }
  function visibleFor(el, user) {
    var roles = roleList(el, 'data-gp-role');
    var a = el.getAttribute('data-gp-auth');
    if (a === 'out' && user) return false;
    if ((a === 'in' || roles.length) && !user) return false;
    if (roles.length && roles.indexOf(user.role) === -1) return false;
    return true;
  }

  function applyDirectives(root) {
    root = root || document;
    var user = GP.auth.user;
    root.querySelectorAll('[data-gp-role],[data-gp-auth]').forEach(function (el) { el.classList.toggle('gp-hide', !visibleFor(el, user)); });
    root.querySelectorAll('[data-gp-bind]').forEach(function (el) {
      var k = el.getAttribute('data-gp-bind');
      var v = user ? (k === 'initials' ? initials(user.name) : k === 'role' ? (user.role.charAt(0).toUpperCase() + user.role.slice(1)) : user[k]) : '';
      el.textContent = v == null ? '' : v;
    });
  }

  var viewsOn = false;
  function applyViews() {
    var views = document.querySelectorAll('[data-gp-view]');
    if (!views.length) return;
    var user = GP.auth.user;
    var allowed = Array.prototype.filter.call(views, function (v) { return visibleFor(v, user); });
    var want = (location.hash || '').replace(/^#/, '');
    var chosen = allowed.filter(function (v) { return v.getAttribute('data-gp-view') === want; })[0];
    if (!chosen && user) chosen = allowed.filter(function (v) { return roleList(v, 'data-gp-default').indexOf(user.role) !== -1; })[0];
    if (!chosen) chosen = allowed[0];
    views.forEach(function (v) { v.classList.toggle('gp-view-off', v !== chosen); });
    var id = chosen ? chosen.getAttribute('data-gp-view') : null;
    document.querySelectorAll('[data-gp-nav]').forEach(function (n) {
      var on = n.getAttribute('data-gp-nav') === id;
      n.classList.toggle('gp-active', on);
      if (on) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
    });
    GP.emit('view', id);
  }
  function initViews() {
    if (viewsOn) return; viewsOn = true;
    global.addEventListener('hashchange', applyViews);
    document.addEventListener('click', function (e) {
      var n = e.target.closest('[data-gp-nav]');
      if (!n) return;
      e.preventDefault();
      var id = n.getAttribute('data-gp-nav');
      if (location.hash === '#' + id) applyViews(); else location.hash = id;
    });
  }

  /** Convert <div data-gp="my-passes" data-limit="5"> into <gp-my-passes limit="5"> inside it. */
  function mountAttributes(root) {
    (root || document).querySelectorAll('[data-gp]').forEach(function (host) {
      if (host.__gpMounted) return; host.__gpMounted = true;
      var name = host.getAttribute('data-gp');
      var w = document.createElement('gp-' + name);
      Array.prototype.slice.call(host.attributes).forEach(function (a) {
        if (/^data-/.test(a.name) && !/^data-gp/.test(a.name)) w.setAttribute(a.name.slice(5), a.value);
      });
      while (host.firstChild) w.appendChild(host.firstChild);
      host.appendChild(w);
    });
  }

  function scan(root) { mountAttributes(root); applyDirectives(root); }

  document.addEventListener('click', function (e) {
    var l = e.target.closest('[data-gp-logout]');
    if (!l) return;
    e.preventDefault();
    var to = l.getAttribute('data-gp-logout');
    GP.auth.logout();
    if (to) location.href = to;
  });

  function onReady() {
    scan(document); initViews(); applyViews();
    GP.on('auth', function () { applyDirectives(document); applyViews(); });
    GP.on('unauthorized', function () { toast('Your session has ended. Please sign in again.', 'warn'); });
    // Elements injected later by the host layout (SPA frameworks): call GP.ui.scan(container) after inserting.
    // Validate the stored login once, then tell everything to render.
    GP.auth.refresh().then(function () { applyDirectives(document); applyViews(); GP.emit('ready', GP.auth.user); });
    if (GP.auth.user) GP.notifications.connect();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady); else onReady();

  // live toast for incoming notifications (opt out with GP.ui.options.toasts = false)
  var options = { toasts: true };
  GP.on('notification', function (n) {
    if (!options.toasts) return;
    var warn = /overdue|breach|escalation|rejected|geofence_warning/.test(n.type);
    toast(n.title + (n.body ? ' — ' + n.body : ''), warn ? 'warn' : 'info', 6000);
  });

  GP.ui = {
    esc: esc, dt: dt, dateOnly: dateOnly, timeOnly: timeOnly, rel: rel, duration: duration, toLocalInput: toLocalInput,
    initials: initials, statusLabel: statusLabel, chip: chip, decorate: decorate, fillTemplate: fillTemplate,
    toast: toast, modal: modal, beep: beep, mapSvg: mapSvg, scan: scan, applyDirectives: applyDirectives, applyViews: applyViews,
    GPElement: GPElement, options: options,
    /** Register a custom widget:  GP.ui.define('my-widget', class extends GP.ui.GPElement { async load(user){ this.innerHTML = ... } }) */
    define: function (tag, cls) { if (!customElements.get(tag)) customElements.define(tag, cls); }
  };
})(window);
