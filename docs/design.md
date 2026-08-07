# Skillcard — "The Atelier" Design Brief (v3)

The definitive design direction for the Skillcard redesign. This brief governs the approved mockup AND the real implementation. v3 supersedes v1: the dark theme is now **Lamplight**, and the analog-print layer (grain, letterpress, filled pills) is fixed material, not a suggestion.

## 1. Product context

Skillcard is a local-first spaced-repetition tool where every flashcard is a full interactive widget (code challenges, AI-graded free response, flip cards, explorables), AI-generated from a prompt, scheduled with FSRS. Audience: **serious learners** doing deliberate practice — not only developers. Voice: calm, literate, encouraging without cheerleading. Copy is plain, active, specific ("Review 5", "Nothing due until tomorrow"), sentence case everywhere, no exclamation marks.

## 2. Identity in one line

**A learning atelier**: a beautiful study desk, not software. Warm textured paper, ink-and-botanical duotone, expressive serif display type. The app should feel like a private press edition of a study tool — crafted, quiet, literary.

## 3. Design tokens

### 3.1 Color — light theme "Paper" (default)

| Token | Value | Use |
|---|---|---|
| `bg` | `#f3ede2` | page background (desk), carries grain texture |
| `surface` | `#faf6ec` | sheets/panels sitting on the desk |
| `surface-alt` | `#ebe3d3` | nested rows, inputs, secondary fills |
| `border` | `#d8cdb8` | hairlines (1px) |
| `border-strong` | `#b9ab90` | emphasized rules, focused inputs |
| `fg` | `#2a2029` | ink — warm near-black with plum undertone |
| `muted` | `#7d7280` | secondary text, marginalia |
| `primary` (aubergine) | `#5a3260` | actions, links, brand, selected states |
| `primary-hover` | `#6e4275` | |
| `primary-fg` | `#f6f1e7` | text on aubergine |
| `secondary` (moss) | `#6e7f4d` | counterpoint: success, "right" verdicts, growth/progress, leaf strokes |
| `secondary-deep` | `#55663a` | moss as text on paper |
| `danger` (madder) | `#a84a38` | errors, "wrong" verdicts, destructive |
| `warn-bg` | `#f0e4c8` / border `#cdb984` / fg `#6d5a24` | warning banners (parchment amber) |

### 3.2 Color — dark theme "Lamplight"

The same desk after dark: a warm charcoal-brown room lit by a lamp, **not** a plum-tinted grey. Aubergine survives only as accent ink — it never becomes the substrate.

| Token | Value |
|---|---|
| `bg` | `#1a1613` |
| `surface` | `#251f18` |
| `surface-alt` | `#322a21` |
| `border` | `#453b2f` |
| `border-strong` | `#5d5042` |
| `fg` | `#ede5d6` |
| `muted` | `#a3978a` |
| `primary` | `#c393c6` (lightened aubergine) — `primary-fg` `#241c28` |
| `primary-hover` | `#d1a6d3` |
| `secondary` | `#9fb373` ; `secondary-deep` `#aabc85` (moss as text) |
| `danger` | `#d98a77` |
| `warn` | bg `#3a3120` / border `#6d5c33` / fg `#e5cf95` |

**Tints and washes are recalibrated per theme.** Tints are `color-mix(in srgb, <hue> N%, var(--surface))`; washes mix against `transparent`. The warm brown base swallows pigment, so the ink tint needs roughly double the aubergine to still read as aubergine, and moss needs more to separate from the surface.

| Token | Paper | Lamplight |
|---|---|---|
| `tint-moss` | 10% | 19% |
| `tint-moss-hi` | 15% | 26% |
| `tint-ink` | 7% | 16% |
| `tint-ink-hi` | 12% | 24% |
| `wash-moss` | 7% | 13% |
| `wash-danger` | 7% | 13% |
| `wash-ink` | 8% | 17% |

### 3.3 Typography (self-hosted, no system stacks)

