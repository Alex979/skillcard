import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "./paths";
import { LlmError } from "./llm";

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
