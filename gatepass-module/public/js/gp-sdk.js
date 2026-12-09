/* ==========================================================================
   Gate Pass SDK  -  window.GP
   --------------------------------------------------------------------------
   A framework-free client for the Gate Pass REST API. Use it from plain HTML,
   React, Vue, Angular, jQuery... anything. The ready-made <gp-*> widgets are
   built on top of exactly this file, so whatever they can do, you can do.

     GP.config({ baseUrl: 'http://localhost:3000' });   // only if the page is NOT served by this server
     await GP.auth.login(email, password);
     const { items } = await GP.passes.list({ status: 'pending' });
     GP.on('notification', n => console.log(n));        // also fired as DOM event "gp:notification"
   ========================================================================== */
(function (global) {
  'use strict';

  var cfg = { baseUrl: '', storagePrefix: 'gp.' };
  var listeners = {};
  var state = { token: null, user: null };

  /* ------------------------------ events ------------------------------ */
  function on(evt, fn) {
    (listeners[evt] = listeners[evt] || []).push(fn);
    return function off() { listeners[evt] = (listeners[evt] || []).filter(function (f) { return f !== fn; }); };
  }
  function emit(evt, data) {
    (listeners[evt] || []).slice().forEach(function (fn) { try { fn(data); } catch (e) { console.error('[GP] listener error', e); } });
    try { document.dispatchEvent(new CustomEvent('gp:' + evt, { detail: data })); } catch (_) { /* non-browser */ }
  }

  /* ------------------------------ storage ------------------------------ */
  function store(key, val) {
    try {
      if (val === undefined) { var v = localStorage.getItem(cfg.storagePrefix + key); return v === null ? null : JSON.parse(v); }
      if (val === null) localStorage.removeItem(cfg.storagePrefix + key); else localStorage.setItem(cfg.storagePrefix + key, JSON.stringify(val));
    } catch (_) { /* private mode */ }
    return null;
  }
  function loadSession() { state.token = store('token'); state.user = store('user'); }
  function saveSession(token, user) {
    state.token = token; state.user = user;
    store('token', token); store('user', user);
  }

  /* ------------------------------ http ------------------------------ */
  function GPError(message, status, data) {
    var e = new Error(message);
    e.name = 'GPError'; e.status = status; e.data = data || {}; e.code = (data && data.code) || null;
    return e;
  }

  function qs(obj) {
    var p = [];
    Object.keys(obj || {}).forEach(function (k) {
      var v = obj[k];
      if (v !== undefined && v !== null && v !== '') p.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    return p.length ? '?' + p.join('&') : '';
  }

  function request(method, url, opts) {
    opts = opts || {};
    var headers = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    return fetch(cfg.baseUrl + '/api' + url + qs(opts.query), {
      method: method,
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      if (opts.raw) return res;
      return res.text().then(function (text) {
        var data = {};
        try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { error: text }; }
        if (!res.ok) {
          if (res.status === 401 && state.token && !opts.noAuthReset) { clearSession(); emit('unauthorized', data); }
          var err = GPError(data.error || ('Request failed (' + res.status + ')'), res.status, data);
          emit('error', err);
          throw err;
        }
        return data;
      });
    }, function (netErr) {
      var err = GPError('Cannot reach the server. Check your connection.', 0, {});
      err.cause = netErr; emit('error', err); throw err;
    });
  }
  var get = function (u, q) { return request('GET', u, { query: q }); };
  var post = function (u, b) { return request('POST', u, { body: b || {} }); };
  var put = function (u, b) { return request('PUT', u, { body: b || {} }); };
  var patch = function (u, b) { return request('PATCH', u, { body: b || {} }); };
  var del = function (u) { return request('DELETE', u); };

  /* ------------------------------ auth ------------------------------ */
  function clearSession() {
    var had = !!state.token;
    state.token = null; state.user = null; store('token', null); store('user', null);
    notifications.disconnect();
    if (had) emit('auth', null);
  }

  var auth = {
    get user() { return state.user; },
    get token() { return state.token; },
    isLoggedIn: function () { return !!(state.token && state.user); },
    hasRole: function () { var r = Array.prototype.slice.call(arguments); return !!state.user && r.indexOf(state.user.role) !== -1; },
    login: function (email, password) {
      return request('POST', '/auth/login', { body: { email: email, password: password }, noAuthReset: true }).then(function (d) {
        saveSession(d.token, d.user);
        emit('login', d.user); emit('auth', d.user);
        notifications.connect();
        return d.user;
      });
    },
    logout: function () { clearSession(); emit('logout', null); },
    /** Re-validate a stored token with the server (call once on page load). */
    refresh: function () {
      if (!state.token) return Promise.resolve(null);
      return get('/auth/me').then(function (d) {
        state.user = d.user; store('user', d.user); emit('auth', d.user); notifications.connect(); return d.user;
      }, function (e) { if (e.status === 401 || e.status === 403) { clearSession(); } return null; });
    },
    me: function () { return get('/auth/me'); },
    changePassword: function (current, next) { return post('/auth/change-password', { current: current, next: next }); }
  };

  /* ------------------------------ resources ------------------------------ */
  var passes = {
    list: function (q) { return get('/passes', q); },
    queue: function () { return get('/passes/queue'); },
    active: function () { return get('/passes/mine/active'); },
    get: function (id) { return get('/passes/' + id); },
    create: function (body) { return post('/passes', body).then(function (d) { emit('pass-created', d.pass); return d.pass; }); },
    approve: function (id, note) { return post('/passes/' + id + '/approve', { note: note }).then(function (d) { emit('pass-decided', d.pass); return d.pass; }); },
    reject: function (id, note) { return post('/passes/' + id + '/reject', { note: note }).then(function (d) { emit('pass-decided', d.pass); return d.pass; }); },
    cancel: function (id) { return post('/passes/' + id + '/cancel').then(function (d) { emit('pass-cancelled', d.pass); return d.pass; }); },
    /** -> { token, svg, data_url, expires_at, pass } */
    qr: function (id) { return get('/passes/' + id + '/qr'); }
  };

  var gate = {
    /** input: { token } or { pass_no }  ->  { pass, evaluation:{action,ok,reasons,late,...}, method } */
    verify: function (input) { return post('/gate/verify', input); },
    /** input: { token | pass_no, lat?, lng?, gate?, note? }  ->  { action:'exit'|'return', late, pass } */
    confirm: function (input) { return post('/gate/confirm', input).then(function (d) { emit('gate-' + d.action, d); return d; }); },
    board: function () { return get('/gate/board'); },
    recent: function () { return get('/gate/recent'); }
  };

  var geo = {
    fences: function (all) { return get('/geo/fences', all ? { all: 1 } : null); },
    createFence: function (f) { return post('/geo/fences', f); },
    updateFence: function (id, f) { return put('/geo/fences/' + id, f); },
    deleteFence: function (id) { return del('/geo/fences/' + id); },
    check: function (lat, lng, kind) { return post('/geo/check', { lat: lat, lng: lng, kind: kind }); },
    ping: function (p) { return post('/geo/ping', p); },
    status: function () { return get('/geo/status'); },
    trail: function (studentId) { return get('/geo/trail/' + studentId); },

    /** Promise of { lat, lng, accuracy } from the device GPS. */
    getPosition: function (opts) {
      return new Promise(function (resolve, reject) {
        if (!navigator.geolocation) return reject(GPError('This device does not support GPS location', 0));
        if (global.isSecureContext === false) return reject(GPError('GPS needs a secure (https) connection', 0));
        navigator.geolocation.getCurrentPosition(function (p) {
          resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
        }, function (e) {
          reject(GPError(e.code === 1 ? 'Location permission was denied' : e.code === 3 ? 'Timed out getting your location' : 'Could not get your location', 0));
        }, Object.assign({ enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 }, opts || {}));
      });
    },

    /**
     * Continuous tracking for students: sends the latest GPS fix to the server every `intervalSec`
     * and reports the result. Returns { stop(), last() }.
     *   var t = GP.geo.watch({ intervalSec: 30, onUpdate: r => ..., onError: e => ... });
     */
    watch: function (o) {
      o = o || {};
      var interval = Math.max(10, o.intervalSec || 30) * 1000;
      var latest = null, lastSentAt = 0, last = null, watchId = null, timer = null, stopped = false, sending = false;
      function send() {
        if (stopped || !latest || sending) return;
        sending = true; lastSentAt = Date.now();
        geo.ping({ lat: latest.lat, lng: latest.lng, accuracy: latest.accuracy }).then(function (r) {
          last = Object.assign({ position: latest }, r); emit('geo-update', last); if (o.onUpdate) o.onUpdate(last);
        }, function (e) { if (o.onError) o.onError(e); }).then(function () { sending = false; });
      }
      if (!navigator.geolocation) { if (o.onError) o.onError(GPError('This device does not support GPS location', 0)); return { stop: function () {}, last: function () { return null; } }; }
      watchId = navigator.geolocation.watchPosition(function (p) {
        latest = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
        if (o.onPosition) o.onPosition(latest);
        if (Date.now() - lastSentAt >= interval) send();
      }, function (e) {
        if (o.onError) o.onError(GPError(e.code === 1 ? 'Location permission was denied' : 'Could not get your location', 0, { denied: e.code === 1 }));
      }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
      timer = setInterval(send, interval);
      return {
        stop: function () { stopped = true; if (watchId !== null) navigator.geolocation.clearWatch(watchId); clearInterval(timer); },
        last: function () { return last; }
      };
    }
  };

  var es = null;
  var notifications = {
    list: function (q) { return get('/notifications', q); },
    read: function (id) { return post('/notifications/' + id + '/read'); },
    readAll: function () { return post('/notifications/read-all'); },
    /** Open the live (SSE) stream. Called automatically after login. Fires GP.on('notification'). */
    connect: function () {
      if (es || !state.token || typeof EventSource === 'undefined') return;
      es = new EventSource(cfg.baseUrl + '/api/notifications/stream?token=' + encodeURIComponent(state.token));
      es.addEventListener('notification', function (e) { try { emit('notification', JSON.parse(e.data)); } catch (_) { /* ignore */ } });
      es.onerror = function () { /* EventSource retries by itself */ };
    },
    disconnect: function () { if (es) { es.close(); es = null; } }
  };

  var movements = {
    list: function (q) { return get('/movements', q); },
    /** Downloads the CSV through fetch so the Authorization header is sent. */
    downloadCsv: function (q) {
      return request('GET', '/movements/export.csv', { query: q, raw: true }).then(function (res) {
        if (!res.ok) throw GPError('Export failed', res.status);
        return res.blob();
      }).then(function (blob) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = 'gate-movements.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      });
    }
  };

  var users = {
    list: function (q) { return get('/users', q); },
    create: function (u) { return post('/users', u); },
    update: function (id, u) { return patch('/users/' + id, u); }
  };
  var settings = {
    get: function () { return get('/settings'); },
    update: function (s) { return put('/settings', s); }
  };

  var metaCache = null;
  function meta(force) {
    if (metaCache && !force) return Promise.resolve(metaCache);
    return get('/meta').then(function (m) { metaCache = m; return m; });
  }

  /* ------------------------------ config ------------------------------ */
  function config(o) {
    if (o && typeof o.baseUrl === 'string') cfg.baseUrl = o.baseUrl.replace(/\/+$/, '');
    if (o && o.storagePrefix) { cfg.storagePrefix = o.storagePrefix; loadSession(); }
    return cfg;
  }

  loadSession();

  global.GP = {
    version: '1.0.0',
    config: config, on: on, emit: emit, request: request, GPError: GPError,
    auth: auth, passes: passes, gate: gate, geo: geo, notifications: notifications,
    movements: movements, users: users, settings: settings, meta: meta,
    stats: function () { return get('/stats'); },
    health: function () { return get('/health'); }
  };
})(window);