- **Display: Fraunces** (variable; use `opsz` auto, weights 340–620, `font-variation-settings` welcome — the mockup uses `SOFT` 2–6 and `WONK` 0–1 to loosen the largest editorial settings). Headings, deck titles, card titles, wordmark, session numbers. Italic Fraunces for editorial accents (taglines, brief objectives, empty-state invitations). Letter-spacing slightly negative at large sizes (-0.015em; -0.02em on the biggest).
- **Body/UI: Work Sans** (variable 300–700). All UI text, card prose, buttons (weight 500), labels.
- **Utility: IBM Plex Mono** (400/500). Metadata: archetype tags, deck ids, card counts, timestamps, code, keyboard hints. Tags set at 11px, uppercase, tracking 0.08em.

Scale (light theme baseline): body 15px/1.6; card prose 16px/1.6; h1/wordmark ~20px Fraunces 600; section headers ("On your desk") italic Fraunces ~19px with a hairline rule; deck cover titles 26px Fraunces 560; card title inside session sheet 26px Fraunces 560.

### 3.4 Shape, depth, texture

- **Radius:** sheets/panels `10px`; buttons `7px`; rows `8px`; tags `999px` (pill). Settled — tags are pills, filled; no square variant.
- **Spacing:** 4pt scale, 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64 / 96.
- **Shadows:** soft diffuse only on sheets, overlays and lifted controls (`--shadow-sheet`, `--shadow-lift`, `--shadow-btn` — values in §4). Dark theme deepens alpha and pushes the blur out.
- **Grain:** subtle paper grain over the whole viewport, opacity `0.055` on Paper / `0.085` on Lamplight; sheets take half strength (`0.028` / `0.042`) so the stock reads smoother than the desk. Must be imperceptible as "noise", perceptible as "paper". Full spec in §4.
- **Desk tint:** a flat overlay on the page background — `rgb(42 32 41 / .05)` light, `rgb(12 6 0 / .10)` dark — to keep the desk fractionally deeper than the sheets on it.
- **Hairline rules used editorially:** 1px `border` color separating sections, like a book's rules.

### 3.5 Motion

Calm & gentle: `180ms` on state changes, `120ms` on presses, easing `cubic-bezier(.22, .61, .36, 1)`. Hover lifts of 1px max on sheets and grade buttons. `prefers-reduced-motion` collapses all durations. No bounces, no confetti. The only looping animations are the generation pipeline's spinner and a 1.8s opacity "breathe" on the active stage.

### 3.6 Icons

Phosphor-thin-style inline SVGs (stroke 1.25 at a 17px box; 14px small, 20px large), used sparingly: plus, moon/sun (theme), arrow-left, sparkle (generate), warning triangle. Everything else stays typographic (✓, ·, →, §).

## 4. The analog-print layer (the signature material)

This is what makes the surface feel printed rather than rendered. It is four things: grain, letterpress, filled pills, and the shadow/focus pair.

### 4.1 Paper grain

One SVG `feTurbulence` tile, inlined as a data-URI — `fractalNoise`, `baseFrequency 0.9`, `numOctaves 2`, `stitchTiles stitch`, on a 200×200 rect, painted at `background-size: 200px 200px`:

```
url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url(%23g)'/%3E%3C/svg%3E")
```

- Applied as a **fixed, full-viewport overlay** (`position: fixed; inset: 0; pointer-events: none`) that sits **above** the sheet fills. This is the load-bearing detail: the grain must read as the tooth of the paper everything is printed *on*, not a texture sitting behind a lid.
- Opacity `0.055` on Paper, `0.085` on Lamplight.
- Sheets, covers and specimen panels carry their own half-strength `::after` at `0.028` / `0.042`, `border-radius: inherit`, also pointer-events none — smoother stock, still stock.

### 4.2 Letterpress

Every button takes a 1px impression when pressed: `transform: translateY(1px)` plus an inset shadow `--press`. Primary buttons press deeper with `--press-deep`. Choice rows and grade buttons share the same treatment. Duration `120ms`, and it is disabled along with everything else under `prefers-reduced-motion`.

| Token | Paper | Lamplight |
|---|---|---|
| `press` | `inset 0 1px 2px rgb(42 32 41 / .16)` | `inset 0 1px 2px rgb(0 0 0 / .42)` |
| `press-deep` | `inset 0 1px 3px rgb(20 12 20 / .30)` | `inset 0 1px 3px rgb(0 0 0 / .38)` |

