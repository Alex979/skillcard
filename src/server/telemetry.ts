import {
  context as otelContext,
  trace as otelTrace,
  SpanStatusCode,
  type Span,
} from "@opentelemetry/api";

/**
 * OpenTelemetry tracing for every LLM path in the app (generation pipeline,
 * `llm` and `grade` services), exported to Pydantic Logfire.
 *
 * Two layers meet here:
 *
 * - **The AI SDK's own telemetry.** `@ai-sdk/otel` is registered once in
 *   {@link initTelemetry} and emits GenAI-semantic-convention spans for every
 *   model call the SDK makes: `invoke_agent` for the operation, `chat` per
 *   step, `execute_tool` per tool execution — with token usage, finish reasons,
 *   reasoning, and tool arguments/results. Nothing in this app has to describe a
 *   model call to get that; it comes from registering the integration.
 * - **This module's spans**, which describe the *pipeline* — the stages, the
 *   per-card builds, the request that wraps them. The AI SDK knows nothing about
 *   those, so they are still built by hand.
 *
 * Four rules shape this module:
 *
 * 1. **Off unless configured.** Without `LOGFIRE_TOKEN` nothing is imported, no
 *    OpenTelemetry provider is registered, and every call here hits a shared
 *    no-op object. The SDKs are loaded with a dynamic `import()` from
 *    {@link initTelemetry} precisely so the disabled path never pays for parsing
 *    them.
 * 2. **Telemetry cannot break a request.** Every call into the SDK is wrapped; a
 *    throw inside tracing degrades to "no trace", never to a failed API
 *    response. Export is batched and asynchronous — nothing here is awaited on a
 *    request path.
 * 3. **No implicit context.** Observations are created explicitly as children of
 *    the object they belong to and handed down as arguments, rather than read
 *    from an ambient OpenTelemetry context. Traces here span SSE handlers and
 *    `Promise.all` fan-outs, where ambient context is exactly what goes wrong.
 *    Logfire's `startSpan` takes a `parentSpan`, so this survives.
 * 4. **Ambient context only where the AI SDK needs it.** Rule 3 has exactly one
 *    exception: `@ai-sdk/otel` has no way to be handed a parent — it reads the
 *    active OTel context. {@link TraceSpan.activate} opens that context around a
 *    single model call and closes it again, so the SDK's spans land under the
 *    right observation without ambient context leaking anywhere else.
 *
 * The wrapper interface is deliberately tiny (`child` / `generation` / `update`
 * / `fail` / `end` / `activate`) so instrumented code reads the same whether
 * tracing is on or off.
 */

/** Guard against a pathological payload turning into a multi-MB span. */
const MAX_FIELD_CHARS = 100_000;

/**
 * Logfire severity numbers (`logfire.level_num`). Only the two this app sets are
 * listed; the full scale is trace=1, debug=5, info=9, notice=10, warning=13,
 * error=17, fatal=21.
 */
const LEVEL = { WARNING: 13, ERROR: 17 } as const;

/**
 * What an observation can record. Deliberately vendor-neutral: these names are
 * the app's, and {@link toAttributes} is the single place that decides how they
 * land on a span. Swapping backends is a change to that function, not to the
 * ~30 call sites that build these objects.
 */
export interface TraceAttributes {
  /** What went in — a prompt, a message array, a tool's arguments. */
  input?: unknown;
  /** What came out. */
  output?: unknown;
  /** Model id, when this observation is a model call. */
  model?: string;
  /** Request knobs (`maxTokens`, `effort`). */
  modelParameters?: Record<string, unknown>;
  /** Anything else worth filtering on. Flattened onto the span — see below. */
  metadata?: Record<string, unknown>;
  /** Token counts from {@link usageDetails}. */
  usageDetails?: Record<string, number>;
  /** Raises the span's Logfire level. */
  level?: "WARNING" | "ERROR";
  /** Why it failed, when `level` is ERROR. */
  statusMessage?: string;
}

