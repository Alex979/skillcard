/**
 * Seeded botanical marks (docs/design.md §5).
 *
 * Every deck gets its own plate from an imaginary botanical folio: an
 * asymmetric aubergine stem, moss foliage, stroke-only, a few filled seed dots.
 * The geometry is a pure function of the deck id — same deck, same plant,
 * forever — but nothing about it is regular: the id seeds an LCG, the LCG picks
 * one of four families and then jitters every control point, angle and length
 * inside it.
 *
 * The four families, drawn from the approved plates:
 *
 *  - `frond`   — a fern rachis with paired pinnae and a logarithmic fiddlehead.
 *  - `umbel`   — a ray head on a straight stalk, with a smaller side head.
 *  - `twig`    — a berry twig: three veined blades and a cluster on pedicels.
 *  - `thistle` — a bracted involucre crowned with bristles.
 *
 * Style rules live in `styles.css` (`.mk-*`): stroke-only, `non-scaling-stroke`
 * so the linework keeps its weight from a 24px shelf mark to a 118px cover
 * crop, no fills except seed dots.
 */

type Pt = [number, number];

/** The plate's coordinate space. Plants stand on the bottom edge. */
const VB_W = 100;
const VB_H = 124;

/* ------------------------------------------------------------------ */
/* Seeded randomness                                                   */
/* ------------------------------------------------------------------ */

/**
 * FNV-1a with an avalanche finalizer.
 *
 * The finalizer is not optional: FNV's low bits are barely mixed — its prime is
 * odd, so bit 0 of the digest is a plain XOR-fold of bit 0 of every input byte —
 * and the family is chosen with `% 4`. Without the mix, two deck ids whose
 * names happen to agree in the low bits get the same plant no matter what.
 */
function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** A plain LCG, so a mark is reproducible without pulling in a PRNG library. */
function seeded(seed: number) {
  let state = seed || 1;
  return (a = 0, b = 1): number => {
    state = (Math.imul(1103515245, state) + 12345) >>> 0;
    return a + (b - a) * (state / 4294967296);
  };
}

type Rng = ReturnType<typeof seeded>;

/* ------------------------------------------------------------------ */
/* Vectors                                                             */
/* ------------------------------------------------------------------ */

const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k];
const perp = (a: Pt): Pt => [-a[1], a[0]];

function norm(a: Pt): Pt {
  const l = Math.hypot(a[0], a[1]) || 1;
  return [a[0] / l, a[1] / l];
}

function rot(a: Pt, deg: number): Pt {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [a[0] * c - a[1] * s, a[0] * s + a[1] * c];
}

function polar(c: Pt, radius: number, deg: number): Pt {
  const a = (deg * Math.PI) / 180;
  return [c[0] + radius * Math.cos(a), c[1] + radius * Math.sin(a)];
}

const dirOf = (deg: number): Pt => [
  Math.cos((deg * Math.PI) / 180),
  Math.sin((deg * Math.PI) / 180),
];

/** A point on a cubic bezier. */
function cub(p0: Pt, c1: Pt, c2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  return [
    u * u * u * p0[0] +
      3 * u * u * t * c1[0] +
      3 * u * t * t * c2[0] +
      t * t * t * p3[0],
    u * u * u * p0[1] +
      3 * u * u * t * c1[1] +
      3 * u * t * t * c2[1] +
      t * t * t * p3[1],
  ];
}

/** The unit tangent of that cubic — which way the stem is growing at `t`. */
function cubTan(p0: Pt, c1: Pt, c2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  return norm([
    3 * u * u * (c1[0] - p0[0]) +
      6 * u * t * (c2[0] - c1[0]) +
      3 * t * t * (p3[0] - c2[0]),
    3 * u * u * (c1[1] - p0[1]) +
      6 * u * t * (c2[1] - c1[1]) +
      3 * t * t * (p3[1] - c2[1]),
  ]);
}

/* ------------------------------------------------------------------ */
/* Path builders                                                       */
/* ------------------------------------------------------------------ */

