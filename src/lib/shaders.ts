export const vertex = `#version 300 es
out vec2 vUv;

void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

const framing = `
uniform vec2 uImageScale;
uniform vec2 uBounds;

vec2 sourceUv(vec2 uv) {
  return clamp((uv - 0.5) * uImageScale + 0.5, 0.0, 1.0);
}

vec2 contentUv(vec2 uv) {
  return clamp(uv, uBounds, 1.0 - uBounds);
}
`;

export const blur = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uInput;
uniform vec2 uStep;
uniform float uSigma;
uniform bool uHorizontal;
${framing}

vec4 sampleAt(vec2 uv) {
  vec2 point = contentUv(uv);
  return texture(uInput, uHorizontal ? sourceUv(point) : point);
}

void main() {
  vec4 color = sampleAt(vUv);
  float total = 1.0;
  float invVariance = 0.5 / (uSigma * uSigma);
  for (int tap = 1; tap <= 8; ++tap) {
    float distance = float(tap);
    float weight = exp(-distance * distance * invVariance);
    vec2 offset = uStep * distance;
    color += (sampleAt(vUv - offset) + sampleAt(vUv + offset)) * weight;
    total += 2.0 * weight;
  }
  outColor = color / total;
}
`;

export const composite = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform sampler2D uSoft;
uniform bool uBlurred;
uniform float uIntensity;
uniform float uFringe;
uniform vec3 uTone;
uniform float uIridescence;
uniform float uSpatialScale;
uniform float uPhase;
uniform vec2 uAspect;
${framing}

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash(uvec3 p) {
  p = p * 1664525u + 1013904223u;
  p.x += p.y * p.z;
  p.y += p.z * p.x;
  p.z += p.x * p.y;
  p ^= p >> 16u;
  return float(p.x ^ p.y ^ p.z) / 4294967295.0;
}

float field(vec3 q) {
  vec3 cell = floor(q);
  uvec3 i = uvec3(ivec3(cell));
  vec3 f = fract(q);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 row0 = vec2(
    mix(hash(i), hash(i + uvec3(1, 0, 0)), f.x),
    mix(hash(i + uvec3(0, 1, 0)), hash(i + uvec3(1, 1, 0)), f.x)
  );
  vec2 row1 = vec2(
    mix(hash(i + uvec3(0, 0, 1)), hash(i + uvec3(1, 0, 1)), f.x),
    mix(hash(i + uvec3(0, 1, 1)), hash(i + uvec3(1, 1, 1)), f.x)
  );
  return mix(mix(row0.x, row0.y, f.y), mix(row1.x, row1.y, f.y), f.z);
}

vec3 iridescentColor(vec2 uv, float y) {
  vec2 p = (uv - 0.5) * uAspect * uSpatialScale + vec2(9.1, 17.3);
  float t = uPhase * 1.45;
  vec2 w = vec2(field(vec3(p * 2.6, 12.4 + t * 0.21)),
                field(vec3(p * 2.35 + 13.1, 28.2 + t * 0.18))) - 0.5;
  vec2 q = p + w * 0.53 + vec2(t * 0.038, -t * 0.024);
  float broad = field(vec3(q * 1.9, t * 0.16 + 3.3));
  float detail = field(vec3(q * 4.8 + 1.7, t * 0.22 + 9.1));
  float shape = broad * 0.78 + detail * 0.22;
  float envelope = smoothstep(0.38, 0.70, shape);
  float hue = field(vec3(q * 5.2, t * 0.23 + 40.3)) * 0.83
            + field(vec3(q * 10.3, t * 0.26 + 6.1)) * 0.17;

  vec3 teal = vec3(-0.32, 0.14, 0.49);
  vec3 indigo = vec3(-0.14, -0.04, 0.94);
  vec3 violet = vec3(0.19, -0.14, 1.0);
  vec3 magenta = vec3(0.55, -0.23, 0.74);
  vec3 offset = mix(teal, indigo, smoothstep(0.17, 0.41, hue));
  offset = mix(offset, violet, smoothstep(0.36, 0.71, hue));
  offset = mix(offset, magenta, smoothstep(0.59, 0.86, hue));
  offset -= dot(offset, LUMA);
  float distanceFromMidtone = (y - 0.28) / 0.28;
  float midtones = mix(0.36, 1.0, exp(-distanceFromMidtone * distanceFromMidtone));
  float shadowMask = mix(0.24, 1.0, smoothstep(0.07, 0.24, y));
  return offset * (uIridescence * envelope * midtones * shadowMask);
}

vec3 straightColor(vec4 color, vec3 fallback) {
  return color.a > 0.0001 ? color.rgb / color.a : fallback;
}

vec4 softened(vec2 uv) {
  uv = contentUv(uv);
  return uBlurred ? texture(uSoft, uv) : textureLod(uSource, sourceUv(uv), 0.0);
}

vec3 addChroma(vec3 base, vec3 delta) {
  vec3 range = mix(base, 1.0 - base, step(vec3(0.0), delta));
  vec3 limit = range / max(abs(delta), vec3(0.000001));
  return base + delta * clamp(min(limit.x, min(limit.y, limit.z)), 0.0, 1.0);
}

void main() {
  if (any(lessThan(vUv, uBounds)) || any(greaterThan(vUv, 1.0 - uBounds))) {
    outColor = vec4(0.0);
    return;
  }
  vec4 original = textureLod(uSource, sourceUv(vUv), 0.0);
  if (uIntensity <= 0.0 || original.a <= 0.0) {
    outColor = original;
    return;
  }

  vec3 rgb = straightColor(softened(vUv), original.rgb / original.a);
  if (uFringe > 0.0) {
    rgb.r = straightColor(softened(vUv - vec2(uFringe * 0.75, 0.0)), rgb).r;
    rgb.gb = straightColor(softened(vUv + vec2(uFringe * 0.25, 0.0)), rgb).gb;
  }
  float y = dot(rgb, LUMA);
  rgb = clamp(mix(vec3(y), rgb, uTone.z) * uTone.x + uTone.y, 0.0, 1.0);
  if (uIridescence > 0.0) {
    rgb = addChroma(rgb, iridescentColor(vUv, dot(rgb, LUMA)));
  }
  outColor = vec4(rgb * original.a, original.a);
}
`;
