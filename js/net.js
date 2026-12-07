// net.js: online play. Everyone shares their own state ("presence"); the host's state also carries the match.
// Inside claude.ai it uses the page's live room. Anywhere else (GitHub Pages, your own server) it connects
// browsers directly with PeerJS: the host's browser relays everyone's state, and voice chat goes player to player.
(() => {
const PK = window.PK;
const PEERJS = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
const PREFIX = 'kitchen-rules-v1-';
const norm = ps => {
  const m = new Map();
  const arr = Array.isArray(ps) ? ps : ps instanceof Map ? [...ps.values()] : ps && typeof ps === 'object' ? Object.values(ps) : [];
  for (const p of arr) {
    if (!p || typeof p !== 'object') continue;
    const st = [p.presence, p.state, p.data, p].find(o => o && typeof o === 'object' && typeof o.pid === 'string');
    if (st) m.set(st.pid.slice(0, 16), st);
  }
  return m;
};
const loadScript = src => new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s);
});
const fail = (msg, e) => { const err = new Error(msg); err.cause = e; return err; };

const Net = PK.Net = {
  mode: null,                      // 'room' (claude.ai), 'p2p' (PeerJS) or null (offline)
  room: null, sub: null, peers: new Map(), ready: false, cb: null,
  peer: null, hub: null, isHub: false, conns: new Map(), states: new Map(), dirty: false, timer: 0,
  async init() {
    try { if (window.claude && typeof window.claude.use === 'function') this.room = await window.claude.use('room'); }
    catch (e) { this.room = null; }
    if (this.room) this.mode = 'room';
    else {
      try { if (!window.Peer) await loadScript(PEERJS); } catch (e) { /* offline or blocked */ }
      if (window.Peer) this.mode = 'p2p';
    }
    this.ready = true;
    return this.mode;
  },
  // host: true when this player made the room (in p2p mode the host's browser is the relay)
  async join(code, onPeers, host) {
    this.leave();
    this.cb = ps => { onPeers(ps); PK.Voice.sync(); };
    if (this.mode === 'room') {
      const r = await this.room.join('kitchen-rules-' + code);
      this.sub = r || this.room;
      this.sub.onPeers(ps => { this.peers = norm(ps); this.cb(this.peers); });
      return;
    }
    if (this.mode !== 'p2p') throw fail('offline');
    const hubId = PREFIX + code;
    const p = this.peer = await new Promise((res, rej) => {
      const q = host ? new window.Peer(hubId, { debug: 0 }) : new window.Peer({ debug: 0 });
      const t = setTimeout(() => rej(fail('timeout')), 12000);
      q.on('open', () => { clearTimeout(t); res(q); });
      q.on('error', e => { clearTimeout(t); rej(fail(e && e.type === 'unavailable-id' ? 'taken' : 'offline', e)); });
    });
    p.on('call', c => PK.Voice.incoming(c));
    p.on('disconnected', () => { try { if (this.peer === p) p.reconnect(); } catch (e) { /* gone */ } });
    if (host) {
      this.isHub = true;
      p.on('connection', c => {
        c.on('open', () => { this.conns.set(c.peer, c); this.dirty = true; });
        c.on('data', d => {
          if (!d || typeof d !== 'object' || typeof d.pid !== 'string') return;
          c.pid = d.pid.slice(0, 16); this.states.set(c.pid, d); this.dirty = true;
        });
        c.on('close', () => { this.conns.delete(c.peer); if (c.pid) this.states.delete(c.pid); this.dirty = true; });
      });
      this.timer = setInterval(() => this.flush(), 30);
    } else {
      const c = this.hub = p.connect(hubId, { reliable: true, serialization: 'json' });
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(fail('nohost')), 10000);
        c.on('open', () => { clearTimeout(t); res(); });
        p.on('error', e => { if (e && e.type === 'peer-unavailable') { clearTimeout(t); rej(fail('nohost', e)); } });
      });
      c.on('data', d => { if (d && d.t === 'peers' && Array.isArray(d.list)) { this.peers = norm(d.list); this.cb(this.peers); } });
      c.on('close', () => { if (this.hub === c) { this.peers = new Map(); this.cb(this.peers); } });
    }
  },
  // the host sends everyone the full list whenever something changed
  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    const list = [...this.states.values()];
    for (const c of this.conns.values()) if (c.open) { try { c.send({ t: 'peers', list }); } catch (e) { /* dropped */ } }
    this.peers = norm(list); this.cb && this.cb(this.peers);
  },
  leave() {
    PK.Voice.stop();
    const s = this.sub; this.sub = null; this.peers = new Map(); this.cb = null;
    try { if (s && s !== this.room && s.leave) s.leave(); } catch (e) { /* already gone */ }
    clearInterval(this.timer); this.timer = 0;
    const p = this.peer; this.peer = null; this.hub = null; this.isHub = false; this.conns = new Map(); this.states = new Map();
    try { if (p) p.destroy(); } catch (e) { /* already gone */ }
  },
  send(st) {
    st = Object.assign({}, st, PK.Voice.tag());
    try {
      if (this.mode === 'room') { if (this.sub) this.sub.presence(st); }
      else if (this.isHub) { this.states.set(st.pid, st); this.dirty = true; }
      else if (this.hub && this.hub.open) this.hub.send(st);
    } catch (e) { /* dropped */ }
  },
  inviteLink(code) { return location.origin + location.pathname + '?room=' + code; },
};

