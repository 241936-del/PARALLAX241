
const fs = require("node:fs");

const policyFile = process.argv[2] || "exports/policy-premiere.json";
const scoreFile = process.argv[3] || "data/orbit.json";
const modelFile = "data/model.json";

const policy = JSON.parse(fs.readFileSync(policyFile, "utf8"));
const score = JSON.parse(fs.readFileSync(scoreFile, "utf8"));
const model = JSON.parse(fs.readFileSync(modelFile, "utf8"));

const failures = [];
let checkedClosingStates = 0;
let checkedBranches = 0;

function fail(message) {
  failures.push(message);
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function coord(i) {
  return [i % 3, Math.floor(i / 3) % 3, Math.floor(i / 9)];
}

function project(cells) {
  const projected = cells.map(coord).map(([x, y, z]) => [
    x + 3 * z,
    y + 3 * z,
    x + 3 * y,
    x + y + 5 * z
  ]);

  return [0, 1, 2, 3].map((_, k) =>
    [...new Set(projected.map(p => p[k]))].sort((a, b) => a - b)
  );
}

function probability(contrast, focus, haze) {
  const x = [1, contrast / 100, focus / 100, haze / 25];
  const z = x.reduce((sum, value, i) => sum + value * model.w[i], 0);
  return 1 / (1 + Math.exp(-z));
}

function transition(state, target, outcome) {
  if (!Array.isArray(target) || target.length !== state.cells.length) {
    return null;
  }

  if (target.some(v =>
    !Number.isInteger(v) ||
    v < 0 ||
    v >= 18 ||
    score.blocked.includes(v)
  )) {
    return null;
  }

  const moving = target
    .map((v, i) => v !== state.cells[i] ? i : -1)
    .filter(i => i >= 0);

  if (moving.length > 2 || state.tick >= score.haze.length) {
    return null;
  }

  if (moving.some(i =>
    ![1, 3, 9].includes(Math.abs(target[i] - state.cells[i]))
  )) {
    return null;
  }

  if (
    outcome !== -1 &&
    (state.fault || !moving.includes(outcome))
  ) {
    return null;
  }

  const cells = target.map((v, i) =>
    i === outcome ? state.cells[i] : v
  );

  if (new Set(cells).size !== cells.length) {
    return null;
  }

  // Direct exchange is not allowed.
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      if (
        target[i] === state.cells[j] &&
        target[j] === state.cells[i] &&
        target[i] !== state.cells[i]
      ) {
        return null;
      }
    }
  }

  const masks = project(cells);
  const cue = score.cues.find(c => c.tick === state.tick + 1);

  if (cue && cue.masks.some((mask, i) =>
    mask.some(pixel => !masks[i].includes(pixel))
  )) {
    return null;
  }

  // Salt wall contains previous and current fourth-wall marks.
  const priorSalt = project(state.cells)[3];
  const salt = [...new Set([...priorSalt, ...masks[3]])];

  if (score.seal.every(pixel => salt.includes(pixel))) {
    return null;
  }

  const energyCost = moving.reduce((sum, i) =>
    sum + (Math.abs(target[i] - state.cells[i]) === 9 ? 2 : 1), 0
  );

  const p = probability(
    20 * masks[3].length,
    100 - 20 * moving.length,
    score.haze[state.tick]
  );

  const lossCost = Math.floor(1000 * (1 - p) + 0.5);

  return {
    tick: state.tick + 1,
    cells,
    energy: state.energy + energyCost,
    loss: state.loss + lossCost,
    fault: state.fault || outcome !== -1
  };
}

