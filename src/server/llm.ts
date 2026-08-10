import { createAnthropic, type AnthropicProvider } from "@ai-sdk/anthropic";
import {
  APICallError,
  generateText,
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  RetryError,
  type FinishReason,
  type JSONSchema7,
  type JSONValue,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
} from "ai";
import { traced } from "./telemetry";

/**
 * Model policy and Anthropic client for the `llm` and `grade` host services
 * (SPEC §3.6). Everything privileged lives here: the API key never leaves the
 * server, the *server* picks the model, and the server caps `max_tokens`
 * regardless of what a card asks for. This is the single choke point where
 * auth and rate limiting will land later (SPEC §8).
 *
 * Model access goes through the Vercel AI SDK (`ai` + `@ai-sdk/anthropic`).
 * The wire shape is unchanged — the Anthropic provider still sends
 * `output_config.{effort,format}` and omits `thinking` unless it is explicitly
 * configured — but the call surface is now provider-agnostic.
 *
 * The services here deliberately send no `thinking` parameter. Their budget is
 * 1024 tokens against a rubric; the generation pipeline is where reasoning is
 * worth seeing, and it has the retry machinery to survive a model that rejects
 * the parameter (`sendWithParamFallbacks` in `./generate`). This path does not,
 * so it stays on each model's native default.
 */

/** Server-chosen model. Cards never get to pick. */
export const DEFAULT_MODEL = "claude-sonnet-5";

/** Used when a card sends no `maxTokens`. */
export const DEFAULT_MAX_TOKENS = 1024;

/** Hard ceiling. A card asking for more is silently clamped, never honored. */
export const MAX_TOKENS_CAP = 4096;

export function modelId(): string {
  const fromEnv = process.env.SKILLCARD_MODEL?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_MODEL;
}

export function capMaxTokens(requested: unknown): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    return DEFAULT_MAX_TOKENS;
  }
  const asked = Math.floor(requested);
  if (asked < 1) return DEFAULT_MAX_TOKENS;
  return Math.min(asked, MAX_TOKENS_CAP);
}

/** An error with an HTTP status + machine-readable code, safe to surface. */
export class LlmError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

let provider: AnthropicProvider | null = null;

/**
 * Lazily construct the provider. Deliberately not created at import time so
 * the rest of the server still boots (and every other route still works)
 * without an API key configured.
 */
export function getProvider(): AnthropicProvider {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    throw new LlmError(
      503,
      "llm_unavailable",
      "No ANTHROPIC_API_KEY is configured. Add it to .env at the project root " +
        "(ANTHROPIC_API_KEY=sk-ant-...) and restart the server. Cards that use " +
        "the llm or grade services cannot run until then.",
    );
  }
  if (!provider) provider = createAnthropic({ apiKey });
  return provider;
}

/**
 * The model handle every call site passes to the AI SDK. Throws the 503
 * `llm_unavailable` error synchronously when no key is configured, so the
 * failure lands in the caller's normal error path before any request is built.
 */
export function getModel(id: string = modelId()): LanguageModel {
  return getProvider()(id);
}

/**
 * Provider options for the Anthropic model, typed loosely enough to hand to
 * the AI SDK's `providerOptions` (which wants JSON-shaped values).
 */
export type AnthropicCallOptions = {
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  thinking?:
    | { type: "disabled" }
    | { type: "adaptive"; display?: "omitted" | "summarized" };
};

/** `providerOptions` for a call, or `undefined` when no knob is in play. */
export function anthropicProviderOptions(
  options: AnthropicCallOptions,
): { anthropic: Record<string, JSONValue> } | undefined {
  const anthropic = { ...options } as Record<string, JSONValue>;
  return Object.keys(anthropic).length > 0 ? { anthropic } : undefined;
}

/**
 * A message a card may send. Text-only in v0 — cards have no way to produce
 * anything else, and keeping the accepted shape narrow keeps the proxy easy to
 * reason about. This is the public `/api/llm` request shape.
 */
export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmRequest {
  messages: LlmMessage[];
  system?: string;
  maxTokens: number;
}

/** Widen the narrow card-facing message shape to the AI SDK's prompt type. */
export function toModelMessages(messages: LlmMessage[]): ModelMessage[] {
  return messages.map((message) =>
    message.role === "user"
      ? { role: "user" as const, content: message.content }
      : { role: "assistant" as const, content: message.content },
  );
}

/**
 * Validate an inbound `{ messages, system?, maxTokens? }` body. Message content
 * is plain text in v0 — cards have no way to produce anything else, and keeping
 * the accepted shape narrow keeps the proxy easy to reason about.
 */