// ---- voice chat (p2p mode only): everyone who turns it on hears everyone else who did ----
const Voice = PK.Voice = {
  on: false, muted: false, stream: null, calls: new Map(),
  available() { return Net.mode === 'p2p' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); },
  tag() { return Net.mode === 'p2p' && Net.peer ? { vid: Net.peer.id, vo: this.on ? 1 : 0 } : {}; },
  async start() {
    if (this.on) return;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.on = true; this.setMuted(false); this.sync();
  },
  stop() {
    this.on = false;
    for (const id of [...this.calls.keys()]) this.drop(id);
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = null; this.muted = false;
  },
  setMuted(m) { this.muted = m; if (this.stream) this.stream.getAudioTracks().forEach(t => { t.enabled = !m; }); },
  // ring every voice player we aren't connected to (the smaller id rings, so each pair makes one call)
  sync() {
    if (!this.on || !Net.peer) return;
    const me = Net.peer.id, want = new Set(), now = performance.now();
    for (const st of Net.peers.values()) {
      if (st.vo !== 1 || typeof st.vid !== 'string' || st.vid === me) continue;
      want.add(st.vid);
      if (!this.calls.has(st.vid) && me < st.vid) { try { this.attach(Net.peer.call(st.vid, this.stream), st.vid); } catch (e) { /* retry next time */ } }
    }
    for (const [id, c] of [...this.calls]) if (!want.has(id) && now - c.t0 > 4000) this.drop(id);
  },
  incoming(call) {
    if (!this.on) { try { call.close(); } catch (e) { /* gone */ } return; }
    call.answer(this.stream); this.attach(call, call.peer);
  },
  attach(call, id) {
    if (!call) return;
    this.drop(id);
    const a = new Audio(); a.autoplay = true;
    const c = { call, a, t0: performance.now() };
    this.calls.set(id, c);
    call.on('stream', s => { a.srcObject = s; a.play().catch(() => {}); });
    const end = () => { if (this.calls.get(id) === c) this.drop(id); };
    call.on('close', end); call.on('error', end);
  },
  drop(id) {
    const c = this.calls.get(id); if (!c) return;
    this.calls.delete(id);
    try { c.call.close(); } catch (e) { /* gone */ }
    c.a.pause(); c.a.srcObject = null;
  },
};
})();
