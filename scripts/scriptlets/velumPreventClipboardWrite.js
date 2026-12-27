/**
 * uBlock Origin's `prevent-clipboard-write`: stops “ClickFix” pages, which put a
 * command into the clipboard and ask to have it pasted into Windows Run or a
 * terminal. The patterns come from the filter lists.
 *
 * Arguments: the pattern, then `excludeMatches` with a pattern and `domAlert`
 * with uBlock Origin's text, which Velum replaces with its own notice.
 * `__MESSAGES__` is filled in from `public/_locales/` when the lists compile;
 * the page's world cannot read Velum's language setting, so the notice follows
 * the browser's.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/prevent-clipboard-write.js
 */
function velumPreventClipboardWrite(source, args) {
  var MESSAGES = __MESSAGES__;
  /** Longer than any command a person pastes; keeps the patterns fast on large texts. */
  var MAX_LENGTH = 32768;

  var toRegex = function (text) {
    var m = /^\/(.+)\/([gimsu]*)$/.exec(text);
    return m ? new RegExp(m[1], m[2].replace('g', '')) : new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  };
  if (!args[0]) return;
  var options = {};
  for (var i = 1; i + 1 < args.length; i += 2) options[args[i]] = args[i + 1];
  var search = toRegex(args[0]);
  var exclude = options.excludeMatches ? toRegex(options.excludeMatches) : null;

  var shown = null;
  var notice = function (command) {
    var doc = document;
    var languages = navigator.languages || [navigator.language];
    var text = MESSAGES.en;
    for (var i = 0; i < languages.length; i++) {
      var tag = String(languages[i]).toLowerCase();
      var language = tag.split('-')[0];
      // The Chinese text is in Simplified characters (`localeFor` in `src/i18n` does the same).
      if (language === 'zh' && tag.indexOf('-hans') < 0 && /-(hant|tw|hk|mo)\b/.test(tag)) continue;
      if (Object.prototype.hasOwnProperty.call(MESSAGES, language)) {
        text = MESSAGES[language];
        break;
      }
    }
    if (shown) shown.remove();
    var host = doc.createElement('velum-notice');
    var set = function (el, css) {
      for (var name in css) el.style.setProperty(name, css[name], 'important');
    };
    set(host, {
      all: 'initial', position: 'fixed', inset: '16px 16px auto auto', width: 'min(400px, calc(100vw - 32px))',
      display: 'block', margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible', 'z-index': '2147483647',
    });
    // Built without markup or a <style> element: the page's own CSP would refuse them.
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(
      ':host{color-scheme:light dark}' +
      '.card{box-sizing:border-box;padding:16px;border-radius:14px;font:14px/1.45 system-ui,sans-serif;' +
      'background:light-dark(#fff,#1c1c22);color:light-dark(#17171c,#f3f3f6);' +
      'box-shadow:0 0 0 1px light-dark(#00000014,#ffffff1f),0 12px 40px #0000004d}' +
      '.title{font-weight:600;margin:0 0 6px}.text{margin:0 0 10px;color:light-dark(#55555f,#b4b4c0)}' +
      '.command{display:block;max-height:8em;overflow:auto;padding:8px 10px;border-radius:8px;font:12px/1.5 ui-monospace,monospace;' +
      'white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;background:light-dark(#f1f1f4,#101014)}' +
      '.close{display:block;margin:12px 0 0 auto;padding:7px 14px;border:0;border-radius:8px;font:inherit;font-weight:600;cursor:pointer;' +
      'background:light-dark(#17171c,#f3f3f6);color:light-dark(#fff,#17171c)}'
    );
    var root = host.attachShadow({ mode: 'closed' });
    root.adoptedStyleSheets = [sheet];
    var add = function (parent, tag, name, content) {
      var el = doc.createElement(tag);
      el.className = name;
      if (content) el.textContent = content;
      parent.append(el);
      return el;
    };
    var card = add(root, 'div', 'card');
    card.setAttribute('role', 'alert');
    add(card, 'p', 'title', text.title);
    add(card, 'p', 'text', text.text);
    add(card, 'code', 'command', command);
    add(card, 'button', 'close', text.close).addEventListener('click', function () {
      host.remove();
    });
    shown = host;
    doc.documentElement.append(host);
    // The top layer, above the page's own dialogs.
    if (typeof host.showPopover === 'function') {
      host.setAttribute('popover', 'manual');
      host.showPopover();
    }
  };

  var stops = function (value) {
    var text = String(value).slice(0, MAX_LENGTH).trim();
    if (!search.test(text) || (exclude && exclude.test(text))) return false;
    try {
      notice(text);
    } catch (e) {
      // The command stays out of the clipboard even when the notice cannot be shown.
    }
    return true;
  };
  var wrap = function (owner, name, handler) {
    if (!owner || typeof owner.prototype[name] !== 'function') return;
    owner.prototype[name] = new Proxy(owner.prototype[name], { apply: handler });
  };

  wrap(window.Clipboard, 'writeText', function (target, self, list) {
    // Resolves as usual, so the page cannot tell and does not ask again.
    return list.length && stops(list[0]) ? Promise.resolve() : Reflect.apply(target, self, list);
  });
  wrap(window.Clipboard, 'write', function (target, self, list) {
    var write = function () {
      return Reflect.apply(target, self, list);
    };
    var texts = Array.from(list[0] || []).filter(function (item) {
      return item && item.types && item.types.includes('text/plain');
    });
    if (!texts.length) return write();
    var read = Promise.all(texts.map(function (item) {
      return item.getType('text/plain').then(function (blob) {
        return typeof blob === 'string' ? blob : blob.text();
      });
    }));
    // A write must follow the click closely: never keep a slow page waiting.
    var late = new Promise(function (resolve) {
      setTimeout(resolve, 1000, []);
    });
    return Promise.race([read, late]).then(
      function (found) {
        return found.some(stops) ? undefined : write();
      },
      write
    );
  });
  wrap(window.Document, 'execCommand', function (target, self, list) {
    var command = String(list[0]).toLowerCase();
    if (command === 'copy' || command === 'cut') {
      var field = self.activeElement;
      var text = '';
      try {
        if (field && typeof field.value === 'string') text = field.value.slice(field.selectionStart || 0, field.selectionEnd || 0);
      } catch (e) {
        // Fields without a text selection.
      }
      if (stops(text || String(self.getSelection() || ''))) return true;
    }
    return Reflect.apply(target, self, list);
  });
  wrap(window.DataTransfer, 'setData', function (target, self, list) {
    var event = window.event;
    var copying = event && (event.type === 'copy' || event.type === 'cut');
    if (copying && /^text/i.test(String(list[0])) && stops(list[1])) return undefined;
    return Reflect.apply(target, self, list);
  });
}
