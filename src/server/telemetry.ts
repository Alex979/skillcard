/**
 * Tracing, exported to Pydantic Logfire.
 *
 * Almost nothing here is about model calls. `@ai-sdk/otel` is registered once in
 * {@link initTelemetry} and instruments every `generateText` / `streamText` in
 * the app by itself — one span per operation, per step and per tool execution,
 * carrying token usage, cost, finish reasons, tool arguments and results, and
 * the model's reasoning. That is the whole LLM observability story, and it is
 * two lines of setup.
 *
 * What the SDK cannot know is the *pipeline*: which stage a call belongs to,
 * which card in a deck build, what the app made of the result. {@link traced} is
 * for that, and it is the only thing this module exports besides start/stop.
 *
 * Two rules:
 *
 * 1. **Off unless configured.** Without `LOGFIRE_TOKEN` nothing is imported, no
 *    OpenTelemetry provider is registered, and {@link traced} runs its callback
 *    directly. The SDKs load through a dynamic `import()` so the disabled path
 *    never pays for parsing them.
 * 2. **Telemetry cannot break a request.** A failure inside tracing degrades to
 *    "no span", never to a failed API response. Export is batched and
 *    asynchronous; nothing here is awaited on a request path.
 *
 * Parenting is ambient, which is how OpenTelemetry works everywhere else:
 * `logfire.span` makes its span the active one for the duration of the callback
 * — across `await`s — so anything started inside, including everything
 * `@ai-sdk/otel` emits, nests without being handed a parent.
 */

/** Guard against a pathological payload turning into a multi-MB span. */
const MAX_FIELD_CHARS = 100_000;

type LogfireApi = typeof import("logfire");
type LogfireNode = typeof import("@pydantic/logfire-node");

let api: LogfireApi | null = null;
let node: LogfireNode | null = null;

export function tracingEnabled(): boolean {
  return api !== null;
}

/**
 * Load and start the tracer, once, at boot. Safe to call when unconfigured — it
 * logs one line and returns. Any failure (bad token, SDK incompatibility) leaves
 * tracing off rather than taking the server down with it.
 *
 * Registering `@ai-sdk/otel` is what makes model calls traced at all. In AI SDK
 * 7 telemetry is opt-**out** once an integration is registered, so this must
 * happen before the first model call, not merely before the first request.
 */
export async function initTelemetry(): Promise<void> {
  if (api) return;

  const token = process.env.LOGFIRE_TOKEN?.trim();
  if (!token) {
    console.log(
      "[skillcard] tracing disabled — set LOGFIRE_TOKEN to send traces " +
        "(see .env.example)",
    );
    return;
  }

  try {
    const [logfire, logfireNode, otel, ai] = await Promise.all([
      import("logfire"),
      import("@pydantic/logfire-node"),
      import("@ai-sdk/otel"),
      import("ai"),
    ]);

    logfireNode.configure({
      token,
      serviceName: process.env.LOGFIRE_SERVICE_NAME?.trim() || "skillcard",
      ...(process.env.LOGFIRE_ENVIRONMENT?.trim()
        ? { environment: process.env.LOGFIRE_ENVIRONMENT.trim() }
        : {}),
    });

    ai.registerTelemetry(new otel.OpenTelemetry());

    api = logfire;
    node = logfireNode;

    console.log("[skillcard] Logfire tracing enabled (service: skillcard)");

    // A generation trace can still be batched when the user hits Ctrl+C.
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        void shutdownTelemetry().finally(() => process.exit(0));
      });
    }
  } catch (err) {
    api = null;
    node = null;
    console.warn(
      `[skillcard] tracing could not start (continuing without it): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/** Flush anything still batched. Called on shutdown; never throws. */
export async function shutdownTelemetry(): Promise<void> {
  const current = node;
  if (!current) return;
  api = null;
  node = null;
  try {
    await current.shutdown();
  } catch (err) {
    console.warn(
      `[skillcard] tracing flush failed: ${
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

function clipped(attributes: Attributes): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) out[key] = clip(value);
  return out;
}

/** Anything worth filtering or grouping by. Objects serialize as JSON. */
export type Attributes = Record<string, unknown>;

/**
 * Add attributes to the span currently being {@link traced}. Handed to the
 * callback so results — which are only known once the work is done — land on
 * the same span as the inputs.
 */
export type Recorder = (attributes: Attributes) => void;

const NO_RECORD: Recorder = () => {};

/**
 * Run `fn` inside a span named `name`.
 *
 * The span is active for the whole callback, so `@ai-sdk/otel`'s spans nest
 * under it automatically. A throw is recorded on the span and re-thrown
 * unchanged. When tracing is off — or if the tracer itself fails — `fn` still
 * runs, with a `record` that does nothing.
 */
export function traced<T>(
  name: string,
  attributes: Attributes,
  fn: (record: Recorder) => T,
): T {
  const current = api;
  if (!current) return fn(NO_RECORD);

  // Whether `fn` was reached. `span` re-throws whatever the callback threw, so
  // without this the catch below cannot tell "the tracer broke" from "the work
  // failed" — and would run the work a second time on every failure.
  let started = false;
  try {
    return current.span(name, clipped(attributes), {}, (span) => {
      started = true;
      const record: Recorder = (extra) => {
        try {
          span.setAttributes(current.serializeAttributes(clipped(extra)));
        } catch {
          // An unserializable attribute must not fail the work being traced.
        }
      };
      return fn(record);
    });
  } catch (err) {
    if (started) throw err;
    // The tracer itself failed before the work began, so the work still has to
    // happen — untraced.
    console.warn(
      `[skillcard] tracing call failed (ignored): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return fn(NO_RECORD);
  }
}
