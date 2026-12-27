/**
 * uBlock Origin's `trusted-prevent-dom-bypass`.
 *
 * Pages take untouched functions (`fetch`, `JSON.parse`) from an empty frame
 * they add to the document, past the scriptlets that changed them. This one
 * gives the frame the page's own functions as soon as it is added; without a
 * list of functions, the frame's window reads as the page's.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/scriptlets.js
 */
function velumPreventDomBypass(source, args) {
  var intercept = velumPreventDomBypass.intercept || (velumPreventDomBypass.intercept = (__PROXY_APPLY__)());
  var path = args[0] || '';
  var functions = (args[1] || '').split(/\s+/).filter(Boolean);
  if (!path) return;
  var inElement = Element.prototype.querySelectorAll;
  var inFragment = DocumentFragment.prototype.querySelectorAll;
  var FRAMES = 'iframe,frame,object';

  var secure = function (frame) {
    var win = frame.contentWindow;
    if (String(win) !== '[object Window]') return;
    // Reading the address throws for frames of other origins, which offer no way around.
    var address = win.location.href;
    if (address !== 'about:blank' && address !== location.href) return;
    if (functions.length) {
      functions.forEach(function (chain) {
        var names = chain.split('.');
        var name = names.pop();
        var mine = window;
        var theirs = win;
        names.forEach(function (n) {
          mine = mine[n];
          theirs = theirs[n];
        });
        theirs[name] = mine[name];
      });
      return;
    }
    Object.defineProperty(frame, 'contentWindow', {
      get: function () {
        // Once the frame shows another site, messages to it must reach it.
        try {
          void win.location.href;
        } catch (e) {
          return win;
        }
        return window;
      },
    });
  };

  intercept(path, function (call) {
    // Collected before the call: a fragment is empty after it.
    var frames = new Set();
    for (var i = 0; i < call.args.length; i++) {
      var node = call.args[i];
      var inside = [];
      if (node instanceof HTMLElement) {
        frames.add(node);
        inside = inElement.call(node, FRAMES);
      } else if (node instanceof DocumentFragment) inside = inFragment.call(node, FRAMES);
      inside.forEach(function (frame) {
        frames.add(frame);
      });
    }
    var result = call.reflect();
    frames.forEach(function (frame) {
      try {
        secure(frame);
      } catch (e) {
        /* A frame of another origin, or a function that cannot be set. */
      }
    });
    return result;
  });
}
