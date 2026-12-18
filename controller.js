// SpecPack Genesis controller for battle.training Armor (Season 3 / s2-s3 compatible)
// Improvements over the starter: precomputed passability grid, fan steering with two probes,
// focus fire with threat weighting, shell-flight target leading, MBT kiting while reloading,
// artillery stand-off + return-to-spawn resupply, scouts aim their fixed gun by steering,
// APC prioritised to capture points (2x weight).

const FP = 65536;
const FULL = 4096;
const TAU = 2 * Math.PI;

let rules, map, side, hill;
let grid, gw, gh;          // passability grid
let spawn = {};           // unit id -> [x, y]
let preferredDraft = null; // set by draft()

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / TAU) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function cosOf(a) { return Math.cos((a / FULL) * TAU); }
function sinOf(a) { return Math.sin((a / FULL) * TAU); }

function buildGrid() {
  gw = map.width; gh = map.height;
  grid = new Uint8Array(gw * gh);
  for (let i = 0; i < grid.length; i++) grid[i] = (rules.terrainSpeed[map.terrain[i]] ?? 0) > 0 ? 1 : 0;
}
function passGrid(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= gw || ty >= gh) return false;
  return grid[ty * gw + tx] === 1;
}
// distance in tiles to the nearest impassable tile along the heading (capped)
function clearAhead(x, y, a, maxTiles) {
  const c = cosOf(a), s = sinOf(a);
  for (let t = 1; t <= maxTiles; t++) if (!passGrid(x + c * FP * t, y + s * FP * t)) return t - 1;
  return maxTiles;
}

const THREAT = { mbt: 5, artillery: 4, missile: 4, apc: 2, scout: 2, engineer: 1, drone: 1 };
// local-only testing hooks (undefined in the arena VM)
const ENV = (typeof process !== "undefined" && process.env) ? process.env : {};
const DRAFT_TEST = ENV.DRAFT_TEST ? ENV.DRAFT_TEST.split(",") : null;

