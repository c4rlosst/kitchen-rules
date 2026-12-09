// main.js: controls, camera, menus, HUD and the frame loop
(() => {
const PK = window.PK, C = PK.C, S = PK.S, G = PK.G, Net = PK.Net;
const $ = id => document.getElementById(id);
const show = (id, on) => { $(id).hidden = !on; };
const setText = (id, s) => { const e = $(id); s = String(s); if (e.textContent !== s) e.textContent = s; };
const TN = ['Coral', 'Violet'];
const canvas = $('c'), W = PK.buildWorld(canvas);
PK.W = W;   // exposed for profiling
{ let q = 'auto'; try { q = localStorage.getItem('kr-q') || 'auto'; } catch (e) { /* storage off */ } W.setQuality(q); }
W.resize(); addEventListener('resize', () => W.resize());
S.sens = 1;
// hit sparks and bounce dust ride along with the sound cues
const sfx0 = G.sfx;
let shake = 0;
// shot feedback: how cleanly you met the ball, a kick through the camera on big hits
G.onContact = (q, kind, power) => {
  const e = $('pop'); if (!e || S.mode !== 'game') return;
  const smash = kind === 'x', txt = smash ? 'SMASH!' : q >= 0.88 ? 'PERFECT' : q >= 0.62 ? 'Good' : 'Scraped it';
  e.textContent = txt; e.className = ''; void e.offsetWidth; e.className = 'on ' + (smash || q >= 0.88 ? 'hot' : q >= 0.62 ? 'ok' : 'weak');
  S.shake = smash ? 1 : q >= 0.88 ? 0.55 : power > 0.85 ? 0.3 : 0;
};
G.onShot = (k, wrong) => {
  W.swingFP(k, S.now);
  const name = wrong ? 'Wrong side!' : ({ x: 'SMASH!', l: 'Lob' })[k.toLowerCase()];
  if (name) { flash = name; flashT = S.now; }
};
G.sfx = (type, a) => { sfx0(type, a); if (type === 'hit') { const big = Math.hypot(...S.ball.v) > 17; W.burst(S.ball.p, big); if (big && S.mode === 'game') shake = 0.25; } else if (type === 'bounce' || type === 'net') W.puff(S.ball.p); };

// ---- name, remembered on this device ----
try { S.name = (localStorage.getItem('kr-name') || '').slice(0, 16); } catch (e) { /* storage off */ }
if (!S.name) S.name = 'Player ' + (10 + Math.floor(Math.random() * 90));
$('name').value = S.name;
$('name').addEventListener('input', () => {
  S.name = $('name').value.trim().slice(0, 16) || 'Player';
  try { localStorage.setItem('kr-name', S.name); } catch (e) { /* storage off */ }
});

// ---- online availability ----
$('hostBtn').disabled = $('joinBtn').disabled = true;
setText('netNote', 'Connecting to the live room…');
Net.init().then(r => {
  $('hostBtn').disabled = $('joinBtn').disabled = !r;
  setText('netNote', r === 'p2p' ? 'Host a match, then send friends the invite link.'
    : r ? 'Host a match, then send friends this page and your room code.'
    : 'Couldn’t reach the online service. Check your connection. Practice works anywhere.');
  setText('copyCode', r === 'p2p' ? 'Copy invite link' : 'Copy code');
  show('voiceRow', PK.Voice.available());
});
// an invite link (?room=ABCD) fills in the code
{ const q = new URLSearchParams(location.search).get('room'); if (q) $('code').value = q.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); }

// ---- modes ----
const AV = PK.AV = {};   // exposed so tests can inspect players
const clearAvatars = () => { for (const id in AV) { W.scene.remove(AV[id].g); delete AV[id]; } };
const lock = () => { try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (e) { /* refused */ } };
const startDemo = () => { G.reset(); S.online = false; S.host = true; S.demo = true; G.startGame([], false); };
const enterGame = () => {
  setText('pauseTitle', S.online ? 'Menu' : 'Paused');
  setText('pauseNote', S.online ? 'Online matches can’t be paused: the rally keeps going.' : 'The match is frozen until you resume.');
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();   // the keyboard goes to the game
  show('levelTag', !!S.story); if (S.story) setText('levelTag', `Story ${S.storyIdx + 1}/${PK.LEVELS.length} · ${S.story.name} · DUPR ${S.story.rating.toFixed(1)}`);
  S.mode = 'game'; show('menu', false); show('room', false); show('story', false); show('hud', true); show('pause', false); show('endCard', false);
  W.setTeam(Math.max(0, G.myTeam()));
  show('voiceRow2', S.online && PK.Voice.available());
};
const toMenu = msg => {
  if (S.online) Net.leave();
  PK.Voice.stop(); voiceUI();
  S.online = false; S.host = false; S.mode = 'menu';
  S.story = null; clearAvatars(); startDemo();
  ['hud', 'room', 'pause', 'endCard', 'story', 'levelTag'].forEach(id => show(id, false)); show('menu', true);
  if (msg) setText('netNote', msg);
  try { document.exitPointerLock(); } catch (e) { /* not locked */ }
};
const practice = dbl => {
  G.audio(); G.reset(); clearAvatars(); S.story = null; S.online = false; S.host = true; S.dbl = dbl;
  G.startGame([S.pid], dbl); enterGame(); lock();
};
$('solo1').onclick = () => practice(false);
$('solo2').onclick = () => practice(true);

// ---- story mode: climb from the parks to the pro tour ----
const startStory = i => {
  const lv = PK.LEVELS[i]; G.audio(); G.reset(); clearAvatars();
  S.story = lv; S.storyIdx = i; S.online = false; S.host = true; S.dbl = lv.dbl;
  G.startGame([S.pid], lv.dbl); enterGame(); lock();
};
const showIntro = i => {
  const lv = PK.LEVELS[i]; S.introIdx = i;
  setText('introTier', PK.TIERS[lv.tier].name); setText('introTitle', `${i + 1}. ${lv.name}`);
  setText('introVs', `${lv.dbl ? 'Doubles' : 'Singles'} vs ${lv.names.join(' & ')} · DUPR ${lv.rating.toFixed(1)}`); setText('introTip', 'Coach: ' + lv.tip);
  show('story', false); show('menu', false); show('intro', true);
};
$('introGo').onclick = () => { show('intro', false); startStory(S.introIdx); };
$('introBack').onclick = () => { show('intro', false); renderStory(); show('story', true); };
const applyPaddle = () => W.setPaddle(PK.PADDLES[PK.Story.paddle()].color);
applyPaddle();
const renderPaddles = () => {
  const row = $('paddleRow'); row.textContent = '';
  PK.PADDLES.forEach((pd, i) => {
    const ok = PK.Story.paddleOpen(i), b = document.createElement('button'); b.type = 'button'; b.disabled = !ok;
    b.className = 'pdl' + (PK.Story.paddle() === i ? ' on' : ''); b.style.borderColor = '#' + pd.color.toString(16).padStart(6, '0');
    b.textContent = ok ? pd.name : `${pd.name}: clear ${PK.TIERS[pd.tier].name}`;
    b.onclick = () => { PK.Story.setPaddle(i); applyPaddle(); renderPaddles(); }; row.append(b);
  });
};
const renderStory = () => {
  const box = $('storyList'); box.textContent = ''; renderPaddles();
  setText('storyDupr', PK.Story.dupr().toFixed(1));
  PK.TIERS.forEach((tier, ti) => {
    const sec = document.createElement('section'), h = document.createElement('h3'), p = document.createElement('p'), row = document.createElement('div');
    sec.className = 'tier'; row.className = 'lvs'; h.textContent = tier.name; p.textContent = tier.blurb; sec.append(h, p);
    PK.LEVELS.forEach((lv, i) => {
      if (lv.tier !== ti) return;
      const b = document.createElement('button'), a = document.createElement('b'), c = document.createElement('span'), s = document.createElement('em'), ok = PK.Story.open(i), st = PK.Story.stars(i);
      b.className = 'lv'; b.disabled = !ok; b.type = 'button';
      a.textContent = `${i + 1}. ${lv.name}`;
      c.textContent = `${lv.dbl ? 'Doubles' : 'Singles'} vs ${lv.names.join(' & ')} · DUPR ${lv.rating.toFixed(1)}`;
      s.textContent = !ok ? 'Locked: clear the level before' : st ? '★'.repeat(st) + '☆'.repeat(3 - st) : 'New';
      b.append(a, c, s); b.onclick = () => showIntro(i); row.append(b);
    });
    sec.append(row); box.append(sec);
  });
};
const storyOver = g => {
  const lv = S.story, i = S.storyIdx, won = g.win === 0, margin = Math.abs(g.sc[0] - g.sc[1]);
  if (won) {
    const before = PK.PADDLES.map((p, k) => PK.Story.paddleOpen(k)), stars = margin >= 8 ? 3 : margin >= 5 ? 2 : 1; PK.Story.clear(i, stars);
    const fresh = PK.PADDLES.find((p, k) => !before[k] && PK.Story.paddleOpen(k));
    setText('endTitle', i + 1 === PK.LEVELS.length ? 'You made it to the top!' : 'Level cleared!');
    setText('endSub', `${lv.name} · ${g.sc[0]}–${g.sc[1]} · ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)} · Your DUPR: ${PK.Story.dupr().toFixed(1)}${fresh ? ` · New paddle: ${fresh.name}!` : ''}`);
  } else { setText('endTitle', 'Not this time'); setText('endSub', `${g.sc[0]}–${g.sc[1]} against ${lv.names.join(' & ')}. Rally again and go for it.`); }
  $('endTitle').style.color = won ? '#e3f23a' : '#ff6b4a';
  show('storyNext', won && i + 1 < PK.LEVELS.length); show('storyMap', true); setText('again', 'Retry level');
};
$('storyBtn').onclick = () => { renderStory(); show('menu', false); show('story', true); };
$('storyBack').onclick = () => { show('story', false); show('menu', true); };
$('storyReset').onclick = () => { if (confirm('Reset your story progress?')) { PK.Story.reset(); renderStory(); } };
$('storyNext').onclick = () => { show('endCard', false); showIntro(S.storyIdx + 1); };
$('storyMap').onclick = () => { toMenu(); renderStory(); show('menu', false); show('story', true); };

const LET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const openRoom = code => { setText('roomCode', code); show('menu', false); show('room', true); renderRoom(); };
const goOnline = async (code, host) => {
  G.audio(); G.reset(); clearAvatars(); S.story = null; S.online = true; S.host = host; S.joinAt = S.now; S.hostSeen = 0;
  if (host) S.g = { gid: '', ph: 'lobby', sc: [0, 0], srv: 0, pt: 0, t: [[], []], n: {}, msg: '', mw: -1, win: -1, hc: 0, lt: -1 };
  openRoom(code);
  try { await Net.join(code, G.onPeers, host); G.push(true); }
  catch (e) {
    const why = e && e.message;
    toMenu(why === 'nohost' ? 'No match found with that code. Check it and try again.'
      : why === 'taken' ? 'That room code is busy. Host again for a new one.' : 'Could not reach the room. Try again.');
  }
};
$('hostBtn').onclick = () => goOnline(Array.from({ length: 4 }, () => LET[Math.floor(Math.random() * LET.length)]).join(''), true);
$('joinForm').addEventListener('submit', e => {
  e.preventDefault();
  const code = $('code').value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  if (code.length !== 4) { setText('netNote', 'Room codes are 4 letters.'); return; }
  goOnline(code, false);
});
const roomIds = () => {
  const hostId = S.host ? S.pid : S.hostPid;
  const ids = S.order.filter(id => id === S.pid || Net.peers.has(id));
  if (!ids.includes(S.pid)) ids.unshift(S.pid);
  return ids.sort((a, b) => (b === hostId) - (a === hostId));
};
const renderRoom = () => {
  if ($('room').hidden) return;
  const ids = roomIds(), hostId = S.host ? S.pid : S.hostPid, ul = $('plist');
  ul.textContent = '';
  ids.slice(0, 8).forEach((id, i) => {
    const li = document.createElement('li'), dot = document.createElement('span'), nm = document.createElement('span'), tag = document.createElement('em');
    dot.className = 'chip'; dot.style.background = i < 4 ? PK.TEAMCSS[i % 2] : '#5b6577';
    nm.textContent = G.nameOf(id);
    tag.textContent = [id === hostId ? 'host' : '', id === S.pid ? 'you' : '', i >= 4 ? 'watching' : ''].filter(Boolean).join(' · ');
    const st = Net.peers.get(id);
    if (id === S.pid ? PK.Voice.on : st && st.vo === 1) tag.textContent += (tag.textContent ? ' · ' : '') + 'voice';
    li.append(dot, nm, tag); ul.append(li);
  });
  show('hostCtl', S.host);
  setText('roomMsg', S.host ? `${Math.min(ids.length, 4)} of 4 spots taken. Bots fill the rest of each team.`
    : S.hostPid ? 'You’re in. Waiting for the host to start…' : 'Looking for the host…');
};
S.onPeers = () => { renderRoom(); if (!S.host && S.g && S.g.ph !== 'lobby' && S.mode !== 'game') enterGame(); };
$('startBtn').onclick = () => { S.dbl = $('dbl').checked; G.startGame(roomIds(), S.dbl); enterGame(); lock(); };
$('leaveBtn').onclick = () => toMenu();
// ---- voice chat ----
const voiceUI = () => {
  const V = PK.Voice, txt = !V.on ? 'Turn on voice chat' : V.muted ? 'Voice: muted (V to unmute)' : 'Voice: on (V to mute)';
  setText('voiceBtn', txt); setText('voiceBtn2', txt);
  show('mic', V.on); setText('mic', V.muted ? 'Mic muted · V' : 'Mic on · V to mute'); $('mic').classList.toggle('off', V.muted);
};
const voiceClick = async () => {
  const V = PK.Voice;
  if (!V.on) {
    try { await V.start(); } catch (e) { setText('voiceNote', 'Microphone blocked. Allow it in the browser address bar, then try again.'); setText('voiceNote2', $('voiceNote').textContent); return; }
    setText('voiceNote', ''); setText('voiceNote2', '');
  } else V.setMuted(!V.muted);
  voiceUI(); G.push(true); renderRoom();
};
$('voiceBtn').onclick = voiceClick; $('voiceBtn2').onclick = voiceClick;
$('voiceOff').onclick = () => { PK.Voice.stop(); voiceUI(); G.push(true); };
$('copyCode').onclick = () => {
  const code = $('roomCode').textContent;
  const text = Net.mode === 'p2p' ? Net.inviteLink(code) : code;
  try { navigator.clipboard.writeText(text).then(() => setText('copyCode', 'Copied'), () => {}); } catch (e) { /* no clipboard */ }
};

S.onPhase = (ph, prev) => {
  if (S.mode !== 'game') return;
  const g = S.g;
  // the team that just scored celebrates
  if ((ph === 'point' && g.res === 'point') || ph === 'over') for (const id in AV) if (AV[id].team === (g.mw >= 0 ? g.mw : g.win)) AV[id].cheer = S.now;
  if (ph === 'over') {
    const me = G.myTeam(), hi = Math.max(...g.sc), lo = Math.min(...g.sc);
    setText('endTitle', me < 0 ? `${TN[g.win]} wins!` : g.win === me ? 'You win!' : `${TN[g.win]} takes it`);
    setText('endSub', `Final score ${hi}–${lo}.`);
    $('endTitle').style.color = PK.TEAMCSS[g.win];
    show('again', S.host); setText('endWait', S.host ? '' : 'Waiting for the host to start a rematch…');
    if (S.story) storyOver(g); else { show('storyNext', false); show('storyMap', false); setText('again', 'Play again'); }
    show('endCard', true); show('pause', false);
    try { document.exitPointerLock(); } catch (e) { /* not locked */ }
  } else if (prev === 'over' || prev === 'lobby' || prev === '') { show('endCard', false); W.setTeam(Math.max(0, G.myTeam())); }
};
$('again').onclick = () => {
  const t = S.g.t, ids = [t[0][0], t[1][0], t[0][1], t[1][1], ...S.order]
    .filter((id, i, a) => id && !id.startsWith('bot') && a.indexOf(id) === i && (id === S.pid || Net.peers.has(id)));
  G.startGame(S.online ? ids : [S.pid], S.dbl); show('endCard', false); W.setTeam(Math.max(0, G.myTeam())); lock();
};
$('quit').onclick = $('quit2').onclick = () => toMenu();
$('resume').onclick = () => { show('pause', false); lock(); };
$('sens').addEventListener('input', () => { S.sens = Number($('sens').value) || 1; });
$('gfx').value = W.quality();
$('gfx').addEventListener('change', () => { W.setQuality($('gfx').value); try { localStorage.setItem('kr-q', $('gfx').value); } catch (e) { /* storage off */ } });

// ---- input ----
const keys = {};
// either button: tap to dink, hold to charge a drive, let go to swing.
// the landing spot is wherever the crosshair points when you press (the sky means a lob)
let charge = null, flash = '', flashT = -9;
const FULL = 0.55;                                   // seconds to a full charge
const powerOf = c => PK.clamp((performance.now() / 1000 - c.t0) / FULL, 0, 1);
const fwd = new THREE.Vector3();
const aimTarget = () => {
  const t = G.myTeam(); if (t < 0) return null;
  const sd = PK.side(t), o = W.cam.position, d = fwd.set(0, 0, -1).applyQuaternion(W.cam.quaternion);
  const lob = () => {
    if (d.z * -sd < 0.1) return null;
    const tz = -sd * 5.6, s = (tz - o.z) / d.z;
    return { x: PK.clamp(o.x + d.x * s, -2.6, 2.6), z: tz, lob: true };
  };
  if (d.y > -0.03) return lob();                     // looking at the sky
  const s = (C.R - o.y) / d.y, gx = o.x + d.x * s, gz = o.z + d.z * s;
  if (gz * sd > -0.25) return null;                  // pointing at your own side: aim by facing
  if (Math.abs(gz) > C.L + 2.5) return lob();
  return { x: PK.clamp(gx, -4.5, 4.5), z: gz, lob: false };
};
const release = () => {
  const c = charge; charge = null;
  if (!c || S.mode !== 'game' || !$('pause').hidden) return;
  const pw = powerOf(c);
  if (G.swing({ side: c.side, power: pw, target: c.target })) { W.swingFP(S.me.swK, S.now); G.sfx('swing', pw); }
};
document.addEventListener('pointerlockchange', () => {
  const was = S.locked; S.locked = document.pointerLockElement === canvas;
  if (was && !S.locked && S.mode === 'game' && $('endCard').hidden) show('pause', true);
  if (S.locked) show('pause', false);
});
addEventListener('keydown', e => {
  // typing in a visible box (name, room code) isn't movement; a hidden box that kept focus doesn't count
  if (e.target && e.target.tagName === 'INPUT' && e.target.offsetParent !== null) return;
  keys[e.code] = true;
  if (S.mode !== 'game') return;
  // Ctrl is slow walk: stop Ctrl+S / Ctrl+D / Ctrl+A from saving, bookmarking or selecting (Ctrl+W can't be stopped)
  if (e.ctrlKey && ['KeyS', 'KeyD', 'KeyA'].includes(e.code)) e.preventDefault();
  if (e.code === 'KeyV' && !e.repeat && PK.Voice.on) { PK.Voice.setMuted(!PK.Voice.muted); voiceUI(); }
  if ((e.code === 'Escape' || e.code === 'KeyP') && $('endCard').hidden) {
    if (S.locked) { show('pause', true); try { document.exitPointerLock(); } catch (err) { /* not locked */ } }
    else show('pause', $('pause').hidden);
  }
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; charge = null; });
canvas.addEventListener('mousedown', e => {
  if (S.mode !== 'game') return;
  G.audio();
  if (!S.locked) lock();
  if (!$('pause').hidden || !(e.button === 0 || e.button === 2) || charge) return;
  // right button: instant full-power hit (speed-ups at the kitchen, smashes); left: tap to dink, hold to charge
  if (e.button === 2) { if (G.swing({ side: 1, power: 1, target: aimTarget() })) { W.swingFP(S.me.swK, S.now); G.sfx('swing', 1); } return; }
  charge = { b: e.button, side: 1, t0: performance.now() / 1000, target: aimTarget() };
});
addEventListener('mouseup', e => { if (charge && e.button === charge.b) release(); });
addEventListener('contextmenu', e => { if (S.mode === 'game') e.preventDefault(); });
addEventListener('mousemove', e => {
  if (S.mode !== 'game' || !$('pause').hidden || !$('endCard').hidden) return;
  const m = S.me;
  if (S.locked) { const k = 0.0022 * S.sens; m.yaw -= e.movementX * k; m.pit = PK.clamp(m.pit - e.movementY * k, -1.35, 1.1); return; }
  // no pointer lock: where the cursor sits is where you look, so the view never drifts
  const t = G.myTeam(), u = e.clientX / innerWidth * 2 - 1, v = e.clientY / innerHeight * 2 - 1;
  m.yaw = (t === 1 ? Math.PI : 0) - u * 1.3 * S.sens;
  m.pit = PK.clamp(-0.12 - v * 0.8 * S.sens, -1.35, 1.1);
});

const moveMe = dt => {
  const m = S.me, t = G.myTeam(); if (t < 0) return;
  if (keys.ArrowLeft) m.yaw += 2.2 * dt; if (keys.ArrowRight) m.yaw -= 2.2 * dt;
  if (keys.ArrowUp) m.pit = Math.min(1.1, m.pit + 1.4 * dt); if (keys.ArrowDown) m.pit = Math.max(-1.35, m.pit - 1.4 * dt);
  let f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0), s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
  if (S.g.ph === 'serve' && S.form.server === S.pid) f = s = 0;
  const slow = keys.ControlLeft || keys.ControlRight || keys.KeyC, run = !slow && (keys.ShiftLeft || keys.ShiftRight);
  const len = Math.hypot(f, s) || 1, sp = C.SPEED * (slow ? 0.45 : run ? 1.3 : 1);   // Shift runs, Ctrl (or C) walks slowly
  const fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw), rx = Math.cos(m.yaw), rz = -Math.sin(m.yaw);
  // momentum: you speed up over a few strides, and stopping or turning back takes a hard plant of the feet
  const wx = (fx * f + rx * s) / len * sp, wz = (fz * f + rz * s) / len * sp, v0 = Math.hypot(m.vx, m.vz);
  const braking = !(f || s) || m.vx * wx + m.vz * wz < 0;
  const dvx = wx - m.vx, dvz = wz - m.vz, dv = Math.hypot(dvx, dvz), a = (braking ? 26 : run ? 15 : 18) * dt;
  if (dv > a) { m.vx += dvx / dv * a; m.vz += dvz / dv * a; } else { m.vx = wx; m.vz = wz; }
  const nx = m.x + m.vx * dt, nz = m.z + m.vz * dt, lo = t === 0 ? 0.3 : -C.FZ + 0.4, hi = t === 0 ? C.FZ - 0.4 : -0.3;
  m.x = PK.clamp(nx, -C.FX + 0.4, C.FX - 0.4); m.z = PK.clamp(nz, lo, hi);
  if (m.x !== nx) m.vx = 0; if (m.z !== nz) m.vz = 0;              // the fence and the net stop you dead
  // footsteps: one every ~0.8 m, a little quicker when running
  const v = Math.hypot(m.vx, m.vz), ph = (m.step || 0) + v * dt / (run ? 0.95 : 0.8);
  if (v > 0.6 && Math.floor(ph) !== Math.floor(m.step || 0)) G.sfx('step', Math.min(1, v / 6));
  m.step = v > 0.3 ? ph : Math.round(m.step || 0);
  m.run = run && v > C.SPEED * 1.05;
};