function walk(node, state, pathSeen = new Set()) {
  if (!node) {
    fail(`Missing policy node at tick ${state.tick}`);
    return null;
  }

  const stateKey =
    `${state.tick}:${state.cells.join(",")}:${state.fault}`;

  if (pathSeen.has(stateKey)) {
    fail(`Cycle detected at ${stateKey}`);
    return null;
  }

  const seen = new Set(pathSeen);
  seen.add(stateKey);

  if (state.tick === score.haze.length) {
    if (
      !node.closed ||
      !state.cells.every((v, i) => v === score.home[i])
    ) {
      fail(
        `Invalid closing state: tick=${state.tick}, ` +
        `cells=${JSON.stringify(state.cells)}`
      );
      return null;
    }

    checkedClosingStates++;
    return { energy: 0, loss: 0 };
  }

  if (node.tick !== state.tick + 1) {
    fail(`Incorrect node tick at ${state.tick}`);
    return null;
  }

  const target = node.target;

  if (!Array.isArray(target)) {
    fail(`Missing target at tick ${state.tick}`);
    return null;
  }

  const moving = target
    .map((v, i) => v !== state.cells[i] ? i : -1)
    .filter(i => i >= 0);

  const required = [-1];

  if (!state.fault) {
    required.push(...moving);
  }

  if (!Array.isArray(node.branches)) {
    fail(`Missing branches at tick ${state.tick}`);
    return null;
  }

  const actual = node.branches
    .map(branch => branch.outcome)
    .sort((a, b) => a - b);

  const expected = [...required].sort((a, b) => a - b);

  if (!same(actual, expected)) {
    fail(
      `Outcome mismatch at tick ${state.tick}: ` +
      `expected=${JSON.stringify(expected)}, ` +
      `actual=${JSON.stringify(actual)}, ` +
      `cells=${JSON.stringify(state.cells)}, ` +
      `target=${JSON.stringify(target)}, ` +
      `fault=${state.fault}`
    );
    return null;
  }

  let worst = { energy: 0, loss: 0 };

  for (const branch of node.branches) {
    checkedBranches++;

    const next = transition(state, target, branch.outcome);

    if (!next) {
      fail(
        `Illegal transition at tick ${state.tick}, ` +
        `outcome=${branch.outcome}, ` +
        `target=${JSON.stringify(target)}`
      );
      continue;
    }

    if (!same(branch.cells, next.cells)) {
      fail(
        `Incorrect resulting cells at tick ${state.tick}: ` +
        `stored=${JSON.stringify(branch.cells)}, ` +
        `calculated=${JSON.stringify(next.cells)}`
      );
      continue;
    }

    const tail = walk(branch.next, next, seen);

    if (!tail) {
      continue;
    }

    const calculatedCost = {
      energy: next.energy - state.energy + tail.energy,
      loss: next.loss - state.loss + tail.loss
    };

    if (!same(branch.cost, calculatedCost)) {
      fail(
        `Cost mismatch at tick ${state.tick}, ` +
        `outcome=${branch.outcome}: ` +
        `stored=${JSON.stringify(branch.cost)}, ` +
        `calculated=${JSON.stringify(calculatedCost)}`
      );
    }

    if (
      calculatedCost.energy > worst.energy ||
      (
        calculatedCost.energy === worst.energy &&
        calculatedCost.loss > worst.loss
      )
    ) {
      worst = calculatedCost;
    }
  }

  return worst;
}

const initial = {
  tick: 0,
  cells: score.home,
  energy: 0,
  loss: 0,
  fault: false
};

let calculatedWorst = null;

if (!policy.guaranteed || !policy.policy) {
  fail("Policy is not marked guaranteed or has no root.");
} else {
  calculatedWorst = walk(policy.policy, initial);

  if (
    calculatedWorst &&
    !same(policy.worstCase, calculatedWorst)
  ) {
    fail(
      `Root cost mismatch: stored=${JSON.stringify(policy.worstCase)}, ` +
      `calculated=${JSON.stringify(calculatedWorst)}`
    );
  }
}

const result = {
  policy: policyFile,
  score: score.title,
  verified: failures.length === 0,
  checkedClosingStates,
  checkedBranches,
  calculatedWorst,
  failures
};

console.log(JSON.stringify(result, null, 2));

if (failures.length > 0) {
  process.exitCode = 1;
}
