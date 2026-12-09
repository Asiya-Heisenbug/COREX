# Layout guide: plug the Gate Pass module into ANY design

The MongoDB-backed API, rules, QR, and geofencing do not depend on a **layout**. A layout is just an HTML page that
decides *where* things go and *how they look*. There are four levels of customisation. Use the lowest level that
does the job.

| Level | You write | Use when |
|---|---|---|
| 1. Widgets | `<gp-my-passes>` tags in your HTML | You want our UI, inside your page structure |
| 2. Theme | a few `--gp-*` CSS variables | You want our UI to match your colours / fonts / corners |
| 3. Templates | `<template data-gp-item>` inside a widget | You want your own card/row markup but our logic |
| 4. SDK | JavaScript calling `GP.passes.list()` etc. | You want a fully custom UI, or you use React/Vue/Angular |

Working examples: `public/layouts/classic` (top bar), `public/layouts/sidebar` (dark app shell),
`public/layouts/_blank` (start here), `public/layouts/_custom-markup` (levels 3 and 4).

---

## 0. Create a layout in 30 seconds

```bash
cp -r public/layouts/_blank public/layouts/my-layout
LAYOUT=my-layout npm start          # http://localhost:3000 now opens your layout
# or without changing config:       http://localhost:3000/layouts/my-layout/index.html
```

Every folder in `public/layouts/` (not starting with `_`) is listed at `http://localhost:3000/layouts`.

The only required line, in `<head>`:

```html
<script src="../../js/gp-loader.js"></script>
```

It loads the stylesheet, the SDK and all widgets in the right order. Options (attributes on that script tag):
`data-base-url="http://localhost:3000"` (page served from elsewhere), `data-theme="dark"`, `data-no-css`.

> Inline scripts of your own must wait for the loader: `document.addEventListener('gp:loaded', () => { ... GP ... })`.

---

## 1. Show things by role / sign-in state (directives)

Plain attributes on **your own** elements. No JavaScript needed.

| Attribute | Effect |
|---|---|
| `data-gp-auth="in"` / `"out"` | visible only when signed in / signed out |
| `data-gp-role="student staff"` | visible only for those roles (`student`, `staff`, `security`, `admin`) |
| `data-gp-bind="name"` | text becomes the user's `name`, `role`, `email`, `reg_no`, `department`, `initials` |
| `data-gp-logout` (or `="/login.html"`) | click signs out (and redirects) |
| `data-gp-view="queue"` | marks a "page" inside your layout, shown when the URL hash is `#queue` |
| `data-gp-nav="queue"` | menu link to that view; gets class `gp-active` when current |
| `data-gp-default="student security"` | on a view: landing page for those roles |

Widgets inside a hidden view/role section stay idle (no API calls, no GPS) until shown.

Multi-page sites work too: put `<gp-...>` widgets on separate `.html` files, each with the loader line.
Login state is shared through `localStorage`; use `<gp-login redirect="dashboard.html">` and
`<gp-account login-url="login.html" logout-redirect="login.html">`.

Single-page frameworks that inject HTML later: call `GP.ui.scan(container)` after inserting it.

---

## 2. Widgets

Use as a tag (`<gp-stats>`) or as an attribute host (`<div data-gp="stats" data-items="pending,out_now">`: `data-*` become attributes).
Common attributes on **every** widget: `roles="staff admin"` (override who sees it), `refresh="30"` (poll seconds),
`no-live` (ignore live push), `quiet` (render nothing instead of "please sign in"), `empty="text"`.

| Widget | For | Key attributes |
|---|---|---|
| `<gp-login>` | everyone | `redirect`, `title`, `hint`, `hide-when-signed-in` |
| `<gp-account>` | everyone | `login-url`, `logout-redirect`, `no-logout` |
| `<gp-notifications>` | everyone | `mode="bell"\|"list"`, `limit` |
| `<gp-stats>` | everyone | `items="pending,out_now,overdue,..."` |
| `<gp-request-form>` | student | `title` |
| `<gp-my-passes>` | student | `limit`, `status` |
| `<gp-pass-qr>` | student | `pass-id` (omit = current pass) |
| `<gp-geo-status>` | student | `title` (explains the gate-only location policy; does not request GPS) |
| `<gp-approval-queue>` | faculty, HOD, admin | |
| `<gp-pass-list>` | staff, security, admin | `status`, `page-size`, `no-filters` |
| `<gp-gate-scanner>` | security, admin | `gate="Main Gate"`, `title` (requires explicit confirmation) |
| `<gp-live-board>` | security, staff, admin | `show-map`, `title` |
| `<gp-movement-log>` | everyone (students see own) | `page-size`, `no-filters`, `title` |
| `<gp-geofence-admin>` | admin | |
| `<gp-users-admin>` | admin | |
| `<gp-settings-admin>` | admin | |

DOM events bubble from widgets so your page can react: `gp:pass-created`, `gp:pass-decided`, `gp:pass-cancelled`,
`gp:gate-verified`, `gp:gate-confirmed`, `gp:board`, `gp:stats`, `gp:login`.

---

## 3. Theme with CSS variables

Set them in **your** CSS, in any order. They always win over the module defaults.

