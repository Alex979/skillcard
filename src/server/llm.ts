import Anthropic from "@anthropic-ai/sdk";
import type { MessageParam } from "@anthropic-ai/sdk/resources/messages";
import { noopTrace, usageDetails, type TraceSpan } from "./telemetry";

/**
 * Model policy and Anthropic client for the `llm` and `grade` host services
 * (SPEC §3.6). Everything privileged lives here: the API key never leaves the
 * server, the *server* picks the model, and the server caps `max_tokens`
 * regardless of what a card asks for. This is the single choke point where
 * auth and rate limiting will land later (SPEC §8).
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

let client: Anthropic | null = null;

/**
 * Lazily construct the SDK client. Deliberately not created at import time so
 * the rest of the server still boots (and every other route still works)
 * without an API key configured.
 */
export function getClient(): Anthropic {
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
  if (!client) client = new Anthropic({ apiKey });
  return client;
}

export interface LlmRequest {
  messages: MessageParam[];
  system?: string;
  maxTokens: number;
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

  const messages: MessageParam[] = body.messages.map((entry, i) => {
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
  // APIConnectionError extends APIError in this SDK — check it first.
  if (err instanceof Anthropic.APIConnectionError) {
    return {
      status: 502,
      code: "upstream_unreachable",
      message: `Could not reach the Anthropic API: ${err.message}`,
    };
  }
  if (err instanceof Anthropic.APIError) {
    const status = err.status ?? 502;
    return {
      status: status >= 400 && status < 600 ? status : 502,
      code: err.type ?? "anthropic_error",
      message: `Anthropic API error (${status}): ${err.message}`,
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
  trace?: TraceSpan;
}): Promise<GradeResult> {
  const anthropic = getClient();
  const system = gradingSystemPrompt(opts.rubric, opts.enrich, opts.title);
  const generation = (opts.trace ?? noopTrace).generation("grade-answer", {
    model: modelId(),
    input: { system, answer: opts.answer },
    modelParameters: { maxTokens: capMaxTokens(DEFAULT_MAX_TOKENS) },
    metadata: { enrich: opts.enrich, title: opts.title },
  });

  let response: Anthropic.Message;
  try {
    response = await anthropic.messages.create({
      model: modelId(),
      max_tokens: capMaxTokens(DEFAULT_MAX_TOKENS),
      system,
      output_config: { format: { type: "json_schema", schema: GRADE_SCHEMA } },
      messages: [
        {
          role: "user",
          content: `The learner's answer:\n\n<answer>\n${opts.answer}\n</answer>`,
        },
      ],
    });
  } catch (err) {
    generation.fail(err);
    generation.end();
    throw err;
  }

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");

  generation.end({
    output: text,
    usageDetails: usageDetails(response.usage),
    metadata: { stopReason: response.stop_reason },
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LlmError(
      502,
      "grade_unparseable",
      `The grader did not return usable JSON (stop reason: ${response.stop_reason}).`,
    );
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
