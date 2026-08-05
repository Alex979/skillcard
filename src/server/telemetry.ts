import type {
  LangfuseGenerationAttributes,
  LangfuseSpanAttributes,
} from "@langfuse/tracing";

/**
 * Langfuse tracing for every LLM path in the app (generation pipeline, `llm`
 * and `grade` services).
 *
 * Three rules shape this module:
 *
 * 1. **Off unless configured.** Without `LANGFUSE_PUBLIC_KEY` /
 *    `LANGFUSE_SECRET_KEY` nothing is imported, no OpenTelemetry provider is
 *    registered, and every call here hits a shared no-op object. The SDK is
 *    loaded with a dynamic `import()` from {@link initTelemetry} precisely so
 *    the disabled path never pays for parsing it.
 * 2. **Telemetry cannot break a request.** Every call into the SDK is wrapped;
 *    a throw inside tracing degrades to "no trace", never to a failed API
 *    response. Export is batched and asynchronous — nothing here is awaited on
 *    a request path.
 * 3. **No implicit context.** Observations are created explicitly as children
 *    of the object they belong to and handed down as arguments, rather than
 *    read from an ambient OpenTelemetry context. Traces here span SSE handlers
 *    and `Promise.all` fan-outs, where ambient context is exactly what goes
 *    wrong.
 *
 * The wrapper interface is deliberately tiny (`child` / `generation` /
 * `update` / `fail` / `end`) so instrumented code reads the same whether
 * tracing is on or off.
 */

const DEFAULT_BASE_URL = "https://cloud.langfuse.com";

/** Guard against a pathological payload turning into a multi-MB span. */
const MAX_FIELD_CHARS = 100_000;

export interface TraceSpan {
  /** A nested span for a unit of work (a stage, a per-card build). */
  child(name: string, attributes?: LangfuseSpanAttributes): TraceSpan;
  /** A nested observation for one model call. */
  generation(
    name: string,
    attributes?: LangfuseGenerationAttributes,
  ): TraceSpan;
  update(attributes: LangfuseGenerationAttributes): void;
  /** Mark this observation as failed and record the message. */
  fail(err: unknown): void;
  end(attributes?: LangfuseGenerationAttributes): void;
}

/** Shared instance — the disabled path allocates nothing per request. */
const NOOP: TraceSpan = {
  child: () => NOOP,
  generation: () => NOOP,
  update: () => {},
  fail: () => {},
  end: () => {},
};

export const noopTrace = NOOP;

type TracingModule = typeof import("@langfuse/tracing");
type OtelModule = typeof import("@opentelemetry/sdk-node");

interface Impl {
  tracing: TracingModule;
  sdk: InstanceType<OtelModule["NodeSDK"]>;
}

let impl: Impl | null = null;

export function tracingEnabled(): boolean {
  return impl !== null;
}

function baseUrl(): string {
  // `LANGFUSE_BASE_URL` is the name the SDK itself documents; the un-separated
  // spelling is accepted too because it is the one people type from memory.
  return (
    process.env.LANGFUSE_BASE_URL?.trim() ||
    process.env.LANGFUSE_BASEURL?.trim() ||
    DEFAULT_BASE_URL
  );
}

/**
 * Load and start the tracer, once, at boot. Safe to call when unconfigured —
 * it logs one line and returns. Any failure (bad URL, SDK incompatibility)
 * leaves tracing off rather than taking the server down with it.
 */
