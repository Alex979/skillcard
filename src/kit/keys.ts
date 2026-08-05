/**
 * Shared keyboard-shortcut guards.
 *
 * Several kit components bind bare keys on `document` (digits in `ChoiceGroup`
 * and `SelfGrade`, Enter/Space in `RevealPanel`). Every one of them has to
 * answer the same question first — "is the learner typing right now?" — and the
 * answer must not differ between them: a `<select>` that swallows digits in one
 * component but not another is a bug the card author cannot see.
 */

/**
 * True when the focused element is somewhere the learner enters input, so a
 * bare-key shortcut must leave the key alone.
 *
 * Covers `<input>`, `<textarea>`, `<select>` (which is keyboard-searchable by
 * typed characters) and anything `contentEditable`.
 */
export function typingInAField(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (el as HTMLElement).isContentEditable === true
  );
}

/**
 * True when a `<button>` has focus.
 *
 * Only `RevealPanel` needs this: it binds Enter and Space, which a focused
 * button already handles itself, so the shortcut must stand down rather than
 * fire the action twice. Digit shortcuts have no such conflict.
 */
export function focusOnButton(): boolean {
  if (typeof document === "undefined") return false;
  return document.activeElement?.tagName === "BUTTON";
}
