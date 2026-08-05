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
  var import_react = __toESM(require_react(), 1), import_kit = __toESM(require_kit(), 1), jsx_runtime = __toESM(require_jsx_runtime(), 1), OPTIONS = [
    {
      id: "401",
      code: "401",
      name: "Unauthorized",
      note: "401 means the request lacked valid authentication — the client should authenticate and retry."
    },
    {
      id: "403",
      code: "403",
      name: "Forbidden",
      correct: !0,
      note: "403 Forbidden: the server understood the request and knows who you are, but refuses to authorize it. Re-authenticating will not help."
    },
    {
      id: "404",
      code: "404",
      name: "Not Found",
      note: "404 says the resource does not exist. It is sometimes used in place of 403 to avoid leaking existence, but that is a deliberate disclosure choice, not the plain answer."
    },
    {
      id: "405",
      code: "405",
      name: "Method Not Allowed",
      note: "405 is about the HTTP method not being supported for that resource, not about permissions."
    }
  ];
  function Card() {
    let { complete, rand } = import_kit.useCard(), [options] = import_react.useState(() => import_kit.shuffle(rand, OPTIONS)), [pickedId, setPickedId] = import_react.useState(null), picked = options.find((option) => option.id === pickedId) ?? null, correct = picked?.correct === !0;
    return /* @__PURE__ */ jsx_runtime.jsxs(import_kit.CardShell, {
      title: "A request arrives with valid credentials, but the user is not permitted to perform the action. Which status code should the server return?",
      children: [
        /* @__PURE__ */ jsx_runtime.jsx(import_kit.ChoiceGroup, {
          choices: options.map((option) => ({
            id: option.id,
            correct: option.correct,
            label: /* @__PURE__ */ jsx_runtime.jsxs(jsx_runtime.Fragment, {
              children: [
                /* @__PURE__ */ jsx_runtime.jsx("code", {
                  className: "sc-mono",
                  children: option.code
                }),
                " ",
                option.name
              ]
            })
          })),
          value: pickedId,
          revealed: picked !== null,
          onPick: setPickedId
        }),
        picked === null ? /* @__PURE__ */ jsx_runtime.jsx("p", {
          className: "sc-hint",
          children: "Keys: 1–4"
        }) : /* @__PURE__ */ jsx_runtime.jsxs(jsx_runtime.Fragment, {
          children: [
            /* @__PURE__ */ jsx_runtime.jsx(import_kit.Feedback, {
              tone: correct ? "right" : "wrong",
              children: correct ? picked.note : `${picked.note} The answer is 403 Forbidden.`
            }),
            /* @__PURE__ */ jsx_runtime.jsxs("div", {
              className: "sc-actions",
              children: [
                /* @__PURE__ */ jsx_runtime.jsx(import_kit.Button, {
                  variant: "primary",
                  autoFocus: !0,
                  onClick: () => complete({
                    grade: correct ? "good" : "again",
                    detail: `Picked ${picked.code} ${picked.name}`,
                    data: { picked: picked.id, correct }
                  }),
                  children: "Continue"
                }),
                /* @__PURE__ */ jsx_runtime.jsx("p", {
                  className: "sc-hint",
                  children: "Enter to continue"
                })
              ]
            })
          ]
        })
      ]
    });
  }

  // ../../../../../skillcard/entry.ts
  globalThis.__SC_CARD = exports_card;
})();
