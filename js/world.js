// world.js: sky, court, venue, players, paddle, ball and effects (three.js r128)
(() => {
const PK = window.PK, C = PK.C;
const TEAM = [0xff6b4a, 0x8b6cff];
PK.TEAMCSS = ['#ff6b4a', '#8b6cff'];
const lin = c => new THREE.Color(c).convertSRGBToLinear();

// ---- animation helpers ----
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = x => 0.5 - 0.5 * Math.cos(Math.PI * clampN(x, 0, 1));          // slow-fast-slow
const easeOut = x => 1 - Math.pow(1 - clampN(x, 0, 1), 3);                  // fast start, soft landing
// a racket stroke over t = 0..1: [coil, strike]. coil = the quick wind-up, strike = the sweep through and follow-through
const swingCurve = t => [
  t < 0.06 ? ease(t / 0.06) : 1 - ease((t - 0.06) / 0.14),
  t < 0.06 ? 0 : t < 0.3 ? easeOut((t - 0.06) / 0.24) : 0.5 + 0.5 * Math.cos(Math.PI * clampN((t - 0.3) / 0.7, 0, 1)),
];
// keyframed pose: keys = [[time, [x,y,z], [rx,ry,rz]], ...]; smooth between keys
const keyPose = (keys, t) => {
  let i = 1; while (i < keys.length - 1 && t > keys[i][0]) i++;
  const a = keys[i - 1], b = keys[i], u = clampN((t - a[0]) / (b[0] - a[0]), 0, 1), e = u * u * (3 - 2 * u);
  return [0, 1, 2].map(k => a[1][k] + (b[1][k] - a[1][k]) * e).concat([0, 1, 2].map(k => a[2][k] + (b[2][k] - a[2][k]) * e));
};
const OVERHEAD = [
  [0, [0.33, -0.44, -0.62], [-0.25, 0, -0.42]],
  [0.2, [0.2, 0.06, -0.5], [0.75, 0, -0.15]],        // paddle up over the shoulder
  [0.38, [0.06, -0.5, -0.72], [-1.0, 0.1, -0.1]],     // slam down through the ball
  [0.56, [0.1, -0.56, -0.7], [-1.15, 0.1, -0.15]],
  [1, [0.33, -0.44, -0.62], [-0.25, 0, -0.42]],
];
const tmpV = new THREE.Vector3();
let seed = 7;
const srand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const canvasTex = (w, h, draw, rep) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; t.anisotropy = 8;
  if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); }
  t.redraw = () => { draw(c.getContext('2d'), w, h); t.needsUpdate = true; };
  return t;
};
const std = (color, o = {}) => new THREE.MeshStandardMaterial(Object.assign({ color: lin(color), roughness: 0.85, metalness: 0 }, o));
const soft = canvasTex(64, 64, (g, w) => {
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.45, 'rgba(255,255,255,.55)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, w, w);
});
const capsule = (r, len, seg = 14) => {
  const pts = [];
  for (let i = 0; i <= 6; i++) { const a = -Math.PI / 2 + (i / 6) * Math.PI / 2; pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r - len / 2)); }
  for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI / 2; pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r + len / 2)); }
  return new THREE.LatheGeometry(pts, seg);
};
// lumpy low-poly shape for foliage (shared vertices move together, so no cracks)
const lump = (r, detail, amt) => {
  const g = new THREE.IcosahedronGeometry(r, detail), p = g.attributes.position, k = {};
  for (let i = 0; i < p.count; i++) {
    const id = [p.getX(i), p.getY(i), p.getZ(i)].map(v => v.toFixed(3)).join();
    const f = k[id] || (k[id] = 1 + (srand() - 0.5) * amt);
    p.setXYZ(i, p.getX(i) * f, p.getY(i) * f * 0.92, p.getZ(i) * f);
  }
  g.computeVertexNormals(); return g;
};

// ---- my own lighting + shadow equations, replacing the engine's shading chunks on the GPU ----
// diffuse: wrapped Lambert. specular: energy-normalised Blinn-Phong lobe with Schlick Fresnel (no GGX).
// shadows: the static scene is baked once into a sun-space depth map (own 3x3 PCF), the players are ray-traced
// against capsules (closest-approach ray/segment test with a distance-widening penumbra), the net is a ray/plane test.
{
  const SC = THREE.ShaderChunk, phys = SC.lights_physical_pars_fragment;
  const a = phys.indexOf('void RE_Direct_Physical'), b = phys.indexOf('void RE_IndirectDiffuse_Physical');
  const shadow = `
#ifdef PK_SHADOW
uniform sampler2D pkDepth; uniform mat4 pkSM; uniform vec2 pkTexel; uniform vec3 pkSun;
uniform vec4 pkA[8]; uniform vec4 pkB[8]; uniform int pkN;
float pkBaked(vec3 P, vec3 N){
  vec3 u = (pkSM * vec4(P + N * 0.05, 1.0)).xyz * 0.5 + 0.5;
  if (u.x < 0.0 || u.x > 1.0 || u.y < 0.0 || u.y > 1.0 || u.z > 1.0) return 1.0;
  float lit = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++)
    lit += step(u.z - 0.0007, texture2D(pkDepth, u.xy + vec2(float(i), float(j)) * pkTexel * 1.35).r);
  return lit * 0.11111111;
}
float pkCapsule(vec3 ro, vec3 rd, vec3 a, vec3 b, float r){
  vec3 ba = b - a, oa = ro - a; float baba = dot(ba, ba), bard = dot(ba, rd), baoa = dot(ba, oa), rdoa = dot(rd, oa);
  float den = baba - bard * bard, s = den > 1e-5 ? clamp((baoa - rdoa * bard) / den, 0.0, 1.0) : 0.5;
  float t = s * bard - rdoa;
  if (t < 0.0) { t = 0.0; s = clamp(baoa / max(baba, 1e-5), 0.0, 1.0); }
  float d = length(oa + t * rd - s * ba), pen = 0.035 + 0.09 * t;
  return smoothstep(r - pen, r + pen, d);
}
float pkShadow(vec3 P, vec3 N){
  float lit = pkBaked(P, N);
  for (int i = 0; i < 8; i++) { if (i >= pkN) break; if (length(P.xz - pkA[i].xz) < 7.0) lit *= pkCapsule(P, pkSun, pkA[i].xyz, pkB[i].xyz, pkA[i].w); }
  if (abs(pkSun.z) > 1e-3) { float t = -P.z / pkSun.z; if (t > 0.0) { vec3 H = P + pkSun * t; if (abs(H.x) < ${PK.C.POST.toFixed(3)} && H.y > 0.03 && H.y < 0.88) lit *= 0.62; } }
  return lit;
}
#endif
`;
  const own = `
vec3 pkFresnel(const in vec3 f0, const in float c){ float k = 1.0 - c, k2 = k * k; return f0 + (vec3(1.0) - f0) * (k2 * k2 * k); }
vec3 pkSpec(const in vec3 L, const in vec3 V, const in vec3 N, const in vec3 f0, const in float rough){
  vec3 H = L + V; H *= inversesqrt(max(dot(H, H), 1e-6));
  float nh = max(dot(N, H), 1e-4), vh = saturate(dot(V, H));
  float al = max(rough * rough, 0.003), n = max(2.0 / (al * al) - 2.0, 0.5);   // pow(0.0, 0.0) is NaN on the GPU, so never let either reach zero
  return pkFresnel(f0, vh) * ((n + 8.0) * 0.125 * RECIPROCAL_PI * pow(nh, n));
}
void RE_Direct_Physical( const in IncidentLight directLight, const in GeometricContext geometry, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
  vec3 L = directLight.direction; float nl = dot(geometry.normal, L);
  float dotNL = saturate(nl), wrap = saturate((nl + 0.12) / 1.12);
  vec3 irradiance = dotNL * directLight.color, wrapped = wrap * directLight.color;
  #ifndef PHYSICALLY_CORRECT_LIGHTS
    irradiance *= PI;
  #else
    wrapped *= RECIPROCAL_PI;
  #endif
  float clearcoatDHR = 0.0;
  #ifdef CLEARCOAT
    float ccDotNL = saturate(dot(geometry.clearcoatNormal, L));
    vec3 ccIrradiance = ccDotNL * directLight.color;
    #ifndef PHYSICALLY_CORRECT_LIGHTS
      ccIrradiance *= PI;
    #endif
    clearcoatDHR = material.clearcoat * clearcoatDHRApprox(material.clearcoatRoughness, ccDotNL);
    reflectedLight.directSpecular += ccIrradiance * material.clearcoat * pkSpec(L, geometry.viewDir, geometry.clearcoatNormal, vec3(DEFAULT_SPECULAR_COEFFICIENT), material.clearcoatRoughness);
  #endif
  reflectedLight.directSpecular += (1.0 - clearcoatDHR) * irradiance * pkSpec(L, geometry.viewDir, geometry.normal, material.specularColor, material.specularRoughness);
  reflectedLight.directDiffuse += (1.0 - clearcoatDHR) * wrapped * material.diffuseColor;
}
`;
  SC.lights_physical_pars_fragment = phys.slice(0, a) + shadow + own + phys.slice(b);
  const key = 'getDirectionalDirectLightIrradiance( directionalLight, geometry, directLight );';
  if (SC.lights_fragment_begin.indexOf(key) < 0) console.warn('lighting chunk not found');
  SC.lights_fragment_begin = SC.lights_fragment_begin.replace(key, key + `
		#ifdef PK_SHADOW
		if (receiveShadow) { mat3 pkR = transpose(mat3(viewMatrix)); directLight.color *= pkShadow(cameraPosition + pkR * geometry.position, normalize(pkR * geometry.normal)); }
		#endif`);
}