// ---- rendering helpers ----
const updateAvatars = dt => {
  const g = S.g, want = {};
  if (g && g.ph !== 'lobby') [0, 1].forEach(ti => g.t[ti].forEach(id => { if (id !== S.pid) want[id] = ti; }));
  for (const id in AV) if (!(id in want) || AV[id].team !== want[id]) { W.scene.remove(AV[id].g); delete AV[id]; }
  for (const id in want) {
    let a = AV[id]; const ps = G.poseOf(id), k = S.bots[id] ? 1 : Math.min(1, dt * 14);
    if (!a) { a = AV[id] = W.avatar(want[id], G.nameOf(id), id); a.team = want[id]; if (ps) a.g.position.set(ps[0], 0, ps[1]); }
    if (ps) {
      a.g.position.x += (ps[0] - a.g.position.x) * k; a.g.position.z += (ps[1] - a.g.position.z) * k;
      a.g.rotation.y += Math.atan2(Math.sin(ps[2] - a.g.rotation.y), Math.cos(ps[2] - a.g.rotation.y)) * k;
      if (a.sw === null) a.sw = ps[3]; else if (ps[3] !== a.sw) { a.sw = ps[3]; a.swT = S.now; a.k = ps[4]; }
    }
    W.animAvatar(a, S.now, dt);
  }
};
const names = ti => S.g.t[ti].map(id => (id === S.pid ? 'You' : G.nameOf(id))).join(' & ');
const hud = () => {
  const g = S.g, t = G.myTeam(), m = S.me, b = S.ball;
  setText('pa', g.sc[0]); setText('pb', g.sc[1]); setText('na', names(0)); setText('nb', names(1));
  $('sa').classList.toggle('on', g.srv === 0); $('sb').classList.toggle('on', g.srv === 1);
  const big = g.ph === 'point' ? g.msg : '';
  const res = g.res === 'point' ? `Point ${TN[g.mw]}` : g.res === 'second' ? 'Second server' : g.res === 'side' ? `Side out: ${TN[g.srv]} to serve` : '';
  setText('bigMsg', big); setText('smallMsg', big ? (g.ph === 'over' ? `${g.sc[0]}–${g.sc[1]}` : `${res} · ${PK.scoreCall(g)}`) : '');
  setText('call', g.ph === 'lobby' ? 'first to 11' : PK.scoreCall(g));
  { const hc = g.hc | 0; show('rally', g.ph === 'rally' && hc >= 3); setText('rally', `Rally ${hc}`); }
  $('banner').classList.toggle('on', !!big); $('banner').style.setProperty('--tc', PK.TEAMCSS[g.mw] || '#fff');
  let h;
  if (t < 0) h = 'Watching this match. You’ll get a spot in the next one.';
  else if (g.ph === 'serve' && S.form.server === S.pid) h = `Your serve, ${PK.scoreCall(g)}: look at the diagonal box, hold the mouse button, let go. Longer hold = faster serve.`;
  else if (g.ph === 'serve') h = G.teamOf(S.form.server) !== t ? 'Return of serve must bounce before you hit it.' : `${G.nameOf(S.form.server)} is serving.`;
  else if (g.ph === 'rally' && b.last !== t && g.hc <= 2) h = 'Let it bounce: two-bounce rule.';
  else h = 'Look where it should land · tap left to dink · hold left to drive · right click = instant power hit';
  setText('hint', h);
  show('lockMsg', t >= 0 && !S.locked && g.ph === 'serve' && $('pause').hidden && $('endCard').hidden);
  let cs = '';
  if (G.canHit() && PK.contact(b.p, m.x, m.z, m.yaw) >= 0) cs = b.nb === 0 && (g.hc <= 2 || Math.abs(m.z) < C.K) ? 'warn' : 'hot';
  if ($('cross').className !== cs) $('cross').className = cs;
  show('tag', t >= 0 && Math.abs(m.z) < C.K && g.ph !== 'serve');
};

