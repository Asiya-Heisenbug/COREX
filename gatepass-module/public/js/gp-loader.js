/* ==========================================================================
   Gate Pass loader - the ONE line a layout needs:

       <script src="/js/gp-loader.js"></script>

   It injects the stylesheet and the scripts in the right order. Options are
   read from data-attributes on this script tag:

       data-base-url="http://localhost:3000"   API origin, if the page is not served by the gate pass server
       data-theme="dark"                       sets data-gp-theme on <html>
       data-no-css                             don't load gp-widgets.css (you style everything yourself)

   Prefer plain tags? Equivalent manual includes (in this order):
       <link rel="stylesheet" href="/css/gp-widgets.css">
       <script src="/js/gp-sdk.js"></script> <script src="/js/gp-ui.js"></script>
       <script src="/js/gp-widgets-core.js"></script> <script src="/js/gp-widgets-ops.js"></script>
   ========================================================================== */
(function () {
  'use strict';
  var me = document.currentScript;
  var root = new URL('../', me.src).href; // .../public/
  var baseUrl = me.getAttribute('data-base-url');
  // When the layout lives on another origin and no base URL was given, assume the API sits where this script came from.
  if (baseUrl === null) baseUrl = new URL(me.src).origin === location.origin ? '' : new URL(me.src).origin;

  if (me.getAttribute('data-theme')) document.documentElement.setAttribute('data-gp-theme', me.getAttribute('data-theme'));
  if (!me.hasAttribute('data-no-css')) {
    var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = root + 'css/gp-widgets.css'; document.head.appendChild(l);
  }
  var files = ['js/gp-sdk.js', 'js/gp-ui.js', 'js/gp-widgets-core.js', 'js/gp-widgets-ops.js'];
  var p = Promise.resolve();
  files.forEach(function (f) {
    p = p.then(function () {
      return new Promise(function (res, rej) {
        var s = document.createElement('script'); s.src = root + f; s.async = false;
        s.onload = function () { if (f === 'js/gp-sdk.js') window.GP.config({ baseUrl: baseUrl }); res(); };
        s.onerror = function () { rej(new Error('Gate pass: failed to load ' + f)); };
        document.head.appendChild(s);
      });
    });
  });
  p.then(function () { document.dispatchEvent(new CustomEvent('gp:loaded')); }, function (e) { console.error(e); });
})();
