/**
 * `bun test src/server/pipeline.test.ts`
 *
 * The whole react-card pipeline with the model taken out of it: a known-good
 * `card.tsx` goes in the way a model reply arrives (fenced, with commentary),
 * and comes out the other end as a card the API serves.
 *
 *   extract → compile + check → saveCard → scan → registry → GET /api/cards/:id
 *
 * Everything runs in-process against a throwaway deck tree and an in-memory
 * database, so it costs nothing and proves the parts fit together — which no
 * unit test of any one of them can.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "./db";
import { CardRegistry, scanDecks, validateMeta } from "./decks";
import {
  buildAndCheckCard,
  extractCardSource,
  metaFromBrief,
  saveCard,
} from "./generate";
import { compileCard } from "./cardBuild";
import { createApi } from "./routes";
import { PATHS } from "./paths";
import { CardProvider } from "../kit/context";
import DemoChoiceCard from "../../decks/demo/cards/choice-http-403/card.tsx";
import DemoCodeCard from "../../decks/demo/cards/code-rotate-array/card.tsx";
import DemoExploreCard from "../../decks/demo/cards/explore-regex-semver/card.tsx";
import DemoFlipCard from "../../decks/demo/cards/flip-binary-search/card.tsx";
import DemoFreeResponseCard from "../../decks/demo/cards/free-response-mvc/card.tsx";
import type { ComponentType } from "react";
import type {
  CardBrief,
  CardGenerator,
  CardMeta,
  HostInitPayload,
  QueueItem,
} from "../shared/types";

const CARD_TSX = `import { useState } from "react";
import { CardShell, ChoiceGroup, Feedback, Button, useCard } from "@skillcard/kit";

const CHOICES = [
  { id: "a", label: "O(log n)", correct: true },
  { id: "b", label: "O(n)" },
];

export default function Card() {
  const { complete, rand } = useCard();
  const [picked, setPicked] = useState<string | null>(null);
  const right = picked === "a";

  return (
    <CardShell title="What does binary search cost?" subtitle={\`seed draw \${rand().toFixed(3)}\`}>
      <ChoiceGroup choices={CHOICES} value={picked} revealed={picked !== null} onPick={setPicked} />
      {picked && (
        <>
          <Feedback tone={right ? "right" : "wrong"}>
            Each comparison halves the remaining range.
          </Feedback>
          <Button
            variant="primary"
            onClick={() => complete({ grade: right ? "good" : "again", detail: picked })}
          >
            Continue
          </Button>
        </>
      )}
    </CardShell>
  );
}`;

/** What the model actually returns: prose, a fence, and the module inside it. */
const MODEL_REPLY = `Here is the card:\n\n\`\`\`tsx\n${CARD_TSX}\n\`\`\`\n\nIt uses ChoiceGroup for the options.`;

const BRIEF: CardBrief = {
  title: "Binary search cost",
  objective: "Recall the cost of binary search.",
  archetype: "choice",
  scheduling: "srs",
  topic: "algorithms",
  tags: ["searching"],
  interactionSpec: "Pick the right complexity, see why, continue.",
  rubric: "",
  randomization: "",
  llm: false,
  intervalDays: 0,
};

const GENERATOR: CardGenerator = {
  userPrompt: "a card on binary search cost",
  brief: BRIEF,
  model: "test",
  createdAt: new Date().toISOString(),
};

const decksDir = mkdtempSync(join(tmpdir(), "skillcard-pipeline-"));
afterAll(() => rmSync(decksDir, { recursive: true, force: true }));

/**
 * The demo deck's react cards are the few-shot examples every generated card is
 * written against, so they are held to the same bar as a generated one: valid
 * metadata, a clean compile, and a component that actually mounts.
 *
 * Mounting here is `renderToStaticMarkup`, which runs render but not effects —
 * enough to prove the module is a real component that survives its first render
 * against a real `host:init`, and to pin the opening screen. Anything driven by
 * a click, a keystroke or a host reply is browser territory.
 */
