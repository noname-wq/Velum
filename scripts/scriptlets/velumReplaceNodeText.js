/**
 * uBlock Origin's `remove-node-text` (`rmnt`) and `trusted-replace-node-text` (`rpnt`).
 *
 * AdGuard Scriptlets has scriptlets of the same names with other arguments and
 * none of the options (`condition`, `includes`, `excludes`, `sedCount`, `stay`,
 * `quitAfter`), so Velum carries its own.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/scriptlets.js
 */
function velumReplaceNodeText(source, args) {
  var removing = /remove-node-text/.test(source.name);
  var nodeName = args[0] || '';
  var pattern = removing ? '' : args[1] || '';
  var replacement = removing ? '' : args[2] || '';
  var options = removing ? { includes: args[1] || '' } : {};
  for (var i = removing ? 2 : 3; i + 1 < args.length; i += 2) options[args[i]] = args[i + 1];
  if (!nodeName) return;

  var toRegex = function (text, flags, whole) {
    if (text === '') return /^/;
    var m = /^\/(.+)\/([gimsu]*)$/.exec(text);
    if (m) return new RegExp(m[1], m[2] || undefined);
    var literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(whole ? '^' + literal + '$' : literal, flags);
  };
  var names = toRegex(nodeName, 'i', true);
  var search = toRegex(pattern, 'gms');
  var includes = options.includes || options.condition ? toRegex(options.includes || options.condition, 'ms') : null;
  var excludes = options.excludes ? toRegex(options.excludes, 'ms') : null;
  var left = options.sedCount ? parseInt(options.sedCount, 10) || 0 : Infinity;
  var stay = Boolean(options.stay);

  var policy;
  // Pages that enforce Trusted Types refuse plain text for scripts.
  var scriptText = function (text) {
    var api = window.trustedTypes;
    if (!api || api.getPropertyType('script', 'textContent') !== 'TrustedScript') return text;
    policy = policy || api.createPolicy('p' + Math.random().toString(36).slice(2), { createScript: function (s) { return s; } });
    return policy.createScript(text);
  };
  var matches = function (regex, text) {
    regex.lastIndex = 0;
    return regex.test(text);
  };
  var handleNode = function (node) {
    var before = node.textContent;
    if (includes && !matches(includes, before)) return;
    if (excludes && matches(excludes, before)) return;
    if (!matches(search, before)) return;
    search.lastIndex = 0;
    var after = pattern === '' ? replacement : before.replace(search, replacement);
    try {
      node.textContent = node.nodeName === 'SCRIPT' ? scriptText(after) : after;
    } catch (e) {
      return;
    }
    left -= 1;
  };
  var handleTree = function (root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (var node = walker.nextNode(); node && left > 0; node = walker.nextNode()) {
      if (node === document.currentScript) continue;
      if (names.test(node.nodeName)) handleNode(node);
      else if (node.nodeName === 'TEMPLATE') handleTree(node.content);
    }
  };
  var handleMutations = function (mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var added = mutations[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        if (names.test(added[j].nodeName)) handleNode(added[j]);
        else if (added[j].nodeName === 'TEMPLATE') handleTree(added[j].content);
        if (left <= 0) {
          observer.disconnect();
          return;
        }
      }
    }
  };

  if (document.documentElement) handleTree(document.documentElement);
  if (left <= 0 && !stay) return;
  var observer = new MutationObserver(handleMutations);
  observer.observe(document, { childList: true, subtree: true });
  if (stay) return;

  var stop = function () {
    var rest = observer.takeRecords();
    observer.disconnect();
    handleMutations(rest);
  };
  var finish = function () {
    var delay = parseInt(options.quitAfter, 10) || 0;
    if (delay) setTimeout(stop, delay);
    else stop();
  };
  if (document.readyState !== 'loading') finish();
  else document.addEventListener('readystatechange', finish, { capture: true, once: true });
}
