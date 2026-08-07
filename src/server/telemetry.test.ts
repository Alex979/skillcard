import { describe, expect, test } from "bun:test";
import { toAttributes, usageDetails } from "./telemetry";

/**
 * {@link toAttributes} is the single place app-shaped attributes become
 * span-shaped ones, which makes it the single place a naming mistake turns into
 * a wrong number in the backend. The usage rule below is the one that actually
 * broke: see the comment on the usage branch in `telemetry.ts`.
 */
describe("toAttributes", () => {
  const usage = usageDetails({
    inputTokens: 2190,
    outputTokens: 4920,
    inputTokenDetails: { cacheReadTokens: 400, cacheWriteTokens: 100 },
  });

  test("token counts never use the gen_ai.usage.* names", () => {
    const attrs = toAttributes({ usageDetails: usage });

    // Logfire aggregates `gen_ai.usage.*` across a span's whole subtree, and
    // every observation that wraps a model call now has an `@ai-sdk/otel` span
    // inside it reporting the same call. Emitting these names here made a parent
    // count the same tokens twice and report exactly double the cost.
    const aggregated = Object.keys(attrs).filter((key) =>
      key.startsWith("gen_ai.usage."),
    );
    expect(aggregated).toEqual([]);
  });

  test("token counts are still recorded, under the private prefix", () => {
    const attrs = toAttributes({ usageDetails: usage });

    expect(attrs["skillcard.usage.input"]).toBe(usage.input);
    expect(attrs["skillcard.usage.output"]).toBe(usage.output);
    expect(attrs["skillcard.usage.total"]).toBe(usage.total);
    expect(attrs["skillcard.usage.cache_read_input_tokens"]).toBe(400);
    expect(attrs["skillcard.usage.cache_creation_input_tokens"]).toBe(100);
  });

  test("a generation is not tagged as a model call itself", () => {
    // The nested `chat` span from `@ai-sdk/otel` is the model call; a wrapper
    // claiming the operation too renders as a second, token-less LLM call.
    expect(toAttributes({ model: "claude-opus-5" })["gen_ai.operation.name"]).toBe(
      undefined,
    );
  });

  test("request parameters use the semantic-convention names", () => {
    const attrs = toAttributes({
      model: "claude-opus-5",
      modelParameters: { maxTokens: 16000, effort: "medium" },
    });

    expect(attrs["gen_ai.request.model"]).toBe("claude-opus-5");
    expect(attrs["gen_ai.request.max_tokens"]).toBe(16000);
    expect(attrs.effort).toBe("medium");
  });

  test("metadata is flattened but can never shadow a reserved key", () => {
    const attrs = toAttributes({
      input: "real input",
      output: "real output",
      metadata: { stopReason: "end_turn", input: "spoofed", output: "spoofed" },
    });

    expect(attrs.stopReason).toBe("end_turn");
    expect(attrs.input).toBe("real input");
    expect(attrs.output).toBe("real output");
  });

  test("levels map to Logfire severity numbers", () => {
    expect(toAttributes({ level: "WARNING" })["logfire.level_num"]).toBe(13);
    expect(toAttributes({ level: "ERROR" })["logfire.level_num"]).toBe(17);
    expect(toAttributes({})["logfire.level_num"]).toBe(undefined);
  });

  test("an oversized string field is clipped rather than exported whole", () => {
    const attrs = toAttributes({ output: "x".repeat(250_000) });

    expect((attrs.output as string).length).toBeLessThan(120_000);
    expect(attrs.output).toContain("truncated");
  });
});
