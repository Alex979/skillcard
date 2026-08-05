import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "./paths";
import { LlmError } from "./llm";
import { KIT_MANIFEST, type KitEntry, type KitEntryKind } from "../kit/manifest";

/**
 * Generation prompts live as editable files in `prompts/` and are read from disk
 * on every request (SPEC §6) — tweaking a prompt needs no rebuild and no
 * restart. Nothing is cached here on purpose.
 *
 * Template syntax is deliberately trivial: `{{name}}` is replaced by the
 * supplied string. A placeholder with no matching variable renders empty and
 * warns, rather than throwing — a prompt file is something a human edits live,
 * and a typo there should degrade the prompt, not 500 the request.
 */
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export type PromptName = "brief-writer" | "card-generator" | "deck-orchestrator";

export function promptPath(name: PromptName): string {
  return join(PATHS.prompts, `${name}.md`);
}

export function loadPrompt(
  name: PromptName,
  vars: Record<string, string> = {},
): string {
  const file = promptPath(name);
  if (!existsSync(file)) {
    throw new LlmError(
      500,
      "prompt_missing",
      `Generation prompt "${name}" not found at ${file}. Card generation needs ` +
        `the prompt files in prompts/ next to the project root.`,
    );
  }
  const raw = readFileSync(file, "utf8");
  return raw.replace(PLACEHOLDER, (match, key: string) => {
    if (key in vars) return vars[key]!;
    console.warn(`[skillcard] prompt "${name}": unknown placeholder ${match}`);
    return "";
  });
}

/* ------------------------------------------------------------------ */
/* {{componentCatalogue}} — what the card generator is told exists      */
/* ------------------------------------------------------------------ */

const SECTIONS: Array<{ kind: KitEntryKind; heading: string; lead: string }> = [
  {
    kind: "hook",
    heading: "Hooks",
    lead: "The card's whole connection to the host. Nothing else talks to it.",
  },
  {
    kind: "component",
    heading: "Components",
    lead:
      "Already themed and keyboard-accessible. Compose these before writing your own markup.",
  },
  {
    kind: "util",
    heading: "Seeded randomness",
    lead:
      "All take the `rand` from `useCard()` as their first argument, so a session replays identically.",
  },
];

/**
 * Render the kit catalogue that fills `{{componentCatalogue}}` in
 * `prompts/card-generator.md`.
 *
 * Deliberately separable from both the manifest and the prompt file: a later
 * phase swaps the hand-maintained {@link KIT_MANIFEST} for entries harvested
 * out of the kit's JSDoc. That change should not touch the prompt template.
 *
 * The catalogue is one line per export on purpose — the whole kit does not fit
 * in a prompt, and most of it is not needed for any one card. {@link viewKitSource}
 * is the other half of the deal: the model reads the summary here and pulls the
 * full source of whatever it actually builds on.
 */
export function renderComponentCatalogue(
  entries: readonly KitEntry[] = KIT_MANIFEST,
): string {
  const blocks: string[] = [];

  for (const section of SECTIONS) {
    const matching = entries.filter((entry) => entry.kind === section.kind);
    if (matching.length === 0) continue;

    blocks.push(`### ${section.heading}`, section.lead);
    for (const entry of matching) {
      blocks.push(
        `**\`${entry.signature}\`**  \n${entry.summary}` +
          (entry.notes?.length
            ? `\n${entry.notes.map((note) => `- ${note}`).join("\n")}`
            : ""),
      );
    }
  }

  return blocks.join("\n\n");
}

/* ------------------------------------------------------------------ */
/* view_component — one kit export's full source, on demand             */
/* ------------------------------------------------------------------ */

/**
 * Where the kit lives on disk. Same assumption `PATHS.prompts` makes: the
 * project tree is present next to the process CWD, whether the server runs from
 * `src/server/index.ts` or from `dist/server/index.js`.
 */
const KIT_DIR = join(PATHS.root, "src", "kit");

/** What the `view_component` tool hands back — and what tracing records. */
export interface KitSourceResult {
  /** False when the name did not resolve or the file could not be read. */
  ok: boolean;
  /** The canonical manifest name, when the (possibly sloppy) input resolved. */
  name?: string;
  /** Repo-relative path of the file that was read. */
  path?: string;
  /** Exactly the text the model receives as the tool result. */
  text: string;
}

/**
 * Resolve whatever the model typed to a manifest entry.
 *
 * Forgiving on purpose: `<CodeRunner />`, `components/CodeRunner.tsx` and
 * `coderunner` all mean the same export, and a round trip spent correcting
 * punctuation is a round trip not spent on the card. Anything that still does
 * not match falls through to the error text, which lists every valid name.
 */
function resolveEntry(
  name: string,
  entries: readonly KitEntry[],
): KitEntry | undefined {
  const bare = (name.split(/[/\\]/).pop() ?? "")
    .replace(/\.[jt]sx?$/i, "")
    .replace(/[^A-Za-z0-9_]/g, "");
  const exact = entries.find((entry) => entry.name === bare);
  if (exact) return exact;
  const lower = bare.toLowerCase();
  return entries.find((entry) => entry.name.toLowerCase() === lower);
}

/**
 * Serve one `@skillcard/kit` export's full source to the card generator.
 *
 * The catalogue gives the model a signature and a sentence; this gives it the
 * file, so it can read the real props, defaults and behaviour of anything it is
 * about to build on instead of inferring them. A wrong prop name is a build
 * failure and costs a whole repair round — a lookup costs a few thousand tokens.
 *
 * Never throws: a bad name comes back as the tool result, phrased so the model
 * can correct itself on the next step rather than as an error that ends the run.
 */
export function viewKitSource(
  name: string,
  entries: readonly KitEntry[] = KIT_MANIFEST,
  kitDir: string = KIT_DIR,
): KitSourceResult {
  const entry = resolveEntry(name, entries);
  if (!entry) {
    return {
      ok: false,
      text:
        `No kit export named "${name}". view_component serves one export of ` +
        `@skillcard/kit, by its exact exported name. Valid names: ` +
        `${entries.map((e) => e.name).join(", ")}.`,
    };
  }

  const path = `src/kit/${entry.file}`;
  const file = join(kitDir, ...entry.file.split("/"));
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (err) {
    return {
      ok: false,
      name: entry.name,
      path,
      text:
        `${entry.name} is documented as living in ${path}, but that file could ` +
        `not be read (${(err as Error).message}). Work from its catalogue ` +
        `signature instead.`,
    };
  }

  return {
    ok: true,
    name: entry.name,
    path,
    // The path header matters: it tells the model this is library source it is
    // reading, not a file it is being asked to write.
    text: `// ${path} — source of \`${entry.name}\`, exported from @skillcard/kit\n\n${source}`,
  };
}