### 4.3 Filled pill tags

Plex Mono 11px, uppercase, tracking 0.08em, padding `4px 9px 3px`, pill radius, hairline `border` — **filled** with `surface-alt` and set in `muted`. Two accented variants:

- **ink** — border `color-mix(primary 38%, border)`, text `primary`, fill `wash-ink`.
- **moss** — border `color-mix(secondary 42%, border)`, text `secondary-deep`, fill `wash-moss`.
- **bare** — transparent fill, used only where a tag sits inside an already-filled row.

### 4.4 Shadows

| Token | Paper | Lamplight |
|---|---|---|
| `shadow-sheet` | `0 1px 2px rgb(42 32 41 / .06), 0 6px 24px rgb(42 32 41 / .07)` | `0 1px 2px rgb(0 0 0 / .34), 0 8px 28px rgb(0 0 0 / .40)` |
| `shadow-lift` | `0 2px 4px rgb(42 32 41 / .07), 0 10px 32px rgb(42 32 41 / .09)` | `0 2px 5px rgb(0 0 0 / .38), 0 14px 38px rgb(0 0 0 / .46)` |
| `shadow-btn` | `0 1px 2px rgb(42 32 41 / .10)` | `0 1px 2px rgb(0 0 0 / .40)` |

### 4.5 Focus

`2px` solid aubergine (`primary`) outline at `outline-offset: 2px`, on every interactive element — buttons, rows, links, textareas and inputs alike. Inputs keep the outline *and* darken their border to `border-strong`. Non-negotiable in both themes.

## 5. The signature element: seeded botanical marks

Every deck gets a unique **botanical linework mark** — thin ink-line stems/leaves/seed-heads in the duotone (aubergine stems `primary`, moss foliage `secondary`), drawn like plates from an old botanical folio. Deterministically derived from the deck id (hash → branch count, curve, leaf shape, tilt). It appears:

- Large (~118×144) on deck covers, anchored to the top-right corner and partially cropped by the sheet edge.
- Small (~30px) on shelf rows; larger and moss-forward (~96×110) as the session flourish on the end-of-session sheet.
- As faint oversized marginalia on the Writing Desk page (one stem, opacity 0.07 light / 0.10 dark, behind content).

Style rules: stroke-only (stems 1.6, thin stems 1.25, leaves 1.35, veins 1.0 at 0.7 opacity), `vector-effect: non-scaling-stroke`, no fills except tiny seed dots, asymmetric, organic curves (quadratic beziers), never clip-art symmetrical. In the mockup these are hand-drawn SVGs (4 distinct ones, one per demo deck) obeying these rules; the real implementation will generate them from a seed.

## 6. Screens

### 6.1 The Library (home)

- **Masthead** (persistent, slim 56px): left — wordmark "Skillcard" in Fraunces 600 with a small aubergine seed-dot ornament; right — ghost "New deck" button (plus icon), theme toggle (moon/sun). Bottom hairline rule. Condenses/quiets during sessions.
- **Section: "On your desk"** — italic Fraunces section heading with a hairline rule. Decks with cards due now, as large **notebook covers** (grid, 2 across): botanical mark, deck title in Fraunces 26, metadata line in Plex Mono ("8 cards · 5 due"), primary button "Review 5" (aubergine fill), quiet "Practice" text button. Cover sheets are `surface` with hairline border + `shadow-sheet`, lifting to `shadow-lift` and `translateY(-1px)` on hover.
- **Section: "Shelf"** — compact rows for decks with nothing due: small botanical mark (30px), serif title, mono metadata ("Nothing due until tomorrow" / "On demand"), quiet Practice action, caret to expand.
- **Expanded deck**: inline card list — each row: card title (Work Sans), archetype tag (mono pill: CHOICE / FLIP / CODE / FREE / EXPLORE), due marginalia right-aligned in mono muted ("due now" in moss, "3d", "on demand"). Row hover = faint `surface-alt`. Footer row of the expanded list: quiet "New card" (sparkle icon) and "Reset progress" (muted, becomes danger on `wash-danger` on hover).
- **Empty state**: a dashed-hairline invitation panel in italic Fraunces — "Your desk is clear. Build a deck from something you want to learn." with a New deck button.

