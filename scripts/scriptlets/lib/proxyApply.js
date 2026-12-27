/**
 * Shared by Velum's scriptlets, which carry it in place of `__PROXY_APPLY__`.
 *
 * Makes `intercept(path, handler)`: calls of the function at `path`
 * (`Node.prototype.appendChild`, `JSON.parse`) go to `handler`, which gets
 * `{ thisArg, args, reflect }`; `reflect()` makes the call. To the page,
 * `toString()` of the function still reads like the browser's.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/proxy-apply.js
 */
function proxyApply() {
  var originals = new WeakMap();
  var shield = function () {
    var nativeToString = Function.prototype.toString;
    var toString = new Proxy(nativeToString, {
      apply: function (target, thisArg) {
        var fn = thisArg;
        while (originals.has(fn)) fn = originals.get(fn);
        return Reflect.apply(nativeToString, fn, []);
      },
    });
    originals.set(toString, nativeToString);
    Function.prototype.toString = toString;
  };
  var shielded = false;

  return function intercept(path, handler) {
    var owner = globalThis;
    var names = path.split('.');
    var name = names.pop();
    for (var i = 0; i < names.length; i++) {
      owner = owner[names[i]];
      if (!(owner instanceof Object)) return;
    }
    var fn = owner[name];
    if (typeof fn !== 'function') return;
    if (!shielded) {
      shielded = true;
      shield();
    }
    var traps = {
      apply: function (target, thisArg, args) {
        var call = {
          thisArg: thisArg,
          args: args,
          reflect: function () {
            return Reflect.apply(target, thisArg, call.args);
          },
        };
        return handler(call);
      },
    };
    if (fn.prototype && fn.prototype.constructor === fn) {
      traps.construct = function (target, args, newTarget) {
        var call = {
          args: args,
          reflect: function () {
            return Reflect.construct(target, call.args, newTarget === proxy ? target : newTarget);
          },
        };
        return handler(call);
      };
    }
    var proxy = new Proxy(fn, traps);
    originals.set(proxy, fn);
    owner[name] = proxy;
  };
}