const DEMO_CARDS: {
  slug: string;
  id: string;
  Card: ComponentType;
  /** Copy that must be on screen the moment the card mounts. */
  shows: string[];
  /** Copy that must not be — an answer nobody has asked for yet. */
  hides: string[];
}[] = [
  {
    slug: "flip-binary-search",
    id: "c_flip_binary_search",
    Card: DemoFlipCard,
    shows: ["time complexity of binary search", "Show answer", "sc-shell"],
    hides: ["halves the search space"],
  },
  {
    slug: "choice-http-403",
    id: "c_choice_http_403",
    Card: DemoChoiceCard,
    shows: ["not permitted to perform the action", "403", "405", "Keys: 1–4"],
    // No verdict, and no way past the card, until something is picked.
    hides: ["Re-authenticating will not help", "Continue"],
  },
  {
    slug: "code-rotate-array",
    id: "c_code_rotate_array",
    Card: DemoCodeCard,
    shows: ["rotate(nums, k)", "Run tests", "Show solution", "your code here"],
    hides: ["Continue", "concat("],
  },
  {
    slug: "free-response-mvc",
    id: "c_free_response_mvc",
    Card: DemoFreeResponseCard,
    shows: ["Model-View-Controller", "Submit for grading", "I don’t know"],
    hides: ["Continue"],
  },
  {
    slug: "explore-regex-semver",
    id: "c_explore_regex_semver",
    Card: DemoExploreCard,
    shows: [
      "Match version tags",
      "v10.20.30",
      "Ask the AI for feedback",
      "Nothing entered yet.",
    ],
    hides: ["Thinking…"],
  },
];

describe.each(DEMO_CARDS)("the demo react card $slug", (demo) => {
  const dir = join(PATHS.decks, "demo", "cards", demo.slug);
  const meta = (): CardMeta =>
    validateMeta(
      JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")),
      `demo/${demo.slug}`,
    );

  test("its meta.json is valid and declares the react format", () => {
    const parsed = meta();
    expect(parsed.id).toBe(demo.id);
    expect(parsed.format).toBe("react");
    expect(parsed.libs).toBeUndefined();
  });

  test("its card.tsx compiles with no extra vendor chunks", async () => {
    const compiled = await compileCard(readFileSync(join(dir, "card.tsx"), "utf8"));
    expect(compiled.libs).toEqual([]);
    expect(compiled.warnings).toEqual([]);
    expect(compiled.js).toContain("__SC_CARD");
  });

  test("it mounts against host:init and opens with its question", () => {
    const init: HostInitPayload = {
      sessionId: "s_demo",
      seed: 7,
      theme: {},
      meta: meta(),
    };
    const html = renderToStaticMarkup(
      <CardProvider init={init}>
        <demo.Card />
      </CardProvider>,
    );
    expect(html).toContain("sc-shell");
    for (const text of demo.shows) expect(html).toContain(text);
    for (const text of demo.hides) expect(html).not.toContain(text);
  });
});

