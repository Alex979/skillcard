import { describe, expect, test } from "bun:test";
import { traced, tracingEnabled } from "./telemetry";

/**
 * These run with tracing off, which is the configuration every test and every
 * unconfigured deploy uses. That makes the disabled path the one that must not
 * change behaviour: {@link traced} has to be transparent — same return value,
 * same exception, same timing — or turning tracing on and off would change what
 * the app does.
 *
 * What the spans themselves look like is not asserted here. `@ai-sdk/otel`
 * produces them and its output belongs to the SDK, not to this app.
 */
describe("traced (tracing disabled)", () => {
  test("tracing is off without LOGFIRE_TOKEN", () => {
    expect(tracingEnabled()).toBe(false);
  });

  test("returns a synchronous callback's value unchanged", () => {
    expect(traced("sync", { a: 1 }, () => 42)).toBe(42);
  });

  test("returns an async callback's value unchanged", async () => {
    await expect(traced("async", {}, async () => "done")).resolves.toBe("done");
  });

  test("re-throws a synchronous error unchanged", () => {
    const boom = new Error("boom");
    expect(() =>
      traced("throws", {}, () => {
        throw boom;
      }),
    ).toThrow(boom);
  });

  test("re-throws an async rejection unchanged", async () => {
    const boom = new Error("async boom");
    await expect(
      traced("rejects", {}, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  test("record is safe to call and does not disturb the result", () => {
    const result = traced("records", {}, (record) => {
      record({ stopReason: "end_turn" });
      record({ nested: { deep: [1, 2, 3] } });
      return "unaffected";
    });
    expect(result).toBe("unaffected");
  });

  test("the callback runs exactly once", () => {
    let calls = 0;
    traced("once", {}, () => {
      calls += 1;
    });
    expect(calls).toBe(1);
  });

  test("a throwing callback still runs exactly once", () => {
    // `logfire.span` re-throws whatever the callback threw, so a catch around it
    // cannot tell a tracer failure from the work failing. Getting that wrong ran
    // the work a second time on every error — a duplicate API call per failure.
    let calls = 0;
    expect(() =>
      traced("throws-once", {}, () => {
        calls += 1;
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(calls).toBe(1);
  });
});