export function parseLlmBody(raw: unknown): LlmRequest {
  const bad = (message: string) => new LlmError(400, "bad_request", message);
  if (typeof raw !== "object" || raw === null) throw bad("body must be an object");

  const body = raw as Record<string, unknown>;

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw bad("messages must be a non-empty array");
  }
  if (body.messages.length > 100) throw bad("messages: at most 100 entries");

  const messages: LlmMessage[] = body.messages.map((entry, i) => {
    if (typeof entry !== "object" || entry === null) {
      throw bad(`messages[${i}] must be an object`);
    }
    const { role, content } = entry as Record<string, unknown>;
    if (role !== "user" && role !== "assistant") {
      throw bad(`messages[${i}].role must be "user" or "assistant"`);
    }
    if (typeof content !== "string" || content.length === 0) {
      throw bad(`messages[${i}].content must be a non-empty string`);
    }
    return { role, content };
  });

  if (messages[0]!.role !== "user") throw bad("messages[0].role must be \"user\"");

  if (body.system !== undefined && typeof body.system !== "string") {
    throw bad("system must be a string when present");
  }

  return {
    messages,
    system: body.system as string | undefined,
    maxTokens: capMaxTokens(body.maxTokens),
  };
}

/* ------------------------------------------------------------------ */
/* Finish reasons                                                      */
/* ------------------------------------------------------------------ */

/**
 * What clients and traces see as the stop reason. The AI SDK normalizes finish
 * reasons across providers (`stop`, `length`, …) but also hands back the raw
 * provider value; we surface the raw Anthropic string (`end_turn`,
 * `max_tokens`, …) so wire payloads and log lines read exactly as before.
 */
export function stopReasonOf(
  finishReason: FinishReason | undefined,
  rawFinishReason?: string,
): string | null {
  return rawFinishReason ?? finishReason ?? null;
}

/**
 * "The model ran out of output budget." The AI SDK spells this `length`;
 * Anthropic spells it `max_tokens`. Both are accepted so the classification
 * survives a provider that stops reporting a raw reason.
 */
export function hitTokenCap(
  finishReason: FinishReason | undefined,
  rawFinishReason?: string,
): boolean {
  return finishReason === "length" || rawFinishReason === "max_tokens";
}

/** Token counts, in the one shape this module agrees on. */
export interface NormalizedUsage {
  /** Uncached input tokens — *never* the cache-inclusive total. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Normalize a usage object for {@link wireUsage}.
 *
 * Reads the AI SDK's normalized shape (camelCase, cache counts under
 * `inputTokenDetails`) and falls back to Anthropic's raw snake_case one, so a
 * `usage.raw` payload still measures correctly.
 *
 * `input` is the **uncached** count. The SDK's `inputTokens` is the total
 * *including* cached tokens, so when `noCacheTokens` is missing the cache counts
 * are subtracted back out rather than reported as fresh input — a cached
 * 60k-token prompt is not 60k tokens of new input.
 *
 * Traces do not go through this: `@ai-sdk/otel` measures usage straight from the
 * provider response, in more detail than this shape can carry.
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
 * Usage in the shape cards have always seen on `/api/llm`'s `done` event. The
 * provider hands its own object back under `raw`; when a future version stops
 * doing that, the snake_case keys are rebuilt from the normalized counts so the
 * payload never silently changes shape.
 */
export function wireUsage(
  usage: LanguageModelUsage | undefined,
): Record<string, unknown> | null {
  if (!usage) return null;
  if (usage.raw && typeof usage.raw === "object") return usage.raw;

  const { input, output, cacheRead, cacheWrite } = normalizeUsage(usage);
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
  };
}

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

/**
 * The AI SDK wraps an exhausted retry budget in a `RetryError`; the useful
 * error (the 429, the 503, the dropped connection) is the last one it saw.
 */
function unwrapRetry(err: unknown): unknown {
  let current = err;
  for (let depth = 0; depth < 4 && RetryError.isInstance(current); depth++) {
    current = current.lastError;
  }
  return current;
}

/** Anthropic error bodies are `{ type: "error", error: { type, message } }`. */
function anthropicErrorType(err: APICallError): string | undefined {
  const data = err.data as { error?: { type?: unknown } } | undefined;
  const type = data?.error?.type;
  return typeof type === "string" && type.length > 0 ? type : undefined;
}

/**
 * Normalize anything thrown by the SDK into `{ status, code, message }`.
 * Upstream failures are surfaced with their real status and message — never
 * swallowed into a generic 500 — so a card (and the user) can tell a rate limit
 * from a bad key from a server bug.
 */
export function describeError(err: unknown): {
  status: number;
  code: string;
  message: string;
} {
  if (err instanceof LlmError) {
    return { status: err.status, code: err.code, message: err.message };
  }

  const root = unwrapRetry(err);
  if (APICallError.isInstance(root)) {
    // A connection-level failure never got a status code back.
    if (root.statusCode === undefined) {
      return {
        status: 502,
        code: "upstream_unreachable",
        message: `Could not reach the Anthropic API: ${root.message}`,
      };
    }
    const status = root.statusCode;
    return {
      status: status >= 400 && status < 600 ? status : 502,
      code: anthropicErrorType(root) ?? "anthropic_error",
      message: `Anthropic API error (${status}): ${root.message}`,
    };
  }

  return {
    status: 500,
    code: "internal_error",
    message: err instanceof Error ? err.message : String(err),
  };
}

