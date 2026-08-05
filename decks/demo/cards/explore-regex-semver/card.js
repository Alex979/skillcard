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
  var import_react = __toESM(require_react(), 1), import_kit = __toESM(require_kit(), 1), jsx_runtime = __toESM(require_jsx_runtime(), 1), SAMPLES = [
    { text: "v1.2.3", want: !0 },
    { text: "v0.0.1", want: !0 },
    { text: "v10.20.30", want: !0 },
    { text: "v2.0.0", want: !0 },
    { text: "1.2.3", want: !1 },
    { text: "v1.2", want: !1 },
    { text: "v1.2.3.4", want: !1 },
    { text: "va.b.c", want: !1 },
    { text: "release-v1.2.3", want: !1 }
  ], FEEDBACK_SYSTEM = "You are a terse, practical regex tutor inside a learning card. " + "Respond in at most 120 words of plain prose — no markdown headers, " + "no bullet lists. Never hand over a finished pattern the learner could paste; point at the specific construct that is wrong or missing and say why, so they can fix it themselves. If the pattern already classifies everything correctly, say so and name one way it is still fragile.", CHALLENGE_SYSTEM = "You are a terse regex tutor inside a learning card. Respond in at " + "most 90 words of plain prose — no markdown, no answers. Propose ONE " + "concrete extra constraint the learner should now handle, and give two or three new example strings (some that should match, some that should not) so they can test it by hand.";
  function evaluate(source) {
    let re = null, error = null;
    if (source.length > 0)
      try {
        re = new RegExp(source);
      } catch (err) {
        error = err?.message || String(err);
      }
    let correct = 0, got = SAMPLES.map((sample) => {
      if (!re)
        return null;
      try {
        let hit = re.test(sample.text);
        if (hit === sample.want)
          correct += 1;
        return hit;
      } catch {
        return null;
      }
    });
    return { valid: re !== null && error === null, error, correct, got };
  }
  function describeState(pattern, evaluation) {
    let lines = [
      "The exercise: write a regex that matches these and only these.",
      "",
      "Samples:",
      ...SAMPLES.map((s) => `  ${s.text}  (${s.want ? "should match" : "should NOT match"})`),
      ""
    ];
    if (pattern.length === 0)
      return lines.push("The learner has not written a pattern yet."), lines.join(`
`);
    if (lines.push(`The learner's current pattern: /${pattern}/`), !evaluation.valid)
      return lines.push(`It does not compile: ${evaluation.error || "syntax error"}`), lines.join(`
`);
    return lines.push(`It classifies ${evaluation.correct} of ${SAMPLES.length} samples correctly. Per-sample results:`), SAMPLES.forEach((sample, i) => {
      let hit = evaluation.got[i];
      if (hit === null)
        return;
      let ok = hit === sample.want;
      lines.push(`    ${sample.text} — should ${sample.want ? "match" : "not match"}, pattern ${hit ? "matches" : "does not match"}${ok ? "" : "  <-- wrong"}`);
    }), lines.join(`
`);
  }
  function SampleChip({ sample, ok }) {
    let accent = ok === null ? "var(--sc-border)" : ok ? "var(--sc-success)" : "var(--sc-danger)";
    return /* @__PURE__ */ jsx_runtime.jsxs("li", {
      className: "sc-mono",
      style: {
        display: "flex",
        alignItems: "baseline",
        gap: 9,
        padding: "7px 11px",
        borderRadius: 9,
        border: `1px solid ${accent}`,
        background: "var(--sc-surface)",
        fontSize: 13
      },
      children: [
        /* @__PURE__ */ jsx_runtime.jsx("span", {
          "aria-hidden": "true",
          style: { flex: "none", width: "1.1em", fontWeight: 700, color: accent },
          children: ok === null ? "·" : ok ? "✓" : "✗"
        }),
        /* @__PURE__ */ jsx_runtime.jsx("span", {
          children: sample.text
        }),
        /* @__PURE__ */ jsx_runtime.jsx("span", {
          style: { marginLeft: "auto", fontSize: 11, color: "var(--sc-muted)" },
          children: sample.want ? "should match" : "should not"
        })
      ]
    });
  }
  function Card() {
    let { complete } = import_kit.useCard(), llm = import_kit.useLlm(), [pattern, setPattern] = import_react.useState(""), [title, setTitle] = import_react.useState("AI"), [turns, setTurns] = import_react.useState(0), evaluation = import_react.useMemo(() => evaluate(pattern), [pattern]);
    function ask(heading, system) {
      setTitle(heading), setTurns(turns + 1), llm.send({
        system,
        maxTokens: 400,
        messages: [{ role: "user", content: describeState(pattern, evaluation) }]
      });
    }
    let tally = !pattern ? { text: "Nothing entered yet.", colour: "var(--sc-muted)" } : evaluation.error ? { text: `Invalid regex: ${evaluation.error}`, colour: "var(--sc-danger)" } : evaluation.correct === SAMPLES.length ? {
      text: `All ${SAMPLES.length} samples classified correctly.`,
      colour: "var(--sc-success)"
    } : {
      text: `${evaluation.correct} / ${SAMPLES.length} samples classified correctly.`,
      colour: "var(--sc-danger)"
    };
    return /* @__PURE__ */ jsx_runtime.jsxs(import_kit.CardShell, {
      wide: !0,
      title: "Match version tags, and nothing else",
      subtitle: /* @__PURE__ */ jsx_runtime.jsxs(jsx_runtime.Fragment, {
        children: [
          "Write a regular expression that matches every ✓ sample and none of the ✗ ones. Patterns are run with ",
          /* @__PURE__ */ jsx_runtime.jsx("code", {
            children: "RegExp#test"
          }),
          " — that is a search, not a full match, so anchor it yourself if you need to. No score here: poke at it, ask the AI what it thinks, and leave when you are done."
        ]
      }),
      children: [
        /* @__PURE__ */ jsx_runtime.jsxs("div", {
          style: { display: "flex", alignItems: "center", gap: 8 },
          children: [
            /* @__PURE__ */ jsx_runtime.jsx("span", {
              className: "sc-mono",
              style: { color: "var(--sc-muted)" },
              children: "/"
            }),
            /* @__PURE__ */ jsx_runtime.jsx("input", {
              type: "text",
              value: pattern,
              onChange: (e) => setPattern(e.target.value),
              disabled: llm.streaming,
              spellCheck: !1,
              autoComplete: "off",
              autoFocus: !0,
              placeholder: "write a pattern…",
              "aria-label": "Regular expression",
              style: {
                flex: 1,
                minWidth: 0,
                fontFamily: "var(--sc-font-mono)",
                fontSize: 15,
                padding: "11px 13px",
                borderRadius: "var(--sc-radius)",
                border: "1px solid var(--sc-border)",
                background: "var(--sc-surface)",
                color: "var(--sc-fg)"
              }
            }),
            /* @__PURE__ */ jsx_runtime.jsx("span", {
              className: "sc-mono",
              style: { color: "var(--sc-muted)" },
              children: "/"
            })
          ]
        }),
        /* @__PURE__ */ jsx_runtime.jsx("p", {
          style: { margin: 0, fontSize: 14, color: tally.colour },
          children: tally.text
        }),
        /* @__PURE__ */ jsx_runtime.jsx("ul", {
          style: {
            listStyle: "none",
            margin: 0,
            padding: 0,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
            gap: 6
          },
          children: SAMPLES.map((sample, i) => {
            let hit = evaluation.got[i];
            return /* @__PURE__ */ jsx_runtime.jsx(SampleChip, {
              sample,
              ok: hit === null ? null : hit === sample.want
            }, sample.text);
          })
        }),
        /* @__PURE__ */ jsx_runtime.jsxs("div", {
          className: "sc-actions",
          children: [
            llm.enabled && /* @__PURE__ */ jsx_runtime.jsxs(jsx_runtime.Fragment, {
              children: [
                /* @__PURE__ */ jsx_runtime.jsx(import_kit.Button, {
                  disabled: llm.streaming,
                  onClick: () => ask("Feedback", FEEDBACK_SYSTEM),
                  children: "Ask the AI for feedback"
                }),
                /* @__PURE__ */ jsx_runtime.jsx(import_kit.Button, {
                  disabled: llm.streaming,
                  onClick: () => ask("Challenge", CHALLENGE_SYSTEM),
                  children: "Challenge me"
                })
              ]
            }),
            /* @__PURE__ */ jsx_runtime.jsx(import_kit.Button, {
              variant: "primary",
              onClick: () => complete({
                detail: `Explored the regex; ${evaluation.correct}/${SAMPLES.length} samples matched, ${turns} AI turn(s)`,
                data: {
                  pattern,
                  correct: evaluation.correct,
                  total: SAMPLES.length,
                  aiTurns: turns
                }
              }),
              children: "I'm done"
            }),
            llm.streaming && /* @__PURE__ */ jsx_runtime.jsx("p", {
              className: "sc-hint",
              children: "Thinking…"
            })
          ]
        }),
        /* @__PURE__ */ jsx_runtime.jsx(import_kit.LlmStream, {
          state: llm,
          title
        })
      ]
    });
  }

  // ../../../../../skillcard/entry.ts
  globalThis.__SC_CARD = exports_card;
})();
