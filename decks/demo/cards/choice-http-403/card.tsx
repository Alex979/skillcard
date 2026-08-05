import { useState } from "react";
import { Button, CardShell, ChoiceGroup, Feedback, shuffle, useCard } from "@skillcard/kit";

interface Option {
  /** Stable identity, so the seed may reorder the list freely. */
  id: string;
  code: string;
  name: string;
  correct?: boolean;
  /** Why this status code is — or is not — the answer. */
  note: string;
}

const OPTIONS: Option[] = [
  {
    id: "401",
    code: "401",
    name: "Unauthorized",
    note: "401 means the request lacked valid authentication — the client should authenticate and retry.",
  },
  {
    id: "403",
    code: "403",
    name: "Forbidden",
    correct: true,
    note: "403 Forbidden: the server understood the request and knows who you are, but refuses to authorize it. Re-authenticating will not help.",
  },
  {
    id: "404",
    code: "404",
    name: "Not Found",
    note: "404 says the resource does not exist. It is sometimes used in place of 403 to avoid leaking existence, but that is a deliberate disclosure choice, not the plain answer.",
  },
  {
    id: "405",
    code: "405",
    name: "Method Not Allowed",
    note: "405 is about the HTTP method not being supported for that resource, not about permissions.",
  },
];

/**
 * The choice archetype. `meta.randomized` is true, so the options are ordered by
 * the host seed and not by the author — which is why a choice carries an `id`
 * rather than a position, and why the shuffle happens once, in a `useState`
 * initializer, instead of on every render.
 *
 * Internally verified (SPEC §3.5): the card knows the answer, so it grades
 * itself — right is `good`, wrong is `again`. The verdict is worth reading, so
 * nothing completes until the learner presses Continue.
 */
export default function Card() {
  const { complete, rand } = useCard();
  const [options] = useState(() => shuffle(rand, OPTIONS));
  const [pickedId, setPickedId] = useState<string | null>(null);

  const picked = options.find((option) => option.id === pickedId) ?? null;
  const correct = picked?.correct === true;

  return (
    <CardShell
      title={
        "A request arrives with valid credentials, but the user is not " +
        "permitted to perform the action. Which status code should the server " +
        "return?"
      }
    >
      <ChoiceGroup
        choices={options.map((option) => ({
          id: option.id,
          correct: option.correct,
          label: (
            <>
              <code className="sc-mono">{option.code}</code> {option.name}
            </>
          ),
        }))}
        value={pickedId}
        revealed={picked !== null}
        onPick={setPickedId}
      />

      {picked === null ? (
        <p className="sc-hint">Keys: 1–4</p>
      ) : (
        <>
          <Feedback tone={correct ? "right" : "wrong"}>
            {correct ? picked.note : `${picked.note} The answer is 403 Forbidden.`}
          </Feedback>

          <div className="sc-actions">
            <Button
              variant="primary"
              autoFocus
              onClick={() =>
                complete({
                  grade: correct ? "good" : "again",
                  detail: `Picked ${picked.code} ${picked.name}`,
                  data: { picked: picked.id, correct },
                })
              }
            >
              Continue
            </Button>
            <p className="sc-hint">Enter to continue</p>
          </div>
        </>
      )}
    </CardShell>
  );
}
