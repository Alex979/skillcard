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
  var import_react = __toESM(require_react(), 1), import_kit = __toESM(require_kit(), 1), jsx_runtime = __toESM(require_jsx_runtime(), 1);
  function Card() {
    let { complete } = import_kit.useCard(), [revealed, setRevealed] = import_react.useState(!1);
    return /* @__PURE__ */ jsx_runtime.jsxs(import_kit.CardShell, {
      title: "What is the time complexity of binary search, and what must be true of the input for it to be correct?",
      children: [
        /* @__PURE__ */ jsx_runtime.jsxs(import_kit.RevealPanel, {
          revealed,
          onReveal: () => setRevealed(!0),
          children: [
            /* @__PURE__ */ jsx_runtime.jsxs("p", {
              style: { margin: 0 },
              children: [
                /* @__PURE__ */ jsx_runtime.jsx("strong", {
                  children: "O(log n)"
                }),
                " — each comparison halves the search space."
              ]
            }),
            /* @__PURE__ */ jsx_runtime.jsxs("ul", {
              style: { margin: "10px 0 0", paddingLeft: 20 },
              children: [
                /* @__PURE__ */ jsx_runtime.jsxs("li", {
                  style: { margin: "4px 0" },
                  children: [
                    "The sequence must be ",
                    /* @__PURE__ */ jsx_runtime.jsx("em", {
                      children: "sorted"
                    }),
                    " by the key being searched."
                  ]
                }),
                /* @__PURE__ */ jsx_runtime.jsxs("li", {
                  style: { margin: "4px 0" },
                  children: [
                    "It needs ",
                    /* @__PURE__ */ jsx_runtime.jsx("em", {
                      children: "random access"
                    }),
                    " (",
                    /* @__PURE__ */ jsx_runtime.jsx("code", {
                      className: "sc-mono",
                      children: "O(1)"
                    }),
                    " ",
                    "indexing), so it works on arrays but not on a linked list."
                  ]
                }),
                /* @__PURE__ */ jsx_runtime.jsxs("li", {
                  style: { margin: "4px 0" },
                  children: [
                    "Space is ",
                    /* @__PURE__ */ jsx_runtime.jsx("code", {
                      className: "sc-mono",
                      children: "O(1)"
                    }),
                    " iteratively,",
                    " ",
                    /* @__PURE__ */ jsx_runtime.jsx("code", {
                      className: "sc-mono",
                      children: "O(log n)"
                    }),
                    " recursively."
                  ]
                })
              ]
            })
          ]
        }),
        revealed && /* @__PURE__ */ jsx_runtime.jsxs(jsx_runtime.Fragment, {
          children: [
            /* @__PURE__ */ jsx_runtime.jsx(import_kit.SelfGrade, {
              onGrade: (grade) => complete({ grade, detail: `Self-graded: ${grade}` })
            }),
            /* @__PURE__ */ jsx_runtime.jsx("p", {
              className: "sc-hint",
              children: "Keys: 1–4"
            })
          ]
        })
      ]
    });
  }

  // ../../../../../skillcard/entry.ts
  globalThis.__SC_CARD = exports_card;
})();
