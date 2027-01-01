const fs = require("node:fs");
const path = require("node:path");
const { opening } = require("../dist/show");
const { score, options, inspect } = require("../dist/stage");

const memo = new Map();

function cmp(a, b) {
  return a.energy - b.energy || a.loss - b.loss;
}

function key(s) {
  return `${s.tick}|${s.cells.join(",")}|${s.fault ? 1 : 0}`;
}

function solve(s) {
  if (s.tick === score.haze.length) {
    if (s.cells.every((v, i) => v === score.home[i])) {
      return { cost: { energy: 0, loss: 0 }, node: { closed: true } };
    }
    return null;
  }

  const k = key(s);
  if (memo.has(k)) return memo.get(k);

  let best = null;

  for (const target of options(s)) {
    const moving = target
      .map((v, i) => v !== s.cells[i] ? i : -1)
      .filter(i => i >= 0);

    const outcomes = [-1];
    if (!s.fault) outcomes.push(...moving);

    const branches = [];
    let worst = { energy: 0, loss: 0 };
    let valid = true;

    for (const outcome of outcomes) {
      const next = inspect(s, target, outcome);
      if (!next) {
        valid = false;
        break;
      }

      const tail = solve(next);
      if (!tail) {
        valid = false;
        break;
      }

      const cost = {
        energy: next.energy - s.energy + tail.cost.energy,
        loss: next.loss - s.loss + tail.cost.loss
      };

      if (cmp(cost, worst) > 0) worst = cost;

      branches.push({
        outcome,
        cells: next.cells,
        next: tail.node,
        cost
      });
    }

    if (!valid) continue;

    const candidate = {
      cost: worst,
      node: { tick: s.tick + 1, target, branches }
    };

    if (
      !best ||
      cmp(candidate.cost, best.cost) < 0 ||
      (cmp(candidate.cost, best.cost) === 0 &&
       target.join(",") < best.node.target.join(","))
    ) {
      best = candidate;
    }
  }

  memo.set(k, best);
  return best;
}

const result = solve(opening());

const output = {
  score: score.title,
  model: require("../data/model.json").version,
  guaranteed: Boolean(result),
  worstCase: result?.cost ?? null,
  exploredStates: memo.size,
  policy: result?.node ?? null
};

const dir = path.join(process.cwd(), "exports");
fs.mkdirSync(dir, { recursive: true });

const file = path.join(
  dir,
  score.title.toLowerCase().includes("ferryman")
    ? "policy-encore.json"
    : "policy-premiere.json"
);

fs.writeFileSync(file, JSON.stringify(output, null, 2));
console.log(JSON.stringify({
  file,
  guaranteed: output.guaranteed,
  worstCase: output.worstCase,
  exploredStates: output.exploredStates
}, null, 2));
