// GLSL ES 3.0 ports of the native Direct3D 11 shaders (Mosaic-Rendering-Compiler):
//   opaque.hlsl        -> OPAQUE_VS / OPAQUE_FS  (MOSAIC_PLAYABLE variant: pose blending)
//   arena_effects.hlsl -> EFFECT_VS / EFFECT_FS
//   hud.hlsl           -> HUD_VS / HUD_FS
// Each command matrix is four clip rows (clipX..clipW) as in the cbuffer `View`; the D3D clip
// depth (0..w) is mapped to GL's (-w..w) by z' = 2z - w, nothing else changes.

export const OPAQUE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec3 nextPosition;
layout(location = 5) in vec3 nextNormal;
uniform vec4 clip[4];      // clipX, clipY, clipZ, clipW
uniform vec4 actorYaw;     // cosine, sine, blend, 0
out vec3 vNormal;
out vec2 vUv;
out vec4 vColor;
out float vDistance;
void main() {
  vec3 p3 = mix(position, nextPosition, actorYaw.z);
  vec3 n = mix(normal, nextNormal, actorYaw.z);
  vec4 p = vec4(p3, 1.0);
  vec4 c = vec4(dot(clip[0], p), dot(clip[1], p), dot(clip[2], p), dot(clip[3], p));
  vNormal = vec3(actorYaw.x * n.x + actorYaw.y * n.z, n.y, actorYaw.x * n.z - actorYaw.y * n.x);
  vUv = uv;
  vColor = color;
  vDistance = c.w;
  gl_Position = vec4(c.x, c.y, 2.0 * c.z - c.w, c.w);
}`;

export const OPAQUE_FS = `#version 300 es
precision highp float;
uniform sampler2D albedo;
in vec3 vNormal;
in vec2 vUv;
in vec4 vColor;
in float vDistance;
layout(location = 0) out vec4 outColor;
void main() {
  const vec3 light = normalize(vec3(-0.48, 0.84, -0.25));
  float squareLength = max(dot(vNormal, vNormal), 1e-16);
  float lambert = clamp(dot(vNormal * inversesqrt(squareLength), light), 0.0, 1.0);
  float shade = vColor.a > 0.5 ? 1.0 : 0.58 + 0.42 * lambert;
  outColor = vec4(vColor.rgb * texture(albedo, vUv).rgb * shade, 1.0);
  // SV_TARGET1 (camera depth, vDistance) is a second target natively; nothing here reads it.
}`;

export const EFFECT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 center;
layout(location = 1) in vec4 horizontal;
layout(location = 2) in vec4 vertical;
layout(location = 3) in vec4 color;
uniform vec4 clip[4];
out vec2 vUv;
flat out vec3 vStyle;
flat out vec4 vColor;
const vec2 corners[6] = vec2[6](vec2(-1,-1), vec2(1,-1), vec2(-1,1),
                                vec2(-1,1), vec2(1,-1), vec2(1,1));
void main() {
  vUv = corners[gl_VertexID];
  vec4 world = vec4(center.xyz + vUv.x * horizontal.xyz + vUv.y * vertical.xyz, 1.0);
  vec4 c = vec4(dot(clip[0], world), dot(clip[1], world), dot(clip[2], world), dot(clip[3], world));
  gl_Position = vec4(c.x, c.y, 2.0 * c.z - c.w, c.w);
  vStyle = vec3(center.w, horizontal.w, vertical.w);
  vColor = color;
}`;