/** One decimal is plenty at this scale, and keeps the markup readable. */
function f(v: number): string {
  const s = v.toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

const pt = (p: Pt): string => `${f(p[0])} ${f(p[1])}`;

const cubicD = (p0: Pt, c1: Pt, c2: Pt, p3: Pt): string =>
  `M${pt(p0)} C${pt(c1)} ${pt(c2)} ${pt(p3)}`;

/** Catmull-Rom through the points, emitted as cubics — organic, never kinked. */
function smooth(points: Pt[], closed = false): string {
  const n = points.length;
  let d = `M${pt(points[0]!)}`;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p1 = points[i]!;
    const p2 = points[(i + 1) % n]!;
    const p0 = i > 0 ? points[i - 1]! : closed ? points[n - 1]! : points[0]!;
    const j = i + 2;
    const p3 = closed || j < n ? points[j % n]! : points[n - 1]!;
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${pt(c1)} ${pt(c2)} ${pt(p2)}`;
  }
  return d + (closed ? "Z" : "");
}

/**
 * A lanceolate blade: pointed at both ends, one fuller edge and one shallower,
 * the whole thing free to lean off the base→tip axis by `bow`. The asymmetry is
 * the point — a symmetric leaf reads as clip-art.
 */
function leaf(base: Pt, tip: Pt, wOut: number, wIn: number, bow = 0): string {
  const d = sub(tip, base);
  const L = Math.hypot(d[0], d[1]) || 1;
  const u = norm(d);
  const n = perp(u);
  const b = mul(n, bow * L);
  const o1 = add(
    add(base, mul(u, L * 0.24)),
    add(mul(n, wOut * 0.92), mul(b, 0.5)),
  );
  const o2 = add(add(base, mul(u, L * 0.64)), add(mul(n, wOut), b));
  const i1 = add(add(base, mul(u, L * 0.72)), add(mul(n, -wIn), b));
  const i2 = add(
    add(base, mul(u, L * 0.32)),
    add(mul(n, -wIn * 0.7), mul(b, 0.5)),
  );
  return `M${pt(base)} C${pt(o1)} ${pt(o2)} ${pt(tip)} C${pt(i1)} ${pt(i2)} ${pt(base)}`;
}

/** The blade's midrib, curving with the same bow. */
function midrib(base: Pt, tip: Pt, bow = 0, drift = 0.1): string {
  const d = sub(tip, base);
  const L = Math.hypot(d[0], d[1]) || 1;
  const u = norm(d);
  const n = perp(u);
  const b = mul(n, bow * L);
  const c1 = add(
    add(base, mul(u, L * 0.35)),
    add(mul(n, L * drift * 0.5), mul(b, 0.5)),
  );
  const c2 = add(add(base, mul(u, L * 0.72)), add(mul(n, L * drift * 0.35), b));
  return `M${pt(base)} C${pt(c1)} ${pt(c2)} ${pt(tip)}`;
}

/* ------------------------------------------------------------------ */
/* Shapes                                                              */
/* ------------------------------------------------------------------ */

type MarkClass =
  "mk-stem" | "mk-stem-thin" | "mk-leaf" | "mk-vein" | "mk-dot" | "mk-dot-ink";

type Shape =
  | { k: "path"; cls: MarkClass; d: string }
  | { k: "circle"; cls: MarkClass; c: Pt; r: number };

const path = (cls: MarkClass, d: string): Shape => ({ k: "path", cls, d });
const circle = (cls: MarkClass, c: Pt, r: number): Shape => ({
  k: "circle",
  cls,
  c,
  r,
});

/* ------------------------------------------------------------------ */
/* Family 1 — the fern frond                                           */
/* ------------------------------------------------------------------ */

function frond(r: Rng, tiny: boolean): Shape[] {
  const pairs = tiny ? 4 : 5 + Math.floor(r(0, 3));
  const P0: Pt = [88, 123];
  const C1: Pt = [80 + r(-4, 4), 94];
  const C2: Pt = [63 + r(-5, 5), 58 + r(-4, 4)];
  const P3: Pt = [46 + r(-5, 5), 37 + r(-4, 5)];
  const out: Shape[] = [path("mk-stem", cubicD(P0, C1, C2, P3))];

  const n = pairs * 2;
  const splay = 58 + r(0, 12);
  const reach = r(0.9, 1.12);
  for (let i = 0; i < n; i++) {
    const t = 0.08 + (i * 0.8) / (n - 1);
    const base = cub(P0, C1, C2, P3, t);
    const u = cubTan(P0, C1, C2, P3, t);
    const side = i % 2 ? -1 : 1;
    const ang = side * (splay - 16 * t + r(-6, 6));
    // The outside of the curve carries the longer pinnae, as it does on a real
    // frond — which is most of why the silhouette reads as a plant.
    const L =
      33 * reach * (1 - 0.52 * t) * r(0.86, 1.14) * (side < 0 ? 1.16 : 1);
    const tip = add(base, mul(rot(u, ang), L));
    const bow = r(0.05, 0.14) * (side < 0 ? 1 : -1);
    out.push(path("mk-leaf", leaf(base, tip, L * 0.25, L * 0.17, bow)));
    if (!tiny && i % 3 === 0) {
      out.push(path("mk-vein", midrib(base, tip, bow, 0.06)));
    }
  }

  // The fiddlehead: a logarithmic curl continuing the rachis past its tip.
  const uEnd = cubTan(P0, C1, C2, P3, 1);
  const centre = add(add(P3, mul(uEnd, 7.5)), mul(perp(uEnd), -10.5));
  const v = sub(P3, centre);
  const r0 = Math.hypot(v[0], v[1]);
  const a0 = (Math.atan2(v[1], v[0]) * 180) / Math.PI;
  const turns = 1.6 + r(0, 0.5);
  const steps = 30;
  const curl: Pt[] = [P3];
  for (let k = 1; k <= steps; k++) {
    const s = k / steps;
    curl.push(polar(centre, r0 * Math.pow(0.11, s), a0 - turns * 360 * s));
  }
  out.push(path("mk-stem", smooth(curl)));

  if (!tiny) {
    out.push(circle("mk-dot", [89.5, 114], 1.5));
    out.push(circle("mk-dot", [94, 106.5], 1.1));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Family 2 — the umbel                                                */
/* ------------------------------------------------------------------ */

function umbel(r: Rng, tiny: boolean): Shape[] {
  const P0: Pt = [61, 123];
  const C1: Pt = [56, 96];
  const C2: Pt = [50 + r(-4, 4), 64];
  const P3: Pt = [46 + r(-6, 6), 40 + r(-3, 4)];
  const out: Shape[] = [path("mk-stem", cubicD(P0, C1, C2, P3))];

  const rays = tiny ? 6 : 10 + Math.floor(r(0, 5));
  const start = -180 + r(0, 10);
  // The head sweeps left-to-right through the vertical; the span is what makes
  // one deck's umbel open and another's tight.
  const span = 152 + r(0, 32);
  const reach = r(0.85, 1.15);
  for (let i = 0; i < rays; i++) {
    const ang = start + (span * i) / (rays - 1) + r(-4, 4);
    const L = 30 * reach * r(0.55, 1.42);
    const d = dirOf(ang);
    const tip = add(P3, mul(d, L));
    const c = add(add(P3, mul(d, L * 0.5)), mul(perp(d), r(-5.5, 5.5)));
    out.push(path("mk-leaf", `M${pt(P3)} Q${pt(c)} ${pt(tip)}`));
    if (!tiny && i % 5 === 2) {
      // An unopened floret, rather than another seed dot.
      out.push(
        path("mk-leaf", leaf(add(P3, mul(d, L * 0.68)), tip, 2.6, 1.9, 0.05)),
      );
    } else {
      out.push(circle("mk-dot", tip, r(1, 1.9)));
    }
  }

  if (!tiny) {
    // A side shoot carrying a smaller, later head.
    const S = cub(P0, C1, C2, P3, 0.46);
    const S2: Pt = [25 + r(-4, 5), 82 + r(-5, 5)];
    out.push(
      path(
        "mk-stem-thin",
        `M${pt(S)} C${pt([41, 74])} ${pt([30, 74])} ${pt(S2)}`,
      ),
    );
    const start2 = -164 + r(0, 12);
    for (let i = 0; i < 5; i++) {
      const ang = start2 + 22 * i + r(-5, 5);
      const d = dirOf(ang);
      const tip = add(S2, mul(d, 13 * r(0.6, 1.35)));
      out.push(path("mk-leaf", `M${pt(S2)} L${pt(tip)}`));
      out.push(circle("mk-dot", tip, r(0.9, 1.5)));
    }
    // One blade low on the main stem, to stop the stalk reading as a rule.
    const B = cub(P0, C1, C2, P3, 0.24);
    const tipB: Pt = [76 + r(-4, 4), 92 + r(-5, 5)];
    out.push(path("mk-leaf", leaf(B, tipB, 5.2, 3.4, 0.1)));
    out.push(path("mk-vein", midrib(B, tipB, 0.1, 0.05)));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Family 3 — the berry twig                                           */
/* ------------------------------------------------------------------ */

function twig(r: Rng, tiny: boolean): Shape[] {
  const P0: Pt = [19, 123];
  const C1: Pt = [29, 97];
  const C2: Pt = [45 + r(-4, 4), 73];
  const P3: Pt = [70 + r(-6, 4), 41 + r(-4, 4)];
  const out: Shape[] = [path("mk-stem", cubicD(P0, C1, C2, P3))];

  const blades: Array<[number, number, number, number]> = tiny
    ? [
        [0.34, -1, 34, 0.28],
        [0.58, 1, 42, -0.1],
      ]
    : [
        [0.3, -1, 30, 0.3],
        [0.54, 1, 40, -0.1],
        [0.74, -1, 24, 0.22],
      ];
  const splay = 54 + r(0, 10);
  for (const [t, side, len, bow] of blades) {
    const base = cub(P0, C1, C2, P3, t);
    const u = cubTan(P0, C1, C2, P3, t);
    const L = len * r(0.9, 1.1);
    const tip = add(base, mul(rot(u, side * (splay + r(-8, 8))), L));
    out.push(path("mk-leaf", leaf(base, tip, L * 0.3, L * 0.21, bow)));
    out.push(path("mk-vein", midrib(base, tip, bow, 0.04)));
    if (tiny) continue;
    // Two pairs of lateral veins, chevroned off the midrib.
    const uu = norm(sub(tip, base));
    const nn = perp(uu);
    for (const [k, w] of [
      [0.34, 0.62],
      [0.56, 0.5],
    ] as const) {
      const a = add(add(base, mul(uu, L * k)), mul(nn, L * 0.02));
      const b = add(add(base, mul(uu, L * (k + 0.2))), mul(nn, L * 0.19 * w));
      const c = add(add(base, mul(uu, L * (k + 0.2))), mul(nn, -L * 0.11 * w));
      out.push(path("mk-vein", `M${pt(a)} L${pt(b)}`));
      out.push(path("mk-vein", `M${pt(a)} L${pt(c)}`));
    }
  }

  // The berries, hung off the tip on short pedicels.
  const uEnd = cubTan(P0, C1, C2, P3, 1);
  const count = tiny ? 1 : 2 + Math.floor(r(0, 2));
  const from = r(-68, -52);
  const to = r(28, 44);
  for (let i = 0; i < count; i++) {
    const ang = count === 1 ? 0 : from + ((to - from) * i) / (count - 1);
    const dist = tiny ? 6 : r(8, 13);
    const rad = tiny ? 4.3 : r(2.1, 3.3);
    const c = add(P3, mul(rot(uEnd, ang), dist));
    const join = add(c, mul(norm(sub(P3, c)), rad));
    out.push(path("mk-stem-thin", `M${pt(P3)} L${pt(join)}`));
    out.push(circle("mk-stem-thin", c, rad));
  }
  if (!tiny) out.push(circle("mk-dot-ink", [29, 106], 1.2));
  return out;
}

/* ------------------------------------------------------------------ */
/* Family 4 — the thistle                                              */
/* ------------------------------------------------------------------ */

/** The involucre: an urn that narrows at the neck where the stem enters. */
const URN: Pt[] = [
  [58.5, 54],
  [49.5, 49.5],
  [44, 41],
  [44.5, 32],
  [49, 26.5],
  [56, 23.5],
  [64.5, 24],
  [71, 28],
  [73, 35.5],
  [70, 45],
  [64, 51.5],
];

function thistle(r: Rng, tiny: boolean): Shape[] {
  const P0: Pt = [47, 123];
  const C1: Pt = [50, 100];
  const C2: Pt = [55 + r(-3, 3), 74];
  const P3: Pt = [59, 53];
  const out: Shape[] = [path("mk-stem", cubicD(P0, C1, C2, P3))];

  out.push(
    path(
      "mk-stem",
      smooth(
        URN.map(([x, y]): Pt => [x + r(-0.7, 0.7), y + r(-0.7, 0.7)]),
        true,
      ),
    ),
  );

  // Imbricate bracts — staggered chevrons, never rules across the head.
  const rows: Array<[number, number[], number]> = [
    [45.5, [50.5, 58, 65.5], 3.4],
    [38.5, [47.5, 55, 62.5, 69], 3.2],
    [31.5, [51, 58.5, 66], 2.8],
  ];
  for (const [y, xs, w] of tiny ? rows.slice(0, 2) : rows) {
    for (const x0 of xs) {
      const x = x0 + r(-0.8, 0.8);
      out.push(
        path(
          "mk-stem-thin",
          `M${pt([x - w, y - 1.2])} Q${pt([x, y + w * 0.95])} ${pt([x + w, y - 1.4])}`,
        ),
      );
    }
  }

  // Bristles crowning the rim, splaying away from a pivot inside the head.
  const rimC: Pt = [58.5, 29.5];
  const rimRx = 14;
  const rimRy = 8;
  const pivot: Pt = [58.5, 40];
  const count = tiny ? 6 : 13 + Math.floor(r(0, 5));
  const start = -174 + r(0, 6);
  const span = 158 + r(0, 20);
  const reach = r(0.85, 1.15);
  for (let i = 0; i < count; i++) {
    const a = start + (span * i) / (count - 1) + r(-5, 5);
    const root: Pt = [
      rimC[0] + rimRx * Math.cos((a * Math.PI) / 180),
      rimC[1] + rimRy * Math.sin((a * Math.PI) / 180),
    ];
    const L = 25 * reach * r(0.52, 1.32);
    const dir = rot(norm(sub(root, pivot)), r(-11, 11));
    const tip = add(root, mul(dir, L));
    const c = add(add(root, mul(dir, L * 0.55)), mul(perp(dir), r(-3.2, 3.2)));
    out.push(path("mk-leaf", `M${pt(root)} Q${pt(c)} ${pt(tip)}`));
    if (i % 3 === 1) out.push(circle("mk-dot", tip, r(1, 1.5)));
  }

  const blades: Array<[number, number, number, number]> = tiny
    ? [[0.4, -1, 34, 0.16]]
    : [
        [0.36, -1, 32, 0.16],
        [0.62, 1, 24, -0.14],
      ];
  for (const [t, side, L, bow] of blades) {
    const base = cub(P0, C1, C2, P3, t);
    const u = cubTan(P0, C1, C2, P3, t);
    const tip = add(base, mul(rot(u, side * (72 + r(-8, 8))), L));
    out.push(path("mk-leaf", leaf(base, tip, L * 0.26, L * 0.18, bow)));
    out.push(path("mk-vein", midrib(base, tip, bow, 0.05)));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Assembly                                                            */
/* ------------------------------------------------------------------ */

const FAMILIES = [frond, umbel, twig, thistle] as const;

export type MarkFamily = "frond" | "umbel" | "twig" | "thistle";
const FAMILY_NAMES: MarkFamily[] = ["frond", "umbel", "twig", "thistle"];

/**
 * Salts the family draw — a tuning constant, not a secret.
 *
 * Which plant a deck gets is arbitrary, so the constant was chosen to make the
 * four decks the plates were drawn for (`unity-game-dev-foundations`,
 * `spanish-subjunctive`, `demo`, `anatomy-hand`) land on the four *different*
 * families they were drawn as, rather than doubling up by luck. Every other id
 * is spread evenly across the four either way. Changing it re-plants every deck
 * in the library, which is harmless but visible — so don't, casually.
 */
const FAMILY_SALT = "#family2753";

export interface Mark {
  family: MarkFamily;
  shapes: Shape[];
  /** The plate's own transform: a small tilt, and half the decks mirrored. */
  transform?: string;
  /** A conservative box around the drawing *after* `transform`, in viewBox units. */
  extent: { x0: number; y0: number; x1: number; y1: number };
}

/**
 * A conservative box around the drawing. Every number in these paths is half of
 * a coordinate pair (the commands are all `M`/`L`/`C`/`Q`/`Z`), and a bezier
 * never leaves the hull of its control points, so pairing the numbers off is a
 * sound bound without evaluating a single curve.
 */
function bounds(shapes: Shape[]) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const seen = (x: number, y: number) => {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  };
  for (const s of shapes) {
    if (s.k === "circle") {
      seen(s.c[0] - s.r, s.c[1] - s.r);
      seen(s.c[0] + s.r, s.c[1] + s.r);
      continue;
    }
    const nums = s.d.match(/-?\d+(?:\.\d+)?/g) ?? [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      seen(Number(nums[i]), Number(nums[i + 1]));
    }
  }
  return { x0, y0, x1, y1 };
}

/** Where a point lands after the mirror and the tilt — in that order. */
function place(p: Pt, tilt: number, flip: boolean): Pt {
  const q: Pt = flip ? [VB_W - p[0], p[1]] : p;
  const a = (tilt * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const dx = q[0] - VB_W / 2;
  const dy = q[1] - VB_H;
  return [VB_W / 2 + dx * c - dy * s, VB_H + dx * s + dy * c];
}

/**
 * Build one deck's mark. Exported for tests and for anything that wants the
 * geometry without React — the component below is a thin renderer over it.
 *
 * `tiny` is the shelf/inline reduction: fewer pinnae, no veins, no seed dots.
 * At 24–30px the detail turns into a smudge, so it is dropped rather than
 * scaled down.
 */
export function buildMark(deckId: string, tiny = false): Mark {
  const index = hash32(`${deckId}${FAMILY_SALT}`) % FAMILIES.length;
  const r = seeded(hash32(deckId));
  const flip = r() < 0.5;
  const tilt = r(-6, 6);
  const shapes = FAMILIES[index]!(r, tiny);

  // Where the drawing actually sits once it has been mirrored and tilted.
  const raw = bounds(shapes);
  const corners: Pt[] = (
    [
      [raw.x0, raw.y0],
      [raw.x1, raw.y0],
      [raw.x0, raw.y1],
      [raw.x1, raw.y1],
    ] as Pt[]
  ).map((p) => place(p, tilt, flip));
  let extent = {
    x0: Math.min(...corners.map((p) => p[0])),
    y0: Math.min(...corners.map((p) => p[1])),
    x1: Math.max(...corners.map((p) => p[0])),
    y1: Math.max(...corners.map((p) => p[1])),
  };

  const parts: string[] = [];
  if (tiny) {
    // A shelf mark is a 30px box in a row of text, so it has to sit *inside*
    // its box — where a cover mark is meant to bleed past the sheet edge and be
    // cropped by it. Centre the drawing in the plate and shrink it if it does
    // not fit, never enlarge it.
    const pad = 3;
    const scale = Math.min(
      1,
      (VB_W - pad * 2) / Math.max(extent.x1 - extent.x0, 1),
      (VB_H - pad * 2) / Math.max(extent.y1 - extent.y0, 1),
    );
    const tx = VB_W / 2 - (scale * (extent.x0 + extent.x1)) / 2;
    const ty = VB_H / 2 - (scale * (extent.y0 + extent.y1)) / 2;
    parts.push(`translate(${f(tx)} ${f(ty)})`, `scale(${scale.toFixed(3)})`);
    extent = {
      x0: tx + scale * extent.x0,
      y0: ty + scale * extent.y0,
      x1: tx + scale * extent.x1,
      y1: ty + scale * extent.y1,
    };
  }
  if (tilt !== 0) parts.push(`rotate(${f(tilt)} ${VB_W / 2} ${VB_H})`);
  if (flip) parts.push(`translate(${VB_W} 0) scale(-1 1)`);

  return {
    family: FAMILY_NAMES[index]!,
    shapes,
    extent,
    ...(parts.length > 0 ? { transform: parts.join(" ") } : {}),
  };
}

interface Props {
  deckId: string;
  /**
   * `cover` is the full plate; `shelf` drops the fine detail for a ~30px box.
   * The size itself comes from the caller's class — the SVG always fills its
   * container.
   */
  variant?: "cover" | "shelf";
  className?: string;
}

/**
 * A deck's botanical mark. Decorative by definition: it carries no information
 * the title does not, so it is hidden from assistive technology.
 */
export function DeckMark({ deckId, variant = "cover", className }: Props) {
  const { shapes, transform } = buildMark(deckId, variant === "shelf");
  return (
    <svg
      className={className}
      viewBox={`0 0 ${VB_W} ${VB_H}`}
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      focusable="false"
    >
      <g {...(transform ? { transform } : {})}>
        {shapes.map((shape, i) =>
          shape.k === "path" ? (
            <path key={i} className={shape.cls} d={shape.d} />
          ) : (
            <circle
              key={i}
              className={shape.cls}
              cx={f(shape.c[0])}
              cy={f(shape.c[1])}
              r={f(shape.r)}
            />
          ),
        )}
      </g>
    </svg>
  );
}
