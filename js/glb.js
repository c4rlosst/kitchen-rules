'use strict';
// Tiny GLB reader: one mesh set, positions / normals / uvs / indices, plus the base-colour PNG. No skins or animation.
window.PK = window.PK || {};
// area-weighted vertex normals, welded by position so the seams of a UV atlas shade as one surface
PK.smoothNormals = g => {
  const P = g.attributes.position, I = g.index, n = P.count, acc = new Map(), key = i => `${Math.round(P.getX(i) * 1e4)},${Math.round(P.getY(i) * 1e4)},${Math.round(P.getZ(i) * 1e4)}`;
  const keys = new Array(n), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), f = new THREE.Vector3();
  for (let i = 0; i < n; i++) { keys[i] = key(i); if (!acc.has(keys[i])) acc.set(keys[i], new THREE.Vector3()); }
  const tris = I ? I.count / 3 : n / 3;
  for (let t = 0; t < tris; t++) {
    const i0 = I ? I.getX(t * 3) : t * 3, i1 = I ? I.getX(t * 3 + 1) : t * 3 + 1, i2 = I ? I.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(P, i0); b.fromBufferAttribute(P, i1); c.fromBufferAttribute(P, i2);
    f.subVectors(c, b).cross(a.sub(b));                        // length = twice the triangle area, so big faces count more
    acc.get(keys[i0]).add(f); acc.get(keys[i1]).add(f); acc.get(keys[i2]).add(f);
  }
  const N = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const v = acc.get(keys[i]).clone().normalize(); N[i * 3] = v.x; N[i * 3 + 1] = v.y; N[i * 3 + 2] = v.z; }
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
};
PK.loadGLB = url => fetch(url).then(r => r.arrayBuffer()).then(buf => {
  const dv = new DataView(buf); let o = 12, json = null, bin = 0;
  while (o < buf.byteLength) {
    const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true);
    if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, o + 8, len)));
    else if (type === 0x004E4942) bin = o + 8;
    o += 8 + len;
  }
  const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }, CT = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  const acc = i => {
    const a = json.accessors[i], v = json.bufferViews[a.bufferView], T = CT[a.componentType], n = NC[a.type];
    const off = bin + (v.byteOffset || 0) + (a.byteOffset || 0), stride = v.byteStride;
    if (!stride || stride === n * T.BYTES_PER_ELEMENT) return { data: new T(buf.slice(off, off + a.count * n * T.BYTES_PER_ELEMENT)), n };
    const out = new T(a.count * n), src = new T(buf, off, undefined), step = stride / T.BYTES_PER_ELEMENT;
    for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) out[k * n + c] = src[k * step + c];
    return { data: out, n };
  };
  const m4 = new THREE.Matrix4(), world = new Array(json.nodes.length), out = [];
  const walk = (i, parent) => {
    const nd = json.nodes[i], l = new THREE.Matrix4();
    if (nd.matrix) l.fromArray(nd.matrix);
    else l.compose(new THREE.Vector3().fromArray(nd.translation || [0, 0, 0]), new THREE.Quaternion().fromArray(nd.rotation || [0, 0, 0, 1]), new THREE.Vector3().fromArray(nd.scale || [1, 1, 1]));
    const w = parent.clone().multiply(l); world[i] = w;
    if (nd.mesh !== undefined) json.meshes[nd.mesh].primitives.forEach(p => out.push({ p, w }));
    (nd.children || []).forEach(c => walk(c, w));
  };
  json.scenes[json.scene || 0].nodes.forEach(n => walk(n, m4.identity().clone()));
  const imgs = (json.images || []).map(im => {
    const v = json.bufferViews[im.bufferView], blob = new Blob([new Uint8Array(buf, bin + (v.byteOffset || 0), v.byteLength)], { type: im.mimeType || 'image/png' });
    return new Promise(res => { const img = new Image(); img.onload = () => res(img); img.src = URL.createObjectURL(blob); });
  });
  return Promise.all(imgs).then(images => {
    const parts = out.map(({ p, w }) => {
      const g = new THREE.BufferGeometry(), pos = acc(p.attributes.POSITION);
      g.setAttribute('position', new THREE.BufferAttribute(pos.data, 3));
      if (p.attributes.TEXCOORD_0) g.setAttribute('uv', new THREE.BufferAttribute(acc(p.attributes.TEXCOORD_0).data, 2));
      if (p.indices !== undefined) g.setIndex(new THREE.BufferAttribute(acc(p.indices).data, 1));
      g.applyMatrix4(w);
      if (p.attributes.NORMAL) g.setAttribute('normal', new THREE.BufferAttribute(acc(p.attributes.NORMAL).data, 3)); else PK.smoothNormals(g);
      const md = json.materials && json.materials[p.material || 0] || {}, pbr = md.pbrMetallicRoughness || {}, ti = pbr.baseColorTexture;
      let map = null;
      if (ti !== undefined) { const t = json.textures[ti.index]; map = new THREE.Texture(images[t.source]); map.flipY = false; map.encoding = THREE.sRGBEncoding; map.anisotropy = 8; map.minFilter = THREE.LinearMipmapLinearFilter; map.magFilter = THREE.LinearFilter; map.needsUpdate = true; }
      return { geo: g, map, color: pbr.baseColorFactor || [1, 1, 1, 1], rough: pbr.roughnessFactor === undefined ? 1 : pbr.roughnessFactor, metal: pbr.metallicFactor || 0 };
    });
    return parts;
  });
});

// the player model: loaded once at start-up. Until it arrives (or if it is missing) avatars fall back to the built-in people.
PK.loadGLB('assets/player.glb?v=3').then(p => { PK.CHAR = p; }).catch(() => { /* keep the built-in avatars */ });