```css
:root {
  --gp-primary: #7c3aed;           /* buttons, links, active chips */
  --gp-primary-contrast: #fff;
  --gp-surface: #fff;  --gp-surface-2: #f8fafc;   /* cards / subtle backgrounds */
  --gp-text: #0f172a;  --gp-muted: #64748b;  --gp-border: #e2e8f0;
  --gp-success: #15803d; --gp-warning: #b45309; --gp-danger: #dc2626; --gp-info: #0e7490;
  --gp-radius: 10px;   --gp-gap: 14px;
  --gp-font: "Poppins", sans-serif;
  --gp-shadow: none;
}
```

Dark mode: `<html data-gp-theme="dark">`. Every class is prefixed `gp-` (no clashes with Bootstrap/Tailwind).
You can also override any class, e.g. `.gp-card { border-radius: 0; }`.

---

## 4. Your own markup for list rows: `<template data-gp-item>`

Our widget still loads, refreshes and handles buttons; you supply the HTML for each row.

```html
<gp-approval-queue>
  <template data-gp-item>
    <div class="my-card">
      <h4>{{student_name}} ({{reg_no}})</h4>
      <p>{{reason_type}} to {{destination}} · {{window_fmt}}</p>
      <p data-gp-if="reason">"{{reason}}"</p>
      <input data-gp-note placeholder="note">
      <button data-gp-action="approve">Approve</button>
      <button data-gp-action="reject">Reject</button>
    </div>
  </template>
</gp-approval-queue>
```

* `{{field}}` is HTML-escaped; `{{{field}}}` is raw. Nested keys work (`{{a.b}}`).
* `data-gp-if="field"` / `data-gp-if-not="field"` remove an element depending on a value.
* Extra computed fields: `status_label`, `status_chip`, `window_fmt`, `initials`, `overdue_label`, and `<time>_fmt` / `<time>_ago`
  for every timestamp (e.g. `from_time_fmt`, `created_at_ago`).
* Actions: put `data-gp-action="..."` on buttons: `approve`, `reject` (queue), `qr`, `cancel` (my-passes), `read`, `read-all` (notifications).
* Works in: `gp-approval-queue`, `gp-my-passes`, `gp-pass-list`, `gp-live-board` (extra fields `gps_label`, `gps_state`), `gp-movement-log`, `gp-notifications`.

---

## 5. Full control with the JavaScript SDK (`window.GP`)

Works in plain HTML, React, Vue, Angular, jQuery... no dependencies.

```js
GP.config({ baseUrl: 'http://localhost:3000' });      // only if not served by this server
await GP.auth.login(email, password);                  // stores the token; opens the live notification stream
GP.auth.user                                           // { id, name, role, reg_no, ... } or null
GP.on('auth', user => ...);  GP.on('notification', n => ...);   // also DOM events: gp:auth, gp:notification

// students
const pass = await GP.passes.create({ reason_type:'Medical', destination:'City Hospital',
                                      from_time: new Date(...).toISOString(), to_time: ... });
const { exit_svg, return_svg, exit_token, return_token } = await GP.passes.qr(pass.id);
// The return token is not accepted until security records the exit.

// staff
const { items } = await GP.passes.queue();   await GP.passes.approve(id, 'ok');   await GP.passes.reject(id, 'reason');

// security
const v = await GP.gate.verify({ token: scannedText });   // or { pass_no: 'GP-...' }  -> v.evaluation.action = 'exit' | 'return'
const r = await GP.gate.confirm({ token: scannedText, gate: 'Main Gate', lat, lng, accuracy });

// everyone
GP.passes.list({status:'out'})  GP.movements.list({type:'exit'})  GP.stats()  GP.gate.board()  GP.notifications.list()
```

Every call returns a Promise and rejects with `GPError { message, status, code, data }` (messages are user-friendly).
Full list: `public/js/gp-sdk.js`. REST reference: `docs/API.md`.

### React / Vue / Angular

Serve your build anywhere, run the API server with `CORS_ORIGIN=http://localhost:5173`, then either use the SDK
(`<script src="http://localhost:3000/js/gp-sdk.js">` + `GP.config({baseUrl})`) or call the REST API directly.
Widgets are standard custom elements, so they also work inside React/Vue templates:
load `gp-loader.js` once, then render `<gp-my-passes />`.

### Custom widgets

```js
GP.ui.define('gp-my-thing', class extends GP.ui.GPElement {
  static get roles() { return 'student'; }           // who may see it
  async load(user) { this.innerHTML = '<b>' + GP.ui.esc(user.name) + '</b>'; }   // called on mount, login and live updates
});
```

---

## Checklist for your teammate

1. `cp -r public/layouts/_blank public/layouts/<name>`; keep the loader `<script>` line.
2. Paste in your design's HTML/CSS; drop `<gp-...>` widgets into the right places.
3. Wrap role-specific parts with `data-gp-role`; give each "page" a `data-gp-view` and each menu link a `data-gp-nav`.
4. Set `--gp-primary`, `--gp-radius`, `--gp-font` to match.
5. Need a different card look? Add `<template data-gp-item>`. Need something unique? Use `GP.*`.
6. Test the roles configured in Campus Operations and on a phone over HTTPS.
