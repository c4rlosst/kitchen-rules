// bot.js: computer players (run on the host only)
(() => {
const PK = window.PK, C = PK.C;
PK.BOTN = ['Robo Rita', 'Dinkbot', 'Sir Volley', 'Lob Ness'];
PK.newBot = (id, t) => ({ id, t, x: 0, z: PK.side(t) * 6.5, yaw: t ? Math.PI : 0, sw: 0, k: 'd', plan: null, key: -1, wait: 0, home: 0, half: 0, skill: PK.rnd(0.84, 0.95) });

// X: { ball, g, form, now, hc, launchId, partnerHuman(bot), oppAtNet(team), hit(bot, p, v, nb, kit, serve, kind) }
const plan = (bot, X) => {
  const sd = PK.side(bot.t), mustBounce = X.hc <= 2, pr = PK.predict(X.ball, 3.5);
  const first = pr.find(s => s.nb === 1);
  if (first && (Math.abs(first.p[0]) > C.W + 0.06 || Math.abs(first.p[2]) > C.L + 0.06) && first.p[2] * sd > 0) return null; // going out: leave it
  if (bot.half && X.partnerOn(bot) && first && first.p[0] * bot.half < -0.25) return null;               // partner's side
  const sp = C.SPEED * 0.84 * bot.skill;
  let best = null;
  for (const s of pr) {
    const [x, y, z] = s.p;
    if (s.nb >= 2) break;
    if (z * sd < 0.4 || y < 0.3 || y > 2.1) continue;
    if (mustBounce && s.nb === 0) continue;
    if (s.nb === 0 && Math.abs(z) < C.K + 0.25) continue;
    const st = [x - sd * 0.3, z + sd * 0.55];
    best = st;
    if (Math.hypot(st[0] - bot.x, st[1] - bot.z) / sp <= s.t) break;
  }
  return best;
};

PK.botThink = (bot, X, dt) => {
  const { ball, g } = X, sd = PK.side(bot.t);
  if (!g) return;
  let tx = bot.x, tz = bot.z;
  if (g.ph === 'serve') {
    if (X.form.server === bot.id && ball.held) {
      if (!bot.wait) bot.wait = X.now + PK.rnd(1.1, 1.8);
      if (X.now > bot.wait) {
        bot.wait = 0;
        const k = Math.random() < 0.7 ? 'd' : 's', p = ball.p.slice();
        const v = PK.shotTo(p, -X.form.sx * PK.rnd(0.8, 2.2), bot.t, k, 0.95 * bot.skill, true);
        X.hit(bot, p, v, 0, false, k);
      }
    }
  } else if (g.ph === 'rally' && !ball.held) {
    if (ball.last !== bot.t) {
      if (bot.key !== X.launchId) { bot.key = X.launchId; bot.plan = plan(bot, X); }
      if (bot.plan) [tx, tz] = bot.plan;
    } else {
      tx = bot.half && X.partnerOn(bot) ? bot.half * 1.4 : ball.p[0] * 0.3;
      tz = sd * (bot.home || 5.6);
    }
  }
  const dx = tx - bot.x, dz = tz - bot.z, d = Math.hypot(dx, dz), sp = C.SPEED * 0.84 * bot.skill;
  if (d > 0.02) { const m = Math.min(d, sp * dt); bot.x += dx / d * m; bot.z += dz / d * m; }
  bot.x = PK.clamp(bot.x, -C.FX + 0.4, C.FX - 0.4);
  bot.z = sd > 0 ? PK.clamp(bot.z, 0.3, C.FZ - 0.4) : PK.clamp(bot.z, -C.FZ + 0.4, -0.3);
  const face = Math.atan2(-(ball.p[0] - bot.x), -(ball.p[2] - bot.z)), base = sd > 0 ? 0 : Math.PI;
  let diff = Math.atan2(Math.sin(face - base), Math.cos(face - base));
  bot.yaw = base + PK.clamp(diff, -1.2, 1.2);
};

// checked every physics step
PK.botSwing = (bot, X) => {
  const { ball, g } = X;
  if (!g || g.ph !== 'rally' || ball.held || ball.last === bot.t || ball.nb >= 2) return;
  if (X.hc <= 2 && ball.nb === 0) return;
  if (ball.nb === 0 && Math.abs(bot.z) < C.K) return;
  const q = PK.contact(ball.p, bot.x, bot.z, bot.t ? Math.PI : 0);
  if (q < 0 || (q < 0.6 && !(ball.p[1] < 0.4 && ball.v[1] < 0))) return;
  const atNet = X.oppAtNet(bot.t), p = ball.p.slice(), nb = ball.nb;
  const k = p[1] > C.SMASH && X.hc > 2 && Math.random() < 0.8 ? 'x' : atNet && Math.random() < 0.18 ? 'l' : Math.random() < (atNet ? 0.5 : 0.3) ? 's' : 'd';
  // unforced errors get likelier as the rally drags on
  const miss = Math.random() < 0.06 + Math.min(0.14, X.hc * 0.007);
  const tx = miss ? (Math.random() < 0.5 ? -1 : 1) * PK.rnd(3.25, 4.2) : PK.rnd(-2.4, 2.4);
  const r = k === 'x' || k === 'l' ? 1 : Math.random(), top = r < 0.25 ? PK.rnd(0.5, 1) : r < 0.42 ? -PK.rnd(0.5, 1) : 0;
  const sp = PK.spin(top, Math.random() < 0.15 ? PK.rnd(-0.8, 0.8) : 0, bot.t), bh = PK.isBackhand(p, bot.x, bot.z, bot.t ? Math.PI : 0);
  const v = PK.shotTo(p, tx, bot.t, k, PK.clamp(q * bot.skill * PK.rnd(0.9, 1.08), 0.2, 1), false, sp, bh);
  bot.home = k === 's' ? 2.6 : 4.4;
  X.hit(bot, p, v, nb, Math.abs(bot.z) < C.K, bh ? k.toUpperCase() : k, sp);
};
})();
