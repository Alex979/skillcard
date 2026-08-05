import { useState } from "react";
import { CardShell, RevealPanel, SelfGrade, useCard } from "@skillcard/kit";

/**
 * The flip archetype, in its simplest honest form: a question, a reveal, and the
 * learner's own verdict. There is nothing for the card to mark — recall is not
 * observable — so the grade comes from `<SelfGrade>` and the click that gives it
 * is also the click that ends the session.
 */
export default function Card() {
  const { complete } = useCard();
  const [revealed, setRevealed] = useState(false);

  return (
    <CardShell
      title={
        "What is the time complexity of binary search, and what must be true " +
        "of the input for it to be correct?"
      }
    >
      <RevealPanel revealed={revealed} onReveal={() => setRevealed(true)}>
        <p style={{ margin: 0 }}>
          <strong>O(log n)</strong> — each comparison halves the search space.
        </p>
        <ul style={{ margin: "10px 0 0", paddingLeft: 20 }}>
          <li style={{ margin: "4px 0" }}>
            The sequence must be <em>sorted</em> by the key being searched.
          </li>
          <li style={{ margin: "4px 0" }}>
            It needs <em>random access</em> (<code className="sc-mono">O(1)</code>{" "}
            indexing), so it works on arrays but not on a linked list.
          </li>
          <li style={{ margin: "4px 0" }}>
            Space is <code className="sc-mono">O(1)</code> iteratively,{" "}
            <code className="sc-mono">O(log n)</code> recursively.
          </li>
        </ul>
      </RevealPanel>

      {revealed && (
        <>
          <SelfGrade
            onGrade={(grade) =>
              complete({ grade, detail: `Self-graded: ${grade}` })
            }
          />
          <p className="sc-hint">Keys: 1–4</p>
        </>
      )}
    </CardShell>
  );
}
