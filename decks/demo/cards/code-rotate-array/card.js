(() => {
  var __create = Object.create;
  var { getPrototypeOf: __getProtoOf, defineProperty: __defProp, getOwnPropertyNames: __getOwnPropNames } = Object;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  function __accessProp(key) {
    return this[key];
  }
  var __toESMCache_node, __toESMCache_esm, __toESM = (mod, isNodeMode, target) => {
    var canCache = mod != null && typeof mod === "object";
    if (canCache) {
      var cache = isNodeMode ? __toESMCache_node ??= /* @__PURE__ */ new WeakMap : __toESMCache_esm ??= /* @__PURE__ */ new WeakMap, cached = cache.get(mod);
      if (cached)
        return cached;
    }
    target = mod != null ? __create(__getProtoOf(mod)) : {};
    let to = isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: !0 }) : target;
    for (let key of __getOwnPropNames(mod))
      if (!__hasOwnProp.call(to, key))
        __defProp(to, key, {
          get: __accessProp.bind(mod, key),
          enumerable: !0
        });
    if (canCache)
      cache.set(mod, to);
    return to;
  };
  var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);
  var __returnValue = (v) => v;
  function __exportSetter(name, newValue) {
    this[name] = __returnValue.bind(null, newValue);
  }
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, {
        get: all[name],
        enumerable: !0,
        configurable: !0,
        set: __exportSetter.bind(all, name)
      });
  };

  // sc-module:react
  var require_react = __commonJS((exports, module) => {
    var m = globalThis.__SC_MODULES && globalThis.__SC_MODULES.react;
    if (!m)
      throw Error('The skillcard runtime did not provide "react" — the host must inject the vendor chunk before the card.');
    module.exports = m;
  });

  // sc-module:@skillcard/kit
  var require_kit = __commonJS((exports, module) => {
    var m = globalThis.__SC_MODULES && globalThis.__SC_MODULES["@skillcard/kit"];
    if (!m)
      throw Error('The skillcard runtime did not provide "@skillcard/kit" — the host must inject the vendor chunk before the card.');
    module.exports = m;
  });

  // sc-module:react/jsx-runtime
  var require_jsx_runtime = __commonJS((exports, module) => {
    var m = globalThis.__SC_MODULES && globalThis.__SC_MODULES["react/jsx-runtime"];
    if (!m)
      throw Error('The skillcard runtime did not provide "react/jsx-runtime" — the host must inject the vendor chunk before the card.');
    module.exports = m;
  });

  // /skillcard/card.tsx
  var exports_card = {};
  __export(exports_card, {
    default: () => Card
  });
  var import_react = __toESM(require_react(), 1), import_kit = __toESM(require_kit(), 1), jsx_runtime = __toESM(require_jsx_runtime(), 1), STARTER = `function rotate(nums, k) {
  // your code here
}
`, SOLUTION = `function rotate(nums, k) {
  const n = nums.length;
  if (n === 0) return [];
  const shift = k % n;
  return nums.slice(n - shift).concat(nums.slice(0, n - shift));
}`;
  function reference(nums, k) {
    let n = nums.length, out = Array(n);
    if (n === 0)
      return out;
    for (let i = 0;i < n; i++)
      out[(i + k % n) % n] = nums[i];
    return out;
  }
  function buildCases(rand) {
    let numbers = (n) => Array.from({ length: n }, () => import_kit.randInt(rand, 10, 99)), a = numbers(import_kit.randInt(rand, 5, 7)), b = numbers(import_kit.randInt(rand, 4, 7)), c = numbers(6);
    return [
      { nums: a, k: import_kit.randInt(rand, 1, a.length - 1) },
      { nums: b, k: 0 },
      { nums: c, k: import_kit.randInt(rand, c.length + 1, c.length * 2) },
      { nums: [], k: 3 }
    ].map(({ nums, k }) => ({
      args: [nums, k],
      expected: reference(nums, k),
      noMutate: !0
    }));
  }
  function Card() {
    let { complete, progress, rand } = import_kit.useCard(), [cases] = import_react.useState(() => buildCases(rand)), [summary, setSummary] = import_react.useState(null), [attempts, setAttempts] = import_react.useState(0), [passed, setPassed] = import_react.useState(!1), [revealed, setRevealed] = import_react.useState(!1), settled = passed || revealed;
    function onRun(run) {
      if (settled)
        return;
      setSummary(run), setAttempts(attempts + 1), setPassed(run.allPassed), progress(`ran tests, ${run.passed}/${run.total} passing`);
    }
    function finish() {
      complete({
        grade: !passed ? "again" : attempts === 1 && !revealed ? "easy" : "good",
        detail: passed ? `Passed ${cases.length}/${cases.length} tests in ${attempts} attempt(s)` : `Revealed the solution after ${attempts} attempt(s)`,
        data: {
          passed,
          attempts,
          revealed,
          runner: summary?.runner ?? "worker"
        }
      });
    }
    return /* @__PURE__ */ jsx_runtime.jsx(import_kit.CardShell, {
      wide: !0,
      title: "Rotate an array to the right",
      subtitle: /* @__PURE__ */ jsx_runtime.jsxs(jsx_runtime.Fragment, {
        children: [
          "Implement ",
          /* @__PURE__ */ jsx_runtime.jsx("code", {
            children: "rotate(nums, k)"
          }),
          ". It returns a ",
          /* @__PURE__ */ jsx_runtime.jsx("b", {
            children: "new"
          }),
          " array whose elements are those of ",
          /* @__PURE__ */ jsx_runtime.jsx("code", {
            children: "nums"
          }),
          " shifted ",
          /* @__PURE__ */ jsx_runtime.jsx("code", {
            children: "k"
          }),
          " ",
          "positions to the right, wrapping around. ",
          /* @__PURE__ */ jsx_runtime.jsx("code", {
            children: "k"
          }),
          " is a non-negative integer and may be larger than ",
          /* @__PURE__ */ jsx_runtime.jsx("code", {
            children: "nums.length"
          }),
          ".",
          " ",
          /* @__PURE__ */ jsx_runtime.jsx("code", {
            children: "nums"
          }),
          " must not be modified."
        ]
      }),
      children: /* @__PURE__ */ jsx_runtime.jsxs(import_kit.CodeRunner, {
        functionName: "rotate",
        starter: STARTER,
        solution: SOLUTION,
        cases,
        disabled: settled,
        onRun,
        onReveal: () => {
          if (!passed)
            setRevealed(!0);
        },
        onFatal: () => {
          if (!settled)
            setSummary(null);
        },
        children: [
          summary && !revealed && /* @__PURE__ */ jsx_runtime.jsx(import_kit.Feedback, {
            tone: summary.allPassed ? "right" : "wrong",
            title: null,
            children: !summary.allPassed ? "Not there yet — fix the failures above and run again." : attempts === 1 ? "All tests pass, first try." : `All tests pass after ${attempts} attempts.`
          }),
          settled && /* @__PURE__ */ jsx_runtime.jsx("div", {
            className: "sc-actions",
            children: /* @__PURE__ */ jsx_runtime.jsx(import_kit.Button, {
              variant: "primary",
              autoFocus: !0,
              onClick: finish,
              children: "Continue"
            })
          })
        ]
      })
    });
  }

  // ../../../../../skillcard/entry.ts
  globalThis.__SC_CARD = exports_card;
})();