export async function initTelemetry(): Promise<void> {
  if (impl) return;

  const publicKey = process.env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = process.env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) {
    console.log(
      "[skillcard] tracing disabled — set LANGFUSE_PUBLIC_KEY and " +
        "LANGFUSE_SECRET_KEY to send traces (see .env.example)",
    );
    return;
  }

  try {
    const [tracing, otel, sdkNode] = await Promise.all([
      import("@langfuse/tracing"),
      import("@langfuse/otel"),
      import("@opentelemetry/sdk-node"),
    ]);

    const processor = new otel.LangfuseSpanProcessor({
      publicKey,
      secretKey,
      baseUrl: baseUrl(),
      // Cards are self-contained HTML, never binary attachments; skip the
      // media-detection pass and its uploads entirely.
      mediaUploadEnabled: false,
    });

    const sdk = new sdkNode.NodeSDK({ spanProcessors: [processor] });
    sdk.start();
    impl = { tracing, sdk };

    console.log(`[skillcard] Langfuse tracing enabled → ${baseUrl()}`);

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
    await current.sdk.shutdown();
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

function clipped<T extends LangfuseGenerationAttributes>(attributes?: T): T {
  if (!attributes) return {} as T;
  return {
    ...attributes,
    ...(attributes.input !== undefined ? { input: clip(attributes.input) } : {}),
    ...(attributes.output !== undefined
      ? { output: clip(attributes.output) }
      : {}),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Wrap a live Langfuse observation in the {@link TraceSpan} surface. */
function wrap(
  observation: ReturnType<TracingModule["startObservation"]>,
  isRoot: boolean,
): TraceSpan {
  const start = (
    name: string,
    attributes: LangfuseGenerationAttributes | undefined,
    asType: "span" | "generation",
  ): TraceSpan => {
    let child: TraceSpan = NOOP;
    safe(() => {
      child = wrap(
        observation.startObservation(name, clipped(attributes), {
          asType,
        } as { asType: "generation" }),
        false,
      );
    });
    return child;
  };

  return {
    child: (name, attributes) => start(name, attributes, "span"),
    generation: (name, attributes) => start(name, attributes, "generation"),
    update: (attributes) => safe(() => void observation.update(clipped(attributes))),
    fail: (err) =>
      safe(() =>
        void observation.update({
          level: "ERROR",
          statusMessage: errorMessage(err),
        }),
      ),
    end: (attributes) =>
      safe(() => {
        if (attributes) observation.update(clipped(attributes));
        // The trace's own input/output are separate attributes from the root
        // observation's — set them so the trace list is readable at a glance.
        if (isRoot && attributes?.output !== undefined && impl) {
          observation.otelSpan.setAttributes(
            impl.tracing.createTraceAttributes({
              output: clip(attributes.output),
            }),
          );
        }
        observation.end();
      }),
  };
}

/**
 * Open a trace. The root observation names the trace, and its `input` is
 * mirrored onto the trace itself so the Langfuse trace list shows what was
 * asked for without drilling in.
 */
export function startTrace(
  name: string,
  attributes: LangfuseSpanAttributes = {},
): TraceSpan {
  const current = impl;
  if (!current) return NOOP;

  let trace: TraceSpan = NOOP;
  safe(() => {
    const observation = current.tracing.startObservation(
      name,
      clipped(attributes),
    );
    // Name the *trace* explicitly rather than relying on it being inferred
    // from the root observation, so the trace list reads as route names.
    observation.otelSpan.setAttribute(
      current.tracing.LangfuseOtelSpanAttributes.TRACE_NAME,
      name,
    );
    if (attributes.input !== undefined) {
      observation.otelSpan.setAttributes(
        current.tracing.createTraceAttributes({ input: clip(attributes.input) }),
      );
    }
    trace = wrap(observation, true);
  });
  return trace;
}

/**
 * Model `usage` → Langfuse `usageDetails`. Tolerates a missing field.
 *
 * Reads the AI SDK's normalized usage object (camelCase, with the cache counts
 * under `inputTokenDetails`) and falls back to Anthropic's raw snake_case shape,
 * so a `usage.raw` payload still measures correctly. The *emitted* keys are
 * unchanged either way — Langfuse dashboards are built on them.
 *
 * Note the SDK's `inputTokens` is the total *including* cached tokens, whereas
 * `input` here has always meant the uncached count (`noCacheTokens`).
 */
export function usageDetails(usage: unknown): Record<string, number> {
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

  const details: Record<string, number> = { input, output, total: input + output };
  if (cacheRead > 0) details.cache_read_input_tokens = cacheRead;
  if (cacheWrite > 0) details.cache_creation_input_tokens = cacheWrite;
  return details;
}
