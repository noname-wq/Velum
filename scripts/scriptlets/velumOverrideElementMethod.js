/**
 * uBlock Origin's `trusted-override-element-method`: calls of a method on
 * elements that match a selector do nothing, as with `click()` on a link the
 * page made to open an ad.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/scriptlets.js
 */
function velumOverrideElementMethod(source, args) {
  var intercept = velumOverrideElementMethod.intercept || (velumOverrideElementMethod.intercept = (__PROXY_APPLY__)());
  var selector = args[1] || '';
  var results = { true: true, false: false, null: null };
  if (!args[0]) return;
  intercept(args[0], function (call) {
    var overridden = !selector;
    if (selector) {
      try {
        overridden = call.thisArg.closest(selector) === call.thisArg;
      } catch (e) {
        /* Not an element. */
      }
    }
    if (!overridden) return call.reflect();
    if (args[2] === 'throw') throw new ReferenceError();
    return results[args[2]];
  });
}
