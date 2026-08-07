/**
 * Live smoke test for the AI SDK migration.
 *
 * Makes one real grading call and one real brief call **through the shipping
 * code paths** (`gradeAnswer`, `writeBrief` → `askForJson`), so the request
 * shape, the structured-output plumbing, the finish-reason mapping and the
 * usage accounting are all exercised against the actual API rather than a mock.
 *
 *   bun run scripts/smoke-llm.ts
 *
 * Bun loads `.env` automatically. Without `ANTHROPIC_API_KEY` the script says so
 * and exits 0 — it is a smoke test, not a gate.
 */

import { gradeAnswer, modelId } from "../src/server/llm";
import { generateEffort, generateModelId, writeBrief } from "../src/server/generate";
import type { TraceSpan } from "../src/server/telemetry";
import type { CardRegistry } from "../src/server/decks";

interface Observed {
  name: string;
  stopReason?: unknown;
  usage?: Record<string, number>;
  outputChars?: number;
  error?: string;
}

/**
 * A {@link TraceSpan} that records instead of exporting. The instrumentation
 * already carries the stop reason and the usage details, so listening to it is
 * how this script sees them without widening any public return type.
 */
function recorder(into: Observed[]): TraceSpan {
  const span: TraceSpan = {
    child: () => span,
    generation: (name, attributes) => {
      const entry: Observed = { name };
      into.push(entry);
      const self: TraceSpan = {
        child: () => self,
        generation: () => self,
        update: () => {},
        activate: (fn) => fn(),
        fail: (err) => {
          entry.error = err instanceof Error ? err.message : String(err);
        },
        end: (end) => {
          const metadata = (end?.metadata ?? {}) as Record<string, unknown>;
          if (metadata.stopReason !== undefined) entry.stopReason = metadata.stopReason;
          if (end?.usageDetails) entry.usage = end.usageDetails as Record<string, number>;
          if (typeof end?.output === "string") entry.outputChars = end.output.length;
        },
      };
      void attributes;
      return self;
    },
    update: () => {},
    fail: () => {},
    end: () => {},
    activate: (fn) => fn(),
  };
  return span;
}

function report(label: string, model: string, observed: Observed[]): void {
  console.log(`\n${label}`);
  console.log(`  model        ${model}`);
  for (const entry of observed) {
    console.log(`  observation  ${entry.name}`);
    console.log(`  stop reason  ${String(entry.stopReason ?? "(none)")}`);
    console.log(`  usage        ${JSON.stringify(entry.usage ?? {})}`);
    if (entry.outputChars !== undefined) {
      console.log(`  output       ${entry.outputChars} chars`);
    }
    if (entry.error) console.log(`  error        ${entry.error}`);
  }
}

async function main(): Promise<number> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) {
    console.log(
      "ANTHROPIC_API_KEY is not set — skipping the live smoke test. Add it to " +
        ".env at the project root to run it.",
    );
    return 0;
  }

  // 1. grade service: structured output against the raw GRADE_SCHEMA.
  const gradeObserved: Observed[] = [];
  const grade = await gradeAnswer({
    rubric: "The answer must say that water boils at 100 degrees Celsius at sea level.",
    enrich: false,
    answer: "It boils at 100C.",
    title: "Boiling point of water",
    trace: recorder(gradeObserved),
  });
  report("grade (src/server/llm.ts → gradeAnswer)", modelId(), gradeObserved);
  console.log(`  verdict      ${grade.verdict}`);
  console.log(`  feedback     ${grade.feedback.slice(0, 120)}`);

  // 2. generation pipeline: the brief writer, i.e. askForJson + effort.
  const briefObserved: Observed[] = [];
  const emptyRegistry = { all: () => [] } as unknown as CardRegistry;
  const brief = await writeBrief({
    userPrompt: "One tiny flashcard on what a JavaScript Promise is.",
    deckId: "_smoke",
    registry: emptyRegistry,
    trace: recorder(briefObserved),
  });
  report(
    `brief (src/server/generate.ts → askForJson, effort=${generateEffort()})`,
    generateModelId(),
    briefObserved,
  );
  console.log(`  title        ${brief.title}`);
  console.log(`  archetype    ${brief.archetype} / ${brief.scheduling}`);

  console.log("\nOK — both migrated paths returned usable results.");
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("\nFAILED");
    console.error(err);
    process.exit(1);
  });
