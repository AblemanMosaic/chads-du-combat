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
