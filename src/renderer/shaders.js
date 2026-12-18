import { LUMA_709, primariesMatrix } from '../color/pipeline.js';

const rowMajor = primariesMatrix('rec709', 'rec2020');
const MATRIX_709_2020 = [0, 3, 6, 1, 4, 7, 2, 5, 8].map((index) => rowMajor[index].toFixed(10)).join(', ');

export const VERTEX_SHADER_SOURCE = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  // Flip Y for standard image orientation
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_image;
uniform int u_filter_alpha;
uniform int u_zero_alpha_emission;
uniform float u_zoom;
uniform vec2 u_pan;
uniform float u_image_aspect;
uniform float u_canvas_aspect;

// Tone mapping uniforms
uniform float u_exposure;
uniform float u_gamma;
uniform float u_contrast;
uniform float u_sdr_boost;
uniform int u_tone_mapper; // 0=Linear, 1=Reinhard, 2=ACES, 3=Hable, 4=Lottes, 5=Uchimura
uniform float u_tone_map_white;

uniform float u_split_x; // 0 = full result, 1 = clamped SDR

// Native HDR uniforms
uniform int u_native_hdr; // 0 = standard SDR, 1 = native Rec2100 PQ
uniform float u_sdr_white; // SDR Reference White in nits (e.g., 200)
uniform float u_input_white; // linear input unit in nits (80 for scRGB, SDR white otherwise)

// Smart SDR-to-HDR upmix
uniform int u_smart_upmix; // 0 = simple boost, 1 = smart upmix curve

// Color Grading uniforms
uniform float u_saturation;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_temp;
uniform float u_tint;

// GLSL matrices are column-major.
const mat3 RGB709to2020 = mat3(${MATRIX_709_2020});
const vec3 LUMA = vec3(${LUMA_709.join(', ')});

// PQ Constants (SMPTE ST 2084)
const float m1 = 0.1593017578125;
const float m2 = 78.84375;
const float c1 = 0.8359375;
const float c2 = 18.8515625;
const float c3 = 18.6875;

vec3 linearToPQ(vec3 linearColor) {
  vec3 cp = pow(clamp(linearColor, 0.0, 10000.0) / 10000.0, vec3(m1));
  return pow((c1 + c2 * cp) / (1.0 + c3 * cp), vec3(m2));
}

vec3 linearToSRGB(vec3 linearColor) {
  vec3 x = max(linearColor, vec3(0.0));
  vec3 lo = 12.92 * x;
  vec3 hi = 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, lessThanEqual(x, vec3(0.0031308)));
}

vec3 encodeSDR(vec3 linearColor) {
  vec3 encoded = linearToSRGB(linearColor);
  return pow(max(encoded, vec3(0.0)), vec3(2.2 / max(u_gamma, 0.01)));
}

// Tone Mapping Operators
vec3 Reinhard(vec3 color, float white) {
  return color * (vec3(1.0) + color / (white * white)) / (color + vec3(1.0));
}

vec3 ACESFilm(vec3 x, float white) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  vec3 rawAces = clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);

  vec3 w = vec3(white);
  vec3 whiteAces = clamp((w * (a * w + b)) / (w * (c * w + d) + e), 0.0, 1.0);
  return rawAces / whiteAces;
}

vec3 HableOperator(vec3 x) {
  float A = 0.15;
  float B = 0.50;
  float C = 0.10;
  float D = 0.20;
  float E = 0.02;
  float F = 0.30;
  return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
}

vec3 Hable(vec3 color, float white) {
  return HableOperator(color) / HableOperator(vec3(white));
}

vec3 Lottes(vec3 x, float white) {
  float a = 1.6;
  float d = 0.977;
  float hdrMax = white;
  float midIn = 0.18;
  float midOut = 0.267;

  float denom = pow(hdrMax, a * d) * midOut - pow(midIn, a * d) * midOut;
  denom = max(denom, 1e-5);

  float b = (-pow(midIn, a) + pow(hdrMax, a) * midOut) / ((pow(hdrMax, a * d) - pow(midIn, a * d)) * midOut);
  float c = (pow(hdrMax, a * d) * pow(midIn, a) - pow(hdrMax, a) * pow(midIn, a * d) * midOut) / denom;

  vec3 z = pow(max(x, vec3(0.0)), vec3(a));
  vec3 mapped = z / (pow(z, vec3(d)) * b + vec3(c));
  return clamp(mapped, 0.0, 1.0);
}

