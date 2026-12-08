/* Press feedback: a visible dip on every tap and a small haptic tick where a physical control would click.
   iPhone Safari has no Vibration API, so a hidden switch control is clicked inside the tap to give one system tick. */
(function () {
  'use strict';
  function tick() {
    try { var l = document.getElementById('hapt'); if (l) l.click(); } catch (e) {}
  }
  /** kind: 'light' one tick, 'success' two ticks, 'warn' three ticks. */
  window.haptic = function (kind) {
    try { if (navigator.vibrate) navigator.vibrate(kind === 'warn' ? [14, 40, 14, 40, 22] : kind === 'success' ? [14, 40, 22] : 12); } catch (e) {}
    tick();
    if (kind === 'success' || kind === 'warn') setTimeout(tick, 90);
    if (kind === 'warn') setTimeout(tick, 180);
  };

  var PRESSABLE = 'button, a[href], [role=button], [role=tab], [role=switch], summary, label.chk, .card.tap, .arow, .nrow, .prow, .prow2, .crow, .hrow, .brow, .fbtn, .chip, .pill, .plcat, .inbox .rv';
  var HOLD = 110, MOVE = 10, cur = null;

  function release(c, immediate) {
    if (!c || c.done) return;
    c.done = true;
    var wait = immediate ? 0 : Math.max(0, HOLD - (Date.now() - c.t));
    setTimeout(function () { c.el.classList.remove('is-pressed'); }, wait);
    if (cur === c) cur = null;
  }
  document.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var el = e.target.closest && e.target.closest(PRESSABLE);
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    if (el.closest('input, textarea, select')) return;
    if (cur) release(cur, true);
    var keypad = !!el.closest('#keypad');
    cur = { el: el, x: e.clientX, y: e.clientY, t: Date.now(), done: false };
    el.classList.add('is-pressed');
    // Keypad keys tick on press, not on release: there is no scrolling there, and fast typing must never lag.
    if (keypad) window.haptic('light');
  }, { passive: true });
  document.addEventListener('pointermove', function (e) {
    if (cur && (Math.abs(e.clientX - cur.x) > MOVE || Math.abs(e.clientY - cur.y) > MOVE)) release(cur, true);
  }, { passive: true });
  document.addEventListener('pointerup', function () { release(cur); }, { passive: true });
  document.addEventListener('pointercancel', function () { release(cur, true); }, { passive: true });
  document.addEventListener('scroll', function () { release(cur, true); }, { passive: true, capture: true });
  // Without a touch listener iOS Safari does not apply :active at all.
  document.addEventListener('touchstart', function () {}, { passive: true });

  // Haptics on the tap that commits (click), so a scroll that started on a control never buzzes.
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('nav [data-go], #addBtn, .addtop .seg button, .seg button, .dbox button.danger, .chk');
    if (!t || e.target.tagName === 'LABEL') return;
    if (t.matches('nav [data-go]')) { if (!t.classList.contains('on')) window.haptic('light'); return; }
    if (t.matches('.dbox button.danger')) { window.haptic('warn'); return; }
    if (t.matches('.seg button')) { if (!t.classList.contains('on')) window.haptic('light'); return; }
    window.haptic('light');
  }, true);
})();
