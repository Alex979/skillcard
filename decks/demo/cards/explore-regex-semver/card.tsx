import { useMemo, useState } from "react";
import { Button, CardShell, LlmStream, useCard, useLlm } from "@skillcard/kit";

interface Sample {
  text: string;
  /** True when a correct pattern should match this string. */
  want: boolean;
}

const SAMPLES: Sample[] = [
  { text: "v1.2.3", want: true },
  { text: "v0.0.1", want: true },
  { text: "v10.20.30", want: true },
  { text: "v2.0.0", want: true },
  { text: "1.2.3", want: false },
  { text: "v1.2", want: false },
  { text: "v1.2.3.4", want: false },
  { text: "va.b.c", want: false },
  { text: "release-v1.2.3", want: false },
];

const FEEDBACK_SYSTEM =
  "You are a terse, practical regex tutor inside a learning card. " +
  "Respond in at most 120 words of plain prose — no markdown headers, " +
  "no bullet lists. Never hand over a finished pattern the learner " +
  "could paste; point at the specific construct that is wrong or " +
  "missing and say why, so they can fix it themselves. If the pattern " +
  "already classifies everything correctly, say so and name one way it " +
  "is still fragile.";

const CHALLENGE_SYSTEM =
  "You are a terse regex tutor inside a learning card. Respond in at " +
  "most 90 words of plain prose — no markdown, no answers. Propose ONE " +
  "concrete extra constraint the learner should now handle, and give " +
  "two or three new example strings (some that should match, some that " +
  "should not) so they can test it by hand.";

interface Evaluation {
  /** The pattern compiled. False for an empty box as well as a syntax error. */
  valid: boolean;
  error: string | null;
  correct: number;
  /** What the pattern did to each sample, or `null` while there is no pattern. */
  got: (boolean | null)[];
}

function evaluate(source: string): Evaluation {
  let re: RegExp | null = null;
  let error: string | null = null;

  if (source.length > 0) {
    try {
      re = new RegExp(source);
    } catch (err) {
      error = (err as Error)?.message || String(err);
    }
  }

  let correct = 0;
  const got = SAMPLES.map((sample) => {
    if (!re) return null;
    try {
      const hit = re.test(sample.text);
      if (hit === sample.want) correct += 1;
      return hit;
    } catch {
      return null;
    }
  });

  return { valid: re !== null && error === null, error, correct, got };
}

/** Everything the tutor needs to answer without seeing the screen. */
function describeState(pattern: string, evaluation: Evaluation): string {
  const lines = [
    "The exercise: write a regex that matches these and only these.",
    "",
    "Samples:",
    ...SAMPLES.map(
      (s) => `  ${s.text}  (${s.want ? "should match" : "should NOT match"})`,
    ),
    "",
  ];

  if (pattern.length === 0) {
    lines.push("The learner has not written a pattern yet.");
    return lines.join("\n");
  }

  lines.push(`The learner's current pattern: /${pattern}/`);
  if (!evaluation.valid) {
    lines.push(`It does not compile: ${evaluation.error || "syntax error"}`);
    return lines.join("\n");
  }

  lines.push(
    `It classifies ${evaluation.correct} of ${SAMPLES.length} samples correctly. ` +
      "Per-sample results:",
  );
  SAMPLES.forEach((sample, i) => {
    const hit = evaluation.got[i];
    if (hit === null) return;
    const ok = hit === sample.want;
    lines.push(
      `    ${sample.text} — should ${sample.want ? "match" : "not match"}, ` +
        `pattern ${hit ? "matches" : "does not match"}${ok ? "" : "  <-- wrong"}`,
    );
  });
  return lines.join("\n");
}

/**
 * One sample string and what the current pattern did to it. The kit has no
 * component for this, so it is plain markup — styled off the `--sc-*` tokens,
 * which is the only palette a card is allowed to reach for.
 */
function SampleChip({ sample, ok }: { sample: Sample; ok: boolean | null }) {
  const accent =
    ok === null
      ? "var(--sc-border)"
      : ok
        ? "var(--sc-success)"
        : "var(--sc-danger)";
  return (
    <li
      className="sc-mono"
      style={{
        display: "flex",
        alignItems: "baseline",
        gap: 9,
        padding: "7px 11px",
        borderRadius: 9,
        border: `1px solid ${accent}`,
        background: "var(--sc-surface)",
        fontSize: 13,
      }}
    >
      <span
        aria-hidden="true"
        style={{ flex: "none", width: "1.1em", fontWeight: 700, color: accent }}
      >
        {ok === null ? "·" : ok ? "✓" : "✗"}
      </span>
      <span>{sample.text}</span>
      <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--sc-muted)" }}>
        {sample.want ? "should match" : "should not"}
      </span>
    </li>
  );
}