export const EFFECT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
flat in vec3 vStyle;
flat in vec4 vColor;
out vec4 outColor;
// HLSL smoothstep, written out (GLSL leaves edge0 >= edge1 undefined).
float sstep(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
void main() {
  vec2 uv = vUv;
  float rho = length(uv);
  float seed = vStyle.y;
  float kind = vStyle.x;
  float opacity;
  if (kind < 0.5) {
    vec3 f = vec3(dot(uv, vec2(7.2, 3.7)), dot(uv, vec2(-5.8, 9.4)), dot(uv, vec2(15.0, -0.8)));
    float noiseValue = dot(sin(f + seed * vec3(1.2, 2.5, 3.7)), vec3(0.38, 0.27, 0.13));
    opacity = (1.0 - sstep(0.13, 1.0, rho + noiseValue * 0.22)) * (0.72 + noiseValue * 0.28);
  } else if (kind < 1.5) {
    float core = 1.0 - sstep(0.0, 0.52, rho);
    float bloom = 1.0 - sstep(0.08, 1.0, rho);
    opacity = core * 0.65 + bloom * bloom * 0.35;
  } else if (kind < 2.5) {
    float scallop = sin(dot(uv, vec2(9.1, 6.3)) + seed) * 0.018;
    opacity = 1.0 - sstep(0.012, vStyle.z, abs(rho - 0.83 + scallop));
  } else {
    float x = 1.0 - sstep(0.06, 1.0, abs(uv.x));
    float y = 1.0 - sstep(0.06, 1.0, abs(uv.y));
    opacity = x * y * y;
  }
  float alpha = clamp(vColor.a * opacity, 0.0, 1.0);
  outColor = vec4(vColor.rgb * alpha, alpha);
}`;

// A HUD span: corners (x0, y0, x1, y1) in clip space and an RGBA colour, one instance each.
export const HUD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 corners;
layout(location = 1) in vec4 color;
flat out vec4 vColor;
const int cornerOf[6] = int[6](0, 1, 2, 2, 1, 3);
void main() {
  int k = cornerOf[gl_VertexID];
  gl_Position = vec4((k & 1) != 0 ? corners.z : corners.x, (k & 2) != 0 ? corners.w : corners.y, 0.0, 1.0);
  vColor = color;
}`;

export const HUD_FS = `#version 300 es
precision highp float;
flat in vec4 vColor;
out vec4 outColor;
void main() { outColor = vColor; }`;


// r251: the new look (Mosaic-Rendering-Compiler/arena_scene.hlsl says the same in HLSL). The
// numbers of `sun`, `sky`, `look` and `model` are chads-light.hlir's.
export const SCENE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec3 nextPosition;
layout(location = 5) in vec3 nextNormal;
uniform vec4 clip[4];
uniform vec4 actorYaw;
uniform vec4 model[3];
out vec3 vNormal;
out vec2 vUv;
out vec4 vColor;
out float vDistance;
out vec3 vWorld;
void main() {
  vec4 p = vec4(mix(position, nextPosition, actorYaw.z), 1.0);
  vec3 n = mix(normal, nextNormal, actorYaw.z);
  vec4 c = vec4(dot(clip[0], p), dot(clip[1], p), dot(clip[2], p), dot(clip[3], p));
  vWorld = vec3(dot(model[0], p), dot(model[1], p), dot(model[2], p));
  vNormal = vec3(actorYaw.x * n.x + actorYaw.y * n.z, n.y, actorYaw.x * n.z - actorYaw.y * n.x);
  vUv = uv;
  vColor = color;
  vDistance = c.w;
  gl_Position = vec4(c.x, c.y, 2.0 * c.z - c.w, c.w);
}`;

export const SCENE_FS = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
uniform sampler2D albedo;
uniform sampler2DShadow shadowMap;
uniform vec4 sun[3];
uniform vec4 look[6];
uniform vec4 part;         // 1 the map itself, 1 soft shadows, a texel of the shadow map, 0
in vec3 vNormal;
in vec2 vUv;
in vec4 vColor;
in float vDistance;
in vec3 vWorld;
out vec4 outColor;
float speck(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
float grain(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(speck(i), speck(i + vec2(1.0, 0.0)), f.x), mix(speck(i + vec2(0.0, 1.0)), speck(i + vec2(1.0, 1.0)), f.x), f.y);
}
float sunlight(vec3 at) {
  vec3 s = vec3(dot(sun[0], vec4(at, 1.0)), dot(sun[1], vec4(at, 1.0)), dot(sun[2], vec4(at, 1.0)));
  vec2 edge = smoothstep(0.86, 0.98, abs(s.xy));
  float away = max(edge.x, edge.y);
  if (away >= 1.0 || s.z >= 1.0) return 1.0;
  vec3 q = vec3(s.xy * 0.5 + 0.5, s.z - 0.0009);
  float lit = 0.0;
  if (part.y > 0.5) {
    for (int i = -1; i <= 1; ++i) for (int j = -1; j <= 1; ++j) lit += texture(shadowMap, vec3(q.xy + vec2(i, j) * part.z, q.z));
    lit /= 9.0;
  } else lit = texture(shadowMap, q);
  return mix(lit, 1.0, away);
}
void main() {
  vec3 base = vColor.rgb * texture(albedo, vUv).rgb;
  vec3 n = vNormal * inversesqrt(max(dot(vNormal, vNormal), 1e-16));
  vec2 flatWay = abs(n.y) > 0.6 ? vec2(1.0, 0.0) : normalize(vec2(-n.z, n.x) + vec2(1e-5, 0.0));
  vec2 q = abs(n.y) > 0.6 ? vWorld.xz : vec2(dot(vWorld.xz, flatWay), vWorld.y);
  vec2 wide = fwidth(q);
  vec3 color = base;
  if (vColor.a <= 0.5) {
    if (part.x > 0.5) {
      float near = 1.0 / (1.0 + vDistance * 0.02);
      float g = grain(q * 0.35) * 0.5 + grain(q * 1.7) * 0.3 + mix(0.5, grain(q * 7.0), near) * 0.2;
      base *= 1.0 + (g - 0.5) * look[3].w * mix(0.5, 1.0, near);
      // slabs, but not on grass (greener than red and blue) nor on slopes
      float grass = smoothstep(0.0, 0.02, base.g - max(base.r, base.b));
      float level = max(smoothstep(0.985, 0.999, abs(n.y)), 1.0 - smoothstep(0.1, 0.3, abs(n.y)));
      vec2 to = 2.0 - abs(fract(q * 0.25) - 0.5) * 4.0;
      float line = 1.0 - smoothstep(0.0, 1.0, min(to.x / (wide.x + 0.03), to.y / (wide.y + 0.03)));
      base *= 1.0 - look[4].w * line * near * level * (1.0 - grass);
    }
    float facing = max(dot(n, look[0].xyz), 0.0);
    float lit = facing > 0.0 ? sunlight(vWorld + n * 0.07) : 0.0;
    color = base * (mix(look[3].xyz, look[2].xyz, n.y * 0.5 + 0.5) + look[1].xyz * facing * lit);
  }
  float far = max(vDistance - look[1].w, 0.0) / look[2].w;
  float haze = look[0].w * (1.0 - exp(-far * far)) * (part.x > 0.5 ? 1.0 : 0.4);
  outColor = vec4(mix(color, look[4].xyz, vColor.a > 0.5 ? haze * 0.4 : haze), 1.0);
}`;

export const SHADOW_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 position;
layout(location = 3) in vec4 color;
layout(location = 4) in vec3 nextPosition;
uniform vec4 actorYaw;
uniform vec4 model[3];
uniform vec4 sun[3];
void main() {
  if (color.a > 0.5) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }      // what glows casts no shadow
  vec4 p = vec4(mix(position, nextPosition, actorYaw.z), 1.0);
  vec4 w = vec4(dot(model[0], p), dot(model[1], p), dot(model[2], p), 1.0);
  gl_Position = vec4(dot(sun[0], w), dot(sun[1], w), 2.0 * clamp(dot(sun[2], w), 0.0, 1.0) - 1.0, 1.0);
}`;

export const SHADOW_FS = `#version 300 es
precision highp float;
void main() {}`;

export const SKY_VS = `#version 300 es
precision highp float;
uniform vec4 sky[3];
out vec3 vWay;
void main() {
  vec2 at = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vWay = vec3(dot(sky[0].xyz, vec3(at, 1.0)), dot(sky[1].xyz, vec3(at, 1.0)), dot(sky[2].xyz, vec3(at, 1.0)));
  gl_Position = vec4(at, 0.0, 1.0);
}`;

export const SKY_FS = `#version 300 es
precision highp float;
uniform vec4 look[6];
in vec3 vWay;
out vec4 outColor;
void main() {
  vec3 way = normalize(vWay);
  vec3 color = mix(look[4].xyz, look[5].xyz, pow(max(way.y, 0.0), 0.55));
  float s = max(dot(way, look[0].xyz), 0.0);
  outColor = vec4(color + vec3(1.0, 0.85, 0.6) * (pow(s, 900.0) * 1.4 + pow(s, 24.0) * 0.14), 1.0);
}`;
