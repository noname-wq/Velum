/**
 * uBlock Origin's `trusted-replace-xhr-response`.
 *
 * AdGuard Scriptlets answers matching requests with a second, forged one, which
 * never completes when the page asked for `responseType = 'json'`. This version
 * lets the request run as it is and changes the text only when it is read.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/scriptlets.js
 */
function velumReplaceXhrResponse(source, args) {
  var toRegex = function (text) {
    var m = /^\/(.+)\/([gimsu]*)$/.exec(text);
    return m ? new RegExp(m[1], m[2] || undefined) : new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  };
  if (!args[0] || typeof XMLHttpRequest === 'undefined') return;
  var search = args[0] === '*' ? /.*/ : toRegex(args[0]);
  var replacement = args[1] || '';

  // `/player? method:POST`: a bare word is the address; `!` turns a test round.
  var tests = (args[2] || '').split(/\s+/).filter(Boolean).map(function (word) {
    var m = /^(url|method):(.+)$/.exec(word);
    var text = m ? m[2] : word;
    var expect = text.charAt(0) !== '!';
    return { key: m ? m[1] : 'url', regex: toRegex(expect ? text : text.slice(1)), expect: expect };
  });
  var requests = new WeakMap();
  var Base = window.XMLHttpRequest;

  window.XMLHttpRequest = class XMLHttpRequest extends Base {
    open(method, url) {
      var request = { method: String(method), url: String(url) };
      var matched = tests.every(function (t) {
        t.regex.lastIndex = 0;
        return t.regex.test(request[t.key]) === t.expect;
      });
      if (matched) requests.set(this, {});
      else requests.delete(this);
      return super.open.apply(this, arguments);
    }
    get response() {
      var before = super.response;
      var held = requests.get(this);
      if (!held || typeof before !== 'string') return before;
      if (held.before !== before) {
        search.lastIndex = 0;
        held.before = before;
        held.after = before.replace(search, replacement);
      }
      return held.after;
    }
    get responseText() {
      // Read first: it throws when the page asked for another response type.
      var before = super.responseText;
      return requests.has(this) ? this.response : before;
    }
  };
}
