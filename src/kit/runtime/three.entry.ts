/**
 * The `three` vendor chunk (`GET /api/card-runtime?chunk=three`).
 *
 * Injected only when a card's `meta.libs` includes `"three"` — it is roughly
 * five times the size of the core chunk, so cards that do not draw pay nothing.
 * Order matters: core runs first and creates the registry, this adds to it, and
 * the card's bundle reads it during module evaluation.
 */
import * as THREE from "three";
import { moduleValue, registry } from "./registry";

registry()["three"] = moduleValue(THREE);
