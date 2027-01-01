// SPDX-License-Identifier: Apache-2.0
// Shared model-space entry, exit and crop planes for scalar volumes.
export const volumeVertex = /* glsl */ `
varying vec3 vExit, vView, vRay;
void main() {
  vExit = position + 0.5;
  vec4 p = modelViewMatrix * vec4(position, 1.);
  vView = p.xyz;
  vRay = inverse(mat3(modelViewMatrix)) * (isOrthographic ? vec3(0.,0.,-1.) : vView);
  gl_Position = projectionMatrix * p;
}`;

export const volumeRay = /* glsl */ `
uniform highp sampler3D voxels;
uniform vec3 pitch;
varying vec3 vExit, vView, vRay;
#if NUM_CLIPPING_PLANES > 0
  uniform vec4 clippingPlanes[NUM_CLIPPING_PLANES];
#endif

void main() {
  // Work back from the box exit to the first visible cell. Times are signed
  // distances from the exit, measured in units of the smallest cell pitch.
  vec3 size = vec3(textureSize(voxels, 0));
  vec3 exitCell = clamp(vExit, 0., 1.) * size;
  vec3 ray = vRay * size;
  float unit = min(pitch.x, min(pitch.y, pitch.z));
  float cameraDistance = length(ray * pitch) / unit;
  vec3 stepDir = ray / cameraDistance;
  vec3 forward = step(vec3(0.), stepDir);
  vec3 delta = 1. / max(abs(stepDir), vec3(1e-9));
  vec3 span = mix(size - exitCell, exitCell, forward) * delta;
  float start = -min(min(span.x, span.y), span.z);
  if (!isOrthographic) start = max(start, -cameraDistance);
  float end = 0.;
  #if NUM_CLIPPING_PLANES > 0
    vec3 viewDir = isOrthographic ? vec3(0., 0., -unit) : normalize(vView) * unit;
    for (int i = 0; i < NUM_CLIPPING_PLANES; i++) {
      vec4 plane = clippingPlanes[i];
      float d = dot(plane.xyz, vView) + plane.w;
      float slope = dot(plane.xyz, viewDir);
      if (slope > 0.) start = max(start, -d / slope);
      else if (slope < 0.) end = min(end, -d / slope);
      else if (d < 0.) discard;
    }
  #endif
  if (start >= end) discard;

`;
