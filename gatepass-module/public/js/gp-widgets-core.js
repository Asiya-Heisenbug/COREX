/* ==========================================================================
   Gate Pass widgets (1/2): login, account, stats, request form, my passes,
   QR pass, approval queue, pass list, notifications.
   Every widget is a standard custom element - see docs/LAYOUTS.md for attributes.
   ========================================================================== */
(function (global) {
  'use strict';
  var GP = global.GP, U = GP.ui, E = U.GPElement, esc = U.esc, def = U.define;

  /* ------------------------------------------------------------------ */
  /* <gp-login redirect="/dashboard.html" hint="Demo: arun@college.edu / Password@123"> */
  def('gp-login', class extends E {
    static get anonymous() { return true; }
    static get live() { return false; }
    load(user) {
      if (user) {
        if (this.hasAttribute('hide-when-signed-in')) { this.innerHTML = ''; return; }
        this.innerHTML = '<div class="gp-card gp-row gp-spread"><div class="gp-row"><span class="gp-avatar">' + esc(U.initials(user.name)) + '</span><div><div class="gp-strong">' + esc(user.name) + '</div><div class="gp-muted gp-small">Signed in as ' + esc(user.role) + '</div></div></div><button class="gp-btn" type="button" data-gp-action="logout">Sign out</button></div>';
        return;
      }
      this.innerHTML = '<form class="gp-card gp-stack" data-gp-submit="login" novalidate>' +
        '<h3>' + esc(this.getAttribute('title') || 'Sign in') + '</h3>' +
        '<div class="gp-field"><label for="gp-l-e">Email</label><input class="gp-input" id="gp-l-e" name="email" type="email" autocomplete="username" required></div>' +
        '<div class="gp-field"><label for="gp-l-p">Password</label><input class="gp-input" id="gp-l-p" name="password" type="password" autocomplete="current-password" required></div>' +
        '<div class="gp-error gp-hide" data-gp-err></div>' +
        '<button class="gp-btn gp-btn-primary gp-btn-block" type="submit">Sign in</button>' +
        (this.getAttribute('hint') ? '<div class="gp-muted gp-small">' + esc(this.getAttribute('hint')) + '</div>' : '') + '</form>';
    }
    onAction(a) { if (a === 'logout') GP.auth.logout(); else super.onAction(a); }
    async onSubmit(name, form) {
      var err = form.querySelector('[data-gp-err]'), btn = form.querySelector('button[type=submit]');
      err.classList.add('gp-hide');
      var email = form.email.value.trim(), pw = form.password.value;
      if (!email || !pw) { err.textContent = 'Enter your email and password'; err.classList.remove('gp-hide'); return; }
      btn.disabled = true;
      try {
        var user = await GP.auth.login(email, pw);
        this.fire('login', user);
        var to = this.getAttribute('redirect');
        if (to) location.href = to;
      } catch (e) { err.textContent = e.message; err.classList.remove('gp-hide'); btn.disabled = false; }
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-account logout-redirect="/login.html" login-url="/login.html"> compact avatar + name + role + sign-out */
  def('gp-account', class extends E {
    static get anonymous() { return true; }
    static get live() { return false; }
    load(user) {
      if (!user) { var l = this.getAttribute('login-url'); this.innerHTML = l ? '<a class="gp-btn gp-btn-sm" href="' + esc(l) + '">Sign in</a>' : ''; return; }
      this.innerHTML = '<span class="gp-row"><span class="gp-avatar" style="width:34px;height:34px">' + esc(U.initials(user.name)) + '</span>' +
        '<span><span class="gp-strong" style="display:block;line-height:1.2">' + esc(user.name) + '</span><span class="gp-muted gp-small" style="text-transform:capitalize">' + esc(user.role) + '</span></span>' +
        (this.hasAttribute('no-logout') ? '' : '<button type="button" class="gp-btn gp-btn-sm gp-btn-ghost" data-gp-action="logout">Sign out</button>') + '</span>';
    }
    onAction(a) {
      if (a === 'logout') { GP.auth.logout(); var to = this.getAttribute('logout-redirect'); if (to) location.href = to; } else super.onAction(a);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-stats items="pending,out_now,overdue"> */
  def('gp-stats', class extends E {
    static get refreshSeconds() { return 30; }
    async load(user) {
      var s = await GP.stats();
      var staff = user.role !== 'student';
      var defs = staff
        ? [['pending_mentor', 'Waiting for faculty', 'warn'], ['pending_hod', 'Waiting for HOD', 'warn'], ['out_now', 'Currently out', ''], ['overdue', 'Overdue', 'bad'], ['exits_today', 'Exits today', ''], ['returns_today', 'Returns today', 'good'], ['late_returns_today', 'Late returns today', 'warn']]
        : [['pending', 'Awaiting approval', 'warn'], ['approved', 'Approved', 'good'], ['out', 'Out of campus', ''], ['returned', 'Completed', ''], ['late_returns', 'Late returns', 'bad']];
      var only = (this.getAttribute('items') || '').split(/[\s,]+/).filter(Boolean);
      if (only.length) defs = defs.filter(function (d) { return only.indexOf(d[0]) !== -1; });
      this.innerHTML = '<div class="gp-stats">' + defs.map(function (d) {
        var n = s[d[0]] || 0;
        return '<div class="gp-stat ' + (n > 0 && d[2] ? 'gp-' + d[2] : '') + '"><div class="gp-stat-n">' + n + '</div><div class="gp-stat-l">' + esc(d[1]) + '</div></div>';
      }).join('') + '</div>';
      this.fire('stats', s);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-request-form>  (students) */
  def('gp-request-form', class extends E {
    static get roles() { return 'student'; }
    // Live-refresh only while the "you already have a pass" card is showing; never wipe a form the student is typing in.
    softRefresh() { if (!this.querySelector('form[data-gp-submit]')) super.softRefresh(); }
    async load() {
      var res = await Promise.all([GP.meta(), GP.passes.active()]);
      var meta = res[0], active = res[1].pass;
      this._meta = meta;
      if (active) {
        this.innerHTML = '<div class="gp-card"><h3>You already have an active pass</h3><p class="gp-muted">Only one pass can be active at a time.</p>' +
          '<div class="gp-row"><strong>' + esc(active.pass_no) + '</strong>' + U.chip(active.status) + '<span class="gp-muted">' + esc(active.destination || '') + '</span></div>' +
          '<div class="gp-muted gp-small" style="margin-top:6px">' + esc(U.dt(active.from_time)) + ' → ' + esc(U.dt(active.to_time)) + '</div>' +
          (['PENDING_MENTOR', 'PENDING_HOD'].indexOf(active.status) !== -1 ? '<div class="gp-actions" style="margin-top:10px"><button class="gp-btn gp-btn-sm" data-gp-action="cancel" data-id="' + active.id + '">Cancel request</button></div>' : '') + '</div>';
        return;
      }
      var from = new Date(Date.now() + 10 * 60000); from.setSeconds(0, 0);
      var to = new Date(from.getTime() + 4 * 3600000);
      var opts = (meta.reason_types || []).map(function (r) { return '<option>' + esc(r) + '</option>'; }).join('');
      this.innerHTML = '<form class="gp-card" data-gp-submit="request" novalidate>' +
        '<div class="gp-card-head"><h3>' + esc(this.getAttribute('title') || 'Request a gate pass') + '</h3></div>' +
        '<div class="gp-form">' +
        '<div class="gp-field"><label>Reason</label><select class="gp-input" name="reason_type">' + opts + '</select></div>' +
        '<div class="gp-field"><label>Destination</label><input class="gp-input" name="destination" maxlength="200" placeholder="Where are you going?"></div>' +
        '<div class="gp-field"><label>Leaving at</label><input class="gp-input" type="datetime-local" name="from_time" value="' + U.toLocalInput(from) + '"></div>' +
        '<div class="gp-field"><label>Back by</label><input class="gp-input" type="datetime-local" name="to_time" value="' + U.toLocalInput(to) + '"></div>' +
        '<div class="gp-field gp-wide"><label>Details (required if reason is "Other")</label><textarea class="gp-input" name="reason" maxlength="500" placeholder="Short explanation for the approver"></textarea></div>' +
        '<div class="gp-field gp-wide gp-error gp-hide" data-gp-err></div>' +
        '<div class="gp-actions"><button class="gp-btn gp-btn-primary" type="submit">Submit request</button>' +
        '<span class="gp-muted gp-small">Location is not tracked while requesting or using the student portal.</span></div>' +
        '</div></form>';
    }
    async onAction(a, el) {
      if (a === 'cancel') {
        if (!confirm('Cancel this request?')) return;
        await this.guard(el, () => GP.passes.cancel(Number(el.getAttribute('data-id'))));
        U.toast('Request cancelled', 'success'); this.fire('pass-cancelled'); this._loaded = false; this.refresh();
      } else super.onAction(a, el);
    }
    async onSubmit(name, form) {
      var err = form.querySelector('[data-gp-err]'), btn = form.querySelector('button[type=submit]');
      err.classList.add('gp-hide');
      var body = { reason_type: form.reason_type.value, destination: form.destination.value.trim(), reason: form.reason.value.trim() };
      var f = new Date(form.from_time.value), t = new Date(form.to_time.value);
      if (isNaN(f) || isNaN(t)) { err.textContent = 'Please choose valid times'; err.classList.remove('gp-hide'); return; }
      body.from_time = f.toISOString(); body.to_time = t.toISOString();
      btn.disabled = true;
      try {
        var pass = await GP.passes.create(body);
        U.toast('Request ' + pass.pass_no + ' submitted for approval', 'success');
        this.fire('pass-created', pass);
        this._loaded = false; this.refresh();
      } catch (e) { err.textContent = e.message; err.classList.remove('gp-hide'); btn.disabled = false; }
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-my-passes limit="20" status="approved,out" empty="No passes yet"> */
  def('gp-my-passes', class extends E {
    static get roles() { return 'student'; }
    static get refreshSeconds() { return 60; }
    async load() {
      var d = await GP.passes.list({ limit: this.attrNum('limit', 20), status: this.getAttribute('status') });
      this._items = d.items;
      if (!d.items.length) { this.innerHTML = '<div class="gp-empty">' + esc(this.emptyText('You have not requested any gate passes yet.')) + '</div>'; return; }
      this.innerHTML = this.itemsHtml(d.items, this.card);
    }
    card(p) {
      var canQr = p.status === 'APPROVED' || p.status === 'OUT';
      var canCancel = ['PENDING_MENTOR', 'PENDING_FACULTY', 'PENDING_HOD', 'PENDING_ADMIN', 'APPROVED'].indexOf(p.status) !== -1;
      var chips = U.chip(p.status) + (p.overdue ? ' <span class="gp-chip gp-chip-overdue">Overdue ' + esc(U.duration(p.minutes_overdue)) + '</span>' : '') + (p.is_late ? ' <span class="gp-chip gp-chip-late">Returned late</span>' : '');
      return '<div class="gp-item" data-gp-id="' + p.id + '"><div class="gp-item-head"><div><strong>' + esc(p.pass_no) + '</strong><div class="gp-muted gp-small">' + esc(p.reason_type) + (p.destination ? ' · ' + esc(p.destination) : '') + '</div></div><div>' + chips + '</div></div>' +
        '<dl class="gp-kv"><div><dt>Leave</dt><dd>' + esc(U.dt(p.from_time)) + '</dd></div><div><dt>Back by</dt><dd>' + esc(U.dt(p.to_time)) + '</dd></div>' +
        (p.exit_at ? '<div><dt>Left campus</dt><dd>' + esc(U.dt(p.exit_at)) + '</dd></div>' : '') + (p.return_at ? '<div><dt>Returned</dt><dd>' + esc(U.dt(p.return_at)) + '</dd></div>' : '') +
        (p.mentor_name ? '<div><dt>Faculty mentor</dt><dd>' + esc(p.mentor_name) + '</dd></div>' : '') +
        (p.mentor_approver_name ? '<div><dt>Faculty recommendation</dt><dd>' + esc(p.mentor_approver_name) + '</dd></div>' : '') +
        (p.hod_name ? '<div><dt>HOD</dt><dd>' + esc(p.hod_name) + '</dd></div>' : '') +
        (p.approver_name ? '<div><dt>' + (p.status === 'REJECTED' ? 'Final decision by' : 'Approved by') + '</dt><dd>' + esc(p.approver_name) + '</dd></div>' : '') + '</dl>' +
        (p.mentor_decision_note ? '<div class="gp-muted gp-small">Faculty note: ' + esc(p.mentor_decision_note) + '</div>' : '') +
        (p.decision_note ? '<div class="gp-muted gp-small">HOD note: ' + esc(p.decision_note) + '</div>' : '') +
        ((canQr || canCancel) ? '<div class="gp-actions" style="margin-top:8px">' + (canQr ? '<button class="gp-btn gp-btn-primary gp-btn-sm" data-gp-action="qr">Show QR code</button>' : '') + (canCancel ? '<button class="gp-btn gp-btn-sm" data-gp-action="cancel">Cancel</button>' : '') + '</div>' : '') + '</div>';
    }
    async onAction(a, el) {
      var id = this.itemId(el);
      if (a === 'qr') {
        var q = document.createElement('gp-pass-qr'); q.setAttribute('pass-id', id);
        U.modal(q, { title: 'Gate pass QR code' });
      } else if (a === 'cancel') {
        if (!confirm('Cancel this pass?')) return;
        await this.guard(el, () => GP.passes.cancel(id));
        U.toast('Pass cancelled', 'success'); this.fire('pass-cancelled'); this.refresh(true);
      } else super.onAction(a, el);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-pass-qr pass-id="12">   (omit pass-id to show the student's current approved/out pass) */
  def('gp-pass-qr', class extends E {
    static get roles() { return 'student admin'; }
    static get refreshSeconds() { return 60; }
    async load(user) {
      var id = this.getAttribute('pass-id');
      if (!id && user.role !== 'student') { this.innerHTML = ''; return; } // "current pass" only exists for students
      if (!id) {
        var a = (await GP.passes.active()).pass;
        if (!a || (a.status !== 'APPROVED' && a.status !== 'OUT')) {
          this.innerHTML = '<div class="gp-empty">' + (a ? 'Your pass is ' + esc(U.statusLabel(a.status).toLowerCase()) + '. The QR code appears once it is approved.' : 'You have no approved pass right now.') + '</div>'; return;
        }
        id = a.id;
      }
      var q = await GP.passes.qr(id), p = q.pass;
      var exitActive = p.status === 'APPROVED';
      var returnActive = p.status === 'OUT';
      var exit = '<div class="gp-qr-section"><h4>Exit QR code</h4><div class="gp-qr-img">' + q.exit_svg + '</div><p class="gp-muted gp-small">' +
        (exitActive ? 'Present this code to security when leaving.' : 'This code has been used or is not currently active.') + '</p><a class="gp-btn gp-btn-sm" download="' + esc(p.pass_no) + '-exit.png" href="' + q.exit_data_url + '">Download exit QR</a></div>';
      var ret = '<div class="gp-qr-section"><h4>Return QR code</h4><div class="gp-qr-img">' + q.return_svg + '</div><p class="gp-muted gp-small">' +
        (returnActive ? 'Present this code to security when returning.' : 'This code becomes active after security records your exit.') + '</p><a class="gp-btn gp-btn-sm" download="' + esc(p.pass_no) + '-return.png" href="' + q.return_data_url + '">Download return QR</a></div>';
      this.innerHTML = '<div class="gp-qr gp-card"><div class="gp-qr-no">' + esc(p.pass_no) + '</div>' +
        '<div>' + U.chip(p.status) + '</div>' +
        '<div class="gp-strong" style="margin-top:8px">' + esc(p.student_name) + (p.reg_no ? ' · ' + esc(p.reg_no) : '') + '</div>' +
        '<div class="gp-muted gp-small">' + esc(U.dt(p.from_time)) + ' → ' + esc(U.dt(p.to_time)) + (p.destination ? '<br>' + esc(p.destination) : '') + '</div>' +
        '<div class="gp-grid-2" style="margin-top:14px">' + exit + ret + '</div></div>';
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-approval-queue>  (assigned faculty mentor or HOD) */
  def('gp-approval-queue', class extends E {
    static get roles() { return 'faculty hod admin'; }
    static get refreshSeconds() { return 30; }
    async load() {
      var d = await GP.passes.queue();
      // keep what the approver is typing when a live refresh happens
      var typed = {};
      this.querySelectorAll('[data-gp-id] [data-gp-note]').forEach(function (n) { typed[n.closest('[data-gp-id]').getAttribute('data-gp-id')] = n.value; });
      if (!d.items.length) { this.innerHTML = '<div class="gp-empty">' + esc(this.emptyText('No requests waiting for approval 🎉')) + '</div>'; return; }
      this.innerHTML = this.itemsHtml(d.items, this.card);
      Object.keys(typed).forEach((id) => { var n = this.querySelector('[data-gp-id="' + id + '"] [data-gp-note]'); if (n) n.value = typed[id]; });
    }
    card(p) {
      return '<div class="gp-item" data-gp-id="' + p.id + '"><div class="gp-item-head"><div class="gp-row"><span class="gp-avatar">' + esc(U.initials(p.student_name)) + '</span><div><strong>' + esc(p.student_name) + '</strong><div class="gp-muted gp-small">' +
        esc([p.reg_no, p.department, p.year && 'Year ' + p.year, p.hostel].filter(Boolean).join(' · ')) + '</div></div></div><div class="gp-muted gp-small">' + esc(p.pass_no) + ' · requested ' + esc(U.rel(p.created_at)) + '</div></div>' +
        '<dl class="gp-kv"><div><dt>Reason</dt><dd>' + esc(p.reason_type) + '</dd></div><div><dt>Destination</dt><dd>' + esc(p.destination || '-') + '</dd></div>' +
        '<div><dt>Leave</dt><dd>' + esc(U.dt(p.from_time)) + '</dd></div><div><dt>Back by</dt><dd>' + esc(U.dt(p.to_time)) + '</dd></div>' +
        (p.student_phone ? '<div><dt>Student phone</dt><dd><a href="tel:' + esc(p.student_phone) + '">' + esc(p.student_phone) + '</a></dd></div>' : '') +
        (p.guardian_phone ? '<div><dt>Guardian phone</dt><dd><a href="tel:' + esc(p.guardian_phone) + '">' + esc(p.guardian_phone) + '</a></dd></div>' : '') + '</dl>' +
        (p.reason ? '<p class="gp-muted">“' + esc(p.reason) + '”</p>' : '') +
        '<div class="gp-field"><input class="gp-input" data-gp-note maxlength="300" placeholder="Note to student (required when rejecting)"></div>' +
        '<div class="gp-actions" style="margin-top:8px"><button class="gp-btn gp-btn-success" data-gp-action="approve">Approve</button><button class="gp-btn gp-btn-danger" data-gp-action="reject">Reject</button></div></div>';
    }
    async onAction(a, el) {
      if (a !== 'approve' && a !== 'reject') return super.onAction(a, el);
      var root = el.closest('[data-gp-id]'), id = this.itemId(el);
      var noteEl = root.querySelector('[data-gp-note]'), note = noteEl ? noteEl.value.trim() : '';
      if (a === 'reject' && !note) {
        if (!noteEl) note = (prompt('Reason for rejecting this request?') || '').trim();
        if (!note) { U.toast('Please give a reason for rejecting', 'warn'); if (noteEl) noteEl.focus(); return; }
      }
      var pass = await this.guard(el, () => (a === 'approve' ? GP.passes.approve(id, note) : GP.passes.reject(id, note)));
      U.toast(a === 'approve' ? 'Approved ' + pass.pass_no : 'Rejected ' + pass.pass_no, a === 'approve' ? 'success' : 'info');
      this.fire('pass-decided', pass); this.refresh(true);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-pass-list status="" page-size="20" no-filters> (faculty, HOD, security, admin) */
  def('gp-pass-list', class extends E {
    static get roles() { return 'faculty hod security admin'; }
    init() { this._offset = 0; this._f = { status: this.getAttribute('status') || '', q: '', from: '', to: '' }; }
    skeleton() {
      var st = ['', 'PENDING_MENTOR', 'PENDING_HOD', 'APPROVED', 'OUT', 'CLOSED', 'REJECTED', 'CANCELLED', 'EXPIRED'];
      var f = this._f;
      this.innerHTML = (this.hasAttribute('no-filters') ? '' :
        '<form class="gp-filters" data-gp-submit="filter"><div class="gp-field"><label>Status</label><select class="gp-input" name="status">' + st.map(function (s) { return '<option value="' + s + '"' + (s === f.status ? ' selected' : '') + '>' + (s ? esc(U.statusLabel(s)) : 'All') + '</option>'; }).join('') + '</select></div>' +
        '<div class="gp-field"><label>Search</label><input class="gp-input" name="q" placeholder="Name, reg no, pass no, place" value="' + esc(f.q) + '"></div>' +
        '<div class="gp-field"><label>From</label><input class="gp-input" type="date" name="from" value="' + esc(f.from) + '"></div>' +
        '<div class="gp-field"><label>To</label><input class="gp-input" type="date" name="to" value="' + esc(f.to) + '"></div>' +
        '<button class="gp-btn gp-btn-primary" type="submit">Filter</button></form>') + '<div data-gp-results></div>';
    }
    async load() {
      if (!this.querySelector('[data-gp-results]')) this.skeleton();
      var size = this.attrNum('page-size', 20), f = this._f;
      var d = await GP.passes.list({ status: f.status, q: f.q, from: f.from ? new Date(f.from + 'T00:00:00').toISOString() : '', to: f.to ? new Date(f.to + 'T23:59:59').toISOString() : '', limit: size, offset: this._offset });
      var box = this.querySelector('[data-gp-results]');
      if (!d.items.length) { box.innerHTML = '<div class="gp-empty">' + esc(this.emptyText('No passes match.')) + '</div>'; return; }
      var body = this._tpl ? this.itemsHtml(d.items) :
        '<div class="gp-table-wrap"><table class="gp-table"><thead><tr><th>Pass</th><th>Student</th><th>Reason</th><th>Window</th><th>Status</th><th>Gate times</th></tr></thead><tbody>' +
        d.items.map(function (p) {
          return '<tr data-gp-id="' + p.id + '" class="' + (p.overdue ? 'gp-row-alert' : '') + '"><td><strong>' + esc(p.pass_no) + '</strong></td><td>' + esc(p.student_name) + '<div class="gp-muted gp-small">' + esc(p.reg_no || '') + '</div></td>' +
            '<td>' + esc(p.reason_type) + '<div class="gp-muted gp-small">' + esc(p.destination || '') + '</div></td><td class="gp-small">' + esc(U.dt(p.from_time)) + '<br>' + esc(U.dt(p.to_time)) + '</td>' +
            '<td>' + U.chip(p.status) + (p.overdue ? '<br><span class="gp-chip gp-chip-overdue">' + esc(U.duration(p.minutes_overdue)) + ' overdue</span>' : '') + (p.is_late ? '<br><span class="gp-chip gp-chip-late">Late ' + esc(U.duration(p.late_minutes)) + '</span>' : '') + '</td>' +
            '<td class="gp-small">' + (p.exit_at ? 'Out: ' + esc(U.dt(p.exit_at)) : '-') + (p.return_at ? '<br>In: ' + esc(U.dt(p.return_at)) : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      var from = this._offset + 1, to = Math.min(this._offset + size, d.total);
      box.innerHTML = body + '<div class="gp-pager"><span>' + from + '–' + to + ' of ' + d.total + '</span><button class="gp-btn gp-btn-sm" data-gp-action="prev"' + (this._offset <= 0 ? ' disabled' : '') + '>Prev</button><button class="gp-btn gp-btn-sm" data-gp-action="next"' + (to >= d.total ? ' disabled' : '') + '>Next</button></div>';
    }
    onSubmit(n, form) {
      this._f = { status: form.status.value, q: form.q.value.trim(), from: form.from.value, to: form.to.value };
      this._offset = 0; this.refresh(true);
    }
    onAction(a) {
      var size = this.attrNum('page-size', 20);
      if (a === 'next') { this._offset += size; this.refresh(true); } else if (a === 'prev') { this._offset = Math.max(0, this._offset - size); this.refresh(true); } else super.onAction(a);
    }
  });

  /* ------------------------------------------------------------------ */
  /* <gp-notifications mode="bell|list" limit="30"> */
  def('gp-notifications', class extends E {
    static get refreshSeconds() { return 120; }
    init() {
      this._open = false;
      this._doc = (e) => { if (this._open && !this.contains(e.target)) { this._open = false; this.paint(); } };
      document.addEventListener('click', this._doc);
    }
    cleanup() { document.removeEventListener('click', this._doc); }
    async load() {
      var d = await GP.notifications.list({ limit: this.attrNum('limit', 30) });
      this._d = d; this.paint();
    }
    row(n) {
      return '<a class="gp-notif ' + (n.read ? '' : 'gp-unread') + '" href="#" data-gp-action="read" data-gp-id="' + n.id + '"><div class="gp-notif-title">' + esc(n.title) + '</div><div class="gp-notif-body">' + esc(n.body || '') + '</div><div class="gp-muted gp-small">' + esc(U.rel(n.created_at)) + '</div></a>';
    }
    paint() {
      if (!this._d) return;
      var d = this._d, list = d.items.length ? this.itemsHtml(d.items, this.row.bind(this)) : '<div class="gp-empty" style="border:0">' + esc(this.emptyText('No notifications yet')) + '</div>';
      var head = '<div class="gp-pop-head"><strong>Notifications</strong>' + (d.unread ? '<button class="gp-btn gp-btn-sm gp-btn-ghost" data-gp-action="read-all">Mark all read</button>' : '') + '</div>';
      if (this.getAttribute('mode') === 'list') { this.innerHTML = '<div class="gp-card" style="padding:0">' + head + list + '</div>'; return; }
      this.innerHTML = '<span class="gp-bell-wrap"><button type="button" class="gp-bell" data-gp-action="toggle" aria-label="Notifications" aria-expanded="' + this._open + '">🔔' + (d.unread ? '<span class="gp-badge">' + (d.unread > 99 ? '99+' : d.unread) + '</span>' : '') + '</button>' +
        (this._open ? '<div class="gp-pop">' + head + list + '</div>' : '') + '</span>';
    }
    async onAction(a, el) {
      if (a === 'toggle') { this._open = !this._open; this.paint(); }
      else if (a === 'read-all') { await GP.notifications.readAll(); this._d.items.forEach(function (n) { n.read = true; }); this._d.unread = 0; this.paint(); }
      else if (a === 'read') {
        var id = this.itemId(el), n = this._d.items.filter(function (x) { return x.id === id; })[0];
        if (n && !n.read) { n.read = true; this._d.unread = Math.max(0, this._d.unread - 1); this.paint(); GP.notifications.read(id).catch(function () {}); }
        this.fire('notification-open', n);
      } else super.onAction(a, el);
    }
  });
})(window);
