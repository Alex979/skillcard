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
│  • Compiles card.tsx in memory (Bun.build)          │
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

- **Stack:** TypeScript everywhere. Bun runtime, Hono server, React + Vite frontend, `bun:sqlite` for persistence, the Vercel AI SDK (`ai` + `@ai-sdk/anthropic`) for every model call.
- **Dev:** Vite dev server with `/api` proxied to Hono (full HMR). **Prod/local app:** Hono serves the built static assets — one process, one port.
- **Cards on disk, state in SQLite.** Card content is files (inspectable, hand-editable, generator-friendly). The database stores references, review history, and scheduler state — never card content.
- **The server is also the card compiler.** A React card's source is a TSX module; Bun's bundler turns it into the script the sandbox runs. Nothing about that reaches the browser as a build step — the frontend build and the card build are separate concerns sharing a process.

## 2. Card package format

A card is a directory. Two formats share it, told apart by `meta.format`:

```
decks/<deck-id>/cards/<card-id>/          # format: "react" — the current format
├── card.tsx       # the widget — one TSX module, default-exporting a component
└── meta.json      # metadata consumed by the platform

decks/<deck-id>/cards/<card-id>/          # format: "html" (or absent) — legacy
├── card.html      # the widget — self-contained (inline CSS/JS, data: URIs for assets)
└── meta.json
```

**`react` is what everything is authored and generated in.** A card is a React component written against `@skillcard/kit` (§3.7), which is what makes cards composable out of parts rather than out of copied markup, and what lets the runtime — not the card — own the lifecycle.

**`html` remains fully supported for rendering.** An absent `format` means `"html"`, and hand-written documents keep working untouched. Nothing *generates* one any more, and the generation routes no longer accept one either: an html card is hand-authored, dropped into `decks/`, and served straight from disk.

**Only `decks/demo` is committed.** `decks/*` is otherwise gitignored: a user's decks are local data, not repository content.

**Deck metadata** lives in an optional `decks/<deck-id>/deck.json` — `{ "title": string, "description"?: string }`, hand-editable and read fresh per request. A deck without one is shown under a humanized form of its directory slug. Deck generation (§6, journey 2) writes it from the orchestrator's plan; nothing ever overwrites an existing one.

### 2.1 `meta.json` schema

