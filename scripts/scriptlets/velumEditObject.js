/**
 * uBlock Origin's scriptlets that edit objects with a JSONPath query and that
 * AdGuard Scriptlets lacks, or whose form it cannot read:
 *
 * - `edit-inbound-object`: an object handed to a function (`JSON.stringify`);
 * - `jsonl-edit-xhr-response`: the JSON objects in the lines of a response;
 * - `json-edit` with `matches`, `..` in a condition or `repl(…)`.
 *
 * A query without a value removes what it finds. Only the `trusted-` names may
 * assign one, checked here as well: filter updates bring calls by these names.
 * uBlock Origin's `=call(…)`, which can run any function of the page, is not
 * supported on purpose.
 *
 * Adapted from uBlock Origin (GPL-3.0, Copyright (C) Raymond Hill):
 * https://github.com/gorhill/uBlock/blob/master/src/js/jsonpath.js
 * https://github.com/gorhill/uBlock/blob/master/src/js/resources/json-edit.js
 */
function velumEditObject(source, args) {
  // One page can have many of these calls. The functions they need are kept from
  // before the first one, so that no call goes through what another one changed.
  var kept =
    velumEditObject.kept ||
    (velumEditObject.kept = {
      parse: JSON.parse,
      stringify: JSON.stringify,
      clone: window.structuredClone,
      intercept: (__PROXY_APPLY__)(),
    });
  var name = source.name.replace(/^ubo-/, '');
  var trusted = /^trusted-/.test(name);

  // ── Queries ───────────────────────────────────────────────────────────────

  var ROOT = 1;
  var CURRENT = 2;
  var CHILDREN = 3;
  var DESCENDANTS = 4;
  var COUNT = 5;

  /** The text up to `end`, which a backslash escapes, and the position after it. */
  var until = function (text, end, from) {
    var out = '';
    for (var i = from; i < text.length; i++) {
      if (text.charAt(i) === end) return { value: out, at: i + 1 };
      if (text.charAt(i) === '\\' && text.charAt(i + 1) === end) i++;
      out += text.charAt(i);
    }
    return null;
  };
  /** `name`, `*` or `/regex/`. */
  var readName = function (text, at) {
    if (text.charAt(at) === '/') {
      var r = until(text, '/', at + 1);
      return r && { value: new RegExp(r.value), at: r.at };
    }
    var m = /^(?:[A-Za-z_]\w*|\*)/.exec(text.slice(at));
    return m && { value: m[0], at: at + m[0].length };
  };
  /** What stands in brackets: names in quotes or without, and positions. */
  var readKeys = function (text, at, v2) {
    var keys = [];
    var needed = true;
    while (at < text.length && text.charAt(at) !== ']') {
      var c = text.charAt(at);
      var r;
      if (c === ' ') {
        at++;
        continue;
      }
      if (c === ',') {
        if (needed) return null;
        needed = true;
        at++;
        continue;
      }
      if (c === '"' || c === "'") r = until(text, c, at + 1);
      else if (/[-\d]/.test(c)) {
        var m = /^-?\d+/.exec(text.slice(at));
        r = m && { value: parseInt(m[0], 10), at: at + m[0].length };
      } else r = v2 ? null : readName(text, at);
      if (!r) return null;
      keys.push(r.value);
      at = r.at;
      needed = false;
    }
    return needed ? null : { value: keys.length === 1 ? keys[0] : keys, at: at };
  };
  /** A comparison at the end of a condition: `=="x"`, `*='x'`, `=/regex/i`. Returns the position after it. */
  var readTest = function (text, step, at) {
    if (text.startsWith('=/', at)) {
      var r = until(text, '/', at + 2);
      if (!r) return null;
      var ignoreCase = text.charAt(r.at) === 'i';
      step.value = new RegExp(r.value, ignoreCase ? 'i' : '');
      step.op = 're';
      return r.at + (ignoreCase ? 1 : 0);
    }
    var m = /^\s*([!=^$*]=|[<>]=?)\s*(.+?)\]/.exec(text.slice(at));
    if (!m) return null;
    if (m[2].charAt(0) === "'") {
      var quoted = until(m[2], "'", 1);
      if (!quoted) return null;
      step.value = quoted.value;
    } else step.value = kept.parse(m[2]);
    step.op = m[1];
    return at + m[0].length - 1;
  };
  /** The steps of a path from `at` on, up to the end, an assignment or a closing bracket. */
  var readPath = function (text, at, v2) {
    var steps = [];
    var move = 0;
    if (text.charAt(at) === '$') steps.push({ move: ROOT }) && at++;
    else if (text.charAt(at) === '@') steps.push({ move: CURRENT }) && at++;
    else steps.push({ move: at === 0 ? ROOT : CURRENT });
    while (at < text.length) {
      var c = text.charAt(at);
      var r;
      if (c === ' ') {
        at++;
      } else if (c === '.') {
        if (move) return null;
        move = text.startsWith('..', at) ? DESCENDANTS : CHILDREN;
        at += move === DESCENDANTS ? 2 : 1;
      } else if (c === ';' || c === '{') {
        // `path;$path`: the second one counts only when the first one finds something (`{2,5}`: so often).
        var m = /^(?:\{(\d*)(,?)(\d*)\})?;\$/.exec(text.slice(at));
        if (!m || (c === '{' && !m[1] && !m[3])) return null;
        var min = parseInt(m[1], 10) || (c === '{' ? 0 : 1);
        steps.push({ move: COUNT, min: min, max: c === '{' && !m[2] ? min : parseInt(m[3], 10) || 1e6 }, { move: ROOT });
        at += m[0].length;
        move = 0;
      } else if (c !== '[') {
        if (!move) {
          at = readTest(text, steps[steps.length - 1], at) || at;
          break;
        }
        r = readName(text, at);
        if (!r) return null;
        steps.push({ move: move, key: r.value });
        at = r.at;
        move = 0;
      } else if (move === CHILDREN) {
        return null;
      } else if (text.startsWith('[?', at)) {
        var not = text.charAt(at + 2) === '!';
        r = readPath(text, at + (not ? 3 : 2), v2);
        if (!r || text.charAt(r.at) !== ']') return null;
        if (not) r.steps[r.steps.length - 1].not = true;
        steps.push({ move: move || CHILDREN, steps: r.steps });
        at = r.at + 1;
        move = 0;
      } else {
        r = text.startsWith('[*]', at) ? { value: '*', at: at + 2 } : readKeys(text, at + 1, v2);
        if (!r) return null;
        steps.push({ move: move || CHILDREN, key: r.value });
        at = r.at + 1;
        move = 0;
      }
    }
    return move ? null : { steps: steps, at: at };
  };
  /** A query: its steps and what to do with the places it finds. Null when it cannot be read. */
  var readQuery = function (text) {
    try {
      var v2 = text.startsWith('v2:');
      if (v2) text = text.slice(3);
      var path = text && readPath(text, 0, v2);
      if (!path) return null;
      var query = { steps: path.steps, v2: v2, change: 'remove' };
      var rest = text.slice(path.at);
      if (!rest) return query;
      var m = /^(\+?=)(?:repl\((.+)\)$)?/.exec(rest);
      if (!trusted || !m) return null;
      query.change = m[1] === '+=' ? 'merge' : m[2] ? 'replace' : 'set';
      query.value = kept.parse(m[2] || rest.slice(m[1].length));
      if (query.change === 'replace') {
        query.regex =
          query.value.regex !== undefined
            ? new RegExp(query.value.regex, query.value.flags)
            : new RegExp(query.value.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      }
      return query;
    } catch (e) {
      return null;
    }
  };

  // ── Evaluation ────────────────────────────────────────────────────────────

  /** The object that holds the last key of a path, the key and the value; empty when the path breaks off. */
  var resolve = function (root, path) {
    if (!path.length) return { value: root };
    var owner = root;
    for (var i = 0; i < path.length - 1; i++) {
      owner = owner[path[i]];
      if (!(owner instanceof Object)) return {};
    }
    var key = path[path.length - 1];
    return { owner: owner, key: key, value: owner[key] };
  };
  var passes = function (step, owner, key) {
    if (owner === undefined || owner === null) return false;
    var value = owner[key];
    var there = value !== undefined || Object.prototype.hasOwnProperty.call(owner, key);
    if (step.op && !there) return false;
    var expected = !step.not;
    switch (step.op) {
      case '==':
        return (value === step.value) === expected;
      case '!=':
        return (value !== step.value) === expected;
      case '<':
        return value < step.value === expected;
      case '<=':
        return value <= step.value === expected;
      case '>':
        return value > step.value === expected;
      case '>=':
        return value >= step.value === expected;
      case '^=':
        return String(value).startsWith(step.value) === expected;
      case '$=':
        return String(value).endsWith(step.value) === expected;
      case '*=':
        return String(value).includes(step.value) === expected;
      case 're':
        return step.value.test(String(value));
    }
    return there === expected;
  };
  var keysOf = function (owner) {
    return Array.isArray(owner) ? Array.from(owner.keys()) : Object.keys(owner);
  };
  /** The keys of `owner` a step names. */
  var namedKeys = function (owner, key) {
    if (typeof owner !== 'object' || owner === null) return [];
    if (Array.isArray(key)) {
      return key.reduce(function (out, k) {
        return out.concat(namedKeys(owner, k));
      }, []);
    }
    if (typeof key === 'number') return Array.isArray(owner) ? [key >= 0 ? key : owner.length + key] : [];
    if (key === '*') return keysOf(owner);
    if (key instanceof RegExp) {
      return Object.keys(owner).filter(function (k) {
        return key.test(k);
      });
    }
    return [key];
  };
  /** Calls `visit(owner, key, path)` for what an object holds, at every depth when `deep`, until it returns false. */
  var walk = function (value, deep, visit) {
    var seen = new WeakSet();
    var go = function (owner, path) {
      var keys = typeof owner === 'object' && owner !== null ? keysOf(owner) : [];
      for (var i = 0; i < keys.length; i++) {
        var at = path.concat(keys[i]);
        if (visit(owner, keys[i], at) === false) return false;
        var next = owner[keys[i]];
        if (!deep || typeof next !== 'object' || next === null || seen.has(next)) continue;
        seen.add(next);
        if (go(next, at) === false) return false;
      }
    };
    go(value, []);
  };
  /** The paths from `root` that steps lead to, starting at `from` for a condition. */
  var find = function (query, root, steps, from) {
    var found = [];
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i];
      if (step.move === ROOT) found = [['$']];
      else if (step.move === CURRENT) {
        var here = resolve(root, from);
        if (step.op && here.owner === undefined) return [];
        if (!step.op || passes(step, here.owner, here.key)) found = [from];
      } else if (step.move === COUNT) {
        if (found.length < step.min || found.length > step.max) return [];
        found = [];
      } else found = follow(query, root, step, found);
    }
    return found;
  };
  var follow = function (query, root, step, from) {
    var out = [];
    var deep = step.move === DESCENDANTS;
    from.forEach(function (path) {
      var owner = resolve(root, path).value;
      if (owner === undefined) return;
      if (step.steps) {
        // A condition on an object tests the object itself, on an array each of its items.
        var each = query.v2 || deep || Array.isArray(owner);
        walk(owner, deep, function (_, __, below) {
          var at = each ? path.concat(below) : path;
          if (!find(query, root, step.steps, at).length) return true;
          out.push(at);
          return each;
        });
        return;
      }
      var take = function (value, below) {
        namedKeys(value, step.key).forEach(function (key) {
          if (passes(step, value, key)) out.push(path.concat(below, key));
        });
      };
      take(owner, []);
      if (deep) {
        walk(owner, true, function (holder, key, below) {
          take(holder[key], below);
        });
      }
    });
    return out;
  };
  var change = function (query, owner, key) {
    var value = query.value;
    var before = owner[key];
    if (query.change === 'remove') {
      if (Array.isArray(owner) && typeof key === 'number') owner.splice(key, 1);
      else delete owner[key];
    } else if (query.change === 'set') {
      owner[key] = typeof value === 'string' ? value.replace('${now}', String(Date.now())) : value;
    } else if (query.change === 'replace') {
      if (typeof before === 'string') owner[key] = before.replace(query.regex, value.replacement);
    } else if (value instanceof Object && before instanceof Object) {
      if (Array.isArray(before)) before.push.apply(before, Array.isArray(value) ? value : [value]);
      else Object.assign(before, value);
    }
  };
  /** The object after the change, which is made in place; undefined when the query finds nothing. */
  var edit = function (query, object) {
    var root = { $: object };
    var paths = find(query, root, query.steps, []);
    if (!paths.length) return undefined;
    for (var i = paths.length - 1; i >= 0; i--) {
      var place = resolve(root, paths[i]);
      if (place.owner !== undefined) change(query, place.owner, place.key);
    }
    return root.$ === undefined ? null : root.$;
  };
  var finds = function (query, object) {
    return find(query, { $: object }, query.steps, []).length > 0;
  };

  // ── Scriptlets ────────────────────────────────────────────────────────────

  var toRegex = function (text) {
    var m = /^\/(.+)\/([gimsu]*)$/.exec(text);
    return m ? new RegExp(m[1], m[2].replace('g', '')) : new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  };
  var optionsFrom = function (at) {
    var options = {};
    for (; at + 1 < args.length; at += 2) options[args[at]] = args[at + 1];
    return options;
  };

  var editArgument = function (path, position, query) {
    if (!path || isNaN(position)) return;
    kept.intercept(path, function (call) {
      var at = position < 0 ? call.args.length + position : position;
      var before = call.args[at];
      // Looked up in the original first: most objects do not match, and copies of large ones take time.
      if (at >= 0 && typeof before === 'object' && before !== null) {
        try {
          if (finds(query, before)) {
            var after = edit(query, kept.clone.call(window, before));
            if (after) {
              call.args = Array.from(call.args);
              call.args[at] = after;
            }
          }
        } catch (e) {
          /* An object that cannot be copied stays as it is. */
        }
      }
      return call.reflect();
    });
  };

  var editParsed = function (query, options) {
    var matches = options.matches ? toRegex(options.matches) : null;
    kept.intercept('JSON.parse', function (call) {
      var text = call.args[0];
      var object = call.reflect();
      if (typeof object !== 'object' || object === null) return object;
      if (matches && typeof text === 'string' && !matches.test(text)) return object;
      var after = edit(query, object);
      return after === undefined ? object : after;
    });
  };

  var editLines = function (query, options) {
    if (typeof XMLHttpRequest === 'undefined') return;
    var extract = options.jsonExtract ? new RegExp(options.jsonExtract) : /^(.*)$/;
    var editLine = function (line) {
      var m = extract.exec(line);
      if (!m || !m[1]) return line;
      try {
        var object = kept.parse(m[1]);
        var after = typeof object === 'object' && object !== null ? edit(query, object) : undefined;
        if (after === undefined) return line;
        var start = m.index + m[0].indexOf(m[1]);
        return line.slice(0, start) + kept.stringify(after) + line.slice(start + m[1].length);
      } catch (e) {
        return line;
      }
    };
    // `/graphql method:POST`: a bare word is the address; `!` turns a test round.
    var tests = (options.propsToMatch || '').split(/\s+/).filter(Boolean).map(function (word) {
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
          held.before = before;
          // Line ends are kept as they are.
          held.after = before.split(/(\r?\n)/).map(function (part, i) {
            return i % 2 ? part : editLine(part);
          }).join('');
        }
        return held.after;
      }
      get responseText() {
        // Read first: it throws when the page asked for another response type.
        var before = super.responseText;
        return requests.has(this) ? this.response : before;
      }
    };
  };

  var inbound = /edit-inbound-object$/.test(name);
  var query = readQuery(args[inbound ? 2 : 0] || '');
  if (!query) return;
  if (inbound) editArgument(args[0], parseInt(args[1], 10), query);
  else if (/jsonl-edit-xhr-response$/.test(name)) editLines(query, optionsFrom(1));
  else editParsed(query, optionsFrom(1));
}