export interface TraceSpan {
  /** A nested span for a unit of work (a stage, a per-card build). */
  child(name: string, attributes?: TraceAttributes): TraceSpan;
  /** A nested observation for one model call. */
  generation(name: string, attributes?: TraceAttributes): TraceSpan;
  update(attributes: TraceAttributes): void;
  /** Mark this observation as failed and record the message. */
  fail(err: unknown): void;
  end(attributes?: TraceAttributes): void;
  /**
   * Run `fn` with this span as the *active* OpenTelemetry span, so spans created
   * without an explicit parent — everything `@ai-sdk/otel` emits — nest under
   * it. Wrap the model call itself; the AI SDK captures the context when the
   * call starts and re-enters it for each step and tool execution, so the whole
   * loop lands in the right place even though the stream is consumed later.
   */
  activate<T>(fn: () => T): T;
}

/** Shared instance — the disabled path allocates nothing per request. */
const NOOP: TraceSpan = {
  child: () => NOOP,
  generation: () => NOOP,
  update: () => {},
  fail: () => {},
  end: () => {},
  activate: (fn) => fn(),
};

export const noopTrace = NOOP;

type LogfireApi = typeof import("logfire");
type LogfireNode = typeof import("@pydantic/logfire-node");

interface Impl {
  api: LogfireApi;
  node: LogfireNode;
}

let impl: Impl | null = null;

export function tracingEnabled(): boolean {
  return impl !== null;
}

/**
 * Load and start the tracer, once, at boot. Safe to call when unconfigured — it
 * logs one line and returns. Any failure (bad token, SDK incompatibility) leaves
 * tracing off rather than taking the server down with it.
 *
 * Registering `@ai-sdk/otel` is what makes model calls traced at all: in AI SDK
 * 7 telemetry is opt-**out** once an integration is registered, so every
 * `generateText` / `streamText` in the app starts emitting without a per-call
 * flag. Nothing is registered when Logfire is not configured, so the disabled
 * path stays free.
 */
