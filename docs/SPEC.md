# Skillcard Technical Specification

Version 0.1 — the contract and architecture the v0 prototype builds against. The [README](../README.md) covers the product vision; this document covers how it works.

## 1. Architecture overview

A single Bun process serves everything:

```
┌─────────────────────────────────────────────────────┐
│  Bun + Hono server                                  │
│                                                     │
│  • Serves the built React/Vite frontend (static)    │
│  • /api/* routes: decks, queue, reviews, LLM proxy  │
│  • SQLite (bun:sqlite): review state, scheduling    │
│  • Card files on disk: decks/<deck>/cards/<card>/   │
│  • Holds the Anthropic API key (never the browser)  │
└─────────────────────────────────────────────────────┘
        ▲
        │ HTTP
┌───────┴─────────────────────────────────────────────┐
│  Frontend (React + Vite, TypeScript)                │
│                                                     │
│  ┌───────────────────────────────┐                  │
│  │  Card iframe (sandboxed)      │  ← the widget    │
│  │  postMessage ⇅ host bridge    │                  │
│  └───────────────────────────────┘                  │
└─────────────────────────────────────────────────────┘
```

- **Stack:** TypeScript everywhere. Bun runtime, Hono server, React + Vite frontend, `bun:sqlite` for persistence.
- **Dev:** Vite dev server with `/api` proxied to Hono (full HMR). **Prod/local app:** Hono serves the built static assets — one process, one port.
- **Cards on disk, state in SQLite.** Card content is files (inspectable, hand-editable, generator-friendly). The database stores references, review history, and scheduler state — never card content.

## 2. Card package format

A card is a directory:

```
decks/<deck-id>/cards/<card-id>/
├── card.html      # the widget — self-contained (inline CSS/JS, data: URIs for assets)
└── meta.json      # metadata consumed by the platform
```

### 2.1 `meta.json` schema

```jsonc
{
  "id": "c_9f3a...",              // unique card id
  "specVersion": 1,               // contract version this card targets
  "title": "Reverse a linked list",
  "topic": "data-structures",
  "tags": ["linked-list", "leetcode"],

  "archetype": "code-challenge",  // informational: flip | choice | code-challenge
                                  // | free-response | explorable | custom

  "scheduling": "srs",            // "srs" | "interval" | "adhoc"
  "interval": { "days": 7 },      // required iff scheduling == "interval"

  "randomized": true,             // card varies per session via the host-provided seed

  "grading": {                    // optional; enables the host `grade` service
    "rubric": "Award `good` if the answer covers X and Y...",
    "enrich": true                // grader appends what the answer missed
  },

  "llm": {                        // optional; omitted => card gets no LLM access
    "enabled": true
  },

  "createdAt": "2026-08-04T00:00:00Z",
  "generator": {                  // provenance; null for hand-authored cards
    "model": "claude-fable-5",
    "prompt": "..."
  }
}
```

## 3. The card contract

### 3.1 Sandbox

Cards render in an `<iframe sandbox="allow-scripts">` — **without** `allow-same-origin`. The card runs in an opaque origin: no cookies, no host storage, no same-origin fetch. Its only channel to the world is `postMessage` with the host. Card HTML is delivered via `srcdoc`. Cards must be self-contained; network access from inside the sandbox is not part of the contract.

Web workers **are** available to cards: `new Worker(URL.createObjectURL(blob))` works from the opaque origin (verified in Chromium), which is what lets a code-challenge card run untrusted user code with a real timeout it can terminate. Cards that rely on this should still degrade to an in-page `Function()` fallback for engines that refuse blob workers.

### 3.2 Lifecycle

```
host loads iframe
  card  → host   card:ready
  host  → card   host:init { sessionId, seed, theme, meta }
  ... card runs; may call host services ...
  card  → host   card:complete { outcome? }
host tears down iframe, logs review, advances queue
```

**The only hard requirements on a card:** emit `card:ready` after load, and emit `card:complete` when the session is over. Everything else is optional.

