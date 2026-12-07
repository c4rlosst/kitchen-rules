// game.js: match state, hits, the host's referee loop and syncing with friends
(() => {
const PK = window.PK, C = PK.C, num = PK.num;
const r3 = v => Math.round(v * 1000) / 1000;
const S = PK.S = {
  mode: 'menu', online: false, host: false, demo: false, pid: 'p' + Math.random().toString(36).slice(2, 9), name: 'Player',
  g: null, R: null, form: null, ball: PK.newBall(), launchId: 0, acc: 0,
  me: { x: 0, z: 6.5, vx: 0, vz: 0, yaw: 0, pit: -0.1, sw: 0, swT: -9, swK: 'd', done: true, opt: null },
  seen: {}, seenAt: {}, hs: 0, myHit: null, bots: {}, botN: 0, rb: {}, now: 0, lastKey: '', lastPh: '', lastSend: 0,
  hostPid: null, hostSeen: 0, joinAt: 0, ptEnd: 0, serveT: 0, lastHitT: 0, order: [], dbl: false, gameStart: 0,
  onPhase: null, onPeers: null,
};
const G = PK.G = {};
G.teamOf = id => { const g = S.g; return !g || !id ? -1 : g.t[0].includes(id) ? 0 : g.t[1].includes(id) ? 1 : -1; };
G.myTeam = () => G.teamOf(S.pid);
G.nameOf = id => {
  if (id === S.pid) return S.name;
  if (S.g && S.g.n && S.g.n[id]) return S.g.n[id];
  const st = PK.Net.peers.get(id);
  return (st && String(st.n || '').trim().slice(0, 16)) || 'Player';
};
G.poseOf = id => {
  if (id === S.pid) return [S.me.x, S.me.z, S.me.yaw, S.me.sw, S.me.swK];
  const b = S.bots[id]; if (b) return [b.x, b.z, b.yaw, b.sw, b.k];
  const r = S.rb && S.rb[id]; if (Array.isArray(r)) return [num(r[0]), num(r[1]), num(r[2]), num(r[3]), PK.swingCode(r[4])];
  const st = PK.Net.peers.get(id); if (st) return [num(st.x), num(st.z), num(st.yaw), num(st.sw), PK.swingCode(st.k)];
  return null;
};
G.reset = () => Object.assign(S, { g: null, R: null, form: null, bots: {}, rb: {}, seen: {}, seenAt: {}, order: [], hostPid: null, lastKey: '', lastPh: '', myHit: null, ball: PK.newBall(), acc: 0, demo: false });

// ---- sound: tiny synthesized pocks ----
let AC = null;
G.audio = () => { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { AC = null; } };
const tone = (f0, f1, dur, vol, wave, at = 0) => {
  const t = AC.currentTime + at, o = AC.createOscillator(), g = AC.createGain();
  o.type = wave; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur + 0.02);
};
G.sfx = type => {
  if (!AC || AC.state !== 'running' || S.mode !== 'game') return;
  if (type === 'hit') { tone(950, 380, 0.08, 0.35, 'triangle'); tone(1900, 900, 0.03, 0.1, 'square'); if (Math.hypot(...S.ball.v) > 17) tone(180, 45, 0.25, 0.5, 'sine'); }
  else if (type === 'bounce') tone(430, 220, 0.06, 0.16, 'triangle');
  else if (type === 'net') tone(150, 70, 0.16, 0.3, 'sine');
  else if (type === 'point') { tone(660, 660, 0.12, 0.12, 'sine'); tone(990, 990, 0.2, 0.12, 'sine', 0.12); }
};

// ---- syncing ----
G.push = force => {
  if (!S.online) return;
  if (!force && S.now - S.lastSend < (S.mode === 'game' ? 0.08 : 0.6)) return;
  S.lastSend = S.now;
  const m = S.me, b = {};
  if (S.host) for (const id in S.bots) { const o = S.bots[id]; b[id] = [r3(o.x), r3(o.z), r3(o.yaw), o.sw, o.k]; }
  PK.Net.send({ pid: S.pid, n: S.name, x: r3(m.x), z: r3(m.z), yaw: r3(m.yaw), sw: m.sw, k: m.swK, hit: S.myHit,
    h: S.host ? 1 : 0, g: S.host ? S.g : null, b: S.host ? b : null });
};
const launch = (p, v, t, sp) => { PK.launch(S.ball, p, v, t, sp); S.launchId++; S.lastHitT = S.now; G.sfx('hit'); };
const hostHit = (by, t, nb, kit) => {
  const g = S.g; if (!g || G.teamOf(by) !== t) return;
  if (g.ph === 'serve') { if (by !== S.form.server) return; g.ph = 'rally'; S.R = PK.newRally(t, S.form.sx); G.onGame(); }
  else if (g.ph === 'rally' && S.R) PK.onHit(S.R, t, nb, kit, S.now);
  else return;
  g.hc = S.R.hits; g.lt = S.R.last;
};
G.sendHit = (by, p, v, t, nb, kit, sp) => {
  S.hs++; S.myHit = { s: S.hs, by, p: p.map(r3), v: v.map(r3), sp: (sp || [0, 0]).map(r3), t, nb, kit: kit ? 1 : 0 };
  if (S.host) hostHit(by, t, nb, kit);
  G.push(true);
};
const vec = (a, lim) => [0, 1, 2].map(i => PK.clamp(num(Array.isArray(a) ? a[i] : 0), -lim, lim));
const remoteHit = (pid, st, h) => {
  const by = typeof h.by === 'string' ? h.by.slice(0, 16) : pid;
  if (by !== pid && !(st.h === 1 && by.startsWith('bot'))) return;
  const t = h.t === 1 ? 1 : 0;
  const sp = Array.isArray(h.sp) ? h.sp : [];
  launch(vec(h.p, 20), vec(h.v, 45), t, [PK.clamp(num(sp[0]), -1, 1), PK.clamp(num(sp[1]), -C.KS, C.KS)]);
  if (S.host) hostHit(by, t, num(h.nb), !!h.kit);
};
const cleanG = g => {
  if (!g || typeof g !== 'object') return null;
  const ids = a => (Array.isArray(a) ? a : []).filter(x => typeof x === 'string').slice(0, 4).map(x => x.slice(0, 16));
  const n = {};
  if (g.n && typeof g.n === 'object') for (const k of Object.keys(g.n).slice(0, 12)) n[k.slice(0, 16)] = String(g.n[k]).slice(0, 16);
  return {
    gid: String(g.gid || '').slice(0, 8), ph: ['lobby', 'serve', 'rally', 'point', 'over'].includes(g.ph) ? g.ph : 'lobby',
    sc: Array.isArray(g.sc) ? [num(g.sc[0]), num(g.sc[1])] : [0, 0], srv: g.srv === 1 ? 1 : 0, pt: num(g.pt),
    t: Array.isArray(g.t) ? [ids(g.t[0]), ids(g.t[1])] : [[], []], n, msg: String(g.msg || '').slice(0, 60),
    mw: num(g.mw, -1), win: num(g.win, -1), hc: num(g.hc), lt: num(g.lt, -1),
  };
};
G.onPeers = map => {
  for (const [pid, st] of map) {
    S.seenAt[pid] = S.now;
    if (!S.order.includes(pid)) S.order.push(pid);
    if (pid === S.pid) continue;
    const h = st.hit && typeof st.hit === 'object' ? st.hit : null, s = h ? num(h.s) : 0;
    if (!(pid in S.seen)) { S.seen[pid] = s; continue; }
    if (h && s > S.seen[pid]) { S.seen[pid] = s; remoteHit(pid, st, h); }
  }
  if (!S.host) {
    let hp = S.hostPid && map.get(S.hostPid);
    if (!hp || hp.h !== 1) { hp = null; for (const [pid, st] of map) if (pid !== S.pid && st.h === 1 && (!hp || pid < hp.pid)) hp = st; }
    if (hp) {
      S.hostPid = hp.pid; S.hostSeen = S.now; S.rb = hp.b && typeof hp.b === 'object' ? hp.b : {};
      const g = cleanG(hp.g); if (g) { S.g = g; G.onGame(); }
    }
  }
  S.onPeers && S.onPeers();
};

// ---- match flow ----
G.startGame = (humans, dbl) => {
  const t = [[], []], n = {}; S.bots = {}; S.botN = 0;
  humans.slice(0, 4).forEach((id, i) => { t[i % 2].push(id); n[id] = G.nameOf(id); });
  const want = dbl || humans.length > 2 ? 2 : 1;
  for (const ti of [0, 1]) while (t[ti].length < want) { const id = 'bot' + (++S.botN); t[ti].push(id); n[id] = PK.BOTN[(S.botN - 1) % 4]; S.bots[id] = PK.newBot(id, ti); }
  S.g = { gid: Math.random().toString(36).slice(2, 8), ph: 'serve', sc: [0, 0], srv: 0, pt: 1, t, n, msg: '', mw: -1, win: -1, hc: 0, lt: -1 };
  S.R = null; S.gameStart = S.now; G.onGame(); G.push(true);
};
const newPoint = () => {
  const b = S.ball, m = S.me, f = S.form.pos[S.pid];
  b.held = true; b.last = -1; b.land = null; b.nb = 0; S.serveT = S.now; S.lastHitT = S.now;
  if (f) { m.x = f[0]; m.z = f[1]; m.yaw = f[2]; m.pit = S.form.server === S.pid ? -0.42 : -0.14; m.vx = m.vz = 0; }
  for (const id in S.bots) {
    const o = S.bots[id], p = S.form.pos[id];
    if (p) { o.x = p[0]; o.z = p[1]; o.yaw = p[2]; o.half = Math.sign(p[0]); }
    Object.assign(o, { plan: null, home: 0, wait: 0, key: -1 });
  }
};
G.onGame = () => {
  const g = S.g; if (!g) return;
  S.form = PK.formation(g);
  const key = g.gid + ':' + g.pt;
  if (g.ph !== 'lobby' && key !== S.lastKey) { S.lastKey = key; newPoint(); }
  if (g.ph !== S.lastPh) {
    const prev = S.lastPh; S.lastPh = g.ph;
    if (g.ph === 'point' || g.ph === 'over') G.sfx('point');
    S.onPhase && S.onPhase(g.ph, prev);
  }
};
G.hostTick = () => {
  const g = S.g; if (!g) return;
  if (g.ph === 'rally' && S.R) {
    if (!S.R.pend && S.now - S.lastHitT > 9) S.R.pend = { w: 1 - S.R.last, why: 'Dead ball', k: -1, at: S.now };
    const o = PK.tickRally(S.R, S.now);
    if (o) {
      g.sc[o.w]++; g.msg = o.why; g.mw = o.w; g.ph = 'point'; S.ptEnd = S.now + 2.4;
      const [a, b] = g.sc;
      if (Math.max(a, b) >= 11 && Math.abs(a - b) >= 2) { g.ph = 'over'; g.win = a > b ? 0 : 1; }
      G.onGame(); G.push(true);
    }
  } else if (g.ph === 'point' && S.now > S.ptEnd) {
    Object.assign(g, { srv: g.mw, ph: 'serve', msg: '', hc: 0, lt: -1 }); g.pt++; S.R = null; G.onGame(); G.push(true);
  }
  // a friend who drops out mid-match is replaced by a bot
  if (S.online && g.ph !== 'lobby' && S.now - (S.seatChk || 0) > 1.5) {
    S.seatChk = S.now;
    let changed = false;
    for (const ti of [0, 1]) g.t[ti] = g.t[ti].map(id => {
      if (id === S.pid || S.bots[id] || S.now - Math.max(S.seenAt[id] || 0, S.gameStart) < 5) return id;
      const nid = 'bot' + (++S.botN), o = S.bots[nid] = PK.newBot(nid, ti), ps = G.poseOf(id);
      if (ps) { o.x = ps[0]; o.z = ps[1]; }
      g.n[nid] = PK.BOTN[(S.botN - 1) % 4]; changed = true; return nid;
    });
    if (changed) { S.form = PK.formation(g); G.push(true); }
  }
};

// ---- hitting ----
G.canHit = () => { const g = S.g, t = G.myTeam(); return !!g && t >= 0 && g.ph === 'rally' && !S.ball.held && S.ball.last !== t; };
const tryContact = () => {
  const m = S.me, b = S.ball;
  if (m.done || S.now - m.swT > 0.3 || !G.canHit()) return;
  let q = PK.contact(b.p, m.x, m.z, m.yaw); if (q < 0) return;
  m.done = true;
  const o = m.opt || { side: 1, power: 0.6, target: null };
  const t = G.myTeam(), nb = b.nb, p = b.p.slice(), bh = o.side < 0, wrong = false;
  const kind = PK.kindOf(o, p[1]), sp = PK.spin(PK.autoTop(kind, bh, o.power), 0, t), tg = o.target;
  const v = tg ? PK.shotAt(p, tg.x, tg.z, kind, q, sp, bh, o.power) : PK.shot(p, m.yaw, t, kind, q, false, sp, bh);
  const k0 = m.swK;
  m.swK = bh ? kind.toUpperCase() : kind;
  if (m.swK !== k0) m.sw++;                       // new swing id so friends see the right animation
  launch(p, v, t, sp); G.sendHit(S.pid, p, v, t, nb, Math.abs(m.z) < C.K, sp);
  G.onShot && G.onShot(m.swK, wrong);
};
// o = { side: 1 forehand / -1 backhand, power: 0..1, target: {x, z, lob} or null }
G.swing = o => {
  const m = S.me; if (S.now - m.swT < 0.3 || G.myTeam() < 0) return false;
  const k = o.power < 0.25 ? 's' : 'd';
  m.opt = o;
  m.swT = S.now; m.swK = o.side < 0 ? k.toUpperCase() : k; m.sw++; m.done = false;
  const g = S.g;
  if (g && g.ph === 'serve' && S.ball.held && S.form.server === S.pid && S.now - S.serveT > 0.5) {
    m.done = true;
    const t = G.myTeam(), p = S.ball.p.slice(), sp = PK.spin(o.side > 0 ? 0.3 * o.power : 0, 0, t), tg = o.target;
    const v = tg && !tg.lob ? PK.shotAt(p, tg.x, tg.z, k, 0.93, sp, o.side < 0, o.power, true) : PK.shot(p, m.yaw, t, k, 0.93, true, sp);
    launch(p, v, t, sp); G.sendHit(S.pid, p, v, t, 0, false, sp);
  }
  return true;
};
const holdBall = () => {
  const ps = S.form && S.form.server && G.poseOf(S.form.server); if (!ps) return;
  const [x, z, yaw] = ps, fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  S.ball.p = [x + fx * 0.62 + rx * 0.12, 0.95 + Math.sin(S.now * 3) * 0.04, z + fz * 0.62 + rz * 0.12]; S.ball.v = [0, 0, 0];
};
const X = {
  get ball() { return S.ball; }, get g() { return S.g; }, get form() { return S.form; }, get now() { return S.now; },
  get hc() { return S.R ? S.R.hits : 0; }, get launchId() { return S.launchId; },
  partnerOn: b => S.g.t[b.t].length > 1,
  oppAtNet: t => S.g.t[1 - t].some(id => { const p = G.poseOf(id); return p && Math.abs(p[1]) < 3.3; }),
  hit: (bot, p, v, nb, kit, k, sp) => { bot.sw++; bot.k = k; launch(p, v, bot.t, sp); G.sendHit(bot.id, p, v, bot.t, nb, kit, sp); },
};
G.step = dt => {
  if (!S.g || S.g.ph === 'lobby') return;
  if (S.host) for (const id in S.bots) PK.botThink(S.bots[id], X, dt);
  S.acc = Math.min(0.1, S.acc + dt);
  const h = 1 / 120;
  while (S.acc >= h) {
    S.acc -= h;
    if (S.ball.held) holdBall();
    PK.step(S.ball, h, G.onBall);
    tryContact();
    if (S.host) for (const id in S.bots) PK.botSwing(S.bots[id], X);
  }
  if (S.host) G.hostTick();
};
G.onBall = (type, b) => {
  if (type === 'net') return G.sfx('net');
  G.sfx('bounce');
  if (S.host && S.R && S.g && S.g.ph === 'rally') PK.onBounce(S.R, b.p[0], b.p[2], S.now);
};
})();