/**
 * The explorable archetype: a toy that answers back. There is no score and no
 * grade — `meta.scheduling` is `adhoc`, so `complete()` carries only what the
 * learner did (SPEC §3.5) — and the AI is an opinion on the current attempt,
 * streamed in through `useLlm` and rendered by `<LlmStream>`.
 */
export default function Card() {
  const { complete } = useCard();
  const llm = useLlm();
  const [pattern, setPattern] = useState("");
  const [title, setTitle] = useState("AI");
  const [turns, setTurns] = useState(0);

  const evaluation = useMemo(() => evaluate(pattern), [pattern]);

  function ask(heading: string, system: string) {
    setTitle(heading);
    setTurns(turns + 1);
    void llm.send({
      system,
      maxTokens: 400,
      messages: [{ role: "user", content: describeState(pattern, evaluation) }],
    });
  }

  const tally = !pattern
    ? { text: "Nothing entered yet.", colour: "var(--sc-muted)" }
    : evaluation.error
      ? { text: `Invalid regex: ${evaluation.error}`, colour: "var(--sc-danger)" }
      : evaluation.correct === SAMPLES.length
        ? {
            text: `All ${SAMPLES.length} samples classified correctly.`,
            colour: "var(--sc-success)",
          }
        : {
            text: `${evaluation.correct} / ${SAMPLES.length} samples classified correctly.`,
            colour: "var(--sc-danger)",
          };

  return (
    <CardShell
      wide
      title="Match version tags, and nothing else"
      subtitle={
        <>
          Write a regular expression that matches every ✓ sample and none of the
          ✗ ones. Patterns are run with <code>RegExp#test</code> — that is a
          search, not a full match, so anchor it yourself if you need to. No
          score here: poke at it, ask the AI what it thinks, and leave when you
          are done.
        </>
      }
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span className="sc-mono" style={{ color: "var(--sc-muted)" }}>
          /
        </span>
        <input
          type="text"
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          disabled={llm.streaming}
          spellCheck={false}
          autoComplete="off"
          autoFocus
          placeholder="write a pattern…"
          aria-label="Regular expression"
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: "var(--sc-font-mono)",
            fontSize: 15,
            padding: "11px 13px",
            borderRadius: "var(--sc-radius)",
            border: "1px solid var(--sc-border)",
            background: "var(--sc-surface)",
            color: "var(--sc-fg)",
          }}
        />
        <span className="sc-mono" style={{ color: "var(--sc-muted)" }}>
          /
        </span>
      </div>

      <p style={{ margin: 0, fontSize: 14, color: tally.colour }}>{tally.text}</p>

      <ul
        style={{
          listStyle: "none",
          margin: 0,
          padding: 0,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
          gap: 6,
        }}
      >
        {SAMPLES.map((sample, i) => {
          const hit = evaluation.got[i];
          return (
            <SampleChip
              key={sample.text}
              sample={sample}
              ok={hit === null ? null : hit === sample.want}
            />
          );
        })}
      </ul>

      <div className="sc-actions">
        {/* `llm.enabled` mirrors meta.llm.enabled: without it the host rejects
            the call, so the affordance is not offered at all. */}
        {llm.enabled && (
          <>
            <Button
              disabled={llm.streaming}
              onClick={() => ask("Feedback", FEEDBACK_SYSTEM)}
            >
              Ask the AI for feedback
            </Button>
            <Button
              disabled={llm.streaming}
              onClick={() => ask("Challenge", CHALLENGE_SYSTEM)}
            >
              Challenge me
            </Button>
          </>
        )}
        <Button
          variant="primary"
          onClick={() =>
            complete({
              detail:
                `Explored the regex; ${evaluation.correct}/${SAMPLES.length} ` +
                `samples matched, ${turns} AI turn(s)`,
              data: {
                pattern,
                correct: evaluation.correct,
                total: SAMPLES.length,
                aiTurns: turns,
              },
            })
          }
        >
          I&apos;m done
        </Button>
        {llm.streaming && <p className="sc-hint">Thinking…</p>}
      </div>

      <LlmStream state={llm} title={title} />
    </CardShell>
  );
}
