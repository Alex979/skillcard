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
  var import_react = __toESM(require_react(), 1), import_kit = __toESM(require_kit(), 1), jsx_runtime = __toESM(require_jsx_runtime(), 1), PROMPT = "Explain the Model-View-Controller pattern.", SUBTITLE = "Name the three parts, say what each is responsible for, and describe how they talk to each other. A few sentences is plenty.", DONT_KNOW = `(The learner pressed "I don't know" — do not grade; explain the ` + "correct answer as a teacher instead. Write the explanation straight to the learner, covering everything the rubric asks for, in a few short sentences.)";
  function Card() {
    let { complete, gradingEnabled } = import_kit.useCard(), teacher = import_kit.useGrade(), [teaching, setTeaching] = import_react.useState(!1), [answered, setAnswered] = import_react.useState(!1), [attempts, setAttempts] = import_react.useState(0);
    if (teaching)
      return /* @__PURE__ */ jsx_runtime.jsxs(import_kit.CardShell, {
        title: PROMPT,
        subtitle: SUBTITLE,
        children: [
          teacher.grading && /* @__PURE__ */ jsx_runtime.jsx("p", {
            className: "sc-hint",
            children: "Writing an explanation…"
          }),
          !teacher.grading && teacher.error !== null && /* @__PURE__ */ jsx_runtime.jsx(import_kit.Feedback, {
            tone: "wrong",
            title: "Explanation unavailable",
            children: `${teacher.error}

Continue when you are ready — this card will come back sooner.`
          }),
          !teacher.grading && teacher.error === null && /* @__PURE__ */ jsx_runtime.jsx(import_kit.Feedback, {
            tone: "close",
            title: "The answer",
            children: teacher.feedback || "No explanation came back."
          }),
          !teacher.grading && /* @__PURE__ */ jsx_runtime.jsx("div", {
            className: "sc-actions",
            children: /* @__PURE__ */ jsx_runtime.jsx(import_kit.Button, {
              variant: "primary",
              autoFocus: !0,
              onClick: () => complete({
                grade: "again",
                detail: "Didn't know → again",
                data: {
                  dontKnow: !0,
                  verdict: null,
                  grade: "again",
                  overridden: !1,
                  attempts,
                  answer: ""
                }
              }),
              children: "Continue"
            })
          })
        ]
      });
    return /* @__PURE__ */ jsx_runtime.jsxs(import_kit.CardShell, {
      title: PROMPT,
      subtitle: SUBTITLE,
      children: [
        /* @__PURE__ */ jsx_runtime.jsx(import_kit.FreeResponse, {
          submitLabel: "Submit for grading",
          placeholder: "Write your answer…",
          showGradeOverride: !0,
          allowRetry: !0,
          onSubmittedChange: (submitted) => {
            if (setAnswered(submitted), submitted)
              setAttempts((n) => n + 1);
          },
          onDone: ({ grade, verdict, answer, attempts: tries, overridden }) => complete({
            grade: grade ?? "hard",
            detail: `${verdict ? `Graded ${verdict}` : "Grader unavailable"} → ${grade ?? "hard"}`,
            data: {
              verdict,
              grade: grade ?? "hard",
              dontKnow: !1,
              overridden,
              attempts: tries,
              answer
            }
          })
        }),
        gradingEnabled && !answered && /* @__PURE__ */ jsx_runtime.jsxs("div", {
          className: "sc-actions",
          children: [
            /* @__PURE__ */ jsx_runtime.jsx(import_kit.Button, {
              onClick: () => {
                setTeaching(!0), teacher.submit(DONT_KNOW);
              },
              children: "I don’t know"
            }),
            /* @__PURE__ */ jsx_runtime.jsx("p", {
              className: "sc-hint",
              children: "Skips grading and explains the answer."
            })
          ]
        })
      ]
    });
  }

  // ../../../../../skillcard/entry.ts
  globalThis.__SC_CARD = exports_card;
})();