vec3 UchimuraOperator(vec3 x, float P, float a, float m, float l, float c, float b) {
  float l0 = ((P - m) * l) / a;
  float S0 = m + l0;
  float S1 = m + a * l0;
  float C2 = (a * P) / (P - S1);
  float CP = -C2 / P;

  vec3 w0 = 1.0 - smoothstep(0.0, m, x);
  vec3 w2 = step(vec3(m + l0), x);
  vec3 w1 = 1.0 - w0 - w2;

  vec3 T = m * pow(max(x / m, vec3(0.0)), vec3(c)) + b;
  vec3 S = P - (P - S1) * exp(CP * (x - S0));
  vec3 L = m + a * (x - m);

  return T * w0 + L * w1 + S * w2;
}

vec3 Uchimura(vec3 color, float white) {
  // Scale input so that 'white' maps to 5.0 (shoulder saturation point)
  vec3 scaledColor = color * (5.0 / white);
  return UchimuraOperator(scaledColor, 1.0, 1.0, 0.22, 0.4, 1.33, 0.0);
}

vec3 computeSDR(vec3 rawColor) {
  vec3 color = clamp(rawColor, 0.0, 1.0);
  return u_native_hdr == 1 ? color * u_sdr_white : color;
}

// Compute processed HDR path with grading and upmixing
vec3 computeResult(vec3 rawColor) {
  // 1. Smart SDR-to-HDR upmix or linear boost
  vec3 color = rawColor;
  if (u_smart_upmix == 1) {
    float L = dot(color, LUMA);
    if (L > 0.0) {
      float th = 0.75;
      float L_new = L;
      if (L > th) {
        float t = (L - th) / (1.0 - th);
        L_new = th + (L - th) * (1.0 + (u_sdr_boost - 1.0) * t);
      }
      color = color * (L_new / L);
    }
  } else {
    color = color * u_sdr_boost;
  }

  // 2. Exposure Offset (stops)
  color = color * pow(2.0, u_exposure);

  // 3. Color Grading (Temp, Tint, Shadows, Highlights, Saturation)
  color.r += u_temp * 0.12 - u_tint * 0.06;
  color.g += u_tint * 0.12;
  color.b += -u_temp * 0.12 - u_tint * 0.06;

  float L_grad = dot(color, LUMA);
  float shadowMask = pow(1.0 - clamp(L_grad, 0.0, 1.0), 2.0);
  float highlightMask = pow(clamp(L_grad, 0.0, 1.0), 2.0);
  color += color * u_shadows * shadowMask;
  color += color * u_highlights * highlightMask;

  float L_sat = dot(color, LUMA);
  color = mix(vec3(L_sat), color, u_saturation);

  float whiteVal = max(0.01, u_tone_map_white);
  // 4. Tone Mapping & Color Space encoding
  if (u_native_hdr == 1) {
    return color * u_input_white;
  } else {
    // SDR output cannot encode negative linear Rec.709 components.
    color = max(color, 0.0);
    vec3 mapped;
    if (u_tone_mapper == 1) {
      mapped = Reinhard(color, whiteVal);
    } else if (u_tone_mapper == 2) {
      mapped = ACESFilm(color, whiteVal);
    } else if (u_tone_mapper == 3) {
      mapped = Hable(color, whiteVal);
    } else if (u_tone_mapper == 4) {
      mapped = Lottes(color, whiteVal);
    } else if (u_tone_mapper == 5) {
      mapped = Uchimura(color, whiteVal);
    } else {
      mapped = clamp(color, 0.0, 1.0);
    }

    mapped = clamp(mapped, 0.0, 1.0);
    if (u_contrast != 1.0) {
      mapped = pow(mapped, vec3(u_contrast));
    }

    return mapped;
  }
}

