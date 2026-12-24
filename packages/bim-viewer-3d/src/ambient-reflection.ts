// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";

/**
 * Metals show nothing but what they reflect, and three.js lets them reflect
 * only an environment picture. A view drawn without one (draft quality, a
 * computer without a graphics card) showed them black. Such a view has a second
 * sky light standing in for the picture (`SceneLightingController`), and where
 * there is one, metals reflect the sky lights: a few sums per pixel. A scene
 * with one sky light, or with the picture, compiles exactly as three.js ships.
 */
const REFLECT_SKY_LIGHT = /* glsl */ `
#if ! defined( USE_ENVMAP ) && defined( STANDARD ) && defined( RE_IndirectSpecular ) && ( NUM_HEMI_LIGHTS > 1 )

	vec3 skyLightDir = normalize( mix( reflect( - geometryViewDir, geometryNormal ), geometryNormal, material.roughness * material.roughness ) );
	vec3 skyLightSeen = ambientLightColor;

	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {

		skyLightSeen += getHemisphereLightIrradiance( hemisphereLights[ i ], skyLightDir );

	}
	#pragma unroll_loop_end

	radiance += material.metalness * skyLightSeen * RECIPROCAL_PI;

#endif
`;

/** Teach three.js's standard materials to reflect a stand-in for the environment picture. Safe to call again; call it before anything is drawn. */
export function reflectSkyLight(): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  const maps = chunks.lights_fragment_maps;
  if (maps && !maps.includes("skyLightSeen")) chunks.lights_fragment_maps = maps + REFLECT_SKY_LIGHT;
}