```jsonc
{
  "id": "c_9f3a...",              // unique card id
  "specVersion": 1,               // contract version this card targets
  "format": "react",              // "react" | "html"; absent means "html"
  "libs": ["three"],              // allowlisted libraries the compiled card
                                  // imports. Derived from the build and filled
                                  // in on the served card, not persisted here
                                  // (§2.2) — never hand-set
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

### 2.2 Compilation

A `card.tsx` may import from exactly six specifiers and nothing else:

```
react   react-dom   react-dom/client   react/jsx-runtime   @skillcard/kit   three
```

There is no relative import, no dynamic `import()`, no URL import. This is not a style rule: the card frame is an opaque origin (§3.1) with no module loader and nothing to resolve a specifier against, so anything the bundle does not already contain can never arrive.

The build resolves every one of those specifiers to a registry the host publishes on `window.__SC_MODULES` before the card script runs, so a compiled card ships with **zero bare imports** and needs no module loader. Anything off the allowlist is a build failure whose message is written for a model, not for a log — it names the offending specifier and lists the legal ones — which is what lets the same error feed the generation repair loop (§6).

**The bundle is never on disk.** `card.tsx` is the only source, and the registry compiles it on demand into an **in-memory cache keyed by a hash of the source text** — so hand-editing a card is "save the `.tsx`, reload" with no build step, and no read path ever writes to `decks/` (which may be a read-only mount, and which must not be dirtied by browsing). Content-hashing, rather than comparing timestamps, is what makes that cache both race-free — an edit landing in the same filesystem tick as a compile is still picked up — and clone-safe.

`meta.libs` is derived output on the same basis: only the compiler knows which allowlisted libraries a module actually imports, so it is computed during the compile and **served on the queue/card item**, never written back into `meta.json`. A hand-edit that adds `three` therefore needs no metadata change — the next read reports the new lib by itself.

## 3. The card contract

### 3.1 Sandbox

Cards render in an `<iframe sandbox="allow-scripts">` — **without** `allow-same-origin`. The card runs in an opaque origin: no cookies, no host storage, no same-origin fetch. Its only channel to the world is `postMessage` with the host. Card HTML is delivered via `srcdoc`. Cards must be self-contained; network access from inside the sandbox is not part of the contract. The one host-provided exception: the kit's base stylesheet references the app's self-hosted webfonts by absolute path (`/fonts/*`, served with `Access-Control-Allow-Origin: *` so the opaque origin may consume them). Fonts are progressive enhancement — `font-display: swap` plus system fallbacks in every stack, so a card never blocks or breaks on them.

Both formats reach that frame the same way, and the sandbox is identical for both. An `html` card's own document is handed to `srcdoc` unchanged. A `react` card has no document of its own: the host assembles one around the compiled bundle from locally-served vendor chunks (`GET /api/card-runtime?chunk=core|three`) — `core` is React + ReactDOM + `@skillcard/kit` (~170 KB), and `three` (~720 KB) is injected only when `meta.libs` asks for it, so cards that do not draw pay nothing for it. Every script is inline text and the ordering is load-bearing: the chunks publish the module registry and the boot entry point, the card's bundle reads the registry as it evaluates, and only then is the card mounted. The chunks are fetched by the **host**, once per page — the frame cannot fetch them, which is the whole reason they are inlined.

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

For `react` cards the **kit runtime satisfies that contract on the card's behalf**: it applies the host theme and base stylesheet, sends `card:ready` once its listener is live, mounts the default export inside an error boundary that reports a throw as `card:error`, and guards `card:complete` against firing twice. The card's own obligation reduces to one thing — reach `complete()` (§3.7). The wire contract above is unchanged; only who writes it moved.

**Pacing rule:** the user controls navigation. A card must not auto-emit `card:complete` on a timer after showing feedback — once there is anything on screen worth reading (feedback, the correct answer, enrichment), completion waits for an explicit user action (e.g. a Continue button). Instant completion is fine only when the completing click itself is the last interaction (e.g. picking a self-grade).

### 3.3 Messages: card → host

All bridge messages, both directions, use the envelope `{ type: string, payload?: object }` via `postMessage`. Because the card runs in an opaque origin, the host sends with `targetOrigin: "*"` and authenticates inbound messages by comparing `event.source` to the frame's `contentWindow`.

This protocol is what the platform guarantees. A `react` card does not write it by hand — it reaches exactly these messages through the kit's hooks (§3.7), which is ergonomics, not a second contract.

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
| `host:theme` | `{ theme }` | The palette again, because it changed. Sent whenever the host flips Paper ↔ Lamplight under a mounted card |
| `host:llm:chunk` | `{ requestId, text }` | Streaming LLM output |
| `host:llm:done` | `{ requestId }` | LLM call finished |
| `host:llm:error` | `{ requestId, message }` | LLM call failed (incl. rate limit) |
| `host:grade:result` | `{ requestId, verdict, feedback }` | Grading result: `verdict: "right" \| "close" \| "wrong"`, `feedback: string` |
| `host:grade:error` | `{ requestId, message }` | Grading call failed, or the card is not permitted to use the service |

`host:theme` is the only host→card message that is not a reply. The `--sc-*` map in
`host:init` is a snapshot, and the user may flip the theme with a card open — so the
host watches `data-theme` on its own `<html>` and re-sends the whole map on every
change. Applying it is a straight overwrite of the same custom properties (the kit
runtime does this for react cards), and it is **additive**: a card that only handles
`host:init` keeps the palette it was born with, exactly as before. Unknown message
types must be ignored in both directions, which is what makes that true.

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

### 3.7 `@skillcard/kit`

The library a `format: "react"` card is written against — the only import besides React and `three` that resolves inside the sandbox. It lives in `src/kit/` and ships to the frame inside the `core` vendor chunk.

- **Runtime** — owns the lifecycle described in §3.2, so no card ever writes `postMessage`.
- **Hooks** — `useCard()` (the card's handle on the host: `meta`, `seed`, a seeded `rand()`, `complete` / `progress` / `error`, and flags for which services were granted), `useLlm()` and `useGrade()`. These are the whole of a card's connection to the host: they speak §3.3 / §3.4 on its behalf, keyed by `requestId`, with aborts and stale chunks handled.
- **Seeded randomness** — `mulberry32`, `shuffle`, `pick`, `randInt`, all taking `useCard().rand`, so a `randomized` card replays identically from the host seed.
- **Components** — `CardShell`, `Button`, `Feedback`, `ChoiceGroup`, `RevealPanel`, `SelfGrade`, `CodeRunner`, `FreeResponse`, `LlmStream`. Pre-built, keyboard-accessible, and the reason one card looks like the next; `CodeRunner` and `FreeResponse` carry a whole archetype's interaction each.
- **Theming** — plain CSS over the `--sc-*` token map the host sends in `host:init` and refreshes with `host:theme`. A card never hard-codes a colour, font, or radius, which is what lets it follow a Paper ↔ Lamplight flip mid-session without being told which theme it is in.

**The kit is a documented API, not just shared code.** Every export carries JSDoc and an entry in `src/kit/manifest.ts` — name, kind, signature, one-line summary, and the file it is defined in. That manifest is the single source for both halves of what the generator knows about the kit (§6): the one-line catalogue rendered into the prompt, and the `view_component` tool that serves an export's full source on demand. Adding an export without adding it to the manifest means the generator never learns it exists.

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

`meta.json` is the source of truth for card metadata; the `cards` table is an index rebuilt by scanning the deck directory on startup (or on demand, via `POST /api/reindex`). Saving a single card indexes just that card instead — a write of one file should not cost a synchronous re-read of every `meta.json` in the tree. `created_at` survives both paths, so re-indexing never rewrites a card's history.

## 5. HTTP API (v0)

| Route | Purpose |
|---|---|
| `GET  /api/decks` | List decks (title/description from `deck.json` §2, due counts, next-due timestamp) and card summaries, ordered by title |
| `GET  /api/queue?deck=&mode=` | Cards for a review session. `mode=review` (default) returns only due cards; `mode=practice` returns every `srs`/`interval` card in the deck, due or not |
| `GET  /api/cards/:id` | Card meta + body: the compiled bundle for `react` cards (built on demand from `card.tsx`, served from the in-memory cache when the source is unchanged), the document for `html`. `meta.format` selects which body field is populated |
| `GET  /api/card-runtime?chunk=` | A vendor chunk (`core` \| `three`) the host inlines into a react card's frame. Built once per boot, cached by the client for the life of the page |
| `POST /api/reviews` | Log a completed review (host bridge calls this on `card:complete`) |
| `POST /api/llm` | LLM proxy. Body `{ messages, system?, maxTokens? }`; replies with an SSE stream of `chunk` / `done` / `error` events. Serves the `llm` card service |
| `POST /api/grade` | The `grade` card service. Body `{ cardId, answer }`; loads `grading.rubric` + `enrich` from the card's `meta.json` and returns `{ verdict, feedback }` via a constrained JSON schema |
| `POST /api/generate` | SSE. Body `{ deckId, prompt }` → `stage`/`brief`/`result`/`error` events plus `ping` heartbeats. Runs the two-stage pipeline and returns a preview; saves nothing. The `result` event carries `{ source, js }` — the `card.tsx` and the bundle the preview renders |
| `POST /api/generate/fix` | SSE. Body `{ brief, source, complaint }` → re-runs only the implementation stage from the same brief. `source` is required: generation only ever produces react cards, so there is no other body to repair |
| `POST /api/generate/keep` | JSON. Body `{ deckId, brief, meta, source, userPrompt }` → recompiles server-side → static checks → writes `card.tsx` + `meta.json` → indexes that one card (no full rescan). 422 on check failure; creates the deck if new. The client sends **source, not the bundle**, so what lands on disk is provably what was checked |
| `POST /api/generate/deck` | SSE. Body `{ prompt, deckId? }` → orchestrator plan (≤10 cards) → per-card build (3 concurrent), auto-saved after static checks. Writes `deck.json` (§2) from the plan once at least one card saves |
| `POST /api/reindex` | Rescan `decks/` and rebuild the card index without a restart (state preserved) |
| `POST /api/dev/reset?deck=` | Wipe `card_state` and `reviews` for one deck, returning every card to "new". Card files on disk are untouched. `deck` is required |

**Model policy.** Both LLM routes resolve the model server-side from
`SKILLCARD_MODEL` (default `claude-sonnet-5`) and clamp `max_tokens` to
`min(requested, 4096)`, defaulting to 1024. A card's `maxTokens` is a request,
not an instruction. `ANTHROPIC_API_KEY` is read from the environment (`.env` at
the project root); without it these two routes answer `503` and every other
route still works.

**Provider layer.** Every model call in the system goes through the Vercel AI
SDK (`ai` + `@ai-sdk/anthropic`) rather than a vendor SDK directly. The wire
shape is unchanged — the Anthropic provider still sends
`output_config.{effort,format}`, and the runtime `llm` / `grade` services still
omit `thinking` entirely — and so is everything cards see: the same SSE `chunk` /
`done` / `error` events, the same raw stop reasons, the same normalized errors
(a rate limit still surfaces as a rate limit, never as a generic 500). Two
things bought the migration: **provider portability**, so experimenting with a
different model per task later is a provider swap rather than a rewrite, and
**first-class agentic tool loops**, which §6's implementation stage depends on.

**Practice sessions.** Practice is free-roam, distinct from review: the user can move back/forward through the queue, skip cards without completing them, and open any single card directly from the deck browser into a practice session. Practice completions write a `reviews` row flagged `practice` (`POST /api/reviews` with `practice: true`) but do **not** advance scheduler state — casual re-visits must not distort the schedule. Review mode remains the committed path: grade → FSRS update → advance.

## 6. Card generation

Generation is a two-stage pipeline with a persisted intermediate:

```
user prompt ─→ brief writer ─→ card brief ─→ card generator ─→ card.tsx + meta.json
                                (persisted)   (kit catalogue +   (the compile is a check;
                                               archetype example) only the source is saved)
```

**The card brief** is the planning artifact: `{ title, objective, topic, tags, archetype, scheduling, interactionSpec, llm, rubric?, randomization?, intervalDays? }` (see `BRIEF_SCHEMA` in `src/server/generate.ts` for the authoritative shape). It is stored with the card in `meta.json.generator = { userPrompt, brief, model, createdAt }`, so every card is self-contained: it carries both the prompt that conceived it and the brief that specified it.

**Two distinct regeneration actions** (this split is the point of the brief):

- **Regenerate** — re-runs the whole pipeline from the original `userPrompt`: a brand-new interpretation, preserving variation.
- **Fix** — re-runs only the implementation from the existing brief, feeding in the previous `card.tsx` and the user's complaint: same concept, repaired execution.

**Prompts are editable files** in `prompts/` (brief writer, card generator, deck orchestrator), loaded per request — tweaking a prompt requires no rebuild or restart. Archetype few-shot examples are the real seed cards read from `decks/` at generation time, not copies embedded in prompt text; all five demo cards are `card.tsx` (§7), so the example is always the format being asked for.

**The implementation stage is an agentic tool loop.** The prompt carries a one-line catalogue of every `@skillcard/kit` export, rendered from the manifest (§3.7), plus one tool — `view_component` — that returns the full source of any single export. The whole kit does not fit in a prompt and most of it is irrelevant to any one card, so the model reads what it is about to build on instead of inferring it: a lookup costs a few thousand tokens, a guessed prop name costs a compile failure and a whole repair round. The loop is capped at 8 steps and the card is whatever the **final** step says. A model that never calls the tool runs exactly as a single-step call always did — the loop is an affordance, not a requirement.

**Single-card flow (journey 1):** `POST /api/generate` streams progress (brief → implementation → checks) and returns the card for **preview** — rendered live in a sandboxed iframe with Keep / Regenerate / Fix. Nothing is saved until Keep. The preview doubles as the load check: `card:ready` must arrive within a timeout (the server has no browser; the previewing client is the validator).

**Deck flow (journey 2):** a deck-orchestrator prompt turns the user's goal into a deck plan — a list of briefs — then the single-card pipeline runs per brief. Deck-mode cards are auto-saved after static checks only (no serial previews); bad cards are repaired via the per-card Fix affordance. Deck modification (journey 3) is deferred.

**`meta.json` is derived from the brief server-side**, not asked of the model — the brief already carries every §2.1 field, so the generator's only job is the module. This removes the malformed-metadata failure class entirely. `libs` is the one field the brief cannot supply: only the compiler knows which allowlisted libraries the module actually imports, so it is filled in from the build rather than persisted (§2.2).

**Validation:** static checks server-side, then a load check client-side in the preview iframe. The static checks are format-aware, and for a `react` card they are:

- `meta.json` conforms to §2.1;
- **the module compiles** — the strictest reviewer in the pipeline, catching syntax errors, unresolved identifiers, and above all an import a sandboxed card cannot have (§2.2);
- it has a default export, so the runtime has a component to mount;
- `complete()` is reachable in the source, so the session can end.

Those last two are the same two questions the HTML checks asked — does the host get a card, and can the session end — restated for a format where the runtime owns the lifecycle. Legacy `html` cards keep the original checks (a complete document, self-contained with no external `src`/`href`, carrying the `card:ready` and `card:complete` signals), which is what a hand-authored one is validated against; deck mode auto-saves react cards only, and no card of either format can be saved dead on disk. On failure the problems feed one automatic fix attempt, then surface to the user; compiler diagnostics are written for the model rather than for a log, and go into the repair complaint verbatim.

**Model policy:** generation resolves its model from `SKILLCARD_GENERATE_MODEL` (default `claude-opus-5`) — separate from the runtime `SKILLCARD_MODEL` — with its own output budget (16k tokens + headroom for thinking, override via `SKILLCARD_GENERATE_MAX_TOKENS`, capped 32k), since whole cards do not fit the runtime services' 4k clamp. Token spend is controlled by **effort, not by disabling thinking**: `SKILLCARD_GENERATE_EFFORT` (default `medium`) is passed as a provider option and reaches the wire as `output_config.effort`. Rationale: quality-critical generation should stay on the Opus tier with effort as the cost lever — Opus at `medium` beats Sonnet at any effort on both cost and quality — and disabling thinking degrades the model where lowering effort does not. The `thinking` parameter is sent as `{ type: "adaptive", display: "summarized" }`: thinking is already on by default at this tier and is billed as output tokens either way, but the API's default `display: "omitted"` returns *empty* thinking blocks, so reasoning never reached a trace. `summarized` changes visibility only — not spend — and `SKILLCARD_GENERATE_THINKING` overrides it (`omitted` restores the hidden-but-running behavior, `disabled` turns thinking off entirely). Model quirks are handled by omission + one-shot self-heal: effort and the `thinking` parameter are each dropped and retried once when a model rejects them (both happen on Haiku-tier). Every knob is documented in `.env.example`.

## 7. Seed archetypes (v0 deliverable)

Hand-authored proof cards, one per pattern, in `decks/demo`. All five are `format: "react"` — a `card.tsx` composed from kit components (§3.7) — and they double as the few-shot examples for generation (§6): the generator is shown the real card of the matching archetype, so the example is always a working card in the format being asked for.

1. **Flip card** — classic prompt/answer, self-graded (`srs`).
2. **Multiple choice** — internally verified (`srs`).
3. **Code challenge** — editor + test runner in a web worker, internally verified (`srs`, `randomized`).
4. **Free response** — typed answer, AI-graded via the `grade` service with enrichment (`srs`).
5. **Explorable** — open-ended interactive widget with AI feedback via raw `llm`, no grade (`adhoc`).

## 8. Deferred (explicitly out of v0)

- Auth, rate limiting, multi-user (the LLM proxy is the designed choke point when they arrive)
- Voice input for free-response cards
- Non-JS code execution (Pyodide et al.)
- Card asset directories. A card is one source file plus its metadata — a `card.tsx` the server compiles, or a self-contained `card.html` — and binary assets have to be inlined as `data:` URIs either way
- **Card storage off the filesystem.** `decks/` is the right shape for a local-first tool and the wrong one for a hosted service. Every write already goes through `saveCard` / `CardRegistry`, so moving the backing store is a change behind that seam rather than a change spread through the codebase
- Deck import/export and sharing