PK.buildWorld = canvas => {
  const R = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  R.outputEncoding = THREE.sRGBEncoding;
  R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 1.08;
  R.shadowMap.enabled = false;   // the engine's shadow maps are off: shadows come from my own baked map + rays (see the shader chunks)
  const scene = new THREE.Scene();
  const QL = { auto: { pr: 1.75, shadow: 2048, grass: true }, high: { pr: 2, shadow: 4096, grass: true }, medium: { pr: 1.25, shadow: 2048, grass: true }, low: { pr: 1, shadow: 1024, grass: false } };
  let qName = 'auto', prCap = 1, pr = 1, slow = 0, since = 0, forceCull = true;
  const applyPR = () => { forceCull = true; R.setPixelRatio(pr); R.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); };
  const cam = new THREE.PerspectiveCamera(72, 1, 0.03, 1200); cam.rotation.order = 'YXZ'; scene.add(cam);

  // ---- HDRI sky: a procedural half-float equirectangular environment (sun disc, haze, clouds), painted once on the GPU ----
  // it is the visible skybox AND (with a dimmer sun) the source of the image-based lighting.
  const sunDir = new THREE.Vector3(-0.55, 0.5, 0.5).normalize();   // mid-afternoon: longer, clearer shadows
  const gl0 = R.getContext();
  const hdrOK = R.capabilities.isWebGL2 && !!(gl0.getExtension('EXT_color_buffer_float') || gl0.getExtension('EXT_color_buffer_half_float'));
  const paintSky = (w, h, sunAmt) => {
    const rt = new THREE.WebGLRenderTarget(w, h, { type: hdrOK ? THREE.HalfFloatType : THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: false });
    const m = new THREE.ShaderMaterial({
      uniforms: { sun: { value: sunDir }, amt: { value: sunAmt }, gain: { value: hdrOK ? 1 : 0.25 } },
      vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `uniform vec3 sun; uniform float amt, gain; varying vec2 vU;
        float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
        float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
        void main(){
          float ph = (vU.x - 0.5) * 6.2831853, th = (vU.y - 0.5) * 3.1415927;
          vec3 d = vec3(cos(th) * cos(ph), sin(th), cos(th) * sin(ph)); float h = d.y;
          vec3 zen = vec3(0.06, 0.22, 0.62), hor = vec3(0.55, 0.74, 0.92), gnd = vec3(0.32, 0.40, 0.30);
          vec3 col = h > 0.0 ? mix(hor, zen, pow(h, 0.5)) : mix(hor, gnd, pow(min(-h * 4.0, 1.0), 0.6));
          float s = max(dot(d, sun), 0.0);
          col += vec3(1.0, 0.86, 0.62) * (pow(s, 1200.0) * 30.0 * amt + pow(s, 10.0) * 0.32);
          col += vec3(1.0, 0.78, 0.55) * pow(1.0 - abs(h), 8.0) * 0.16;
          if (h > 0.0) {
            vec2 q = d.xz / (h + 0.14) * 1.5 + vec2(3.1, 1.7);
            float c = fbm(q), cov = smoothstep(0.5, 0.8, c) * smoothstep(0.0, 0.1, h);
            float thick = smoothstep(0.52, 0.95, c);
            vec3 cc = mix(vec3(1.25, 1.2, 1.1), vec3(0.58, 0.65, 0.78), thick * 0.9);
            cc += vec3(1.0, 0.8, 0.55) * pow(s, 8.0) * 0.7 * (1.0 - thick);
            col = mix(col, cc, cov * 0.92);
          }
          gl_FragColor = vec4(col * gain, 1.0);
        }`,
    });
    const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m); q.frustumCulled = false;
    const sc = new THREE.Scene(); sc.add(q);
    const tm = R.toneMapping; R.toneMapping = THREE.NoToneMapping;
    R.setRenderTarget(rt); R.render(sc, new THREE.Camera()); R.setRenderTarget(null); R.toneMapping = tm;
    q.geometry.dispose(); m.dispose();
    return rt;
  };
  const skyRT = paintSky(2048, 1024, 1), envRT = paintSky(512, 256, 0.15);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, uniforms: { hdr: { value: skyRT.texture }, gain: { value: hdrOK ? 1 : 4 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D hdr; uniform float gain; varying vec3 vD;
      void main(){
        vec3 d = normalize(vD);
        vec2 uv = vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
        gl_FragColor = vec4(texture2D(hdr, uv).rgb * gain, 1.0);
        #include <tonemapping_fragment>
        #include <encodings_fragment>
      }`,
  }));
  sky.renderOrder = -2; scene.add(sky);
  { const pm = new THREE.PMREMGenerator(R); scene.environment = pm.fromEquirectangular(envRT.texture).texture; pm.dispose(); envRT.dispose(); }
  scene.fog = new THREE.Fog(lin(0xbcd5e6), 70, 420);
  scene.add(new THREE.HemisphereLight(lin(0xcfe3ff), lin(0x5a6b3a), 0.42));
  const sun = new THREE.DirectionalLight(lin(0xffe6c2), 2.6);
  sun.position.copy(sunDir).multiplyScalar(40); sun.castShadow = true;
  // a tight, high-resolution shadow map around the court keeps player and net shadows crisp
  const sm = 2048;
  sun.shadow.mapSize.set(sm, sm); sun.shadow.bias = -0.00025; sun.shadow.normalBias = 0.015; sun.shadow.radius = 2;
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 16, bottom: -16, near: 10, far: 80 });
  scene.add(sun);

  const clouds = new THREE.Group(); scene.add(clouds);   // (the clouds are painted into the HDRI now)

  // ---- ground, surround, court ----
  const flat = (w, d, mat, y, x = 0, z = 0) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat); m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z); m.receiveShadow = true; scene.add(m); return m;
  };
  const grass = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#5c9a44'; g.fillRect(0, 0, w, h); g.fillStyle = '#4f8c3b'; g.fillRect(0, 0, w / 2, h);
    for (let i = 0; i < 6000; i++) { g.fillStyle = `hsla(${88 + srand() * 30},45%,${24 + srand() * 26}%,.55)`; g.fillRect(srand() * w, srand() * h, 1.5, 3); }
  }, [60, 60]);
  flat(600, 600, std(0xffffff, { map: grass, roughness: 1 }), 0);
  const grit = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#f1f1f1'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 14000; i++) { const v = 200 + srand() * 55 | 0; g.fillStyle = `rgba(${v},${v},${v},.6)`; g.fillRect(srand() * w, srand() * h, 1, 1); }
  }, [6, 10]);
  // acrylic court paint: gritty up close, with a faint sheen that catches the sky
  const courtMat = c => new THREE.MeshPhysicalMaterial({ color: lin(c), map: grit, bumpMap: grit, bumpScale: 0.0018, roughness: 0.72, metalness: 0, clearcoat: 0.28, clearcoatRoughness: 0.42 });
  flat(2 * C.FX + 1.2, 2 * C.FZ + 1.2, courtMat(0x2d8a62), 0.004);
  flat(2 * C.W, 2 * C.L, courtMat(0x1d5aa8), 0.008);
  [1, -1].forEach(s => flat(2 * C.W, C.K, courtMat(0x2a74c6), 0.012, 0, s * C.K / 2));
  const lm = std(0xf7f9fb, { roughness: 0.6 }), lw = 0.05;
  const line = (x, z, w, d) => flat(w, d, lm, 0.016, x, z);
  [C.L, -C.L].forEach(z => line(0, z, 2 * C.W + lw, lw));
  [C.W, -C.W].forEach(x => line(x, 0, lw, 2 * C.L + lw));
  [C.K, -C.K].forEach(z => line(0, z, 2 * C.W, lw));
  [1, -1].forEach(s => line(0, s * (C.K + C.L) / 2, lw, C.L - C.K));

  // ---- net ----
  const ng = new THREE.PlaneGeometry(2 * C.POST, 1, 48, 1), pa = ng.attributes.position;
  for (let i = 0; i < pa.count; i++) pa.setY(i, pa.getY(i) > 0 ? PK.netH(pa.getX(i)) - 0.03 : 0.03);
  // ---- parallax mapping: the net is a picture of a mesh whose cords have real-looking depth, and so do the net posts ----
  const PXOK = R.capabilities.isWebGL2;
  const parallax = (mat, hTex, scale, cyl) => {
    hTex.encoding = THREE.LinearEncoding; hTex.wrapS = hTex.wrapT = THREE.RepeatWrapping;
    if (!PXOK) return mat;
    mat.onBeforeCompile = sh => {
      sh.uniforms.pxH = { value: hTex }; sh.uniforms.pxS = { value: scale };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTV;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          ${cyl ? 'vec3 pxN = normalize(vec3(position.x, 0.0, position.z)); vec3 pxT = vec3(pxN.z, 0.0, -pxN.x);' : 'vec3 pxN = vec3(0.0, 0.0, 1.0); vec3 pxT = vec3(1.0, 0.0, 0.0);'}
          vec3 pxB = vec3(0.0, 1.0, 0.0);
          vec3 pxV = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz - position;
          vTV = vec3(dot(pxV, pxT), dot(pxV, pxB), dot(pxV, pxN));`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <uv_pars_fragment>', `#include <uv_pars_fragment>
          varying vec3 vTV; uniform sampler2D pxH; uniform float pxS;
          vec2 pxRealUv(){ return vUv; }
          vec2 pUv;
          #define vUv pUv
          vec2 pxMarch(vec2 uv, vec3 V){
            const int N = 12; float layer = 1.0 / float(N);
            vec2 dt = V.xy / max(abs(V.z), 0.25) * pxS / float(N);
            float cur = 0.0, d = 1.0 - textureLod(pxH, uv, 0.0).r; vec2 t = uv;
            for (int i = 0; i < N; i++) { if (cur >= d) break; t -= dt; d = 1.0 - textureLod(pxH, t, 0.0).r; cur += layer; }
            vec2 pt = t + dt; float a = d - cur, b = (1.0 - textureLod(pxH, pt, 0.0).r) - cur + layer;
            return mix(t, pt, clamp(a / (a - b - 1e-5), 0.0, 1.0));
          }`)
        .replace('void main() {', 'void main() {\n  pUv = pxMarch(pxRealUv(), normalize(vTV));');
    };
    mat.customProgramCacheKey = () => 'px' + (cyl ? 'c' : 'p');
    return mat;
  };
  const cellDraw = hgt => (g, w) => {
    g.clearRect(0, 0, w, w); if (hgt) { g.fillStyle = '#000'; g.fillRect(0, 0, w, w); }
    const cord = (x, y, cw, ch, vert) => {
      const gr = vert ? g.createLinearGradient(x, 0, x + cw, 0) : g.createLinearGradient(0, y, 0, y + ch);
      if (hgt) { gr.addColorStop(0, '#000'); gr.addColorStop(0.5, '#fff'); gr.addColorStop(1, '#000'); }
      else { gr.addColorStop(0, 'rgba(16,18,24,0)'); gr.addColorStop(0.3, 'rgba(16,18,24,1)'); gr.addColorStop(0.7, 'rgba(16,18,24,1)'); gr.addColorStop(1, 'rgba(16,18,24,0)'); }
      g.fillStyle = gr; g.fillRect(x, y, cw, ch);
    };
    g.globalCompositeOperation = hgt ? 'lighten' : 'source-over';
    cord(23, 0, 18, w, true); cord(0, 23, w, 18, false);
    g.globalCompositeOperation = 'source-over';
    const kn = g.createRadialGradient(32, 32, 0, 32, 32, 13); kn.addColorStop(0, hgt ? '#fff' : 'rgba(10,12,16,1)'); kn.addColorStop(1, hgt ? 'rgba(255,255,255,0)' : 'rgba(10,12,16,0)');
    g.globalCompositeOperation = hgt ? 'lighten' : 'source-over'; g.fillStyle = kn; g.fillRect(19, 19, 26, 26); g.globalCompositeOperation = 'source-over';
  };
  const cells = [2 * C.POST / 0.032, 1 / 0.032];
  const netTex = canvasTex(64, 64, cellDraw(false), cells), netH = canvasTex(64, 64, cellDraw(true));
  const net = new THREE.Mesh(ng, parallax(std(0xffffff, { map: netTex, bumpMap: netH, bumpScale: 2, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, roughness: 1 }), netH, 0.2, false));
  net.userData.noMerge = true; scene.add(net);   // the net's shadow is a ray/plane test in the shader
  const tape = [];
  for (let i = 0; i <= 24; i++) { const x = -C.POST + (i / 24) * 2 * C.POST; tape.push(new THREE.Vector3(x, PK.netH(x) - 0.02, 0)); }
  const band = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(tape), 48, 0.03, 8), std(0xf5f7fa, { roughness: 0.6 }));
  band.scale.z = 0.4; band.castShadow = true; scene.add(band);
  const strap = new THREE.Mesh(new THREE.PlaneGeometry(0.05, C.NC), std(0xf5f7fa, { side: THREE.DoubleSide })); strap.position.set(0, C.NC / 2, 0); scene.add(strap);
  const postM = std(0x1d232b, { roughness: 0.4, metalness: 0.6 });
  const postDraw = hgt => (g, w, h) => {
    // a plain steel tube: faint brushed grain and one collar at the top and bottom (nothing repeats)
    const base = hgt ? '#000' : '#2a3037', hi = hgt ? '#fff' : '#566170';
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 90; i++) { g.fillStyle = hgt ? `rgba(255,255,255,${0.05 + srand() * 0.07})` : `rgba(255,255,255,${0.02 + srand() * 0.04})`; g.fillRect(srand() * w, 0, 1, h); }
    [10, 118].forEach(y => { const gr = g.createLinearGradient(0, y - 6, 0, y + 6); gr.addColorStop(0, base); gr.addColorStop(0.5, hi); gr.addColorStop(1, base); g.fillStyle = gr; g.fillRect(0, y - 6, w, 12); });
  };
  const postTex = canvasTex(64, 128, postDraw(false), [1, 1]), postH = canvasTex(64, 128, postDraw(true));
  const postPX = parallax(std(0xffffff, { map: postTex, bumpMap: postH, bumpScale: 1.5, roughness: 0.4, metalness: 0.6 }), postH, 0.06, true);
  [C.POST, -C.POST].forEach(x => {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.97, 14), postPX); p.userData.noMerge = true; p.position.set(x, 0.485, 0); p.castShadow = true; scene.add(p);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.018, 14), postM); cap.position.set(x, 0.979, 0); scene.add(cap);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.04, 18), postM); foot.position.set(x, 0.02, 0); foot.receiveShadow = true; scene.add(foot);
  });

  // ---- fence: windscreen below, chain link above ----
  const FX = C.FX + 0.6, FZ = C.FZ + 0.6, FH = 3.4, WH = 2.0;
  const linkTex = canvasTex(64, 64, (g, w) => {
    g.clearRect(0, 0, w, w); g.strokeStyle = 'rgba(52,64,60,.9)'; g.lineWidth = 2.4;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(w, w); g.moveTo(w, 0); g.lineTo(0, w); g.stroke();
  });
  const windTex = len => {
    const t = canvasTex(1024, 128, (g, w, h) => {
      g.fillStyle = '#1d4b3b'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(0,0,0,${srand() * 0.18})`; g.fillRect(srand() * w, srand() * h, 2, 1); }
      g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(0, 6, w, 3); g.fillRect(0, h - 9, w, 3);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#e8f2ec'; g.font = '62px "Lilita One", "Arial Black", sans-serif'; g.fillText('KITCHEN RULES', w / 2, h / 2 - 8);
      g.fillStyle = '#e3f23a'; g.font = '600 20px Rubik, Arial, sans-serif'; g.fillText('PICKLEBALL  CLUB', w / 2, h / 2 + 34);
      g.fillStyle = '#e3f23a'; [w / 2 - 260, w / 2 + 260].forEach(x => { g.beginPath(); g.arc(x, h / 2, 16, 0, 7); g.fill(); });
    }, [Math.max(1, Math.round(len / 12)), 1]);
    return t;
  };
  const windTexes = [];
  const railM = std(0x23332d, { roughness: 0.5, metalness: 0.5 });
  [[0, FZ, 2 * FX, 0], [0, -FZ, 2 * FX, Math.PI], [FX, 0, 2 * FZ, -Math.PI / 2], [-FX, 0, 2 * FZ, Math.PI / 2]].forEach(([x, z, len, r]) => {
    const wt = windTex(len); windTexes.push(wt);
    const ws = new THREE.Mesh(new THREE.PlaneGeometry(len, WH), std(0xffffff, { map: wt, roughness: 1 }));
    ws.position.set(x * 0.998, WH / 2, z * 0.998); ws.rotation.y = r + Math.PI; ws.receiveShadow = true; scene.add(ws);
    const back = new THREE.Mesh(new THREE.PlaneGeometry(len, WH), std(0x1a4235)); back.position.set(x, WH / 2, z); back.rotation.y = r; scene.add(back);
    const lt = linkTex.clone(); lt.needsUpdate = true; lt.wrapS = lt.wrapT = THREE.RepeatWrapping; lt.repeat.set(len / 0.16, (FH - WH) / 0.16);
    const link = new THREE.Mesh(new THREE.PlaneGeometry(len, FH - WH), std(0xffffff, { map: lt, transparent: true, alphaTest: 0.25, side: THREE.DoubleSide, metalness: 0.4, roughness: 0.5 }));
    link.position.set(x, (FH + WH) / 2, z); link.rotation.y = r; scene.add(link);
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, len, 8), railM);
    rail.rotation.z = Math.PI / 2; rail.rotation.y = r; rail.position.set(x, FH, z); scene.add(rail);
    const n = Math.round(len / 3);
    for (let i = 0; i <= n; i++) {
      const u = -len / 2 + i * len / n, post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, FH, 8), railM);
      post.position.set(x ? x : u, FH / 2, x ? u : z); post.castShadow = true; scene.add(post);
    }
  });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => windTexes.forEach(t => t.redraw()));
  // soft shade where the ground meets the windscreens, so the fence sits on the court instead of floating
  const aoTex = canvasTex(4, 64, (g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(0,0,0,.5)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); });
  const aoM = new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  [[0, FZ, 2 * FX, 0], [0, -FZ, 2 * FX, Math.PI], [FX, 0, 2 * FZ, Math.PI / 2], [-FX, 0, 2 * FZ, -Math.PI / 2]].forEach(([x, z, len, r]) => {
    [1, -1].forEach(inside => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.9), aoM);
      m.rotation.set(-Math.PI / 2, 0, r + (inside > 0 ? 0 : Math.PI));
      const ox = x ? -Math.sign(x) * inside * 0.45 : 0, oz = z ? -Math.sign(z) * inside * 0.45 : 0;
      m.position.set(x + ox, 0.006, z + oz); scene.add(m);
    });
  });

  // light poles with glowing heads
  const glowM = new THREE.SpriteMaterial({ map: soft, color: lin(0xfff3c4), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.55 });
  [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b]) => {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, 9, 10), std(0x6a737c, { metalness: 0.7, roughness: 0.35 }));
    pole.position.set(a * (FX + 0.5), 4.5, b * (FZ + 0.5)); pole.castShadow = true; scene.add(pole);
    const head = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.18, 0.55), std(0x3a4048, { metalness: 0.6, roughness: 0.4 }));
    head.position.set(a * (FX + 0.15), 9, b * (FZ + 0.15)); head.lookAt(0, 0, 0); scene.add(head);
    const g = new THREE.Sprite(glowM); g.position.set(a * FX, 8.85, b * FZ); g.scale.set(2.2, 2.2, 1); scene.add(g);
  });

  // bleachers and benches
  const alu = std(0xc3ccd6, { metalness: 0.75, roughness: 0.32 });
  for (let i = 0; i < 4; i++) {
    const s = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.06, 10), alu); s.position.set(FX + 1.6 + i * 0.55, 0.45 + i * 0.42, 0); s.castShadow = s.receiveShadow = true; scene.add(s);
    const f = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 10), alu); f.position.set(FX + 1.6 + i * 0.55 - 0.28, 0.25 + i * 0.42, 0); scene.add(f);
  }
  [-4.6, 0, 4.6].forEach(z => { const leg = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.08, 0.08), alu); leg.position.set(FX + 2.4, 1.05, z); leg.rotation.z = 0.62; scene.add(leg); });
  const wood = std(0xb5743a, { roughness: 0.7 }), iron = std(0x2b3036, { metalness: 0.6, roughness: 0.5 });
  [1, -1].forEach(s => {
    const bx = s * (FX - 0.45);
    for (let i = 0; i < 3; i++) { const sl = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.04, 2.6), wood); sl.position.set(bx + (i - 1) * 0.13, 0.46, 0); sl.castShadow = true; scene.add(sl); }
    [-1.1, 1.1].forEach(z => { const l = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.44, 0.05), iron); l.position.set(bx, 0.22, z); scene.add(l); });
  });

  // trees, hedges, hills
  const leafMs = [0x3f7a34, 0x548f3a, 0x2f6633, 0x6b9a3c, 0x7fa33a].map(c => std(c, { flatShading: true, roughness: 0.9 }));
  const autumn = std(0xd9892f, { flatShading: true, roughness: 0.9 }), trunkM = std(0x6b4a32, { roughness: 1 });
  // trees: each species is baked into one vertex-coloured mesh at two detail levels, plus an octahedral impostor atlas for the far ones
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
  const leafCols = [0x3f7a34, 0x548f3a, 0x2f6633, 0xd9892f].map(lin), trunkCol = lin(0x6b4a32);
  const mergeParts = parts => {
    const P = [], N = [], Cc = [];
    for (const { g, c, m } of parts) {
      let q = g.clone().applyMatrix4(m); if (q.index) q = q.toNonIndexed();
      const a = q.attributes.position.array, n = q.attributes.normal.array;
      for (let i = 0; i < a.length; i++) { P.push(a[i]); N.push(n[i]); }
      for (let i = 0; i < a.length / 3; i++) Cc.push(c.r, c.g, c.b);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(Cc, 3));
    geo.computeBoundingSphere(); return geo;
  };
  const treeGeo = (cone, leaf, lo) => {
    const T = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z), parts = [{ g: new THREE.CylinderGeometry(0.16, 0.26, 2.4, lo ? 5 : 7), c: trunkCol, m: T(0, 1.2, 0) }];
    if (cone) for (let k = 0; k < 3; k++) parts.push({ g: new THREE.ConeGeometry(1.7 - k * 0.45, 2.1, lo ? 5 : 8), c: leaf, m: T(0, 2.6 + k * 1.15, 0) });
    else { parts.push({ g: lump(1.7, lo ? 0 : 1, 0.35), c: leaf, m: T(0, 3.2, 0) }); parts.push({ g: lump(1.1, lo ? 0 : 1, 0.35), c: leaf, m: T(0.7, 4.1, 0.3) }); }
    return mergeParts(parts);
  };
  // octahedral impostor: the tree is rendered from a grid of directions over the upper hemisphere into one atlas
  const IMP_N = 6, IMP_C = 96;
  const octDec = (ex, ey) => { const a = (ex + ey) / 2, b = (ex - ey) / 2; return new THREE.Vector3(a, 1 - Math.abs(a) - Math.abs(b), b).normalize(); };
  const bakeImpostor = (geo, clear) => {
    const bs = geo.boundingSphere, r = bs.radius * 1.04, ctr = bs.center.clone(), S = IMP_N * IMP_C;
    const rt = new THREE.WebGLRenderTarget(S, S, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true });
    rt.scissorTest = true;
    const sc = new THREE.Scene(), mesh = new THREE.Mesh(geo, treeMat); sc.add(mesh);
    const dl = new THREE.DirectionalLight(0xffffff, 1.1); sc.add(new THREE.HemisphereLight(lin(0xdfeaff), lin(0x55663a), 0.85), dl, dl.target); dl.target.position.copy(ctr);
    const oc = new THREE.OrthographicCamera(-r, r, r, -r, 0.1, r * 4 + 4), up = new THREE.Vector3(), right = new THREE.Vector3(), cu = new THREE.Vector3();
    const tm = R.toneMapping, sh = R.shadowMap.enabled, ac = R.autoClear, cc = R.getClearColor(new THREE.Color()), ca = R.getClearAlpha();
    R.toneMapping = THREE.NoToneMapping; R.shadowMap.enabled = false; R.autoClear = false; R.setClearColor(clear, 0);
    R.setRenderTarget(rt); rt.viewport.set(0, 0, S, S); rt.scissor.set(0, 0, S, S); R.clear();
    for (let j = 0; j < IMP_N; j++) for (let i = 0; i < IMP_N; i++) {
      const dir = octDec(i / (IMP_N - 1) * 2 - 1, j / (IMP_N - 1) * 2 - 1);
      up.set(0, dir.y > 0.985 ? 0 : 1, dir.y > 0.985 ? -1 : 0);
      oc.up.copy(up); oc.position.copy(ctr).addScaledVector(dir, r * 2 + 1); oc.lookAt(ctr); oc.updateMatrixWorld();
      right.crossVectors(up, dir).normalize(); cu.crossVectors(dir, right);
      dl.position.copy(ctr).addScaledVector(dir, 6).addScaledVector(cu, 5).addScaledVector(right, 3);
      rt.viewport.set(i * IMP_C, j * IMP_C, IMP_C, IMP_C); rt.scissor.copy(rt.viewport); R.clearDepth(); R.render(sc, oc);
    }
    R.setRenderTarget(null); R.toneMapping = tm; R.shadowMap.enabled = sh; R.autoClear = ac; R.setClearColor(cc, ca);
    return { rt, r, ctr };
  };
  const impMat = (imp, bright) => new THREE.ShaderMaterial({
    fog: true, side: THREE.DoubleSide,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { atlas: { value: imp.rt.texture }, rad: { value: imp.r }, nf: { value: IMP_N }, bright: { value: bright } }]),
    vertexShader: `#include <fog_pars_vertex>
      uniform float rad; varying vec2 vUv; varying vec3 vLoc;
      void main(){
        mat4 im = instanceMatrix; vec3 ctr = im[3].xyz; mat3 m3 = mat3(im); float s = length(m3[0]);
        vec3 v = normalize(cameraPosition - ctr); vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), v)); vec3 up = cross(v, right);
        vec3 wp = ctr + (right * position.x + up * position.y) * rad * s;
        vLoc = normalize(transpose(m3) * v); vUv = uv;
        vec4 mvPosition = viewMatrix * vec4(wp, 1.0); gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform sampler2D atlas; uniform float nf, bright; varying vec2 vUv; varying vec3 vLoc;
      #include <fog_pars_fragment>
      vec4 fr(vec2 f){ f = clamp(f, 0.0, nf - 1.0); return texture2D(atlas, (f + clamp(vUv, 0.012, 0.988)) / nf); }
      void main(){
        vec3 d = vLoc; d.y = max(d.y, 0.0); d /= (abs(d.x) + abs(d.y) + abs(d.z) + 1e-5);
        vec2 e = vec2(d.x + d.z, d.x - d.z), g = (e * 0.5 + 0.5) * (nf - 1.0), f = floor(g), w = g - f;
        vec4 c = mix(mix(fr(f), fr(f + vec2(1.0, 0.0)), w.x), mix(fr(f + vec2(0.0, 1.0)), fr(f + vec2(1.0, 1.0)), w.x), w.y);
        if (c.a < 0.5) discard;
        gl_FragColor = vec4(c.rgb * bright * mix(0.78, 1.0, vUv.y), 1.0);
        #include <tonemapping_fragment>
        #include <encodings_fragment>
        #include <fog_fragment>
      }`,
  });
  const species = {}, trees = [], rotQ = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < 70; i++) {
    const a = srand() * Math.PI * 2, r = 22 + srand() * 60, x = Math.cos(a) * r * 0.85, z = Math.sin(a) * r * 1.15;
    if (x > 8 && x < 16 && Math.abs(z) < 8) continue;
    const sc = 0.8 + srand() * 1.2, rot = srand() * 6, cone = i % 3 === 0, li = i % 13 === 0 ? 3 : i % 3, key = (cone ? 'c' : 'l') + li;
    let sp = species[key];
    if (!sp) {
      const hi = treeGeo(cone, leafCols[li], false), lo = treeGeo(cone, leafCols[li], true);
      sp = species[key] = { hi, lo, imp: bakeImpostor(hi, leafCols[li]), list: [], mesh: [null, null, null] };
      sp.imp.mat = impMat(sp.imp, 1.45);
    }
    const M = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), rotQ.setFromAxisAngle(UP, rot), new THREE.Vector3(sc, sc, sc));
    const bs = sp.hi.boundingSphere, MI = M.clone().multiply(new THREE.Matrix4().makeTranslation(bs.center.x, bs.center.y, bs.center.z));
    const tr = { sp, x, z, M, MI, tier: 1, top: (bs.center.y + bs.radius) * sc + 0.25, sph: new THREE.Sphere(bs.center.clone().applyMatrix4(M), bs.radius * sc) };
    sp.list.push(tr); trees.push(tr);
  }
  for (const sp of Object.values(species)) {
    const n = sp.list.length, ig = new THREE.PlaneGeometry(2, 2);
    sp.mesh[0] = new THREE.InstancedMesh(sp.hi, treeMat, n); sp.mesh[0].castShadow = true;
    sp.mesh[1] = new THREE.InstancedMesh(sp.lo, treeMat, n);
    sp.mesh[2] = new THREE.InstancedMesh(ig, sp.imp.mat, n);
    sp.mesh.forEach(m => { m.frustumCulled = false; m.count = 0; m.visible = false; scene.add(m); });
  }
  for (let i = 0; i < 26; i++) {
    const side = i % 2 ? 1 : -1, b = new THREE.Mesh(lump(0.7 + srand() * 0.35, 1, 0.4), leafMs[i % 5]);
    b.position.set(side * (FX + 0.9), 0.45, -FZ + 1 + (i >> 1) * 1.85); if (side > 0 && Math.abs(b.position.z) < 6) continue;
    b.castShadow = true; scene.add(b);
  }
  // grass tufts all around the venue (one instanced draw call)
  let grassMesh = null, GX = null, GZ = null, GS = null, gMat = null, gCol = null;
  {
    const bladeTex = canvasTex(64, 64, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      for (let i = 0; i < 9; i++) {
        const x = 6 + srand() * 52, top = 6 + srand() * 26, lean = (srand() - 0.5) * 16, gr = g.createLinearGradient(0, h, 0, top);
        gr.addColorStop(0, '#2f5a22'); gr.addColorStop(1, `hsl(${85 + srand() * 25},50%,${46 + srand() * 14}%)`);
        g.fillStyle = gr; g.beginPath(); g.moveTo(x - 2.6, h); g.quadraticCurveTo(x + lean * 0.3, (h + top) / 2, x + lean, top); g.lineTo(x + 2.6, h); g.fill();
      }
    });
    const q1 = new THREE.PlaneGeometry(0.7, 0.5), q2 = q1.clone(); q1.translate(0, 0.25, 0); q2.translate(0, 0.25, 0); q2.rotateY(Math.PI / 2);
    const geo = new THREE.BufferGeometry(), pos = [], uv = [], nrm = [];
    [q1, q2].forEach(q => { const ix = q.index.array; for (const i of ix) { pos.push(...q.attributes.position.array.slice(i * 3, i * 3 + 3)); uv.push(...q.attributes.uv.array.slice(i * 2, i * 2 + 2)); nrm.push(0, 1, 0); } });
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    const N = 2600, tufts = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ map: bladeTex, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 1 }), N);
    const o = new THREE.Object3D(), col = new THREE.Color();
    GX = new Float32Array(N); GZ = new Float32Array(N); GS = new Float32Array(N);
    let n = 0;
    while (n < N) {
      const near = srand() < 0.55, x = (srand() * 2 - 1) * (near ? FX + 6 : 55), z = (srand() * 2 - 1) * (near ? FZ + 6 : 55);
      if (Math.abs(x) < FX + 0.15 && Math.abs(z) < FZ + 0.15) continue;                 // not on the court
      if (x > FX + 1.1 && x < FX + 3.7 && Math.abs(z) < 5.4) continue;                   // not under the bleachers
      o.position.set(x, 0, z); o.rotation.y = srand() * Math.PI; o.scale.setScalar(0.7 + srand() * 0.9); o.updateMatrix();
      GX[n] = x; GZ[n] = z; GS[n] = o.scale.x;
      tufts.setMatrixAt(n, o.matrix); tufts.setColorAt(n, col.setHSL(0.24 + srand() * 0.06, 0.25, 0.7 + srand() * 0.3)); n++;
    }
    tufts.receiveShadow = true; tufts.frustumCulled = false; scene.add(tufts); grassMesh = tufts;
    gMat = tufts.instanceMatrix.array.slice(); gCol = tufts.instanceColor.array.slice();
  }
  for (let i = 0; i < 9; i++) {
    const h = new THREE.Mesh(lump(60 + srand() * 40, 2, 0.25), std(i % 2 ? 0x7fa98a : 0x6f9a7e, { flatShading: true }));
    const a = (i / 9) * Math.PI * 2 + srand() * 0.3; h.position.set(Math.cos(a) * 300, -35, Math.sin(a) * 300); h.scale.y = 0.55; scene.add(h);
  }

  // ---- performance: bake the static venue into a few big meshes ----
  // hundreds of tiny meshes (fence posts, trees, bleachers) cost far more in draw calls than the same triangles in one mesh.
  // meshes that share a material (and shadow flags) are merged; everything left over stops recomputing its matrix every frame.
  const mergeStatic = skip => {
    scene.updateMatrixWorld(true);
    const groups = new Map();
    scene.traverse(o => {
      if (!o.isMesh || o.isInstancedMesh || o.userData.noMerge || Array.isArray(o.material) || o.material.isShaderMaterial || o.renderOrder) return;
      const g = o.geometry.attributes;
      if (!g.position || !g.normal || !g.uv) return;
      for (let p = o.parent; p; p = p.parent) if (skip.includes(p)) return;
      const key = o.material.uuid + '|' + (o.castShadow ? 1 : 0) + (o.receiveShadow ? 1 : 0);
      let e = groups.get(key); if (!e) groups.set(key, e = { mat: o.material, cast: o.castShadow, recv: o.receiveShadow, list: [] });
      e.list.push(o);
    });
    const v = new THREE.Vector3(), nm = new THREE.Matrix3();
    for (const e of groups.values()) {
      if (e.list.length < 2) continue;
      let nv = 0, ni = 0;
      for (const m of e.list) { const g = m.geometry; nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; }
      const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
      let vo = 0, io = 0;
      for (const m of e.list) {
        const g = m.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, flip = m.matrixWorld.determinant() < 0;
        nm.getNormalMatrix(m.matrixWorld);
        for (let i = 0; i < P.count; i++) {
          v.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld); pos[(vo + i) * 3] = v.x; pos[(vo + i) * 3 + 1] = v.y; pos[(vo + i) * 3 + 2] = v.z;
          v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor[(vo + i) * 3] = v.x; nor[(vo + i) * 3 + 1] = v.y; nor[(vo + i) * 3 + 2] = v.z;
          uv[(vo + i) * 2] = U.getX(i); uv[(vo + i) * 2 + 1] = U.getY(i);
        }
        const cnt = g.index ? g.index.count : P.count;
        for (let i = 0; i < cnt; i += 3) {
          const a = g.index ? g.index.getX(i) : i, b = g.index ? g.index.getX(i + 1) : i + 1, c = g.index ? g.index.getX(i + 2) : i + 2;
          idx[io++] = a + vo; idx[io++] = (flip ? c : b) + vo; idx[io++] = (flip ? b : c) + vo;
        }
        vo += P.count;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, e.mat); mesh.castShadow = e.cast; mesh.receiveShadow = e.recv; mesh.matrixAutoUpdate = false;
      for (const m of e.list) { m.parent.remove(m); m.geometry.dispose(); }
      scene.add(mesh);
    }
    scene.traverse(o => { if (o !== scene && !skip.includes(o)) o.matrixAutoUpdate = false; });
    scene.updateMatrixWorld(true);
  };
  mergeStatic([cam, clouds, sky]);

  // ---- LOD + occlusion culling for the instanced scenery ----
  // trees: full mesh up close, a low-poly mesh in the middle, an octahedral impostor far away.
  // grass and trees are also frustum-culled per instance, and software-occluded by the solid windscreen walls that surround the court.
  const frustum = new THREE.Frustum(), vp = new THREE.Matrix4(), inv = new THREE.Matrix4(), tsph = new THREE.Sphere(), lastCam = new Float32Array(16);
  const stats = { trees: [0, 0, 0], treesCulled: 0, grass: 0, grassCulled: 0 }, TIER = [26, 46];
  const hidden = (x, y, z) => {                       // is the point (x,y,z) hidden from the camera behind the windscreen wall?
    const c = cam.position; if (Math.abs(c.x) >= FX || Math.abs(c.z) >= FZ) return false;
    const dx = x - c.x, dz = z - c.z; let t = 2;
    if (dx > 1e-6) t = Math.min(t, (FX - c.x) / dx); else if (dx < -1e-6) t = Math.min(t, (-FX - c.x) / dx);
    if (dz > 1e-6) t = Math.min(t, (FZ - c.z) / dz); else if (dz < -1e-6) t = Math.min(t, (-FZ - c.z) / dz);
    return t < 1 && c.y + (y - c.y) * t < WH - 0.05;
  };
  const cullStep = () => {
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements; let same = !forceCull;
    for (let i = 0; i < 16; i++) if (e[i] !== lastCam[i]) { same = false; lastCam[i] = e[i]; }
    if (same) return; forceCull = false;
    vp.multiplyMatrices(cam.projectionMatrix, inv.copy(cam.matrixWorld).invert()); frustum.setFromProjectionMatrix(vp);
    const cx = cam.position.x, cz = cam.position.z;
    for (const sp of Object.values(species)) sp.n = [0, 0, 0];
    stats.trees = [0, 0, 0]; stats.treesCulled = 0;
    for (const tr of trees) {
      const d = Math.hypot(tr.x - cx, tr.z - cz); let t = tr.tier;
      while (t < 2 && d > TIER[t] + 2) t++; while (t > 0 && d < TIER[t - 1] - 2) t--; tr.tier = t;
      if (!frustum.intersectsSphere(tr.sph) || hidden(tr.x, tr.top, tr.z)) { stats.treesCulled++; continue; }
      const sp = tr.sp; sp.mesh[t].setMatrixAt(sp.n[t]++, t === 2 ? tr.MI : tr.M); stats.trees[t]++;
    }
    for (const sp of Object.values(species)) sp.mesh.forEach((m, t) => { m.count = sp.n[t]; m.visible = sp.n[t] > 0; m.instanceMatrix.needsUpdate = true; });
    if (grassMesh && grassMesh.visible) {
      const am = grassMesh.instanceMatrix.array, ac = grassMesh.instanceColor.array; let k = 0;
      for (let i = 0; i < GX.length; i++) {
        const x = GX[i], z = GZ[i], sc = GS[i], dx = x - cx, dz = z - cz;
        if (dx * dx + dz * dz > 3600) continue;                                               // grass LOD: nothing beyond 60 m
        tsph.center.set(x, 0.25 * sc, z); tsph.radius = 0.55 * sc;
        if (!frustum.intersectsSphere(tsph) || hidden(x, 0.55 * sc, z)) continue;
        am.set(gMat.subarray(i * 16, i * 16 + 16), k * 16); ac.set(gCol.subarray(i * 3, i * 3 + 3), k * 3); k++;
      }
      grassMesh.count = k; grassMesh.instanceMatrix.needsUpdate = true; grassMesh.instanceColor.needsUpdate = true;
      stats.grass = k; stats.grassCulled = GX.length - k;
    }
  };


  // ---- ball, shadow, landing ring, trail, particles ----
  const ballTex = canvasTex(128, 64, (g, w, h) => {
    g.fillStyle = '#e8f53c'; g.fillRect(0, 0, w, h); g.fillStyle = '#9fad1c';
    for (let i = 0; i < 26; i++) { g.beginPath(); g.arc((i % 9) * 15 + 6 + ((i / 9 | 0) % 2) * 7, 12 + (i / 9 | 0) * 20, 4, 0, 7); g.fill(); }
  });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.055, 24, 16), std(0xffffff, { map: ballTex, roughness: 0.45, emissive: lin(0x2d3208) }));
  ball.castShadow = false; scene.add(ball);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), new THREE.MeshBasicMaterial({ color: 0x000000, map: soft, transparent: true, opacity: 0.55, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; scene.add(shadow);
  const ringTex = canvasTex(128, 128, (g, w) => {
    g.clearRect(0, 0, w, w); g.strokeStyle = 'rgba(255,255,255,.95)'; g.lineWidth = 7; g.beginPath(); g.arc(64, 64, 44, 0, 7); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 16; g.beginPath(); g.arc(64, 64, 44, 0, 7); g.stroke();
  });
  const marker = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.42), new THREE.MeshBasicMaterial({ color: lin(0xe8f53c), map: ringTex, transparent: true, depthWrite: false, opacity: 0.8 }));
  marker.rotation.x = -Math.PI / 2; scene.add(marker);
  // where you're aiming: faint while you look around, solid once a swing is charging
  const aimM = new THREE.MeshBasicMaterial({ color: 0xffffff, map: ringTex, transparent: true, depthWrite: false, opacity: 0.5 });
  const aim = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), aimM);
  aim.rotation.x = -Math.PI / 2; aim.visible = false; scene.add(aim);
  const trail = [], hist = [];
  for (let i = 0; i < 14; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: soft, color: lin(0xf4ff9a), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    s.visible = false; scene.add(s); trail.push(s);
  }
  const pool = add => Array.from({ length: 28 }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: soft, transparent: true, depthWrite: false, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending }));
    s.visible = false; scene.add(s); return { s, v: new THREE.Vector3(), life: 0, max: 1, size: 0.1, grow: 1, g: 4 };
  });
  const sparks = pool(true), dust = pool(false);
  const emit = (P, p, n, o) => {
    for (let k = 0; k < n; k++) {
      const q = P.find(x => x.life <= 0); if (!q) return;
      const a = Math.random() * Math.PI * 2, sp = o.sp * PK.rnd(0.35, 1);
      q.life = q.max = o.life * PK.rnd(0.7, 1.25); q.size = o.size; q.grow = o.grow; q.g = o.g;
      q.s.position.set(p[0], p[1], p[2]); q.v.set(Math.cos(a) * sp, PK.rnd(o.up[0], o.up[1]), Math.sin(a) * sp);
      q.s.material.color.copy(lin(o.color)); q.s.visible = true;
    }
  };

  // ---- the paddle: dark gritty carbon face, blue edge guard, light-blue wrapped grip ----
  const outline = i => {
    const w = 0.095 - i, b = 0.15 + i, t = 0.43 - i, n = 0.032 - i * 0.4, s = new THREE.Shape();
    s.moveTo(-n, b); s.quadraticCurveTo(-w, b, -w, b + 0.055); s.lineTo(-w, t - 0.06);
    s.quadraticCurveTo(-w, t, -w + 0.06, t); s.lineTo(w - 0.06, t); s.quadraticCurveTo(w, t, w, t - 0.06);
    s.lineTo(w, b + 0.055); s.quadraticCurveTo(w, b, n, b); s.closePath();
    return s;
  };
  const slab = (shape, depth, mat) => {
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 10 });
    geo.translate(0, 0, -depth / 2); return new THREE.Mesh(geo, mat);
  };
  const faceTex = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#1b2532'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) { const l = srand(); g.fillStyle = l > 0.55 ? `rgba(120,150,180,${0.12 + l * 0.2})` : `rgba(0,0,0,${0.25 + l * 0.3})`; g.fillRect(srand() * w, srand() * h, 1.2, 1.2); }
  }, [5, 5]);
  const gripTex = canvasTex(64, 64, (g, w, h) => {
    g.fillStyle = '#6fcdf4'; g.fillRect(0, 0, w, h); g.strokeStyle = '#3aa4d9'; g.lineWidth = 5;
    for (let i = -h; i < w + h; i += 22) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + h * 0.6, h); g.stroke(); }
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2;
    for (let i = -h; i < w + h; i += 22) { g.beginPath(); g.moveTo(i + 6, 0); g.lineTo(i + 6 + h * 0.6, h); g.stroke(); }
  }, [1, 3]);
  const PM = {
    edge: std(0x1e6fe6, { roughness: 0.3, metalness: 0.1 }),
    face: [std(0xffffff, { map: faceTex, roughness: 0.75 }), std(0x0e141c, { roughness: 0.6 })],
    grip: std(0xffffff, { map: gripTex, roughness: 0.9 }), collar: std(0x0b0d10, { roughness: 0.3, metalness: 0.2 }),
  };
  const paddle = edge => {
    const g = new THREE.Group();
    g.add(slab(outline(0), 0.015, edge || PM.edge), slab(outline(0.006), 0.0166, PM.face));
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.0165, 0.0165, 0.135, 8), PM.grip); grip.position.y = 0.075;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.019, 0.014, 8), PM.grip); cap.position.y = 0.007;
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.0175, 0.022, 10), PM.collar); collar.position.y = 0.148;
    collar.scale.z = 0.75; grip.scale.z = 0.8; cap.scale.z = 0.8;
    g.add(grip, cap, collar); g.traverse(o => { o.castShadow = true; });
    return g;
  };

  // ---- first person: paddle, hand, forearm, team wristband ----
  const fpEdge = std(0x1e6fe6, { roughness: 0.3, metalness: 0.1 });
  const fp = new THREE.Group(); cam.add(fp); fp.add(paddle(fpEdge));
  const fpSkin = std(0xe2aa80, { roughness: 0.65 });
  // fingers curl round the grip, palm and thumb sit behind it
  for (let i = 0; i < 4; i++) {
    const f = new THREE.Mesh(new THREE.TorusGeometry(0.021, 0.0105 - i * 0.0006, 8, 14, Math.PI * 1.25), fpSkin);
    f.rotation.set(Math.PI / 2, 0, Math.PI * 0.95); f.position.set(0, 0.112 - i * 0.022, 0); fp.add(f);
  }
  const palm = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), fpSkin); palm.scale.set(1.25, 1.75, 0.75); palm.position.set(0.012, 0.074, -0.014); fp.add(palm);
  const thumb = new THREE.Mesh(capsule(0.0105, 0.045), fpSkin); thumb.position.set(-0.016, 0.112, 0.014); thumb.rotation.z = 0.55; fp.add(thumb);
  const dir = new THREE.Vector3(0.22, -0.9, 0.38).normalize(), up = new THREE.Vector3(0, 1, 0), wristAt = new THREE.Vector3(0.006, 0.035, -0.006);
  const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.04, 0.42, 16), fpSkin); fore.quaternion.setFromUnitVectors(up, dir.clone().negate());
  fore.position.copy(dir).multiplyScalar(0.23).add(wristAt); fp.add(fore);
  const bandM = std(TEAM[0], { roughness: 0.9 });
  const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.037, 0.037, 0.055, 16), bandM); wrist.quaternion.copy(fore.quaternion);
  wrist.position.copy(dir).multiplyScalar(0.06).add(wristAt); fp.add(wrist);
  const fpRest = { x: 0.33, y: -0.44, z: -0.62 };
  let fpT = -9, fpK = 'd', fpSide = 1, fpBack = 0, fpPre = 0, fpMv = 0, fpRun = 0, fpLat = 0;

  // ---- players ----
  const SKIN = [0xf1c7a1, 0xe2aa80, 0xc68b59, 0x8d5a3b, 0x5c3a24], HAIR = [0x2b1d14, 0x5a3a22, 0xd8b26a, 0x161616, 0x9a4a24];
  const hash = s => { let h = 7; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
  const label = (name, team) => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 72; const g = c.getContext('2d');
    g.font = '600 30px Rubik, sans-serif'; const tw = Math.min(250, g.measureText(String(name).slice(0, 16)).width), w = tw + 64, x0 = (320 - w) / 2;
    g.fillStyle = 'rgba(8,22,44,.78)'; g.beginPath(); g.roundRect ? g.roundRect(x0, 10, w, 52, 26) : g.rect(x0, 10, w, 52); g.fill();
    g.fillStyle = PK.TEAMCSS[team]; g.beginPath(); g.arc(x0 + 26, 36, 9, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(String(name).slice(0, 16), x0 + 44, 37, 250);
    const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthWrite: false, fog: false })); s.scale.set(1.1, 0.25, 1); return s;
  };
  // ---- PS1-style character textures: tiny canvases, point sampled, no mipmaps, a little per-pixel grain ----
  const PSX = (() => {
    const rnd = (x, y, k) => { const v = Math.sin(x * 127.1 + y * 311.7 + k * 74.7) * 43758.5453; return v - Math.floor(v); };
    const rgb = hex => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
    const make = (w, ht, paint, wrap) => {
      const c = document.createElement('canvas'); c.width = w; c.height = ht; const g = c.getContext('2d'), im = g.createImageData(w, ht);
      for (let y = 0; y < ht; y++) for (let x = 0; x < w; x++) { const col = paint(x, y), k = (y * w + x) * 4; im.data[k] = col[0]; im.data[k + 1] = col[1]; im.data[k + 2] = col[2]; im.data[k + 3] = 255; }
      g.putImageData(im, 0, 0);
      const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
      if (wrap) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(wrap, wrap); }
      return t;
    };
    const mul = (c, k) => [Math.min(255, c[0] * (k[0] ?? k)), Math.min(255, c[1] * (k[1] ?? k)), Math.min(255, c[2] * (k[2] ?? k))];
    const grainK = (x, y, a) => 1 + (rnd(x, y, 1) - 0.5) * a;
    const grain = make(16, 16, (x, y) => { const v = 255 * (0.9 + 0.1 * rnd(x, y, 3)); return [v, v, v]; }, 2);
    // shirt (loft UVs: u = 0.5 at the front, v runs from the hem up to the neck over 32 rows): collar, placket, chest stripe, darker hem
    const shirts = {};
    const shirt = team => shirts[team] || (shirts[team] = make(64, 32, (x, y) => {
      const base = rgb(TEAM[team]), wt = [242, 240, 234], fx = Math.abs(x + 0.5 - 32);
      if (y <= 2) return mul(wt, grainK(x, y, 0.06) * (y === 2 ? 0.88 : 0.95));                    // collar
      if ((y === 3 && fx > 1 && fx < 3.5) || (y === 4 && fx > 0.5 && fx < 2.5) || (y === 5 && fx < 1.5)) return mul(wt, 0.9);   // placket
      if (y === 9 || y === 10) return mul(wt, grainK(x, y, 0.06));                                // chest stripe
      let k = grainK(x, y, 0.1);
      if (y === 11) k *= 0.92;
      if (y >= 29) k *= 0.84;
      if (fx > 26) k *= 0.94;                                                                     // a little darker down the back
      return mul(base, k);
    }));
    // shorts: navy with a dark waistband (top rows are the waist)
    const shorts = make(32, 16, (x, y) => mul([30, 38, 58], grainK(x, y, 0.12) * (y < 2 ? 0.55 : y === 15 ? 0.8 : 1)));
    // head (sphere UVs: u = 0.75 is the face; 64 rows top to bottom, eyes on row 32). Each column is ~4 mm, each row ~5.6 mm
    const heads = {}, IRIS = [[70, 96, 120], [92, 62, 40], [70, 92, 60], [110, 82, 50]];
    const head = (skinHex, hairHex, hh) => {
      const stub = (hh >> 2) % 3 === 0, key = skinHex + ':' + hairHex + ':' + (hh % 4) + (stub ? 's' : '');
      return heads[key] || (heads[key] = make(128, 64, (x, y) => {
        const S = rgb(skinHex), Hc = rgb(hairHex), iris = IRIS[hh % 4], lid = [42, 30, 26], v = 1 - (y + 0.5) / 64;
        const du = Math.abs(((x + 0.5) / 128) - 0.75), ax = x < 96 ? 95 - x : x - 96;            // ax: columns from the face centre line
        const hairAt = v > 0.56 || (v > 0.5 && du > 0.15) || (v > 0.44 && du > 0.15 && du < 0.19) || (v > 0.37 + 0.1 * Math.max(0, 0.42 - du) / 0.12 && du > 0.3);
        if (hairAt) return mul(Hc, grainK(x, y, 0.25) * (y % 3 === 0 ? 0.85 : 1));
        let k = grainK(x, y, 0.07);
        // modelling in paint: forehead light, eye sockets, cheekbones, the line from nose to mouth, chin and jaw
        if (y >= 24 && y <= 27 && ax < 6) k *= 1.04;
        if ((y === 30 || y === 34) && ax >= 4 && ax <= 12) k *= 0.92;
        if (y >= 37 && y <= 39 && ax >= 10 && ax <= 13) k *= 0.9;
        if (y >= 40 && y <= 41 && ax === 6) k *= 0.88;
        if (y >= 47 && y <= 48 && ax <= 4) k *= 0.88;
        if (y >= 50) k *= 0.86;
        if (ax > 12) k *= 0.94; if (ax > 17) k *= 0.92;
        // brows: two rows thick in the middle, thinning at the tail
        if ((y === 29 && ax >= 4 && ax <= 11) || (y === 28 && ax >= 6 && ax <= 9) || (y === 30 && ax === 12)) return mul(Hc, 0.72);
        // eyes: lid line, then white, iris, pupil; a lower row and a shadowed lower lid
        if (y === 31 && ax >= 5 && ax <= 11) return lid;
        if (y === 31 && ax === 4) return mul(S, 0.82);
        if (y === 32 && ax >= 5 && ax <= 11) { const e = ax - 8; return e === 0 ? [20, 16, 16] : Math.abs(e) === 1 ? iris : Math.abs(e) === 3 ? [196, 186, 176] : [218, 210, 200]; }
        if (y === 33 && ax >= 5 && ax <= 11) { const e = Math.abs(ax - 8); return e === 0 ? mul(iris, 0.62) : e === 1 ? mul(iris, 0.8) : e === 2 ? [200, 192, 182] : mul(S, 0.84); }
        // nose: lit bridge, shaded sides, tip, nostrils, shadow beneath
        if (y >= 32 && y <= 37 && ax === 0) k *= 1.06;
        if (y >= 34 && y <= 38 && ax === 2) k *= 0.86;
        if (y === 38 && ax <= 1) k *= 1.04;
        if (y === 39 && ax === 2) return mul(S, 0.58);
        if (y === 39 && ax === 1) k *= 0.8;
        if (y === 40 && ax <= 2) k *= 0.87;
        // mouth: upper lip, the lip line, lower lip, shadow under it; a straight, relaxed mouth
        if (y === 42 && ax <= 5) return mul(S, [0.86 * k, 0.7 * k, 0.66 * k]);
        if (y === 43 && ax <= 5) return ax === 5 ? mul(S, 0.72) : [104, 56, 50];
        if (y === 44 && ax <= 4) return mul(S, [0.93 * k, 0.75 * k, 0.71 * k]);
        if (y === 45 && ax <= 3) k *= 0.9;
        let c = mul(S, k);
        if (stub && y >= 40 && y <= 52 && ax <= 15) { const t = 0.22 * grainK(x, y + 9, 0.8); c = [c[0] * (1 - t) + Hc[0] * t, c[1] * (1 - t) + Hc[1] * t, c[2] * (1 - t) + Hc[2] * t]; }
        return c;
      }));
    };
    // the head shape: a 10 x 8 sphere stretched to a skull, narrowed at the jaw and at the back of the neck, chin forward
    let headGeo = null;
    const head3 = () => headGeo || (headGeo = (() => {
      const geo = new THREE.SphereGeometry(1, 10, 8), P = geo.attributes.position;
      for (let i = 0; i < P.count; i++) {
        let x = P.getX(i), y = P.getY(i), z = P.getZ(i); const t = Math.max(0, -y);
        x *= 0.08 * (1 - 0.3 * t * t);
        z = z < 0 ? z * 0.096 * (1 - 0.06 * t) - (t > 0.5 ? 0.008 * (t - 0.5) : 0) : z * 0.094 * (1 - 0.45 * t * t);
        P.setXYZ(i, x, y * 0.115, z - 0.006);
      }
      geo.computeVertexNormals(); return geo;
    })());
    // a loft: rings of [height, half width, half depth, forward shift], u = 0.5 at the front, v by height
    const loft = (rings, seg, capB, capT) => {
      const pos = [], uv = [], idx = [], y0 = rings[0][0], y1 = rings[rings.length - 1][0], R = seg + 1;
      rings.forEach(([y, w, d, zo = 0]) => { for (let i = 0; i <= seg; i++) { const a = i / seg * Math.PI * 2; pos.push(w * Math.sin(a), y, d * Math.cos(a) + zo); uv.push(i / seg, (y - y0) / (y1 - y0)); } });
      for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < seg; i++) { const a = j * R + i, b = a + 1, c = a + R, d = c + 1; idx.push(a, b, c, b, d, c); }
      const cap = (j, up) => { const c = pos.length / 3, r = rings[j]; pos.push(0, r[0], r[3] || 0); uv.push(0.5, up ? 1 : 0); for (let i = 0; i < seg; i++) { const p = j * R + i; up ? idx.push(c, p, p + 1) : idx.push(c, p + 1, p); } };
      if (capB) cap(0, false); if (capT) cap(rings.length - 1, true);
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx);
      geo.computeVertexNormals(); return geo;
    };
    // a tapered capsule: radius r1 at the top, r2 at the bottom
    const taper = (r1, r2, len, seg = 7) => {
      const pts = [[0, -len / 2 - r2], [r2 * 0.72, -len / 2 - r2 * 0.7], [r2, -len / 2], [r1, len / 2], [r1 * 0.72, len / 2 + r1 * 0.7], [0, len / 2 + r1]];
      return new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg);
    };
    // low capsule: two rings per end instead of six
    const capsule = (r, len, seg = 6) => {
      const pts = [[0, -len / 2 - r], [r * 0.72, -len / 2 - r * 0.7], [r, -len / 2], [r, len / 2], [r * 0.72, len / 2 + r * 0.7], [0, len / 2 + r]];
      return new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg);
    };
    return { grain, shirt, shorts, head, head3, loft, taper, capsule };
  })();
  const ELB = 0.55;                                    // resting elbow bend of the paddle arm
  const avatar = (team, name, id) => {
    const h = hash(id || name), g = new THREE.Group(), upper = new THREE.Group(); g.add(upper);
    let legL, legR, armL, armR; const dm = { waist: 0.84, leg: 0.835, hand: -0.6, tag: 2.08, padS: 1, cap: [0.78, 1.58] };
    // PS1-style figure: low polygon counts and small point-sampled textures, but one continuous body:
    // the torso widens into the shoulders, the neck flares into it, the head tapers to a jaw, limbs taper and start inside the body
    const sk = SKIN[h % 5], hr = HAIR[(h >> 3) % 5], tm = TEAM[team];
    const mat = (color, map) => std(color, { map, roughness: 1 });
    const skin = mat(sk, PSX.grain), shirt = mat(0xffffff, PSX.shirt(team)), sleeve = mat(tm, PSX.grain), shorts = mat(0xffffff, PSX.shorts), shoe = mat(0xeeeeea, PSX.grain);
    const teamM = mat(tm, PSX.grain), brimM = mat(new THREE.Color(tm).multiplyScalar(0.75).getHex(), PSX.grain), trim = mat(0xf2f2ee, PSX.grain);
    const M = (geo, mat, x, y, z, parent) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = false; parent.add(m); return m; };   // players cast ray-traced shadows
    const D = m => { m.userData.det = true; return m; };                                  // small details, dropped far away
    // torso: [height, half width, half depth, forward shift]; the hem hangs over the shorts
    M(PSX.loft([[0.8, 0.178, 0.12], [0.84, 0.172, 0.116], [0.98, 0.165, 0.11], [1.12, 0.172, 0.116, -0.004], [1.24, 0.19, 0.124, -0.01], [1.31, 0.205, 0.118, -0.006],
      [1.36, 0.2, 0.104], [1.395, 0.15, 0.086], [1.42, 0.07, 0.062, 0.004]], 10, true, true), shirt, 0, 0, 0, upper);
    M(PSX.loft([[0.66, 0.172, 0.112], [0.76, 0.17, 0.112], [0.92, 0.158, 0.104]], 10, true, true), shorts, 0, 0, 0, upper);
    // neck: wide where it meets the shoulders, slimmer up into the head
    M(PSX.loft([[1.37, 0.082, 0.072, 0.006], [1.42, 0.064, 0.06, 0.008], [1.46, 0.056, 0.054, 0.01], [1.515, 0.052, 0.052, 0.012]], 8), skin, 0, 0, 0, upper);
    // head: skull, jaw and chin shaped from a low sphere, with the face and hair painted on
    M(PSX.head3(), mat(0xffffff, PSX.head(sk, hr, h)), 0, 1.585, 0, upper).userData.keep = true;   // reshaped: never swap it for a plain sphere
    [-1, 1].forEach(sd => M(new THREE.SphereGeometry(0.027, 5, 4), skin, sd * 0.079, 1.577, 0.008, upper).scale.set(0.45, 1, 0.72));
    M(new THREE.CylinderGeometry(0.081, 0.083, 0.03, 10, 1, true), teamM, 0, 1.622, -0.006, upper).scale.z = 1.15;   // visor band
    M(new THREE.CylinderGeometry(0.086, 0.086, 0.008, 8, 1, false, Math.PI / 2, Math.PI), brimM, 0, 1.611, -0.035, upper).scale.z = 1.45;
    // ---- legs: tapered, shorts legs over the thighs, socks, sneakers ----
    // a leg from the hip down: thigh, knee, calf (fuller at the back), ankle
    const LEG = [[-0.7, 0.03, 0.03], [-0.67, 0.043, 0.045], [-0.56, 0.052, 0.058, 0.007], [-0.47, 0.051, 0.055, 0.004], [-0.4, 0.048, 0.05], [-0.3, 0.057, 0.061], [-0.12, 0.07, 0.074], [0.03, 0.068, 0.07], [0.06, 0.03, 0.03]];
    const limb = (x, y, parent) => {
      const p = new THREE.Group(); p.position.set(x, y, 0); parent.add(p);
      M(PSX.loft(LEG, 7, true, true), skin, 0, 0, 0, p);
      return p;
    };
    legL = limb(-0.09, 0.84, g); legR = limb(0.09, 0.84, g);
    [legL, legR].forEach(l => {
      M(new THREE.CylinderGeometry(0.088, 0.08, 0.24, 7), shorts, 0, -0.1, 0, l);
      M(new THREE.CylinderGeometry(0.054, 0.047, 0.1, 7), trim, 0, -0.63, 0.002, l);
      D(M(new THREE.CylinderGeometry(0.0555, 0.0545, 0.016, 7, 1, true), teamM, 0, -0.598, 0.002, l));
      M(new THREE.CylinderGeometry(0.056, 0.058, 0.09, 7), shoe, 0, -0.7, 0, l);
      M(new THREE.SphereGeometry(0.072, 7, 4), shoe, 0, -0.79, -0.04, l).scale.set(0.85, 0.55, 1.6);
      M(new THREE.BoxGeometry(0.115, 0.022, 0.22), teamM, 0, -0.825, -0.04, l);
    });
    // ---- arms: the shoulder sits inside the torso's shoulder line; upper arm and forearm taper into one another at the elbow ----
    const arm = (sd, wrist) => {
      const u = new THREE.Group(); u.position.set(sd * 0.198, 1.33, 0); upper.add(u);
      M(new THREE.SphereGeometry(0.066, 7, 5), sleeve, 0, -0.008, 0, u);
      M(new THREE.CylinderGeometry(0.066, 0.058, 0.13, 7), sleeve, 0, -0.06, 0, u);
      M(PSX.loft([[-0.29, 0.02, 0.02], [-0.265, 0.04, 0.04], [-0.2, 0.044, 0.042], [-0.08, 0.052, 0.05], [0.02, 0.05, 0.05], [0.04, 0.03, 0.03]], 7, true, true), skin, 0, 0, 0, u);   // upper arm, bicep, elbow
      const f = new THREE.Group(); f.position.y = -0.265; u.add(f);                     // elbow
      M(PSX.loft([[-0.235, 0.026, 0.024], [-0.215, 0.032, 0.029], [-0.15, 0.036, 0.033], [-0.05, 0.046, 0.044], [0.012, 0.04, 0.04], [0.03, 0.02, 0.02]], 7, true, true), skin, 0, 0, 0, f);   // forearm to wrist
      M(new THREE.CylinderGeometry(0.036, 0.037, 0.04, 7), wrist, 0, -0.205, 0, f);
      M(new THREE.SphereGeometry(0.044, 6, 4), skin, 0, -0.272, -0.006, f).scale.set(0.85, 1.15, 0.8);
      D(M(new THREE.SphereGeometry(0.017, 4, 3), skin, -sd * 0.024, -0.252, -0.028, f));   // thumb
      u.userData.fore = f; return u;
    };
    armL = arm(-1, teamM); armR = arm(1, trim);
    upper.rotation.order = 'YXZ';
    const pad = paddle(); pad.position.set(0, dm.hand + 0.265, dm.handZ || 0); pad.rotation.x = -1.4 - ELB; pad.scale.setScalar(dm.padS); armR.userData.fore.add(pad);
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0x000000, map: soft, transparent: true, opacity: 0.32, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.025; g.add(blob);
    const tag = label(name, team); tag.position.y = dm.tag; g.add(tag);
    // LOD: half-resolution meshes beyond ~6.5 m, and the tiny details (eyes, shoe soles) dropped beyond ~12 m
    const lodM = [], det = [], inPad = new Set(); pad.traverse(o => inPad.add(o));
    const mkLo = geo => { const q = geo.parameters || {};
      if (geo.type === 'LatheGeometry') return new THREE.LatheGeometry(q.points, Math.max(6, q.segments >> 1));
      if (geo.type === 'SphereGeometry') return new THREE.SphereGeometry(q.radius, Math.max(6, q.widthSegments >> 1), Math.max(4, q.heightSegments >> 1), q.phiStart, q.phiLength, q.thetaStart, q.thetaLength);
      if (geo.type === 'CylinderGeometry') return new THREE.CylinderGeometry(q.radiusTop, q.radiusBottom, q.height, Math.max(5, q.radialSegments >> 1), 1, q.openEnded, q.thetaStart, q.thetaLength);
      return null; };
    g.traverse(o => { if (!o.isMesh || inPad.has(o)) return;
      const ty = o.geometry.type; if (o.userData.det || (ty === 'SphereGeometry' && o.geometry.parameters.radius < 0.03) || ty === 'BoxGeometry') { det.push(o); return; }
      if (o.userData.keep) return; const lo = mkLo(o.geometry); if (lo) lodM.push({ m: o, hi: o.geometry, lo }); });
    g.traverse(patchObj);
    scene.add(g);
    const rec = { g, lodM, det, lodL: 0, dm, upper, armL, armR, legL, legR, pad, sw: null, swT: -9, k: 'd', vx: 0, vz: 0, ph: 0, lp: null, cheer: -9, seed: (h % 100) / 10 };
    avs.push(rec); return rec;
  };
  const animAvatar = (a, now, dt) => {
    const p = a.g.position, th = a.g.rotation.y;
    { const dist = Math.hypot(p.x - cam.position.x, p.z - cam.position.z), T = [6.5, 12]; let L = a.lodL;
      while (L < 2 && dist > T[L] + 0.4) L++; while (L > 0 && dist < T[L - 1] - 0.4) L--;
      if (L !== a.lodL) { a.lodL = L; for (const q of a.lodM) q.m.geometry = L === 0 ? q.hi : q.lo; for (const m of a.det) { m.visible = L < 2; } } }
    // smoothed ground velocity, split into "forward" and "to my right" so shuffling sideways looks different from running
    if (a.lp && dt > 0) {
      let vx = (p.x - a.lp.x) / dt, vz = (p.z - a.lp.z) / dt; const s = Math.hypot(vx, vz);
      if (s > 8) { vx *= 8 / s; vz *= 8 / s; }
      const k = Math.min(1, dt * 8); a.vx += (vx - a.vx) * k; a.vz += (vz - a.vz) * k;
    }
    a.lp = a.lp || new THREE.Vector3(); a.lp.set(p.x, 0, p.z);
    const spd = Math.hypot(a.vx, a.vz), sn = Math.sin(th), cs = Math.cos(th);
    const lf = -a.vx * sn - a.vz * cs, lr = a.vx * cs - a.vz * sn;
    const mv = Math.min(1, spd / 2.2), nf = spd > 0.2 ? lf / spd : 0, nr = spd > 0.2 ? lr / spd : 0;
    a.ph += spd * dt * 2.7;
    const amp = Math.min(0.75, spd * 0.15), sw = Math.sin(a.ph) * amp;
    // which stroke, and how far through it
    const kd = a.k.toLowerCase(), bh = a.k !== kd, over = kd === 'x', lob = kd === 'l', soft_ = kd === 's' || lob;
    const t = (now - a.swT) / (over ? 0.55 : soft_ ? 0.45 : 0.32), on = t >= 0 && t < 1;
    const [coil, hit0] = on ? swingCurve(t) : [0, 0], m = soft_ ? 0.6 : 1, hit = hit0 * m, sd = bh ? -1 : 1;
    // legs: stride along the direction of travel; set the feet wide when waiting, sink into the shot
    const sink = on ? Math.sin(Math.PI * Math.min(1, t * 1.5)) * (soft_ ? 0.16 : 0.08) : 0;
    const stance = 0.12 * (1 - mv) + 0.06 * mv + sink;
    a.legL.rotation.set(sw * nf, 0, -stance + sw * nr);
    a.legR.rotation.set(-sw * nf, 0, stance - sw * nr);
    // the hips ride at the height that keeps the lower foot on the court: they dip as the stride opens, and when the stance is wide
    const cl = Math.cos(a.legL.rotation.x) * Math.cos(a.legL.rotation.z), cr = Math.cos(a.legR.rotation.x) * Math.cos(a.legR.rotation.z);
    const hip = 0.005 + a.dm.leg * Math.max(cl, cr);
    a.legL.position.y = a.legR.position.y = hip;
    // torso: lean into a run, crouch forward when set, wind up and uncoil through a stroke
    let leanF = clampN(lf * 0.04, -0.12, 0.28) + 0.11 * (1 - mv), leanS = clampN(lr * 0.022, -0.15, 0.15), twist = 0;
    if (over) leanF += -0.3 * coil + 0.38 * hit0; else { leanF += 0.14 * hit; twist = sd * (-0.2 * coil * m + 0.42 * hit); }
    a.upper.rotation.set(-leanF, twist, -leanS);
    tmpV.set(0, a.dm.waist, 0).applyEuler(a.upper.rotation);      // keep the waist over the hips while leaning
    a.upper.position.set(-tmpV.x, hip - tmpV.y + Math.sin(now * 2.2 + a.seed) * 0.005, -tmpV.z);
    // arms
    let lx = 0.32 - sw * nf * 0.9 - 0.3 * hit, lz = -0.18 - 0.12 * (1 - mv) - (on ? 0.35 * hit : 0);
    const sway = Math.sin(now * 1.7 + a.seed) * 0.03 * (1 - mv);
    if (over && on) { a.armR.rotation.set(0.75 + 2.25 * coil - 0.4 * hit0, 0, 0.1); lx = 1.5 * coil + 0.3 - 0.6 * hit0; lz = -0.3; }
    else if (lob && on) a.armR.rotation.set(0.75 - 0.5 * coil + 1.3 * hit0, 0, 0.14);
    else a.armR.rotation.set(0.75 + sway + sw * nf * 0.12 + 0.8 * hit - 0.3 * coil * m, 0, 0.14 + sd * (0.5 * coil * m - 0.75 * hit));
    // after a won point: arm up, little bounces
    let hop = over && on ? Math.sin(Math.PI * Math.min(1, t / 0.7)) * 0.2 : 0;
    const ch = 1 - (now - a.cheer) / 1.5;
    if (ch > 0) { lx = lx + (2.7 + Math.sin(now * 14) * 0.15 - lx) * Math.min(1, ch * 3); lz = lz + (-0.4 - lz) * Math.min(1, ch * 3); hop += Math.abs(Math.sin((now - a.cheer) * 8)) * 0.1 * Math.min(1, ch * 2); }
    a.armL.rotation.set(lx, 0, lz);
    // elbows: the paddle arm folds on the backswing and straightens through contact; the free arm bends more as the player runs
    let eR = ELB + 0.4 * coil * m - 0.45 * hit + 0.2 * mv, eL = 0.35 + 0.8 * mv;
    if (over && on) { eR = ELB + 1.1 * coil - 0.5 * hit0; eL = 0.15; } else if (lob && on) eR = ELB - 0.25 * hit0;
    if (ch > 0) eL += (0.25 - eL) * Math.min(1, ch * 3);
    a.armR.userData.fore.rotation.x = clampN(eR, 0.05, 2.2); a.armL.userData.fore.rotation.x = clampN(eL, 0.05, 2.2);
    p.y = hop;
  };

  const updateBall = (b, dt, on, showMarker, now) => {
    ball.visible = shadow.visible = on;
    ball.position.set(b.p[0], b.p[1], b.p[2]);
    const top = b.sp ? b.sp[0] : 0;
    if (!b.held) { ball.rotation.x += b.v[2] * dt * (3 + top * 5); ball.rotation.z -= b.v[0] * dt * 3; ball.rotation.y += (b.sp ? b.sp[1] : 0) * dt * 6; }
    const tc = lin(top > 0.2 ? 0xff9a3c : top < -0.2 ? 0x5fd8ff : 0xf4ff9a);
    shadow.position.set(b.p[0], 0.022, b.p[2]); shadow.scale.setScalar(1 + b.p[1] * 0.5);
    shadow.material.opacity = Math.max(0.1, 0.6 - b.p[1] * 0.12);
    marker.visible = on && showMarker && !!b.land;
    if (marker.visible) { marker.position.set(b.land[0], 0.023, b.land[1]); marker.scale.setScalar(1 + Math.sin(now * 10) * 0.08); }
    const speed = Math.hypot(b.v[0], b.v[1], b.v[2]);
    if (on && !b.held) { hist.unshift([b.p[0], b.p[1], b.p[2]]); if (hist.length > trail.length * 2) hist.pop(); } else hist.length = 0;
    trail.forEach((s, i) => {
      const h = hist[i * 2 + 1]; s.visible = !!h && speed > 5;
      if (s.visible) { const f = 1 - i / trail.length; s.material.color.copy(tc); s.position.set(h[0], h[1], h[2]); s.scale.setScalar(0.11 * f + 0.02); s.material.opacity = 0.55 * f * Math.min(1, (speed - 5) / 6); }
    });
  };
  const update = (dt, now) => {
    clouds.rotation.y += dt * 0.002; updatePlayers();
    for (const P of [sparks, dust]) for (const q of P) {
      if (q.life <= 0) continue;
      q.life -= dt; if (q.life <= 0) { q.s.visible = false; continue; }
      const f = q.life / q.max; q.v.y -= q.g * dt;
      q.s.position.addScaledVector(q.v, dt); q.s.scale.setScalar(q.size * (1 + q.grow * (1 - f))); q.s.material.opacity = f * (P === sparks ? 1 : 0.5);
    }
  };

  // ---- baked static shadows + shared shader uniforms ----
  const avs = [], pkU = {
    pkDepth: { value: null }, pkSM: { value: new THREE.Matrix4() }, pkTexel: { value: new THREE.Vector2(1 / 2048, 1 / 2048) }, pkSun: { value: sunDir },
    pkA: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) }, pkB: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) }, pkN: { value: 0 },
  };
  const patchMat = m => {
    if (!m || !m.isMeshStandardMaterial || m.userData.pk) return; m.userData.pk = true;
    const prev = m.onBeforeCompile, key = String(m.customProgramCacheKey());
    m.onBeforeCompile = (sh, r) => { prev.call(m, sh, r); Object.assign(sh.uniforms, pkU); sh.fragmentShader = '#define PK_SHADOW\n' + sh.fragmentShader; };
    m.customProgramCacheKey = () => 'pk|' + key; m.needsUpdate = true;
  };
  const patchObj = o => { if (o.material) [].concat(o.material).forEach(patchMat); };
  scene.traverse(patchObj);
  const sunCam = new THREE.OrthographicCamera(-15, 15, 16, -16, 10, 80);
  sunCam.position.copy(sunDir).multiplyScalar(40); sunCam.lookAt(0, 0, 0); sunCam.updateMatrixWorld(); sunCam.layers.set(2);
  let bakedSize = 0, bakeRT = null;
  const bakeShadows = size => {                       // renders every static caster once from the sun; never touched again
    if (bakeRT) { bakeRT.depthTexture.dispose(); bakeRT.dispose(); }
    const rt = bakeRT = new THREE.WebGLRenderTarget(size, size, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    rt.depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType); rt.depthTexture.minFilter = rt.depthTexture.magFilter = THREE.NearestFilter;
    const dyn = new Set([cam, ...avs.map(a => a.g)]), marked = [];
    const walk = o => { if (dyn.has(o)) return; if (o.isMesh && o.castShadow) { o.layers.enable(2); marked.push(o); } o.children.forEach(walk); };
    walk(scene);
    for (const sp of Object.values(species)) { const m = sp.mesh[0]; sp.list.forEach((tr, i) => m.setMatrixAt(i, tr.M)); m.count = sp.list.length; m.visible = true; m.instanceMatrix.needsUpdate = true; m.layers.enable(2); marked.push(m); }
    const ov = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false, fog: false }), fog = scene.fog, bg = scene.background;
    scene.fog = null; scene.background = null; scene.overrideMaterial = ov;
    R.setRenderTarget(rt); R.render(scene, sunCam); R.setRenderTarget(null);
    scene.overrideMaterial = null; scene.fog = fog; scene.background = bg; ov.dispose();
    marked.forEach(o => o.layers.disable(2));
    pkU.pkDepth.value = rt.depthTexture; pkU.pkSM.value.multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse); pkU.pkTexel.value.set(1 / size, 1 / size);
    bakedSize = size; forceCull = true;
  };
  const updatePlayers = () => {                       // each player = a leg capsule + a torso/head capsule, ray-traced in the shader
    let n = 0;
    for (let i = avs.length - 1; i >= 0; i--) if (!avs[i].g.parent) avs.splice(i, 1);
    for (const a of avs) {
      if (n >= 4 || !a.g.visible) continue; const p = a.g.position;
      const c = a.dm.cap, s = c[1] / 1.58;
      pkU.pkA.value[2 * n].set(p.x, p.y + 0.08, p.z, 0.15 * s); pkU.pkB.value[2 * n].set(p.x, p.y + c[0], p.z, 0);
      pkU.pkA.value[2 * n + 1].set(p.x, p.y + c[0] + 0.08, p.z, 0.23 * s); pkU.pkB.value[2 * n + 1].set(p.x, p.y + c[1], p.z, 0); n++;
    }
    pkU.pkN.value = 2 * n;
  };

  return {
    R, scene, cam, avatar, animAvatar, updateBall, update,
    burst(p, big) { emit(sparks, p, big ? 28 : 12, { life: big ? 0.5 : 0.32, sp: big ? 6 : 3.4, up: [-1, 3], size: big ? 0.1 : 0.05, grow: 0.3, g: 6, color: big ? 0xff8a3c : 0xfff6c0 }); },
    puff(p) { emit(dust, [p[0], 0.04, p[2]], 6, { life: 0.6, sp: 0.7, up: [0.2, 0.6], size: 0.1, grow: 2.4, g: 0.4, color: 0xe7eef6 }); },
    setPaddle(c) { fpEdge.color.copy(lin(c)); },
    setTeam(t) { bandM.color.copy(lin(TEAM[t] || TEAM[0])); aimM.color.copy(lin(TEAM[t] || TEAM[0])).lerp(new THREE.Color(1, 1, 1), 0.35); },
    setAim(pt, locked, now) {
      aim.visible = !!pt; if (!pt) return;
      aim.position.set(pt.x, 0.025, pt.z);
      aimM.opacity = locked ? 0.95 : 0.4;
      aim.scale.setScalar(locked ? 0.8 + Math.sin(now * 12) * 0.06 : 1);
    },
    swingFP(k, now) { fpT = now; fpK = k; fpPre = Math.min(1, fpBack); },
    // side: 1 forehand, -1 backhand; wind: [up, sideways, pull back 0..1] while a swing is charging, else null
    // mv: { v: speed, st: step phase, lat: sideways speed, run } so the paddle sways with your stride. returns a small camera kick.
    updateFP(now, show, side, wind, dt, mv) {
      fp.visible = show;
      const kind = fpK.toLowerCase(), lob = kind === 'l', soft_ = kind === 's' || lob, over = kind === 'x';
      const t = (now - fpT) / (over ? 0.55 : soft_ ? 0.42 : 0.3), swinging = t >= 0 && t < 1;
      const goal = swinging ? (fpK !== kind ? -1 : 1) : side;
      fpSide += (goal - fpSide) * Math.min(1, dt * 14);
      // the pull-back eases in while you hold the button, and unwinds through the swing instead of snapping
      const tb = wind ? (wind[2] === undefined ? 1 : wind[2]) : 0;
      fpBack += (tb - fpBack) * Math.min(1, dt * (swinging ? 24 : tb > fpBack ? 8 : 12));
      const [coil, hit] = swinging ? swingCurve(t) : [0, 0];
      const m = soft_ ? 0.55 : 1, f = hit * m, B = fpBack + coil * 0.25 * (1 - fpPre) * m, u = (fpSide + 1) / 2;
      const wy = wind ? wind[0] : 0, wx = wind ? wind[1] : 0;
      // stride sway: the paddle bobs with your steps, lags behind sideways moves and drops a little when you sprint
      fpMv += ((mv ? mv.v : 0) - fpMv) * Math.min(1, dt * 6);
      fpRun += ((mv && mv.run ? 1 : 0) - fpRun) * Math.min(1, dt * 5);
      fpLat += ((mv ? mv.lat : 0) - fpLat) * Math.min(1, dt * 7);
      const mw = Math.min(1, fpMv / 5) * (1 - Math.min(1, f + B)), st = (mv ? mv.st : 0) * Math.PI;
      const swx = Math.sin(st) * 0.012 * mw - fpLat * 0.0035, swy = -Math.abs(Math.sin(st)) * 0.02 * mw - 0.035 * fpRun * mw;
      const breathe = Math.sin(now * 2) * 0.004, idle = (1 - Math.min(1, fpMv)) * (1 - Math.min(1, f + B));
      fp.position.set(-0.3 + (fpRest.x + 0.3) * u - 0.36 * f * fpSide + 0.12 * B * fpSide + 0.05 * wx + swx + Math.sin(now * 1.3) * 0.003 * idle,
        fpRest.y + 0.1 * f + (lob ? 0.1 * f : 0) + breathe - 0.07 * wy + swy, fpRest.z - 0.22 * f + 0.1 * B);
      fp.rotation.set(-0.25 - 0.6 * f - 0.45 * wy - 0.25 * B + 0.14 * fpRun * mw,
        0.95 * f * fpSide - 0.5 * B * fpSide,
        -0.42 * fpSide + 0.5 * f * fpSide - 0.3 * wx + Math.sin(st) * 0.03 * mw - fpLat * 0.006);
      let kp = -0.012 * f, kr = 0.014 * f * fpSide;
      if (over && swinging) {
        const k = keyPose(OVERHEAD, t);
        fp.position.set(k[0], k[1], k[2]); fp.rotation.set(k[3], k[4], k[5]);
        kp = 0.03 * Math.sin(Math.PI * clampN((t - 0.2) / 0.3, 0, 1)); kr = 0;
      }
      return { p: kp, r: kr };
    },
    // graphics quality: 'auto' starts sharp and lowers the resolution by itself if the frame rate stays low
    quality() { return qName; },
    setQuality(name) {
      if (!QL[name]) name = 'auto'; qName = name; const q = QL[name];
      prCap = Math.min(window.devicePixelRatio || 1, q.pr); pr = prCap; slow = 0; since = 0;
      if (bakedSize !== q.shadow) bakeShadows(q.shadow);
      if (grassMesh) grassMesh.visible = q.grass;
      applyPR();
    },
    // call once per frame with the real time since the last frame, in milliseconds
    adapt(ms) {
      since += ms;
      if (qName !== 'auto' || since < 3000 || ms > 200) return;       // ignore the first seconds (shader compiles) and tab switches
      slow = ms > 24 ? slow + 1 : Math.max(0, slow - 2);
      if (slow >= 45 && pr > 0.65) { pr = Math.max(0.65, pr * 0.85); slow = 0; applyPR(); }
    },
    resize() { applyPR(); },
    stats, species, pkU, render() { cullStep(); R.render(scene, cam); },
  };
};
})();