// ---- frame loop ----
let last = performance.now();
const frame = ts => {
  requestAnimationFrame(frame);
  const raw = ts - last; let dt = Math.min(0.05, Math.max(0, raw / 1000)); last = ts;
  W.adapt(raw);
  const menuOpen = S.mode === 'game' && !$('pause').hidden;
  if (menuOpen && !S.online) dt = 0;
  S.now += dt;
  canvas.style.cursor = S.mode === 'game' && !menuOpen ? 'none' : 'default';
  const cam = W.cam, m = S.me, t = G.myTeam();
  if (S.mode === 'game' && !menuOpen) moveMe(dt);
  if ((S.mode === 'game' && dt > 0) || S.demo) G.step(dt);
  if (S.demo && S.g && S.g.ph === 'over') G.startGame([], false);
  if (S.online) {
    G.push(false);
    if (!S.host) {
      if (S.hostPid && Net.peers.has(S.hostPid)) S.hostSeen = S.now;
      if (S.now - Math.max(S.hostSeen, S.joinAt) > (S.hostPid ? 6 : 10))
        toMenu(S.hostPid ? 'The host left the match.' : 'No match found with that code. Check it and try again.');
    }
  }
  if (S.mode === 'game' && t >= 0) {
    // head bob follows the footsteps; lean a touch into sideways moves; widen the view a little when sprinting
    const v = Math.hypot(m.vx, m.vz), st = (m.step || 0) * Math.PI;
    const bob = -Math.abs(Math.sin(st)) * Math.min(0.035, v * 0.006) + 0.012, sway = Math.sin(st) * Math.min(0.012, v * 0.002);
    const lat = m.vx * Math.cos(m.yaw) - m.vz * Math.sin(m.yaw);
    m.roll = (m.roll || 0) + (-lat * 0.0065 - (m.roll || 0)) * Math.min(1, dt * 8);
    cam.position.set(m.x + Math.cos(m.yaw) * sway, C.EYE + bob, m.z - Math.sin(m.yaw) * sway); cam.rotation.set(m.pit, m.yaw, m.roll);
    const fov = 72 + (m.run ? 6 : 0);
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 5); cam.updateProjectionMatrix(); }
  } else if (S.mode === 'game') { cam.position.set(9.5, 5.5, 0); cam.lookAt(0, 0.4, 0); }
  else { const a = S.now * 0.05; cam.position.set(Math.sin(a) * 14, 5.5, Math.cos(a) * 14); cam.lookAt(0, 0.6, 0); }
  const b0 = S.ball;
  const playing = S.mode === 'game' && t >= 0 && $('pause').hidden;
  if (charge && !playing) charge = null;
  const pw = charge ? powerOf(charge) : 0;
  // the paddle stays on the forehand side at rest and only moves when you charge or swing
  const kick = W.updateFP(S.now, S.mode === 'game' && t >= 0, charge ? charge.side : 1, charge ? [0, 0, pw] : null, dt,
    { v: Math.hypot(m.vx, m.vz), st: m.step || 0, lat: m.vx * Math.cos(m.yaw) - m.vz * Math.sin(m.yaw), run: !!m.run });
  if (kick && S.mode === 'game' && t >= 0) { cam.rotation.x += kick.p; cam.rotation.z += kick.r; }
  if (S.shake > 0) { cam.rotation.x += (Math.random() - 0.5) * S.shake * 0.035; cam.rotation.z += (Math.random() - 0.5) * S.shake * 0.05; S.shake = Math.max(0, S.shake - dt * 2.6); }   // a little punch through the camera on a swing
  // smash chance: high ball on its way and close enough
  const close = Math.hypot(b0.p[0] - m.x, b0.p[2] - m.z);
  const smashOn = playing && G.canHit() && b0.p[1] > C.SMASH && close < 2.6;
  const myServe = playing && S.g && S.g.ph === 'serve' && b0.held && S.form.server === S.pid;
  W.setAim(charge ? charge.target : playing && (myServe || (G.canHit() && close < 9)) ? aimTarget() : null, !!charge, S.now);
  show('charge', !!charge);
  if (charge) {
    const k = PK.kindOf({ power: pw, target: charge.target }, smashOn ? b0.p[1] : 0);
    $('chargeFill').style.width = (pw * 100).toFixed(1) + '%';
    $('charge').className = k === 'x' ? 'smash' : k === 's' ? 'soft' : '';
    setText('chargeTxt', ({ s: 'Dink', d: 'Drive', x: 'SMASH', l: 'Lob' })[myServe ? (pw < 0.25 ? 's' : 'd') : k]);
  }
  let label = '';
  if (S.now - flashT < 0.8) label = flash;
  else if (smashOn && !charge) label = 'High ball: right click to SMASH';
  show('spin', !!label); if (label) setText('spin', label);
  $('spin').classList.toggle('smash', label === 'SMASH!');
  $('spin').classList.toggle('bad', label === 'Wrong side!');
  if (shake > 0 && dt > 0) { shake -= dt; cam.position.y += (Math.random() - 0.5) * shake * 0.12; cam.position.x += (Math.random() - 0.5) * shake * 0.08; }
  updateAvatars(dt);
  const b = S.ball, on = !!S.g && S.g.ph !== 'lobby';
  W.updateBall(b, dt, on, !b.held && b.nb === 0 && (S.mode !== 'game' || b.last !== t), S.now);
  W.update(dt, S.now);
  if (S.mode === 'game' && S.g) hud();
  W.render();
};
startDemo();
requestAnimationFrame(frame);
PK.frame = frame;   // lets tests drive frames by hand
})();
