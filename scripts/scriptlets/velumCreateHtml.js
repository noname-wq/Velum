/**
 * uBlock Origin's `trusted-create-html`: adds elements a page looks for, such
 * as the empty places of ads its anti-adblock check measures.
 *
 * Only elements: HTML with scripts in it (`<script>`, `onerror=`, `javascript:`)
 * is left out, here and when filters are compiled, since Velum never runs code
 * that arrives as text.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/create-html.js
 */
function velumCreateHtml(source, args) {
  var selector = args[0] || '';
  var html = args[1] || '';
  var duration = parseInt(args[2], 10);
  var options = {};
  for (var i = 3; i + 1 < args.length; i += 2) options[args[i]] = args[i + 1];
  // A frame of the same origin: its parent has the same filters, and a frame
  // that this scriptlet added must not add another.
  if (!selector || !html || window.frameElement) return;

  var parsed;
  try {
    parsed = new DOMParser().parseFromString(html, 'text/html');
  } catch (e) {
    // Pages that enforce Trusted Types refuse plain text for HTML.
    var rules = { createHTML: function (s) { return s; } };
    var policy = window.trustedTypes.createPolicy('p' + Math.random().toString(36).slice(2), rules);
    parsed = new DOMParser().parseFromString(policy.createHTML(html), 'text/html');
  }
  var active = Array.from(parsed.querySelectorAll('*')).some(function (el) {
    return (
      /^(?:script|base|meta|link|object|embed)$/i.test(el.localName) ||
      Array.from(el.attributes).some(function (a) {
        var scheme = /^(\w+):/.exec(a.value.replace(/[\s\x00-\x1f]/g, ''));
        var runs = scheme && (/^javascript$/i.test(scheme[1]) || (/^data$/i.test(scheme[1]) && /^i?frame$/i.test(el.localName)));
        return runs || /^on|^srcdoc$/i.test(a.name);
      })
    );
  });
  var nodes = Array.from(parsed.body.childNodes);
  if (active || !nodes.length) return;

  var append = function () {
    var targets = Array.from(document.querySelectorAll(selector)).slice(0, parseInt(options.limit, 10) || 1);
    var added = [];
    targets.forEach(function (target) {
      nodes.forEach(function (node) {
        var copy = document.importNode(node, true);
        target.append(copy);
        added.push(copy);
      });
    });
    if (!isNaN(duration) && added.length) {
      setTimeout(function () {
        added.forEach(function (node) {
          node.remove();
        });
      }, duration);
    }
    return targets.length > 0;
  };
  var start = function () {
    if (append()) return;
    var observer = new MutationObserver(function () {
      if (append()) observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true, attributes: /[#.[]/.test(selector) });
  };

  var STATES = { loading: 1, asap: 1, interactive: 2, end: 2, 2: 2, complete: 3, idle: 3, 3: 3 };
  var when = STATES[options.runAt] || 1;
  if (STATES[document.readyState] >= when) return start();
  document.addEventListener('readystatechange', function wait() {
    if (STATES[document.readyState] < when) return;
    document.removeEventListener('readystatechange', wait, true);
    start();
  }, true);
}
