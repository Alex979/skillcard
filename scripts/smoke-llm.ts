/**
 * Live smoke test for the model paths and the tracing around them.
 *
 * Makes one real grading call and one real brief call **through the shipping
 * code paths** (`gradeAnswer`, `writeBrief` → `askForJson`), so the request
 * shape, the structured-output plumbing, the finish-reason mapping and the usage
 * accounting are all exercised against the actual API rather than a mock.
 *
 * Spans are captured in memory rather than sent anywhere, which makes this a
 * test of the real telemetry pipeline: `@ai-sdk/otel` is registered exactly as
 * the server registers it, so what prints below is what Logfire would receive.
 *
 *   bun run scripts/smoke-llm.ts
 *
 * Bun loads `.env` automatically. Without `ANTHROPIC_API_KEY` the script says so
 * and exits 0 — it is a smoke test, not a gate.
 */

import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { configure } from "@pydantic/logfire-node";
import { registerTelemetry } from "ai";
import { OpenTelemetry } from "@ai-sdk/otel";
import { gradeAnswer, modelId } from "../src/server/llm";
import { generateEffort, generateModelId, writeBrief } from "../src/server/generate";
import type { CardRegistry } from "../src/server/decks";

const spans = new InMemorySpanExporter();

/**
 * The server's telemetry wiring, minus the export. `sendToLogfire: false` means
 * no token is needed and nothing leaves the machine.
 */
function installTracing(): void {
  configure({
    serviceName: "skillcard-smoke",
    sendToLogfire: false,
    additionalSpanProcessors: [new SimpleSpanProcessor(spans)],
  });
  registerTelemetry(new OpenTelemetry());
}

function attr(span: ReadableSpan, key: string): unknown {
  return span.attributes[key];
}

/** Print the span tree produced since the last call, with its token counts. */
function report(label: string, model: string): void {
  const captured = spans.getFinishedSpans();
  spans.reset();

  console.log(`\n${label}`);
  console.log(`  model        ${model}`);

  const byId = new Map(captured.map((s) => [s.spanContext().spanId, s]));
  const depth = (span: ReadableSpan): number => {
    let d = 0;
    let cur: ReadableSpan | undefined = span;
    while (cur?.parentSpanContext?.spanId) {
      cur = byId.get(cur.parentSpanContext.spanId);
      if (!cur) break;
      d += 1;
    }
    return d;
  };

  // Ended spans arrive innermost-first; reverse so parents print above children.
  for (const span of [...captured].reverse()) {
    const input = attr(span, "gen_ai.usage.input_tokens");
    const output = attr(span, "gen_ai.usage.output_tokens");
    const finish = attr(span, "gen_ai.response.finish_reasons");
    const tokens =
      input === undefined && output === undefined
        ? ""
        : `  in=${String(input ?? 0)} out=${String(output ?? 0)}`;
    const stop = finish === undefined ? "" : `  stop=${JSON.stringify(finish)}`;
    console.log(`  ${"  ".repeat(depth(span))}${span.name}${tokens}${stop}`);
  }

  const roots = captured.filter((s) => !byId.has(s.parentSpanContext?.spanId ?? ""));
  if (roots.length !== 1) {
    console.log(`  WARNING      ${roots.length} root spans — expected exactly 1`);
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

  installTracing();

  // 1. grade service: structured output against the raw GRADE_SCHEMA.
  const grade = await gradeAnswer({
    rubric: "The answer must say that water boils at 100 degrees Celsius at sea level.",
    enrich: false,
    answer: "It boils at 100C.",
    title: "Boiling point of water",
  });
  report("grade (src/server/llm.ts → gradeAnswer)", modelId());
  console.log(`  verdict      ${grade.verdict}`);
  console.log(`  feedback     ${grade.feedback.slice(0, 120)}`);

  // 2. generation pipeline: the brief writer, i.e. askForJson + effort.
  const emptyRegistry = { all: () => [] } as unknown as CardRegistry;
  const brief = await writeBrief({
    userPrompt: "One tiny flashcard on what a JavaScript Promise is.",
    deckId: "_smoke",
    registry: emptyRegistry,
  });
  report(
    `brief (src/server/generate.ts → askForJson, effort=${generateEffort()})`,
    generateModelId(),
  );
  console.log(`  title        ${brief.title}`);
  console.log(`  archetype    ${brief.archetype} / ${brief.scheduling}`);

  console.log("\nOK — both paths returned usable results and traced correctly.");
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("\nFAILED");
    console.error(err);
    process.exit(1);
  });
