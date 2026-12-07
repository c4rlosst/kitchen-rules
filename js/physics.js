// physics.js: court constants, ball flight, shot solving, formations and the rules referee
(() => {
const PK = window.PK = window.PK || {};
const C = PK.C = {
  W: 3.05, L: 6.705, K: 2.13,          // half width, half length, kitchen depth (metres)
  NC: 0.864, NP: 0.914, POST: 3.35,     // net height centre / posts, post x
  R: 0.037, G: 9.8, REST: 0.64, FRIC: 0.84,
  KT: 3.6, KS: 3.2,                      // extra pull from topspin, sideways pull from sidespin
  EYE: 1.62, SPEED: 5.4, REACH: 1.3, FX: 6.5, FZ: 11,
};
PK.netH = x => C.NC + (C.NP - C.NC) * Math.min(1, (x / C.POST) ** 2);
PK.side = t => (t === 0 ? 1 : -1);               // team 0 lives at z > 0
PK.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
PK.num = (v, d = 0) => { v = Number(v); return Number.isFinite(v) ? v : d; };
PK.rnd = (a, b) => a + Math.random() * (b - a);
PK.newBall = () => ({ sp: [0, 0], p: [0, 1, 0], v: [0, 0, 0], held: true, nb: 0, rolled: false, last: -1, land: null });

// spin is [top, ax]: top -1 (slice) .. 1 (topspin), ax = sideways acceleration in world x
PK.spin = (top, side, t) => [PK.clamp(top, -1, 1), PK.clamp(side, -1, 1) * PK.side(t) * C.KS];
PK.isBackhand = (bp, x, z, yaw) => (bp[0] - x) * -Math.cos(yaw) - (bp[2] - z) * -Math.sin(yaw) > 0.12;
PK.lat = (bp, x, z, yaw) => (bp[0] - x) * -Math.cos(yaw) - (bp[2] - z) * -Math.sin(yaw);   // > 0: ball is on your left (backhand side)
PK.swingCode = v => (typeof v === 'string' && v.length === 1 && 'dsxlDSXL'.includes(v) ? v : 'd');
C.SMASH = 1.35;                                   // a ball this high can be smashed

// one physics step; ev(type, ball) gets 'bounce' and 'net'
PK.step = (b, dt, ev) => {
  if (b.held) return;
  const p = b.p, v = b.v, pz = p[2], sp = b.sp || (b.sp = [0, 0]);
  v[1] -= (C.G + sp[0] * C.KT) * dt; v[0] += sp[1] * dt;
  p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
  if ((pz > 0) !== (p[2] > 0) && Math.abs(p[0]) < C.POST && p[1] < PK.netH(p[0]) + C.R) {
    p[2] = pz > 0 ? 0.05 : -0.05; v[2] *= -0.12; v[0] *= 0.4; v[1] = Math.min(v[1], 0) * 0.3;
    ev && ev('net', b);
  }
  if (p[1] < C.R) {
    p[1] = C.R;
    if (v[1] < -0.7) {
      const top = sp[0];                         // topspin kicks forward, slice stays low and skids
      const fr = C.FRIC * (1 + (top > 0 ? 0.28 : 0.1) * top);
      v[1] = -v[1] * C.REST * (1 + (top < 0 ? 0.28 : 0.06) * top); v[0] = v[0] * fr + sp[1] * 0.4; v[2] *= fr;
      sp[0] *= 0.3; sp[1] *= 0.2; b.nb++; ev && ev('bounce', b);
    } else {
      v[1] = 0; const f = Math.max(0, 1 - 2.5 * dt); v[0] *= f; v[2] *= f;
      if (!b.rolled) { b.rolled = true; b.nb++; ev && ev('bounce', b); }
    }
  }
  if (Math.abs(p[0]) > C.FX) { p[0] = Math.sign(p[0]) * C.FX; v[0] *= -0.3; }
  if (Math.abs(p[2]) > C.FZ) { p[2] = Math.sign(p[2]) * C.FZ; v[2] *= -0.3; }
};

PK.predict = (b, T) => {
  const s = { p: b.p.slice(), v: b.v.slice(), sp: (b.sp || [0, 0]).slice(), held: false, nb: 0, rolled: false }, out = [], h = 1 / 120;
  for (let i = 0; i < T / h; i++) {
    PK.step(s, h);
    if (i % 2) out.push({ t: (i + 1) * h, p: s.p.slice(), nb: s.nb });
    if (s.nb >= 2) break;
  }
  return out;
};

PK.launch = (b, p, v, team, sp) => {
  b.sp = sp ? sp.slice() : [0, 0];
  b.p = p.slice(); b.v = v.slice(); b.held = false; b.nb = 0; b.rolled = false; b.last = team;
  const f = PK.predict(b, 4).find(s => s.nb === 1);
  b.land = f ? [f.p[0], f.p[2]] : null;
};

// velocity that lands the ball at (tx, tz) and clears the net by `clear`
PK.solve = (p0, tx, tz, T, clear, sp = [0, 0]) => {
  const gr = C.G + sp[0] * C.KT, ax = sp[1];
  let v = [0, 0, 0];
  for (let i = 0; i < 30; i++) {
    v = [(tx - p0[0] - 0.5 * ax * T * T) / T, (C.R - p0[1] + 0.5 * gr * T * T) / T, (tz - p0[2]) / T];
    const tc = -p0[2] / v[2];
    if (!(tc > 0 && tc < T)) break;
    const y = p0[1] + v[1] * tc - 0.5 * gr * tc * tc;
    const step = Math.abs(v[1] - gr * tc) / 120 + 0.015;   // a steep ball can dip a step's worth below the arc
    if (y > PK.netH(p0[0] + v[0] * tc + 0.5 * ax * tc * tc) + clear + step) break;
    T *= 1.07;
  }
  return v;
};

// kind: 'd' drive (fast, deep) or 's' soft (dink / drop into the kitchen); q = contact quality 0..1
PK.shotTo = (bp, tx, t, kind, q, serve, sp, bh) => {
  const sd = PK.side(t), e = (1 - q) * (bh ? 0.6 : 1);   // backhand: steadier, less pace
  let depth = serve ? (kind === 'd' ? PK.rnd(4.9, 5.9) : PK.rnd(3.2, 3.9))
    : kind === 'd' ? PK.rnd(4.6, 6.1) : kind === 'x' ? PK.rnd(3.4, 5.4) : kind === 'l' ? PK.rnd(5, 6) : PK.rnd(0.9, 1.9);
  depth = PK.clamp(depth + PK.rnd(-1, 1) * e * 1.3, 0.35, 9);
  const tz = -sd * depth;
  tx += PK.rnd(-1, 1) * e * 1.4;
  const d = Math.hypot(tx - bp[0], tz - bp[2]);
  if (!serve && kind === 'x') return PK.solve(bp, tx, tz, d / 21 + 0.05, 0.07, sp);
  if (!serve && kind === 'l') return PK.solve(bp, tx, tz, Math.max(1.45, d / 7), 1.3, sp);
  const T = serve ? d / (kind === 'd' ? 12 : 8) + 0.3 : kind === 'd' ? d / ((10 + 6 * q) * (bh ? 0.86 : 1)) + 0.1 : d / 7 + 0.4;
  return PK.solve(bp, tx, tz, T, kind === 'd' ? 0.12 : 0.3, sp);
};

// aimed shot: land near (tx, tz); power 0..1 sets the pace of drives and serves
PK.shotAt = (bp, tx, tz, kind, q, sp, bh, power, serve) => {
  const e = (1 - q) * (bh ? 0.6 : 1);
  if (!serve && (kind === 'd' || kind === 'x')) tz = Math.sign(tz) * Math.max(Math.abs(tz), 2.6);   // hard shots aimed at the net go deep enough to clear it
  tx += PK.rnd(-1, 1) * e * 1.4; tz += PK.rnd(-1, 1) * e * 1.3;
  const d = Math.hypot(tx - bp[0], tz - bp[2]);
  if (serve) return PK.solve(bp, tx, tz, d / (power > 0.5 ? 12 : 8) + 0.3, 0.2, sp);
  if (kind === 'x') return PK.solve(bp, tx, tz, d / 21 + 0.05, 0.07, sp);
  if (kind === 'l') return PK.solve(bp, tx, tz, Math.max(1.45, d / 7), 1.3, sp);
  const T = kind === 's' ? d / 7 + 0.4 : d / ((9 + 8 * power * q) * (bh ? 0.88 : 1)) + 0.1;
  return PK.solve(bp, tx, tz, T, kind === 's' ? 0.3 : 0.12, sp);
};
// what a swing turns into: o = { side, power, target }, y = ball height
PK.kindOf = (o, y) => (o.target && o.target.lob ? 'l' : y > C.SMASH && o.power >= 0.5 ? 'x' : o.power < 0.25 ? 's' : 'd');
// spin comes with the stroke: forehands roll topspin, backhands slice
PK.autoTop = (kind, bh, power) => (kind === 'x' ? 0.3 : kind === 'l' ? (bh ? 0.3 : 0.6) : kind === 's' ? (bh ? -0.3 : 0.1) : bh ? -(0.3 + 0.4 * power) : 0.25 + 0.6 * power);

// aim comes from where the hitter is looking
PK.shot = (bp, yaw, t, kind, q, serve, sp, bh) => {
  const sd = PK.side(t), fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const a = PK.clamp(Math.atan2(fx, Math.max(0.2, -sd * fz)), -1.1, 1.1);
  const depthGuess = serve ? 5 : kind === 's' ? 1.4 : kind === 'x' ? 4.4 : 5.4;
  const tx = bp[0] + Math.tan(a) * Math.abs(-sd * depthGuess - bp[2]);
  return PK.shotTo(bp, tx, t, kind, q, serve, sp, bh);
};

// can a player at (x, z) facing yaw reach the ball? returns quality 0.15..1 or -1
PK.contact = (bp, x, z, yaw) => {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), dx = bp[0] - x, dz = bp[2] - z, y = bp[1];
  const fwd = dx * fx + dz * fz, lat = dx * fz - dz * fx, h = Math.hypot(dx, dz);
  if (h > C.REACH || y < 0.05 || y > 2.7 || fwd < -0.35) return -1;
  const err = Math.hypot(fwd - 0.55, y > C.SMASH ? (y - 1.8) * 0.35 : (y - 0.95) * 0.7, lat * 0.45);
  return PK.clamp(1 - err / 1.3, 0.15, 1);
};

// where everyone stands for the next serve (traditional side-out scoring, USA Pickleball rules)
// g.pos[team] = [player in the right court, player in the left court]; g.sid = whose serve it is
PK.formation = g => {
  const pos = {}, sv = g.srv, sd = PK.side(sv), rd = -sd;
  const A = g.t[sv] || [], B = g.t[1 - sv] || [], dbl = A.length > 1;
  const server = dbl ? (A.includes(g.sid) ? g.sid : A[0]) : A[0] || null;
  // singles: serve from the right on an even score, the left on odd. doubles: from wherever the server stands
  const half = dbl ? ((g.pos && g.pos[sv] && g.pos[sv][1] === server) ? -1 : 1) : (g.sc[sv] % 2 === 0 ? 1 : -1);
  const sx = half * sd;                               // world x side of the server's half; the target box is -sx
  const recv = B.length > 1 && g.pos && g.pos[1 - sv] ? g.pos[1 - sv][half > 0 ? 0 : 1] : B[0];
  const face = s => (s > 0 ? 0 : Math.PI);
  const syaw = Math.atan2(3 * sx, sd * 11.6);
  A.forEach(id => { pos[id] = id === server ? [sx * 1.5, sd * 7.15, syaw] : [-sx * 1.5, sd * 6.6, face(sd)]; });
  B.forEach(id => { pos[id] = id === recv ? [-sx * 1.5, rd * 7.0, face(rd)] : [sx * 1.5, rd * 2.6, face(rd)]; });
  return { pos, sx, server };
};
// how the score is called: serving team's score, receiving team's score, and in doubles the server number
PK.scoreCall = g => [g.sc[g.srv], g.sc[1 - g.srv]].concat(g.t[g.srv] && g.t[g.srv].length > 1 ? [g.sn] : []).join('-');
// after a rally: only the serving team scores; otherwise the serve passes to the partner, then to the other team
PK.afterRally = (g, w) => {
  const sv = g.srv, dbl = g.t[sv].length > 1;
  if (w === sv) {
    g.sc[sv]++; g.res = 'point';
    if (dbl && g.pos) g.pos[sv].reverse();             // server and partner switch sides after scoring
    const [a, b] = g.sc;
    if (Math.max(a, b) >= 11 && Math.abs(a - b) >= 2) { g.win = sv; return true; }
  } else if (dbl && g.sn === 1) {
    g.sn = 2; g.sid = g.t[sv].find(id => id !== g.sid) || g.sid; g.res = 'second';
  } else {
    g.srv = 1 - sv; g.sn = 1; g.res = 'side';
    g.sid = g.pos && g.pos[g.srv] ? g.pos[g.srv][0] : g.t[g.srv][0];   // whoever is in the right court serves first
  }
  return false;
};

// ---- referee (runs on the host only) ----
PK.newRally = (t, sx) => ({ hits: 1, last: t, nb: 0, sx, pend: null, over: false });
const pend = (R, w, why, now, k) => { R.pend = { w, why, k: k === undefined ? R.nb : k, at: now + 0.4 }; };

PK.onHit = (R, team, nb, kit, now) => {
  if (R.over) return;
  if (R.pend && nb < R.pend.k) R.pend = null;      // the hit happened before that bounce
  if (R.pend) return;
  R.hits++;
  if (team === R.last) return pend(R, 1 - team, 'Double hit', now, -1);
  if ((R.hits === 2 || R.hits === 3) && nb === 0) return pend(R, 1 - team, 'Two-bounce rule: let it bounce', now, -1);
  if (nb === 0 && kit) return pend(R, 1 - team, 'Kitchen volley!', now, -1);
  R.last = team; R.nb = 0;
};

PK.onBounce = (R, x, z, now) => {
  if (R.over || R.pend) return;
  R.nb++;
  const m = C.R, sideTeam = z > 0 ? 0 : 1, w = 1 - R.last;
  if (sideTeam === R.last) return pend(R, w, R.hits === 1 ? 'Serve didn’t clear the net' : 'Into the net', now);
  if (R.nb === 1) {
    const inCourt = Math.abs(x) <= C.W + m && Math.abs(z) <= C.L + m;
    if (R.hits === 1) {
      if (inCourt && Math.abs(z) < C.K - m) return pend(R, w, 'Serve landed in the kitchen', now);
      if (!inCourt || x * R.sx > m) return pend(R, w, 'Serve out', now);
    } else if (!inCourt) return pend(R, w, 'Out!', now);
  } else return pend(R, R.last, R.hits === 1 ? 'Ace!' : 'Winner!', now);
};

PK.tickRally = (R, now) => {
  if (R.pend && !R.over && now >= R.pend.at) { R.over = true; return R.pend; }
  return null;
};
})();