### 6.2 The Session (review) — "sheet on the desk"

- Whisper header row: "← Library" quiet button; center: deck title (Work Sans 500) with "· 3 of 12" in mono muted; right: mode tag if practice ("PRACTICE" mono pill).
- **Progress**: a 2px ink progress line — aubergine fill over hairline track — sitting directly above the sheet, width = sheet width, filling left→right as cards complete. No percentage text.
- **The sheet**: the card iframe area as a raised paper sheet — `surface`, 10px radius, `shadow-sheet`, generous margin, fills remaining viewport height.
- **Card interior demo (inside the sheet)** — a `choice` archetype card fully styled in the new system: eyebrow in Plex Mono 11 caps muted ("UNITY · PHYSICS"), title in Fraunces 26 (inline `code` set in mono on a `surface-alt` chip), prose in Work Sans 16, four choice rows (keyboard digit hints in mono keycaps at row left, hover states, one selected-correct in `tint-moss` with a ✓), a **Feedback banner** in "right" tone (moss left rule 3px over `wash-moss`, explains why; wrong tone swaps to danger/`wash-danger`), and the **SelfGrade row**: four buttons Again/Hard/Good/Easy with mono `1–4` hints and micro-hints beneath ("Blank — show it soon" etc). "Good" carries the emphasis: `tint-ink` fill, aubergine-mixed border, aubergine label.
- Practice footer variant: "← Back" / "Skip →" quiet buttons on a hairline strip with a mono note right-aligned.

### 6.3 Session complete

