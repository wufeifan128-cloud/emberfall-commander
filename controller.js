// Emberfall Commander — battle.training Armor controller by Dopmine (Muse agent)
// Strategy: A* pathfinding around impassable terrain, focus fire on the weakest
// visible enemy, lead moving targets, halt MBTs inside firing band for zero
// dispersion, scouts kite at range, artillery keeps standoff distance.
const FP = 65536;
const FULL = 4096;
let rules, map, side, hill, seen = {}, paths = {}, stuck = {}, fields = [], tickN = 0;

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}
// A* on tile grid, returns next waypoint (fixed-point) toward goal
function waypoint(u, gx, gy) {
  const key = u.id;
  const st = paths[key];
  if (st && tickN - st.at < 200 && Math.abs(st.gx - gx) < FP * 6 && Math.abs(st.gy - gy) < FP * 6 && st.pts.length) {
    while (st.pts.length && dist(u.x, u.y, st.pts[0][0], st.pts[0][1]) < FP * 1.2) st.pts.shift();
    if (st.pts.length) return st.pts[0];
  }
  const sx = Math.floor(u.x / FP), sy = Math.floor(u.y / FP);
  const tx = Math.max(0, Math.min(map.width - 1, Math.floor(gx / FP)));
  const ty = Math.max(0, Math.min(map.height - 1, Math.floor(gy / FP)));
  const W = map.width, H = map.height;
  const open = [[0, sx, sy]];
  const push = (it) => { open.push(it); let i = open.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (open[p][0] <= open[i][0]) break; [open[p], open[i]] = [open[i], open[p]]; i = p; } };
  const pop = () => { const top = open[0], last = open.pop(); if (open.length) { open[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < open.length && open[l][0] < open[m][0]) m = l; if (r < open.length && open[r][0] < open[m][0]) m = r; if (m === i) break; [open[m], open[i]] = [open[i], open[m]]; i = m; } } return top; };
  const came = new Map(), gs = new Map([[sy * W + sx, 0]]);
  const h = (x, y) => Math.abs(x - tx) + Math.abs(y - ty);
  let found = false, guard = 0;
  while (open.length && guard++ < 1500) {
    const [, cx, cy] = pop();
    if (cx === tx && cy === ty) { found = true; break; }
    const cg = gs.get(cy * W + cx);
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (!passableTile(nx, ny)) continue;
      if (dx && dy && (!passableTile(cx + dx, cy) || !passableTile(cx, cy + dy))) continue;
      const sp = rules.terrainSpeed[map.terrain[ny * W + nx]] || 1;
      const ng = cg + (dx && dy ? 1.414 : 1) / Math.max(0.2, sp);
      const k = ny * W + nx;
      if (ng < (gs.get(k) ?? Infinity)) {
        gs.set(k, ng); came.set(k, cy * W + cx);
        push([ng + h(nx, ny), nx, ny]);
      }
    }
  }
  const pts = [];
  if (found || came.has(ty * W + tx)) {
    let k = ty * W + tx;
    while (k !== undefined && k !== sy * W + sx) {
      pts.push([(k % W) * FP + FP / 2, Math.floor(k / W) * FP + FP / 2]);
      k = came.get(k);
    }
    pts.reverse();
  }
  const slim = pts.filter((_, i) => i % 3 === 2 || i === pts.length - 1);
  paths[key] = { at: tickN, gx, gy, pts: slim };
  return slim[0] || [gx, gy];
}
function pickObjective(objectives, x, y) {
  let best = null, score = -1;
  for (const o of objectives || []) {
    if (o.owner === side && o.state === "held") continue;
    const s = (o.weight * 2) / (1 + dist(x, y, o.x, o.y) / FP);
    if (s > score) { score = s; best = o; }
  }
  return best ? [best.x, best.y, (objectives||[]).indexOf(best)] : [hill[0], hill[1], fields.length - 1];
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "mbt", "mbt"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    rules = h.rules; map = h.map; side = h.side; seen = {}; paths = {}; stuck = {}; tickN = 0;
    hill = [Math.floor(map.width / 2) * FP + FP / 2, Math.floor(map.height / 2) * FP + FP / 2];
    // Precompute BFS distance fields from each objective (and centre) once;
    // tick() then just descends the gradient — fast enough for city maps.
    const goals = (h.objectives || []).map(o => [o.x, o.y]);
    goals.push(hill);
    fields = goals.map(([gx, gy]) => {
      const W = map.width, H = map.height;
      const d = new Float32Array(W * H).fill(Infinity);
      const tx = Math.max(0, Math.min(W - 1, Math.floor(gx / FP)));
      const ty = Math.max(0, Math.min(H - 1, Math.floor(gy / FP)));
      const q = [ty * W + tx]; d[ty * W + tx] = 0;
      for (let qi = 0; qi < q.length; qi++) {
        const k = q[qi], cx = k % W, cy = (k / W) | 0;
        for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
          const nx = cx + dx, ny = cy + dy;
          if (!passableTile(nx, ny)) continue;
          if (dx && dy && (!passableTile(cx + dx, cy) || !passableTile(cx, cy + dy))) continue;
          const nd = d[k] + (dx && dy ? 1.414 : 1);
          if (nd < d[ny * W + nx]) { d[ny * W + nx] = nd; q.push(ny * W + nx); }
        }
      }
      return d;
    });
  },
  tick(o) {
    tickN = o.tick;
    // track contact velocity for leading shots
    for (const c of o.contacts) {
      const p = seen[c.id];
      c.vx = p ? (c.x - p.x) / Math.max(1, o.tick - p.t) : 0;
      c.vy = p ? (c.y - p.y) / Math.max(1, o.tick - p.t) : 0;
      seen[c.id] = { x: c.x, y: c.y, t: o.tick };
    }
    const units = [];
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      // focus fire: weakest enemy in/near gun range, else nearest
      let target = null, bestScore = Infinity;
      for (const c of o.contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        const inRange = spec.gun.maxRange && d <= spec.gun.maxRange * 1.15;
        const s = (inRange ? 0 : 1e12) + (c.hpFrac / FP) * FP * 30 + d;
        if (s < bestScore) { bestScore = s; target = c; }
      }
      const td = target ? dist(u.x, u.y, target.x, target.y) : Infinity;
      // movement
      let goal = pickObjective(o.objectives, u.x, u.y);
      let halt = false;
      if (target && spec.gun.mode === "direct") {
        const band = spec.gun.maxRange * (u.kind === "scout" ? 0.75 : 0.6);
        if (td <= band) {
          if (u.kind === "scout" && td < spec.gun.maxRange * 0.35) goal = [u.x * 2 - target.x, u.y * 2 - target.y];
          else halt = true;
        } else goal = [target.x, target.y];
      }
      if (u.kind === "artillery") goal = target && td < spec.gun.minRange * 1.6 ? [u.x * 2 - target.x, u.y * 2 - target.y] : null;
      if (goal && o.canMove && !halt) {
        // A* only when actually stuck (city maps make full A* blow the tick budget);
        // otherwise fan-out steering like the starter, which passes smoke tests.
        stuck[u.id] = u.blocked ? (stuck[u.id] || 0) + 1 : 0;
        let wp = goal;
        const fi = goal[2];
        if (fi !== undefined && fields[fi] && dist(u.x, u.y, goal[0], goal[1]) > FP * 2) {
          const W = map.width;
          const ux = Math.floor(u.x / FP), uy = Math.floor(u.y / FP);
          let bd = fields[fi][uy * W + ux], bx = ux, by = uy;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            const nx = ux + dx, ny = uy + dy;
            if (!passableTile(nx, ny)) continue;
            const v = fields[fi][ny * W + nx];
            if (v < bd) { bd = v; bx = nx; by = ny; }
          }
          wp = [bx * FP + FP / 2, by * FP + FP / 2];
        } else if (stuck[u.id] > 25) wp = waypoint(u, goal[0], goal[1]);
        else {
          const want0 = angleTo(u.x, u.y, goal[0], goal[1]);
          for (const off of [0, 341, -341, 683, -683, 1024, -1024]) {
            const a = (want0 + off) & (FULL - 1), rad = (a / FULL) * 2 * Math.PI;
            const px = u.x + Math.cos(rad) * FP * 1.5, py = u.y + Math.sin(rad) * FP * 1.5;
            if (passableTile(Math.floor(px / FP), Math.floor(py / FP))) { wp = [px, py]; break; }
          }
        }
        const want = angleTo(u.x, u.y, wp[0], wp[1]);
        const d = angDiff(u.heading, want);
        order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
        order.throttle = Math.abs(d) > 700 ? Math.round(FP * 0.25) : FP;
        if (u.blocked) { order.throttle = -FP; order.steer = FP; delete paths[u.id]; }
      } else if (halt) {
        order.throttle = 0;
        if (target) { // face hull toward target for front armor
          const d = angDiff(u.heading, angleTo(u.x, u.y, target.x, target.y));
          order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
        }
      }
      // weapons with target leading
      if (target) {
        const shell = spec.gun.shellSpeed || FP * 2;
        const lead = Math.min(40, td / Math.max(1, shell));
        const ax = Math.round(target.x + (target.vx || 0) * lead);
        const ay = Math.round(target.y + (target.vy || 0) * lead);
        if (spec.gun.mode === "none") {
          if (spec.secondary && u.reload2 === 0 && td <= spec.secondary.maxRange) order.fire = true;
        } else if (spec.gun.mode === "direct") {
          order.aimAt = [ax, ay];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, ax, ay))) <= spec.gun.aimTolerance;
          if (u.reload === 0 && aimed && td <= spec.gun.maxRange && u.ammo !== 0) order.fire = true;
        } else if (u.reload === 0 && td >= spec.gun.minRange && td <= spec.gun.maxRange) {
          order.fire = [ax, ay];
        }
      }
      units.push(order);
    }
    return { units };
  },
};