**Pacing rule:** the user controls navigation. A card must not auto-emit `card:complete` on a timer after showing feedback — once there is anything on screen worth reading (feedback, the correct answer, enrichment), completion waits for an explicit user action (e.g. a Continue button). Instant completion is fine only when the completing click itself is the last interaction (e.g. picking a self-grade).

### 3.3 Messages: card → host

All bridge messages, both directions, use the envelope `{ type: string, payload?: object }` via `postMessage`. Because the card runs in an opaque origin, the host sends with `targetOrigin: "*"` and authenticates inbound messages by comparing `event.source` to the frame's `contentWindow`.

| Message | Payload | Purpose |
|---|---|---|
| `card:ready` | — | Card is loaded; host responds with `host:init` |
| `card:complete` | `{ outcome?: Outcome }` | Session over. `outcome` optional (required for `srs` cards) |
| `card:llm` | `{ requestId, messages, system?, maxTokens? }` | Raw LLM call (streamed back). Requires `llm.enabled` |
| `card:grade` | `{ requestId, answer }` | Convenience grading call against `grading.rubric` |
| `card:progress` | `{ note? }` | Optional heartbeat/telemetry (e.g. "ran tests, 2/5 passing") |
| `card:error` | `{ message }` | Card hit an unrecoverable error; host offers skip/regenerate |

```ts
type Grade = "again" | "hard" | "good" | "easy";

interface Outcome {
  grade?: Grade;        // required for srs cards, meaningless otherwise
  detail?: string;      // human-readable summary ("4/5 tests passed")
  data?: unknown;       // arbitrary card-specific record, stored with the review
}
```

### 3.4 Messages: host → card

| Message | Payload | Purpose |
|---|---|---|
| `host:init` | `{ sessionId, seed, theme, meta }` | Session start. `seed` drives randomization; `theme` is a CSS-variable map |
| `host:llm:chunk` | `{ requestId, text }` | Streaming LLM output |
| `host:llm:done` | `{ requestId }` | LLM call finished |
| `host:llm:error` | `{ requestId, message }` | LLM call failed (incl. rate limit) |
| `host:grade:result` | `{ requestId, verdict, feedback }` | Grading result: `verdict: "right" \| "close" \| "wrong"`, `feedback: string` |
| `host:grade:error` | `{ requestId, message }` | Grading call failed, or the card is not permitted to use the service |

Both services are gated by `meta.json`: `card:llm` requires `llm.enabled`, `card:grade`
requires `grading.rubric`. A card that asks for a service it was not granted gets the
matching `:error` message rather than silence. Every service message carries the
`requestId` the card supplied, so concurrent calls stay distinguishable; a `requestId`
already in flight is rejected instead of being merged.

### 3.5 Grades and the scheduler