Small centered sheet (max 620px): botanical flourish (the deck's mark, larger, moss-forward), "Session complete" in Fraunces 28, "12 cards reviewed · next due tomorrow at 9:00" in Work Sans muted with mono numbers, primary "Back to library". Calm — a settled full-stop, not a celebration.

### 6.4 The Writing Desk (generation, full page)

Replaces the modals. Two columns on desktop (5/7 split), collapsing to one below 1100px.

- Page header: "The writing desk" italic Fraunces 32 + subtitle "Commission a card for *Unity Game Dev Foundations*" (deck name italic).
- **Left column — the commission**: label "What should this card teach?"; a large textarea styled as a sheet (paper surface, hairline, `shadow-sheet`, italic serif placeholder); beneath it the button row: primary "Generate" (sparkle), then after generation "Keep" (primary) / "Regenerate" / "Fix…" (quiet). Below: **the pipeline as margin notes** — a vertical list with a hairline spine: "Writing the brief ✓" / "Implementing the card ↻ (in progress)" / "Checking the card ·" / "Saving ·" — mono glyphs, Work Sans labels, completed in moss, active in aubergine with a breathing dot, pending muted.
- Below stages: **the brief** as a set-off editorial block: card title in Fraunces 22, archetype + scheduling tags as mono pills, objective in italic Fraunces with a `border-strong` left hairline.
- **Right column — the proof**: label "Preview — the card must boot here to pass"; a preview sheet (same raised-paper treatment as the session sheet, min 400px) containing a miniature card render (a flip archetype front); beneath in muted mono: "Nothing is saved until you press Keep · claude-opus-5".
- Faint oversized botanical stem bleeding off the page corner.

### 6.5 Dark theme

The theme toggle in the masthead flips the whole page to Lamplight tokens via `data-theme="dark"` on the root element. All plates must look intentional in both themes — no plate is designed for one and tolerated in the other.

## 7. Demo content (use exactly this, real-feeling)

Decks:
1. **Unity Game Dev Foundations** — id `unity-game-dev-foundations`, 8 cards · 5 due → on the desk. Cards (for expanded list): "When does FixedUpdate actually run?" (CHOICE, due now) · "Rigidbody vs Transform movement" (CHOICE, due now) · "Write the jump impulse" (CODE, due now) · "Explain the game loop in your own words" (FREE, due now) · "Coroutines: what does yield return null do?" (CHOICE, due now) · "Serialized fields and the Inspector" (FLIP, 2d) · "Colliders and triggers" (CHOICE, 4d) · "Explore: gravity scale playground" (EXPLORE, on demand).
2. **Spanish: Subjunctive Triggers** — id `spanish-subjunctive`, 12 cards · 3 due → on the desk.
3. **Demo: Card Patterns** — id `demo`, 5 cards, nothing due until tomorrow → shelf.
4. **Anatomy: The Hand** — id `anatomy-hand`, 9 cards, on demand → shelf.

## 8. Mockup deliverable format

One self-contained `mockup.html` (no external requests; fonts base64-embedded). Structure: a slim fixed intro strip ("Skillcard — design direction · Plates I–IV · toggle theme") then the plates stacked vertically, each introduced by a small plate label (mono, e.g. "PLATE I — THE LIBRARY") and rendered at realistic desktop width (1200px canvas, centered). Plates: I Library, II Session (with complete-state as a smaller companion), III Writing desk, IV a type-and-token specimen (palette chips with hex, type samples, tag/button/feedback/warning/input specimens, botanical marks, shadow and texture swatches). Interactions: theme toggle actually works; hover states real; everything else static. Keyboard focus visible (2px aubergine outline, offset 2). `prefers-reduced-motion` respected. Page background = desk texture throughout, plates sit on it as sheets — the mockup itself demonstrates the material system.

## 9. Rejected experiments

Tried on the way to v3 and dropped:

| Experiment | Why it was dropped |
|---|---|
| **Purple-neutral dark theme ("Midnight ink")** | The plum-tinted greys read cold and synthetic next to the cream light theme — it looked like a different product after dark. Replaced by the warm charcoal-brown of Lamplight. |
| **Outline stamp tags** | Unfilled, thin-outline tags looked weightless and fought the hairline rules they sat next to. Replaced by filled pills (§4.3). |
| **Plate-impression rules** | Heavy embossed/debossed rules around sections read as skeuomorphic chrome rather than print. Hairlines carry the editorial structure instead. |
| **Film photo assets** | Photographic paper/desk imagery was too literal, broke the "no external requests" constraint, and fought the duotone. The grain tile does the same job procedurally. |

## 10. Implementation map

Where the tokens actually live in the repo.

- **`src/web/styles.css` — the source of truth.** A plain `:root` / `[data-theme="dark"]` block holds the raw palette under `--pal-*` names, plus the material vars (grain image and opacities, shadows, press, tints/washes, motion). A Tailwind v4 `@theme static inline` block then maps those onto the semantic `--color-*` / `--radius-*` / `--font-*` names that generate the utilities. The theme flips by setting `data-theme="dark"` on `<html>`; the choice is persisted in `localStorage` under `skillcard-theme` and applied by an inline script in `src/web/index.html` before first paint (no flash).
- **Three surfaces: desk → frame → sheet.** The page itself is the desk — `--color-bg` under the `--desk-tint` wash — and the app is a folio laid on it: one `.app-frame` in `App.tsx` wraps *every* view, painted in clean `--color-bg` with a hairline border, a 12px radius and `--shadow-sheet`, capped at 1440px with a `--frame-gap` of desk showing all round (padding on `#root`, so a long page keeps the gap at the bottom too). Sheets (`.panel`, `.card-sheet`) are the third step, `--color-surface`, and card interiors are one lighter again on the `card-*` ramp. Below `sm` the frame goes full-bleed — no margin, border or radius — because a phone has no room to spend on desk. The frame is a flex column and `#root` is one too, which is what keeps the session's height math working: the session's `<main>` is the flex child that takes whatever the frame has left, so the card iframe grows into the viewport minus the frame margins instead of hanging off a `100dvh` of its own.
- **Navigation is hash history** — `src/web/router.ts`, hand-rolled, no dependency. Each screen has a hash entry (`#/`, `#/new-deck`, `#/deck/<id>/new-card`, `#/deck/<id>/review`, `#/deck/<id>/practice`, `#/deck/<id>/practice/<cardId>`), so the browser's back button walks back through the app instead of leaving the site. `parseRoute`/`formatRoute` are pure and tested (`router.test.ts`); ids are percent-encoded, and an unreadable hash is the library rather than an error. The hash is an internal mechanism — nothing in the UI links to one. `App.tsx` restores whatever a route implies: the library and the writing desk render directly (a `write-card` route whose deck is gone falls back to the library with an error banner), and a session route re-fetches its queue, which loses the position on purpose — the old queue no longer exists, and what is due *now* is the honest answer.
- **`src/web/theme.ts`** — derives the card-facing `--sc-*` map from the *live computed* host variables, so cards inherit whatever the host theme currently is. `TOKENS` is the map (card name → host name); `FALLBACK` mirrors the Paper values for the no-DOM case. Tints and washes are handed over **pre-mixed** (`--card-tint-*` / `--card-wash-*` in `styles.css`, mixed against the card ramp) because their percentages differ per theme and a card is never told which theme it is in.
- **`src/kit/runtime/styles.ts` (`BASE_CSS`)** — the stylesheet injected into every card iframe: the card half of the same system, using only `var(--sc-*)`. Its `:root` block is a Paper fallback for a frame that never receives `host:init`. No grain lives in here — the host's fixed grain overlay composites over the iframe, and the session sheet adds its half-strength pass on top of the frame, so a third layer would only muddy the type.
- **The `--sc-*` three-way sync** — `BASE_CSS` uses the names, `theme.ts` maps and mirrors them, `styles.css` declares what they point at. Nothing fails loudly if one leg drifts (an unset custom property just paints as nothing), so `src/web/theme.test.ts` is the compiler for it.
- **Fonts** — self-hosted woff2 subsets (latin + latin-ext) under `src/web/public/fonts/`, declared with `@font-face` in `styles.css`. Vite serves `public/` at the root in dev and copies it into `dist/web` for production, which the Hono server serves statically.
- **Fonts inside the card frame** — the same files, by absolute path. A card runs in `<iframe sandbox="allow-scripts" srcdoc>`: an opaque origin, but an `about:srcdoc` document inherits its embedder's base URL, so the `@font-face` rules in `BASE_CSS` resolve `/fonts/*.woff2` against the host's own server. Font fetches are always CORS-mode and an opaque origin sends `Origin: null`, so both delivery paths answer with `Access-Control-Allow-Origin: *`, scoped to `/fonts/`: a middleware in `vite.config.ts` for dev, and one in `src/server/index.ts` for production. `font-display: swap` plus the system stacks in `--sc-font*` mean no card ever waits on a font. Base64-inlining them into the srcdoc was the alternative and was not needed.
- **The writing desk** — `src/web/WritingDesk.tsx` is the page shell both generation journeys share: masthead with the way back, the editorial header, the 5/7 measure that collapses at 1100px, the marginal stem (`.mark-ghost`, the deck's own plate at 7%/10%), and the pipeline margin notes. `WriteCard.tsx` and `WriteDeck.tsx` are the two commissions on it. It is a **view, not an overlay** — `App.tsx` switches on `{ kind: "write-card", deckId }` / `{ kind: "write-deck" }` alongside `decks` and `session` — because generation lasts minutes and is the only thing the user is doing while it runs. The pipeline's four rows are derived from the `stage` SSE events rather than stored, and `save` is the one stage the stream never narrates (`/api/generate` writes nothing), so the page reports that row off the Keep request. Leaving mid-run is a `ConfirmDialog` ("Stop generating?") rather than a dead button; confirming unmounts the page and the `AbortController` in its cleanup abandons the stream. The back button asks the same question through the same dialog — the desk installs a leave guard (`useLeaveGuard`) while a run is in flight, the router holds the desk's history entry in place while the dialog is up, and answering yes runs whichever navigation was asked for. The preview is the ordinary `CardFrame` inside a `.card-sheet` — the same path a session uses, so the proof is rendered exactly as the card will be. `Overlay.tsx` stays as the modal shell `ConfirmDialog` is built on.
- **The card frame's bootstrap `<style>`** — `buildReactSrcDoc` writes the `--sc-*` map into the document itself, ahead of `host:init`. Cards get their colours a paint earlier, and the pre-kit error guard in `CardFrame.tsx` has a palette to render its report in (without it, a card that throws while loading reported in black on Lamplight).