describe("generation pipeline, end to end", () => {
  test("a model reply becomes a card the API serves", async () => {
    /* 1. extract ---------------------------------------------------- */
    const source = extractCardSource(MODEL_REPLY);
    expect(source).toBe(CARD_TSX);

    /* 2. compile + check -------------------------------------------- */
    const meta = metaFromBrief(BRIEF, GENERATOR);
    const { problems, compiled } = await buildAndCheckCard(meta, source);
    expect(problems).toEqual([]);
    expect(compiled).not.toBeNull();
    expect(meta.format).toBe("react");
    expect(meta.libs).toBeUndefined();

    /* 3. save -------------------------------------------------------- */
    const saved = saveCard({
      deckId: "pipeline",
      meta,
      source,
      js: compiled!.js,
      decksDir,
    });
    const dir = join(decksDir, "pipeline", "cards", "binary-search-cost");
    expect(saved.cardId).toBe(meta.id);
    expect(readFileSync(join(dir, "card.tsx"), "utf8")).toBe(`${source}\n`);
    expect(readFileSync(join(dir, "card.js"), "utf8")).toContain("__SC_CARD");

    const onDisk = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
    expect(() => validateMeta(onDisk, "pipeline")).not.toThrow();
    expect(onDisk.format).toBe("react");

    /* 4. scan -------------------------------------------------------- */
    const scan = scanDecks(decksDir);
    expect(scan.errors).toEqual([]);
    expect(scan.cards.map((c) => c.id)).toEqual([meta.id]);

    /* 5. serve ------------------------------------------------------- */
    const db = openDb(":memory:");
    const registry = new CardRegistry(db, decksDir);
    expect(registry.refresh()).toMatchObject({ count: 1, errors: [] });

    const api = createApi(db, registry);
    const res = await api.request(`/cards/${meta.id}`);
    expect(res.status).toBe(200);

    const item = (await res.json()) as QueueItem;
    expect(item.id).toBe(meta.id);
    expect(item.deckId).toBe("pipeline");
    expect(item.format).toBe("react");
    expect(item.html).toBeUndefined();
    expect(item.js).toContain("__SC_CARD");
    expect(item.meta.format).toBe("react");
    expect(item.meta.title).toBe(BRIEF.title);

    const queue = (await (
      await api.request("/queue?deck=pipeline&mode=practice")
    ).json()) as { count: number; items: QueueItem[] };
    expect(queue.count).toBe(1);
    expect(queue.items[0]!.format).toBe("react");
    expect(queue.items[0]!.js).toBe(item.js);

    db.close();
  });

  test("a hand-edited card.tsx is recompiled on the next read", async () => {
    const db = openDb(":memory:");
    const registry = new CardRegistry(db, decksDir);
    registry.refresh();
    const [card] = registry.all();
    expect(card).toBeDefined();

    const dir = card!.dir;
    const before = readFileSync(join(dir, "card.js"), "utf8");
    expect(await registry.js(card!.id)).toBe(before);

    // Edit the source and make sure it is newer than the artifact.
    const edited = CARD_TSX.replace(
      "What does binary search cost?",
      "What does bisection cost?",
    );
    writeFileSync(join(dir, "card.tsx"), edited, "utf8");
    // Age the artifact rather than post-dating the source: "card.js is older
    // than card.tsx" is exactly the state an editor leaves behind, and the
    // filesystem's second-granularity would otherwise make this a coin flip.
    const earlier = new Date(Date.now() - 5000);
    utimesSync(join(dir, "card.js"), earlier, earlier);

    const rebuilt = await registry.js(card!.id);
    expect(rebuilt).toContain("bisection");
    expect(rebuilt).not.toBe(before);
    // …and the artifact on disk was refreshed, not just the reply.
    expect(readFileSync(join(dir, "card.js"), "utf8")).toContain("bisection");
    expect(statSync(join(dir, "card.js")).mtimeMs).toBeGreaterThanOrEqual(
      statSync(join(dir, "card.tsx")).mtimeMs,
    );
    // The rebuilt artifact is now the cache: reading again does not rebuild.
    expect(await registry.js(card!.id)).toBe(`${rebuilt.replace(/\n$/, "")}\n`);

    db.close();
  });

  test("a card.tsx that stops compiling is reported, not served", async () => {
    const db = openDb(":memory:");
    const registry = new CardRegistry(db, decksDir);
    registry.refresh();
    const [card] = registry.all();

    writeFileSync(join(card!.dir, "card.tsx"), 'import x from "lodash";\n', "utf8");
    const earlier = new Date(Date.now() - 5000);
    utimesSync(join(card!.dir, "card.js"), earlier, earlier);

    expect(registry.js(card!.id)).rejects.toThrow(/lodash/);
    await registry.js(card!.id).catch(() => {});
    expect(registry.errors.join("\n")).toContain("lodash");

    const api = createApi(db, registry);
    const res = await api.request(`/cards/${card!.id}`);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("card_build_failed");

    // The queue survives it: the card is listed, just without a body.
    const queue = (await (
      await api.request("/queue?deck=pipeline&mode=practice")
    ).json()) as { items: QueueItem[] };
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]!.js).toBeUndefined();

    db.close();
  });
});