/* ------------------------------------------------------------------ */
/* grade service (SPEC §3.6)                                           */
/* ------------------------------------------------------------------ */

export type Verdict = "right" | "close" | "wrong";

export interface GradeResult {
  verdict: Verdict;
  feedback: string;
}

const VERDICTS: Verdict[] = ["right", "close", "wrong"];

/**
 * Structured output schema for grading. Using a constrained schema rather than
 * "reply with JSON" prose is what makes parsing reliable — the model cannot
 * return a verdict outside the enum or omit the feedback.
 */
const GRADE_SCHEMA = {
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: VERDICTS,
      description:
        "right = the answer satisfies the rubric; close = partially correct or " +
        "missing something important; wrong = incorrect or off-topic.",
    },
    feedback: {
      type: "string",
      description:
        "Feedback addressed to the learner as 'you'. Two to five sentences.",
    },
  },
  required: ["verdict", "feedback"],
  additionalProperties: false,
} as const;

/**
 * The schemas in this app are hand-written JSON Schema, not Zod, so they go
 * through the AI SDK's raw-schema wrapper. `jsonSchema()` adds no validation of
 * its own — the constrained decode is what guarantees the shape, and the
 * caller still checks the parsed value.
 */
const GRADE_OUTPUT = Output.object({
  schema: jsonSchema<GradeResult>(GRADE_SCHEMA as unknown as JSONSchema7),
});

function gradingSystemPrompt(rubric: string, enrich: boolean, title?: string): string {
  return [
    "You are the grader for a spaced-repetition learning app. You are given a",
    "rubric written by the card author and a learner's free-response answer.",
    "Grade the answer against the rubric only.",
    "",
    title ? `Card: ${title}` : "",
    "",
    "Rubric:",
    rubric,
    "",
    "Guidance:",
    "- `right` — the answer covers what the rubric requires. Minor wording",
    "  differences, informal phrasing, and typos do not matter.",
    "- `close` — the core idea is there but something the rubric requires is",
    "  missing, muddled, or partly wrong.",
    "- `wrong` — the answer is incorrect, off-topic, or empty.",
    "- Grade the substance, not the prose. Do not reward length.",
    "- Write feedback directly to the learner in second person. Be specific",
    "  about what they got right and what was off. No preamble, no praise",
    "  padding.",
    enrich
      ? "- Enrichment is ON: the feedback MUST explicitly state what the answer " +
        "did not mention but should have, even when the verdict is `right`. " +
        "Teach the gap, briefly."
      : "- Keep feedback to an assessment; do not add extra material.",
  ].join("\n");
}

/**
 * Run one grading call. Same model policy as `/api/llm`: server picks the
 * model, server caps the tokens.
 */
export async function gradeAnswer(opts: {
  rubric: string;
  enrich: boolean;
  answer: string;
  title?: string;
}): Promise<GradeResult> {
  const model = getModel();
  const system = gradingSystemPrompt(opts.rubric, opts.enrich, opts.title);

  const unparseable = (stopReason: string | null) =>
    new LlmError(
      502,
      "grade_unparseable",
      `The grader did not return usable JSON (stop reason: ${stopReason}).`,
    );

  // The model call describes itself — prompt, response, tokens, cost and stop
  // reason all come from `@ai-sdk/otel`. This span exists only to name the call
  // `grade-answer` and carry what the app knows and the SDK cannot.
  const { text, stopReason } = await traced(
    "grade-answer",
    { enrich: opts.enrich, title: opts.title },
    async (record) => {
      const response = await generateText({
        model,
        maxOutputTokens: capMaxTokens(DEFAULT_MAX_TOKENS),
        instructions: system,
        output: GRADE_OUTPUT,
        messages: [
          {
            role: "user",
            content: `The learner's answer:\n\n<answer>\n${opts.answer}\n</answer>`,
          },
        ],
      }).catch((err: unknown) => {
        // The AI SDK parses the constrained output for us and raises this when
        // the text is not JSON. It carries what the model did produce, so the
        // failure keeps its own error code rather than surfacing as a generic
        // one.
        if (NoObjectGeneratedError.isInstance(err)) {
          throw unparseable(stopReasonOf(err.finishReason));
        }
        throw err;
      });

      const reason = stopReasonOf(response.finishReason, response.rawFinishReason);
      record({ stopReason: reason });
      return { text: response.text, stopReason: reason };
    },
  );

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw unparseable(stopReason);
  }

  const result = parsed as Partial<GradeResult>;
  if (!VERDICTS.includes(result.verdict as Verdict) || typeof result.feedback !== "string") {
    throw new LlmError(
      502,
      "grade_invalid",
      "The grader returned a result that did not match the expected shape.",
    );
  }

  return { verdict: result.verdict as Verdict, feedback: result.feedback };
}
