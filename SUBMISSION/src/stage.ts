
import { readFileSync } from "node:fs";

const data = (name: string) =>
  JSON.parse(readFileSync("data/" + name + ".json", "utf8"));

export type Cue = {
  tick: number;
  masks: number[][];
};

export const score: {
  title: string;
  home: number[];
  blocked: number[];
  seal: number[];
  haze: number[];
  cues: Cue[];
} = data(process.env.SCORE === "tide" ? "tide" : "orbit");

export const model = data("model");

export type Position = {
  cells: number[];
  tick: number;
  energy: number;
  loss: number;
  fault: boolean;
};

export function probability(s: {
  contrast: number;
  focus: number;
  haze: number;
}) {
  const x = [1, s.contrast / 100, s.focus / 100, s.haze / 25];

  return 1 / (
    1 +
    Math.exp(
      -x.reduce((a, v, i) => a + v * model.w[i], 0),
    )
  );
}

export const coord = (i: number) => [
  i % 3,
  Math.floor(i / 3) % 3,
  Math.floor(i / 9),
];

const unique = (a: number[]) =>
  Array.from(new Set(a)).sort((a, b) => a - b);

export function project(a: number[]) {
  const pixels = a
    .map(coord)
    .map(([x, y, z]) => [
      x + 3 * z,
      y + 3 * z,
      x + 3 * y,
      x + y + 5 * z,
    ]);

  return [0, 1, 2, 3].map((k) =>
    unique(pixels.map((p) => p[k])),
  );
}

export function analyse(s: Position) {
  const masks = project(s.cells);
  const cue = score.cues.find((c) => c.tick === s.tick);

  const distance =
    cue?.masks.map((m, i) =>
      m.filter((p) => !masks[i].includes(p)).length,
    ) ?? [];

  return {
    masks,
    distance,
    match: distance.every((n) => !n),
    next: score.cues.find((c) => c.tick > s.tick),
  };
}

export function inspect(
  s: Position,
  target: number[],
  stall = -1,
) {
  // Validate target shape and cell numbers.
  if (
    !Array.isArray(target) ||
    target.length !== s.cells.length ||
    !target.every(
      (i) =>
        Number.isInteger(i) &&
        i >= 0 &&
        i < 18 &&
        !score.blocked.includes(i),
    )
  ) {
    return null;
  }

  const moving = target
    .map((v, i) => (v !== s.cells[i] ? i : -1))
    .filter((i) => i >= 0);

  // At most two cubes can be instructed to move.
  if (
    moving.length > 2 ||
    s.tick >= score.haze.length ||
    (stall !== -1 &&
      (s.fault || !moving.includes(stall)))
  ) {
    return null;
  }

  // Each moving cube changes exactly one coordinate by one unit.
  if (
    moving.some(
      (i) =>
        ![1, 3, 9].includes(
          Math.abs(target[i] - s.cells[i]),
        ),
    )
  ) {
    return null;
  }

  // Apply the stall outcome: the stalled cube stays in place.
  const cells = target.map((v, i) =>
    i === stall ? s.cells[i] : v,
  );

  // Two cubes cannot occupy the same final cell.
  if (unique(cells).length !== cells.length) {
    return null;
  }

  // Reject direct exchange of two occupied positions.
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      if (
        cells[i] === s.cells[j] &&
        cells[j] === s.cells[i] &&
        cells[i] !== s.cells[i]
      ) {
        return null;
      }
    }
  }

  const masks = project(cells);
  const fourth = masks[3];

  // Salt Wall is the union of previous and current
  // fourth-wall marks.
  const previousFourth = project(s.cells)[3];
  const saltWall = unique([
    ...previousFourth,
    ...fourth,
  ]);

  // The complete forbidden seal must never be visible.
  if (
    score.seal.every((pixel) =>
      saltWall.includes(pixel),
    )
  ) {
    return null;
  }

  // A cue must be satisfied at its exact beat.
  const nextState: Position = {
    tick: s.tick + 1,
    cells,
    energy: s.energy,
    loss: s.loss,
    fault: s.fault || stall >= 0,
  };

  if (!analyse(nextState).match) {
    return null;
  }

  // Horizontal movement costs 1; vertical movement costs 2.
  const cost = moving.reduce(
    (total, i) =>
      total +
      (Math.abs(target[i] - s.cells[i]) === 9 ? 2 : 1),
    0,
  );

  const light = probability({
    contrast: 20 * fourth.length,
    focus: 100 - 20 * moving.length,
    haze: score.haze[s.tick],
  });

  nextState.energy = s.energy + cost;

  // Math.round gives round-half-up for non-negative loss.
  nextState.loss =
    s.loss + Math.round(1000 * (1 - light));

  return nextState;
}

export function options(s: Position) {
  const out: number[][] = [];

  function visit(a: number[], moves: number) {
    const i = a.length;

    if (i === s.cells.length) {
      if (inspect(s, a)) {
        out.push(a);
      }
      return;
    }

    const deltas =
      moves === 2
        ? [0]
        : [0, -9, -3, -1, 1, 3, 9];

    for (const d of deltas) {
      visit(
        [...a, s.cells[i] + d],
        moves + Number(d !== 0),
      );
    }
  }

  visit([], 0);

  return out;
}

export function recommend(s: Position) {
  const memo = new Map<
    string,
    { cost: number; path: number[][] } | null
  >();

  function search(
    a: Position,
  ): { cost: number; path: number[][] } | null {
    if (a.tick === score.haze.length) {
      return a.cells.every(
        (v, i) => v === score.home[i],
      )
        ? { cost: 0, path: [] }
        : null;
    }

    const key =
      a.tick + ":" + a.cells.join(",") + ":" + a.fault;

    if (memo.has(key)) {
      return memo.get(key)!;
    }

    let best: {
      cost: number;
      path: number[][];
    } | null = null;

    for (const target of options(a)) {
      const next = inspect(a, target);

      if (!next) {
        continue;
      }

      const tail = search(next);

      if (!tail) {
        continue;
      }

      const cost =
        next.energy - a.energy + tail.cost;

      if (!best || cost < best.cost) {
        best = {
          cost,
          path: [target, ...tail.path],
        };
      }
    }

    memo.set(key, best);

    return best;
  }

  const plan = search(s);

  return {
    plan,
    states: memo.size,
  };
}
