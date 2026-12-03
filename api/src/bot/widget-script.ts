/**
 * The file a shop page loads: <script src="https://YOUR-API/api/widget.js" defer></script>
 * Plain browser JavaScript, no libraries. It adds a button and an iframe that shows the /chat page.
 * Options are data- attributes on the script tag: data-label, data-source.
 * Any element with data-dmw-order-similar (and data-title, data-url) opens the chat with that piece as the reference.
 */
export const WIDGET_JS = `(function () {
  'use strict';
  if (window.DMWChat) return;
  var script = document.currentScript;
  if (!script || !script.src) return;
  var base = new URL(script.src).origin;
  var data = script.dataset || {};
  var label = (data.label || 'Chat with us').slice(0, 30);
  var source = (data.source || 'website_widget').replace(/[^a-z0-9_]/gi, '').slice(0, 40) || 'website_widget';

  var style = document.createElement('style');
  style.textContent =
    '.dmw-btn{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;align-items:center;gap:8px;padding:12px 18px;border:0;border-radius:999px;background:#0284C7;color:#fff;font:600 15px/1.2 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;cursor:pointer;box-shadow:0 4px 16px rgba(2,132,199,.35)}' +
    '.dmw-btn:hover{background:#0369A1}.dmw-btn:focus-visible{outline:3px solid rgba(56,189,248,.6);outline-offset:2px}' +
    '.dmw-panel{position:fixed;right:16px;bottom:76px;z-index:2147483001;width:380px;height:600px;max-width:calc(100vw - 32px);max-height:calc(100vh - 100px);border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;background:#fff;box-shadow:0 12px 40px rgba(2,132,199,.22)}' +
    '.dmw-panel[hidden]{display:none}.dmw-panel iframe{width:100%;height:100%;border:0;display:block}' +
    '@media (max-width:520px){.dmw-panel{inset:0;width:100%;height:100%;max-width:none;max-height:none;border-radius:0;border:0}.dmw-btn{right:12px;bottom:12px}}';
  document.head.appendChild(style);

  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'dmw-btn';
  button.setAttribute('aria-expanded', 'false');
  button.textContent = label;

  var panel = document.createElement('div');
  panel.className = 'dmw-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', label);
  panel.hidden = true;

  var frame = null;
  var shown = '';

  function address(art) {
    var query = 'embed=1&source=' + encodeURIComponent(source);
    if (art && art.title && art.url) query += '&artwork_title=' + encodeURIComponent(String(art.title).slice(0, 200)) + '&artwork_url=' + encodeURIComponent(String(art.url).slice(0, 300));
    return base + '/chat?' + query;
  }

  function open(art) {
    var next = address(art);
    if (!frame) {
      frame = document.createElement('iframe');
      frame.title = label;
      frame.setAttribute('allow', '');
      panel.appendChild(frame);
    }
    // The page is loaded again only for a new piece, so a running chat is not interrupted.
    if (shown === '' || (art && next !== shown)) {
      frame.src = next;
      shown = next;
    }
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    frame.focus();
  }

  function close() {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  }

  button.addEventListener('click', function () { if (panel.hidden) open(); else close(); });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && !panel.hidden) close(); });
  window.addEventListener('message', function (event) {
    if (event.origin === base && event.data && event.data.dmw === 'close') close();
  });
  document.addEventListener('click', function (event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-dmw-order-similar]') : null;
    if (!target) return;
    event.preventDefault();
    open({ title: target.getAttribute('data-title'), url: target.getAttribute('data-url') });
  });

  document.body.appendChild(panel);
  document.body.appendChild(button);
  window.DMWChat = { open: open, close: close };
})();
`;