The scheduler consumes exactly one vocabulary: `again | hard | good | easy` (FSRS's native rating scale). All grading paths normalize into it, by convention:

- **Internally verified** (test runners, correct-option): pass → `good` (or `easy` if flawless/fast), fail → `again`, partial → `hard`.
- **AI-graded** via the `grade` service: `right` → `good`, `close` → `hard`, `wrong` → `again`. The card may let the user override.
- **Self-graded**: the card shows the four buttons directly.

Cards with `scheduling: interval` or `adhoc` may omit `grade` entirely; completion is still logged.

### 3.6 Host services

All privileged behavior flows card → host bridge → backend. Cards never hold credentials.

- **`llm`** — raw messages-in, streamed-text-out proxy to `/api/llm`. The server sets the model, caps tokens, and (later, in service mode) enforces auth and rate limits at this single choke point.
- **`grade`** — wraps `grading.rubric` from `meta.json` plus the user's answer into a structured grading prompt server-side, returns `{ verdict, feedback }`. When `grading.enrich` is true, the standard prompt instructs the grader to add what the answer didn't mention. Cards needing more control drop down to raw `llm`.

The service surface is expected to grow (hints, persistence, TTS). New services must not change the lifecycle contract in §3.2.

## 4. Scheduling

Per-card scheduler state lives in SQLite, keyed by card id:

- **`srs`** — FSRS. Each review's `grade` updates stability/difficulty and computes the next due date.
- **`interval`** — due every `interval.days` after last completion. No grade math.
- **`adhoc`** — never due; listed for manual launch.

The review queue for a session: all due `srs` cards (ordered by due date), then due `interval` cards. `adhoc` cards appear only in the deck browser.

### 4.1 Database tables (sketch)

```
cards      (id, deck_id, path, scheduling, created_at)          -- reference + class, not content
card_state (card_id, stability, difficulty, due_at, last_review_at,
            elapsed_days, scheduled_days, reps, lapses, state)  -- full FSRS round-trip state
reviews    (id, card_id, session_id, started_at, completed_at, grade, detail, data_json)
```

`meta.json` is the source of truth for card metadata; the `cards` table is an index rebuilt by scanning the deck directory on startup (or on demand).

## 5. HTTP API (v0)

| Route | Purpose |
|---|---|
| `GET  /api/decks` | List decks and card summaries |
| `GET  /api/queue?deck=&mode=` | Cards for a review session. `mode=review` (default) returns only due cards; `mode=practice` returns every `srs`/`interval` card in the deck, due or not |
| `GET  /api/cards/:id` | Card meta + HTML content |
| `POST /api/reviews` | Log a completed review (host bridge calls this on `card:complete`) |
| `POST /api/llm` | LLM proxy. Body `{ messages, system?, maxTokens? }`; replies with an SSE stream of `chunk` / `done` / `error` events. Serves the `llm` card service |
| `POST /api/grade` | The `grade` card service. Body `{ cardId, answer }`; loads `grading.rubric` + `enrich` from the card's `meta.json` and returns `{ verdict, feedback }` via a constrained JSON schema |
| `POST /api/generate` | SSE. Body `{ deckId, prompt }` → `stage`/`brief`/`result`/`error` events plus `ping` heartbeats. Runs the two-stage pipeline and returns a preview; saves nothing |
| `POST /api/generate/fix` | SSE. Body `{ brief, html, complaint }` → re-runs only the implementation stage from the same brief |
| `POST /api/generate/keep` | JSON. Body `{ deckId, brief, meta, html, userPrompt }` → static checks → writes the card dir → reindex. 422 on check failure; creates the deck if new |
| `POST /api/generate/deck` | SSE. Body `{ prompt, deckId? }` → orchestrator plan (≤10 cards) → per-card build (3 concurrent), auto-saved after static checks |
| `POST /api/reindex` | Rescan `decks/` and rebuild the card index without a restart (state preserved) |
| `POST /api/dev/reset?deck=` | Wipe `card_state` and `reviews` for one deck, returning every card to "new". Card files on disk are untouched. `deck` is required |

**Model policy.** Both LLM routes resolve the model server-side from
`SKILLCARD_MODEL` (default `claude-sonnet-5`) and clamp `max_tokens` to
`min(requested, 4096)`, defaulting to 1024. A card's `maxTokens` is a request,
not an instruction. `ANTHROPIC_API_KEY` is read from the environment (`.env` at
the project root); without it these two routes answer `503` and every other
route still works.

**Practice sessions.** Practice is free-roam, distinct from review: the user can move back/forward through the queue, skip cards without completing them, and open any single card directly from the deck browser into a practice session. Practice completions write a `reviews` row flagged `practice` (`POST /api/reviews` with `practice: true`) but do **not** advance scheduler state — casual re-visits must not distort the schedule. Review mode remains the committed path: grade → FSRS update → advance.

## 6. Card generation

Generation is a two-stage pipeline with a persisted intermediate:

```
user prompt ─→ brief writer ─→ card brief ─→ card generator ─→ card.html + meta.json
                                (persisted)      (contract §3 + archetype example)
```

**The card brief** is the planning artifact: `{ title, objective, archetype, scheduling, interactionSpec, rubric?, randomization? }`. It is stored with the card in `meta.json.generator = { userPrompt, brief, model, createdAt }`, so every card is self-contained: it carries both the prompt that conceived it and the brief that specified it.

**Two distinct regeneration actions** (this split is the point of the brief):

- **Regenerate** — re-runs the whole pipeline from the original `userPrompt`: a brand-new interpretation, preserving variation.
- **Fix** — re-runs only the implementation from the existing brief, feeding in the previous HTML and the user's complaint: same concept, repaired execution.

**Prompts are editable files** in `prompts/` (brief writer, card generator, deck orchestrator), loaded per request — tweaking a prompt requires no rebuild or restart. Archetype few-shot examples are the real seed cards read from `decks/` at generation time, not copies embedded in prompt text.

**Single-card flow (journey 1):** `POST /api/generate` streams progress (brief → implementation → checks) and returns the card for **preview** — rendered live in a sandboxed iframe with Keep / Regenerate / Fix. Nothing is saved until Keep. The preview doubles as the load check: `card:ready` must arrive within a timeout (the server has no browser; the previewing client is the validator).

**Deck flow (journey 2):** a deck-orchestrator prompt turns the user's goal into a deck plan — a list of briefs — then the single-card pipeline runs per brief. Deck-mode cards are auto-saved after static checks only (no serial previews); bad cards are repaired via the per-card Fix affordance. Deck modification (journey 3) is deferred.

**`meta.json` is derived from the brief server-side**, not asked of the model — the brief already carries every §2.1 field, so the generator's only job is the HTML. This removes the malformed-metadata failure class entirely.

**Validation:** static checks server-side (`meta.json` conforms; HTML self-contained — no external `src`/`href`; contains the `card:ready` and `card:complete` signals, so an auto-saved deck-mode card can never be dead on disk); load check client-side in the preview iframe. On failure, the error feeds one automatic fix attempt, then surfaces to the user.

**Model policy:** generation resolves its model from `SKILLCARD_GENERATE_MODEL` (default `claude-opus-5`) — separate from the runtime `SKILLCARD_MODEL` — with its own output budget (16k tokens + headroom for thinking, override via `SKILLCARD_GENERATE_MAX_TOKENS`, capped 32k), since whole cards do not fit the runtime services' 4k clamp. Token spend is controlled by **effort, not by disabling thinking**: `SKILLCARD_GENERATE_EFFORT` (default `medium`) is passed as `output_config.effort`, and the `thinking` parameter is never sent, so every model runs its native default. Rationale: quality-critical generation should stay on the Opus tier with effort as the cost lever — Opus at `medium` beats Sonnet at any effort on both cost and quality — and disabling thinking degrades the model where lowering effort does not. Model quirks are handled by omission + one-shot self-heal (effort is rejected by Haiku-tier models; `SKILLCARD_GENERATE_THINKING=disabled` remains as an escape hatch to force the old thinking-off behavior). Every knob is documented in `.env.example`.

## 7. Seed archetypes (v0 deliverable)

Hand-authored proof cards, one per pattern — these double as the few-shot examples for generation:

1. **Flip card** — classic prompt/answer, self-graded (`srs`).
2. **Multiple choice** — internally verified (`srs`).
3. **Code challenge** — editor + test runner in a web worker, internally verified (`srs`, `randomized`).
4. **Free response** — typed answer, AI-graded via the `grade` service with enrichment (`srs`).
5. **Explorable** — open-ended interactive widget with AI feedback via raw `llm`, no grade (`adhoc`).

## 8. Deferred (explicitly out of v0)

- Auth, rate limiting, multi-user (the LLM proxy is the designed choke point when they arrive)
- Voice input for free-response cards
- Non-JS code execution (Pyodide et al.)
- Card asset directories beyond a single self-contained HTML file
- Deck import/export and sharing