vec3 checkerboard() {
  vec2 grid = floor(gl_FragCoord.xy / 16.0);
  return mix(vec3(0.08, 0.08, 0.1), vec3(0.13, 0.13, 0.17), mod(grid.x + grid.y, 2.0));
}

vec3 srgbToLinear(vec3 color) {
  return mix(pow((color + 0.055) / 1.055, vec3(2.4)), color / 12.92, lessThanEqual(color, vec3(0.04045)));
}

vec4 premultipliedTexel(ivec2 position, ivec2 maxPosition) {
  vec4 pixel = texelFetch(u_image, clamp(position, ivec2(0), maxPosition), 0);
  if (pixel.a != 0.0 || u_zero_alpha_emission == 0) pixel.rgb *= pixel.a;
  return pixel;
}

vec4 sampleImage(vec2 uv) {
  if (u_filter_alpha == 0) return texture(u_image, uv);
  ivec2 size = textureSize(u_image, 0);
  vec2 p = uv * vec2(size) - 0.5;
  ivec2 origin = ivec2(floor(p));
  vec2 t = fract(p);
  vec4 upper = mix(premultipliedTexel(origin, size - 1), premultipliedTexel(origin + ivec2(1, 0), size - 1), t.x);
  vec4 lower = mix(premultipliedTexel(origin + ivec2(0, 1), size - 1), premultipliedTexel(origin + ivec2(1), size - 1), t.x);
  vec4 result = mix(upper, lower, t.y);
  if (result.a > 0.0) result.rgb /= result.a;
  return result;
}

void main() {
  // 1. Calculate texture coordinates with aspect ratio correction and pan/zoom
  // Scale factor to fit image inside canvas viewport
  vec2 aspect_scale = vec2(1.0);
  if (u_canvas_aspect > u_image_aspect) {
    aspect_scale.x = u_image_aspect / u_canvas_aspect;
  } else {
    aspect_scale.y = u_canvas_aspect / u_image_aspect;
  }

  // Adjust center-oriented coordinates
  vec2 uv = (v_uv - vec2(0.5)) / aspect_scale;
  uv = uv / u_zoom + vec2(0.5) - u_pan;

  if (u_split_x > 0.0 && u_split_x < 1.0 && abs(v_uv.x - u_split_x) < fwidth(v_uv.x)) {
    vec3 divider = vec3(1.0, 0.96, 0.9);
    if (u_native_hdr == 1) divider = linearToPQ(RGB709to2020 * (srgbToLinear(divider) * u_sdr_white));
    fragColor = vec4(divider, 1.0);
    return;
  }

  // Keep the transparency grid inside the image.
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    vec3 background = vec3(0.06, 0.064, 0.072);
    if (u_native_hdr == 1) background = linearToPQ(RGB709to2020 * (srgbToLinear(background) * u_sdr_white));
    fragColor = vec4(background, 1.0);
    return;
  }

  // 3. Sample float pixel
  vec4 texel = sampleImage(uv);
  vec3 rawColor = texel.rgb;

  bool referenceSide = v_uv.x < u_split_x;
  vec3 processedColor = referenceSide ? computeSDR(rawColor) : computeResult(rawColor);

  // Composite straight alpha in linear light. EXR can carry additive color
  // at zero alpha, which is kept separate from ordinary transparent pixels.
  vec3 background = srgbToLinear(checkerboard());
  float weight = texel.a;
  if (u_zero_alpha_emission == 1 && texel.a == 0.0 && any(notEqual(rawColor, vec3(0.0)))) weight = 1.0;
  if (u_native_hdr == 1) {
    vec3 outputNits = processedColor * weight + background * (1.0 - texel.a) * u_sdr_white;
    fragColor = vec4(linearToPQ(RGB709to2020 * outputNits), 1.0);
  } else {
    vec3 combined = processedColor * weight + background * (1.0 - texel.a);
    vec3 encoded = referenceSide ? linearToSRGB(combined) : encodeSDR(combined);
    fragColor = vec4(weight == 0.0 ? checkerboard() : encoded, 1.0);
  }
}
`;