function pickTarget(u, contacts) {
  let best = null, bestScore = -1;
  for (const c of contacts) {
    const d = dist(u.x, u.y, c.x, c.y) / FP;
    const hp = 1 - (c.hpFrac || 0) / 65536;
    const score = (THREAT[c.kind] || 1) * (1 + 2 * hp) / (1 + d * 0.15);
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}
// aim point leading a moving target by shell flight time
function lead(c, ux, uy, shellSpeed) {
  const d = dist(ux, uy, c.x, c.y);
  const t = shellSpeed > 0 ? d / shellSpeed : 0; // ticks of flight
  const h = (c.heading || 0) / FULL * TAU;
  const sp = c.speed || 0;
  return [Math.round(c.x + Math.cos(h) * sp * t), Math.round(c.y + Math.sin(h) * sp * t)];
}
function pickObjective(objectives, ux, uy, u, mates) {
  let best = null, score = -1;
  for (const o of objectives || []) {
    const d = dist(ux, uy, o.x, o.y) / FP;
    let s = o.weight / (1 + d);
    if (o.owner !== side || o.state !== "held") s *= 1.6;         // capture beats camping
    if (u.kind === "apc") s *= 1.5;                               // 2x weight on a point
    for (const m of mates) if (m !== u && dist(m.x, m.y, o.x, o.y) < 3 * FP) s *= 0.55; // spread out
    if (s > score) { score = s; best = o; }
  }
  return best ? [best.x, best.y] : hill;
}

function moveOrder(u, spec, gx, gy) {
  const order = { id: u.id };
  let want = angleTo(u.x, u.y, gx, gy);
  const offs = [0, 256, -256, 512, -512, 768, -768, 1024, -1024, 1365, -1365, 1707, -1707, 2048];
  let chosen = want;
  for (const off of offs) {
    const a = (want + off) & (FULL - 1);
    if (clearAhead(u.x, u.y, a, 2) >= 2 && clearAhead(u.x, u.y, a, 5) >= 3) { chosen = a; break; }
  }
  const d = angDiff(u.heading, chosen);
  order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
  order.throttle = Math.abs(d) > 700 ? Math.round(FP * 0.3) : FP;
  if (u.blocked) { order.throttle = -FP; order.steer = d > 0 ? FP : -FP; }
  return order;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    // ranked candidate squads (cost must fit the budget); first legal wins
    const cands = DRAFT_TEST ? [DRAFT_TEST] : [
      ["mbt", "mbt", "mbt"],
      ["mbt", "mbt", "apc"],
      ["mbt", "mbt", "scout", "scout"],
    ];
    for (const pick of cands) {
      const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
      if (cost <= d.budget && pick.length >= d.min && pick.length <= d.max && pick.every((k) => d.roster.includes(k))) {
        preferredDraft = pick.slice();
        return pick;
      }
    }
    return undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    buildGrid();
    hill = [Math.floor(gw / 2) * FP + FP / 2, Math.floor(gh / 2) * FP + FP / 2];
    spawn = {};
    for (const u of h.units || []) spawn[u.id] = [u.x, u.y];
  },

  tick(o) {
    if (ENV.BT_DEBUG && o.lastRefused && o.lastRefused.length) {
      const byId = {};
      for (const u of o.units) byId[u.id] = u;
      console.log("REFUSED", JSON.stringify(o.lastRefused.map((r) => ({ ...r, kind: byId[r.unit]?.kind, ammo: byId[r.unit]?.ammo, reload: byId[r.unit]?.reload }))));
    }
    const out = [];
    const mates = o.units.filter((u) => u.alive);
    for (const u of mates) {
      const spec = rules.units[u.kind];
      const target = pickTarget(u, o.contacts);
      const dT = target ? dist(u.x, u.y, target.x, target.y) : Infinity;
      const tTiles = dT / FP;
      let order = null;

      if (u.kind === "artillery") {
        const g = spec.gun;
        if (u.ammo === 0) {
          const sp = spawn[u.id] || hill;
          order = moveOrder(u, spec, sp[0], sp[1]);
          const dS = dist(u.x, u.y, sp[0], sp[1]);
          order.throttle = dS < 2.5 * FP ? 0 : Math.round(FP * 0.8);
        } else if (target && tTiles >= 10 && tTiles <= 55) {
          const aim = lead(target, u.x, u.y, g.shellSpeed || 3 * FP);
          order = { id: u.id, fire: aim };
          if (tTiles < 13) {
            const away = angleTo(target.x, target.y, u.x, u.y);
            const back = moveOrder(u, spec, u.x + cosOf(away) * 6 * FP, u.y + sinOf(away) * 6 * FP);
            order.steer = back.steer; order.throttle = back.throttle;
          } else { order.throttle = 0; }
        } else if (target && tTiles < 10) {
          const away = angleTo(target.x, target.y, u.x, u.y);
          order = moveOrder(u, spec, u.x + cosOf(away) * 8 * FP, u.y + sinOf(away) * 8 * FP);
        } else {
          const goal = pickObjective(o.objectives, u.x, u.y, u, mates);
          order = moveOrder(u, spec, goal[0], goal[1]);
        }
        if (order.fire === undefined && target && spec.secondary && u.reload2 === 0 && u.ammo !== 0 && tTiles <= 8) order.fire = true;
      } else {
        const dry = u.ammo === 0;
        const goal = dry ? (spawn[u.id] || hill) : pickObjective(o.objectives, u.x, u.y, u, mates);
        if (o.canMove) order = moveOrder(u, spec, goal[0], goal[1]);
        else order = { id: u.id };
        if (dry) {
          if (dist(u.x, u.y, goal[0], goal[1]) < 2.5 * FP) order.throttle = 0;
          out.push(order);
          continue;
        }

        if (target && spec.gun.mode === "direct") {
          const aim = lead(target, u.x, u.y, spec.gun.shellSpeed || 3 * FP);
          order.aimAt = aim;
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, aim[0], aim[1]))) <= spec.gun.aimTolerance;
          if (u.reload === 0 && aimed && tTiles <= spec.gun.maxRange / FP) order.fire = true;
          // kite while reloading: back off if the enemy is close
          if (u.reload > 0 && tTiles < 9 && u.kind === "mbt") {
            const away = angleTo(target.x, target.y, u.x, u.y);
            const back = moveOrder(u, spec, u.x + cosOf(away) * 5 * FP, u.y + sinOf(away) * 5 * FP);
            order.steer = back.steer; order.throttle = Math.round(back.throttle * 0.7);
          }
          // hold position when loaded and in range (let turret do the work)
          if (u.reload === 0 && tTiles < spec.gun.maxRange / FP && u.kind === "mbt") order.throttle = 0;
        } else if (target && u.kind === "scout") {
          // fixed gun: face the target when in range, then fire
          if (tTiles <= spec.gun.maxRange / FP * 0.9) {
            const mv = moveOrder(u, spec, target.x, target.y);
            order.steer = mv.steer; order.throttle = Math.abs(angDiff(u.heading, angleTo(u.x, u.y, target.x, target.y))) < 300 ? Math.round(FP * 0.5) : mv.throttle;
            if (u.reload === 0 && Math.abs(angDiff(u.heading, angleTo(u.x, u.y, target.x, target.y))) <= (spec.gun.aimTolerance || 102)) order.fire = true;
          }
        }
        if (target && spec.gun.mode === "none" && spec.secondary && u.reload2 === 0 && tTiles <= spec.secondary.maxRange / FP) order.fire = true;
      }
      out.push(order);
    }
    return { units: out };
  },
};