export async function initTelemetry(): Promise<void> {
  if (impl) return;

  const token = process.env.LOGFIRE_TOKEN?.trim();
  if (!token) {
    console.log(
      "[skillcard] tracing disabled — set LOGFIRE_TOKEN to send traces " +
        "(see .env.example)",
    );
    return;
  }

  try {
    const [api, node, otel, ai] = await Promise.all([
      import("logfire"),
      import("@pydantic/logfire-node"),
      import("@ai-sdk/otel"),
      import("ai"),
    ]);

    node.configure({
      token,
      serviceName: process.env.LOGFIRE_SERVICE_NAME?.trim() || "skillcard",
      ...(process.env.LOGFIRE_ENVIRONMENT?.trim()
        ? { environment: process.env.LOGFIRE_ENVIRONMENT.trim() }
        : {}),
    });

    ai.registerTelemetry(
      new otel.OpenTelemetry({
        // Anthropic reports cache reads/writes and reasoning-token splits that
        // GenAI SemConv has no field for; without this they are dropped and a
        // cached 60k-token prompt looks like 60k tokens of fresh input.
        usage: true,
        providerMetadata: true,
      }),
    );

    impl = { api, node };

    console.log("[skillcard] Logfire tracing enabled (service: skillcard)");

    // A generation trace can still be batched when the user hits Ctrl+C.
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        void shutdownTelemetry().finally(() => process.exit(0));
      });
    }
  } catch (err) {
    impl = null;
    console.warn(
      `[skillcard] tracing could not start (continuing without it): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/** Flush anything still batched. Called on shutdown; never throws. */
export async function shutdownTelemetry(): Promise<void> {
  const current = impl;
  if (!current) return;
  impl = null;
  try {
    await current.node.shutdown();
  } catch (err) {
    console.warn(
      `[skillcard] tracing flush failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

function safe(run: () => void): void {
  try {
    run();
  } catch (err) {
    console.warn(
      `[skillcard] tracing call failed (ignored): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

function clip(value: unknown): unknown {
  if (typeof value === "string" && value.length > MAX_FIELD_CHARS) {
    return `${value.slice(0, MAX_FIELD_CHARS)}\n…[truncated ${
      value.length - MAX_FIELD_CHARS
    } chars]`;
  }
  return value;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The one place app-shaped attributes become span-shaped ones.
 *
 * Model fields use GenAI semantic-convention names so this module's spans are
 * described the same way `@ai-sdk/otel`'s are — Logfire's LLM view keys off
 * those, and a hand-built observation that spells `model` differently from the
 * SDK span nested inside it is exactly the sort of split this avoids.
 *
 * `metadata` is flattened onto the span rather than nested, because those keys
 * (`stopReason`, `steps`, `archetype`) are what you filter and group by, and a
 * nested object makes that a JSON traversal in every query. Reserved keys are
 * written after the spread, so metadata can never shadow `input`/`output`/usage.
 */
export function toAttributes(
  attributes: TraceAttributes = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...attributes.metadata };

  if (attributes.input !== undefined) out.input = clip(attributes.input);
  if (attributes.output !== undefined) out.output = clip(attributes.output);
  if (attributes.model) out["gen_ai.request.model"] = attributes.model;

  const params = attributes.modelParameters;
  if (params) {
    if (typeof params.maxTokens === "number") {
      out["gen_ai.request.max_tokens"] = params.maxTokens;
    }
    // `effort` is an Anthropic knob with no SemConv field; keep the app's name.
    if (params.effort !== undefined) out.effort = params.effort;
  }

  // Token counts go out under a private prefix, **never** `gen_ai.usage.*`.
  //
  // Logfire aggregates `gen_ai.usage.*` over a span's whole subtree. Every model
  // call now has an `invoke_agent` span from `@ai-sdk/otel` nested directly
  // inside the observation that wraps it, and that span already reports the same
  // call's usage — so spelling these `gen_ai.usage.*` here made the parent count
  // the same tokens twice and report exactly double the cost.
  //
  // The counts stay on the span because they are the app's *normalized* view
  // (see {@link normalizeUsage}) and the same numbers a card sees on `/api/llm`'s
  // `done` event, which makes this the place the two can be checked against each
  // other. They are debugging detail, not the billing record: `@ai-sdk/otel` is
  // authoritative for tokens and cost, and it reports more than this shape can
  // carry (per-step splits, reasoning tokens, both cache counts).
  const usage = attributes.usageDetails;
  if (usage) {
    for (const [key, value] of Object.entries(usage)) {
      out[`skillcard.usage.${key}`] = value;
    }
  }

  if (attributes.level) out["logfire.level_num"] = LEVEL[attributes.level];
  if (attributes.statusMessage) out["logfire.msg"] = attributes.statusMessage;

  return out;
}

/** Wrap a live OpenTelemetry span in the {@link TraceSpan} surface. */
function wrap(span: Span): TraceSpan {
  /**
   * `child` and `generation` build the same span. They stay separate on the
   * interface because the call sites mean different things by them, but a
   * generation is deliberately *not* tagged `gen_ai.operation.name`: it wraps a
   * model call, it is not one. The `chat` span `@ai-sdk/otel` creates inside it
   * is the real call, and claiming the operation here too makes the backend
   * render this span as a second LLM call reporting no tokens.
   */
  const start = (name: string, attributes?: TraceAttributes): TraceSpan => {
    const current = impl;
    if (!current) return NOOP;

    let child: TraceSpan = NOOP;
    safe(() => {
      // Rule 3: the parent is an argument, never the ambient context.
      child = wrap(
        current.api.startSpan(name, toAttributes(attributes), { parentSpan: span }),
      );
    });
    return child;
  };

  const setAttributes = (attributes: TraceAttributes): void => {
    const current = impl;
    if (!current) return;
    span.setAttributes(current.api.serializeAttributes(toAttributes(attributes)));
  };

  return {
    child: start,
    generation: start,
    update: (attributes) => safe(() => setAttributes(attributes)),
    fail: (err) =>
      safe(() => {
        span.recordException(err instanceof Error ? err : new Error(errorMessage(err)));
        span.setStatus({ code: SpanStatusCode.ERROR, message: errorMessage(err) });
        setAttributes({ level: "ERROR", statusMessage: errorMessage(err) });
      }),
    end: (attributes) =>
      safe(() => {
        if (attributes) setAttributes(attributes);
        span.end();
      }),
    activate: (fn) =>
      otelContext.with(otelTrace.setSpan(otelContext.active(), span), fn),
  };
}

/**
 * Open a trace. Logfire nests this under the incoming HTTP span automatically
 * (the Node SDK instruments the server), so a request and the pipeline it
 * started read as one tree.
 */
export function startTrace(
  name: string,
  attributes: TraceAttributes = {},
): TraceSpan {
  const current = impl;
  if (!current) return NOOP;

  let trace: TraceSpan = NOOP;
  safe(() => {
    trace = wrap(current.api.startSpan(name, toAttributes(attributes)));
  });
  return trace;
}

/** Token counts, in the one shape the whole server agrees on. */
export interface NormalizedUsage {
  /** Uncached input tokens — *never* the cache-inclusive total. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * The single token-usage normalizer. Every consumer — the `done` event a card
 * sees on `/api/llm` ({@link import("./llm").wireUsage}) and the span for the
 * same call ({@link usageDetails}) — goes through this, so the two can no longer
 * disagree about the same usage object.
 *
 * Reads the AI SDK's normalized shape (camelCase, cache counts under
 * `inputTokenDetails`) and falls back to Anthropic's raw snake_case one, so a
 * `usage.raw` payload still measures correctly.
 *
 * `input` is the **uncached** count. The SDK's `inputTokens` is the total
 * *including* cached tokens, so when `noCacheTokens` is missing the cache counts
 * are subtracted back out rather than reported as fresh input — a cached
 * 60k-token prompt is not 60k tokens of new input, whichever consumer is asking.
 */
export function normalizeUsage(usage: unknown): NormalizedUsage {
  const u = (usage ?? {}) as Record<string, unknown>;
  const inputDetails = (u.inputTokenDetails ?? {}) as Record<string, unknown>;

  const first = (...values: unknown[]): number => {
    for (const value of values) {
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return 0;
  };

  const cacheRead = first(inputDetails.cacheReadTokens, u.cache_read_input_tokens);
  const cacheWrite = first(
    inputDetails.cacheWriteTokens,
    u.cache_creation_input_tokens,
  );
  const input = first(
    inputDetails.noCacheTokens,
    u.input_tokens,
    typeof u.inputTokens === "number"
      ? Math.max(0, u.inputTokens - cacheRead - cacheWrite)
      : undefined,
  );
  const output = first(u.outputTokens, u.output_tokens);

  return { input, output, cacheRead, cacheWrite };
}

/**
 * Model `usage` → the app's token-count shape. Tolerates a missing field.
 *
 * The counts come from {@link normalizeUsage}; the *keys* are what is fixed
 * here. {@link toAttributes} translates them to `gen_ai.usage.*` on the way onto
 * a span — this stays vendor-neutral so the wire payloads and the tests that
 * assert on it do not move when the backend does.
 */
export function usageDetails(usage: unknown): Record<string, number> {
  const { input, output, cacheRead, cacheWrite } = normalizeUsage(usage);

  const details: Record<string, number> = { input, output, total: input + output };
  if (cacheRead > 0) details.cache_read_input_tokens = cacheRead;
  if (cacheWrite > 0) details.cache_creation_input_tokens = cacheWrite;
  return details;
}
