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
// ---- sound: everything is made on the fly with Web Audio, no files ----
// mix bus: a little compression so loud smashes don't clip, plus a short outdoor reverb
let BUS = null, NB = null;
const bus = () => {
  if (BUS) return BUS;
  const comp = AC.createDynamicsCompressor(), master = AC.createGain(), rev = AC.createConvolver(), wet = AC.createGain(), send = AC.createGain();
  comp.threshold.value = -8; comp.knee.value = 6; comp.ratio.value = 4; comp.attack.value = 0.002; comp.release.value = 0.15; master.gain.value = 1.1;
  const len = Math.floor(AC.sampleRate * 0.7), ir = AC.createBuffer(2, len, AC.sampleRate);
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4); }
  rev.buffer = ir; wet.gain.value = 0.16;
  master.connect(comp).connect(AC.destination); send.connect(rev).connect(wet).connect(master);
  return (BUS = { master, send });
};
const noiseBuf = () => {
  if (!NB) { NB = AC.createBuffer(1, Math.floor(AC.sampleRate * 0.5), AC.sampleRate); const d = NB.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  return NB;
};
// where a sound happens: quieter far away, panned left/right from where you stand and face
const place = (p, vol, wet = 1) => {
  const b = bus(), g = AC.createGain(); let v = vol, pan = 0;
  const m = S.me;
  if (p && S.mode === 'game' && G.myTeam() >= 0) {
    const dx = p[0] - m.x, dz = p[2] - m.z, d = Math.hypot(dx, dz);
    v *= 1 / (1 + d * 0.11);
    pan = PK.clamp((dx * Math.cos(m.yaw) - dz * Math.sin(m.yaw)) / (d + 0.6), -0.85, 0.85);
  }
  g.gain.value = v;
  let out = g;
  if (AC.createStereoPanner) { const sp = AC.createStereoPanner(); sp.pan.value = pan; g.connect(sp); out = sp; }
  out.connect(b.master);
  if (wet > 0) { const s = AC.createGain(); s.gain.value = wet; out.connect(s).connect(b.send); }
  return g;
};
const env = (g, t, peak, decay, attack = 0.002) => {
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(0.0008, t + attack + decay);
};
const sine = (out, t, f0, f1, peak, decay, type = 'sine') => {
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + decay);
  env(g, t, peak, decay); o.connect(g).connect(out); o.start(t); o.stop(t + decay + 0.03);
};
// filtered noise burst; fType 'bandpass' | 'lowpass' | 'highpass'; f1 lets the filter sweep
const hiss = (out, t, fType, f0, f1, q, peak, decay, attack = 0.002) => {
  const n = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain();
  n.buffer = noiseBuf(); n.playbackRate.value = 0.9 + Math.random() * 0.2;
  f.type = fType; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + attack + decay); f.Q.value = q;
  env(g, t, peak, decay, attack); n.connect(f).connect(g).connect(out);
  n.start(t, Math.random() * 0.3); n.stop(t + attack + decay + 0.05);
};
const jit = () => 1 + (Math.random() - 0.5) * 0.08;
const SND = {
  // the "pock" of a hollow plastic ball off a hard paddle face: a crack, the ball's ring, a little body
  hit(power, p) {
    const t = AC.currentTime, j = jit(), out = place(p, 0.5 + 0.45 * power);
    hiss(out, t, 'bandpass', (1700 + 1100 * power) * j, 1400 * j, 1.6, 1, 0.028);
    sine(out, t, (1080 + 260 * power) * j, (980 + 230 * power) * j, 0.42, 0.06);
    sine(out, t, (2380 + 420 * power) * j, 2150 * j, 0.14, 0.035);
    sine(out, t, 330 * j, 290 * j, 0.22, 0.04);
    if (power > 0.8) sine(out, t, 150, 55, 0.25, 0.16);          // a smash has some weight behind it
  },
  // ball on the court: duller, lower "tock"
  bounce(power, p) {
    const t = AC.currentTime, j = jit(), out = place(p, 0.2 + 0.4 * power);
    hiss(out, t, 'bandpass', 950 * j, 700 * j, 1.2, 0.8, 0.022);
    sine(out, t, 560 * j, 470 * j, 0.32, 0.05);
    sine(out, t, 190 * j, 150 * j, 0.35, 0.05);
  },
  // into the net: a soft thud and a rustle of the mesh
  net(power, p) {
    const t = AC.currentTime, out = place(p, 0.55);
    sine(out, t, 120, 70, 0.5, 0.12);
    hiss(out, t, 'bandpass', 420, 260, 0.8, 0.7, 0.22, 0.01);
    hiss(out, t + 0.03, 'highpass', 2500, 1800, 0.7, 0.12, 0.16, 0.01);
  },
  // your paddle cutting the air
  swing(power) {
    const t = AC.currentTime, out = place(null, 0.18 + 0.4 * power, 0);
    hiss(out, t, 'bandpass', 500, 1900 + 900 * power, 2.2, 1, 0.13 + 0.05 * power, 0.05);
  },
  // shoe on hard court
  step(power) {
    const t = AC.currentTime, j = jit(), out = place(null, 0.05 + 0.1 * power, 0.3);
    hiss(out, t, 'lowpass', 420 * j, 180, 0.7, 1, 0.045);
    sine(out, t, 95 * j, 70, 0.5, 0.04);
  },
  squeak(power) {
    const t = AC.currentTime, j = jit(), out = place(null, 0.12 + 0.14 * power, 0.4);
    const o = AC.createOscillator(), lfo = AC.createOscillator(), lg = AC.createGain(), g = AC.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(2300 * j, t); o.frequency.linearRampToValueAtTime(3100 * j, t + 0.09);
    lfo.frequency.value = 38; lg.gain.value = 90; lfo.connect(lg).connect(o.frequency);
    const f = AC.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2900; f.Q.value = 3;
    env(g, t, 1.4, 0.09, 0.015); o.connect(f).connect(g).connect(out);
    o.start(t); lfo.start(t); o.stop(t + 0.13); lfo.stop(t + 0.13);
  },
  point(won) {
    const t = AC.currentTime, out = place(null, 0.22, 0.6);
    const notes = won ? [660, 880, 1320] : [660, 554];
    notes.forEach((f, i) => { sine(out, t + i * 0.09, f, f, 0.5, 0.28, 'triangle'); sine(out, t + i * 0.09, f * 2, f * 2, 0.12, 0.18); });
  },
};
G.sfx = (type, a) => {
  if (!AC || AC.state !== 'running' || S.mode !== 'game') return;
  const b = S.ball;
  try {
    if (type === 'hit') SND.hit(PK.clamp((Math.hypot(...b.v) - 6) / 14, 0, 1), b.p);
    else if (type === 'bounce') SND.bounce(PK.clamp(Math.abs(b.v[1]) / 6, 0.15, 1), b.p);
    else if (type === 'net') SND.net(1, b.p);
    else if (type === 'point') SND.point(S.g && S.g.mw === G.myTeam());
    else if (SND[type]) SND[type](a === undefined ? 1 : a);
  } catch (e) { console.warn("sound", type, e); }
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
    sn: g.sn === 2 ? 2 : 1, sid: typeof g.sid === 'string' ? g.sid.slice(0, 16) : '',
    pos: Array.isArray(g.pos) ? [ids(g.pos[0]), ids(g.pos[1])] : null, res: ['point', 'side', 'second'].includes(g.res) ? g.res : '',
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
  const lv = S.story, slot = [0, 0];                    // story mode: named opponents with their own difficulty
  for (const ti of [0, 1]) while (t[ti].length < want) {
    const id = 'bot' + (++S.botN), k = slot[ti]++; t[ti].push(id);
    n[id] = lv ? (ti ? lv.names[k] || lv.names[0] : lv.partner) : PK.BOTN[(S.botN - 1) % 4]; S.bots[id] = PK.newBot(id, ti, lv ? (ti ? lv.opp : lv.par) : null);
  }
  // the first serve of a game is called 0-0-2: that team gets only one server before the side-out
  S.g = { gid: Math.random().toString(36).slice(2, 8), ph: 'serve', sc: [0, 0], srv: 0, pt: 1, t, n, msg: '', mw: -1, win: -1, hc: 0, lt: -1,
    sn: want > 1 ? 2 : 1, sid: t[0][0], pos: [t[0].slice(), t[1].slice()], res: '' };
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
      g.msg = o.why; g.mw = o.w; g.ph = 'point'; S.ptEnd = S.now + 2.6;
      if (PK.afterRally(g, o.w)) g.ph = 'over';
      G.onGame(); G.push(true);
    }
  } else if (g.ph === 'point' && S.now > S.ptEnd) {
    Object.assign(g, { ph: 'serve', msg: '', res: '', hc: 0, lt: -1 }); g.pt++; S.R = null; G.onGame(); G.push(true);
  }
  // a friend who drops out mid-match is replaced by a bot
  if (S.online && g.ph !== 'lobby' && S.now - (S.seatChk || 0) > 1.5) {
    S.seatChk = S.now;
    let changed = false;
    for (const ti of [0, 1]) g.t[ti] = g.t[ti].map(id => {
      if (id === S.pid || S.bots[id] || S.now - Math.max(S.seenAt[id] || 0, S.gameStart) < 5) return id;
      const nid = 'bot' + (++S.botN), o = S.bots[nid] = PK.newBot(nid, ti), ps = G.poseOf(id);
      if (ps) { o.x = ps[0]; o.z = ps[1]; }
      g.n[nid] = PK.BOTN[(S.botN - 1) % 4]; changed = true;
      if (g.sid === id) g.sid = nid;
      if (g.pos) g.pos = g.pos.map(a => a.map(x => (x === id ? nid : x)));
      return nid;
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
  G.onContact && G.onContact(q, kind, o.power);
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
