/* ============================================================
   DSDA Radio — the header 📻 on pages that don't carry the arcade
   player (home, Fundy, Proof of Creation).

   The first tap loads the shared player (radio/radio.js) and opens its
   station box under the 📻, so the radio is one tap away on every page
   without loading it on every visit. Ctrl/⌘/Shift-click or a middle click
   still opens the full radio page (the link's own href) in a new tab.
     <script src="/radio/nav-radio.js?v=1" defer></script>
   ============================================================ */
(function () {
  'use strict';
  if (window.__dsdaNavRadio) return;
  var a = document.querySelector('.nav a.nav-radio');
  if (!a) return;
  window.__dsdaNavRadio = true;
  var loading = false;
  a.setAttribute('aria-haspopup', 'dialog');
  a.addEventListener('click', function (e) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
    // once the player is up it owns this button (radio.js navTrigger)
    if (typeof DSDARadio !== 'undefined' && DSDARadio._navEl) return;
    e.preventDefault();
    if (loading) return;
    loading = true;
    var mount = document.getElementById('radioBox');
    if (!mount) { mount = document.createElement('div'); mount.id = 'radioBox'; document.body.appendChild(mount); }
    var s = document.createElement('script');
    s.src = '/radio/radio.js?v=14';
    s.onload = function () {
      try {
        Promise.resolve(DSDARadio.init({ mount: 'radioBox', manifest: '/radio/stations.json', navTrigger: true }))
          .then(function () { DSDARadio.openPanel({ anchor: a }); })
          .catch(function () { location.href = a.href; });
      } catch (err) { location.href = a.href; }
    };
    s.onerror = function () { location.href = a.href; };   // offline / blocked: the full radio page
    (document.head || document.documentElement).appendChild(s);
  });
})();
