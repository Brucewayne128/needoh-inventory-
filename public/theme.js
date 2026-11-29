// Runs before the page paints so dark mode never flashes white.
(function () {
  var root = document.documentElement;
  var saved = null;
  try { saved = localStorage.getItem('nd_theme'); } catch (e) { /* private mode */ }
  var system = matchMedia('(prefers-color-scheme: dark)');

  function apply(theme) {
    root.dataset.theme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#15121c' : '#fbf7ff';
    document.querySelectorAll('[data-theme-button]').forEach(function (b) {
      b.setAttribute('aria-label', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    });
  }
  function current() { return saved || (system.matches ? 'dark' : 'light'); }

  apply(current());
  system.addEventListener('change', function () { if (!saved) apply(current()); });
  document.addEventListener('DOMContentLoaded', function () { apply(current()); });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('[data-theme-button]')) return;
    saved = current() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('nd_theme', saved); } catch (err) { /* private mode */ }
    apply(saved);
  });
})();
