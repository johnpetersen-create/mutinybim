// SPDX-License-Identifier: Apache-2.0
/**
 * Gives every lit surface the even light of the room it is in, in place of the
 * one even light of the whole scene, and less of it where something covers the
 * floor. three.js already hands each lit material
 * one picture and three vectors for a grid of light it keeps in the scene. What
 * is in them here is ours (`RoomMap`), and so are the lines that read it.
 */
import * as THREE from "three";
import { CELL_M, FOOT_M, HEAD_M } from "./room-cover";
import { EDGE_BEFORE_M, EDGE_HIGH_STEP_M, EDGE_REACH_STEP_M, EDGE_ROW, EDGE_STEP_M, EDGE_TEXELS, HEIGHT_STEP_M, MAP_HEIGHT, MAP_WIDTH, MOST_EDGES_OF_ROOM, ROOM_TEXELS, SIDE, TABLE_ROW, type RoomMap } from "./room-map";

/** Looked up this far out from a surface, metres. */
const OUT_M = 0.15;

const f = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

const READ = /* glsl */ `
#if NUM_LIGHT_PROBE_GRIDS > 0

uniform highp sampler2D probesSH[ NUM_LIGHT_PROBE_GRIDS ];
// The first cell of the map and the height storeys are looked up from.
uniform vec3 probesMin[ NUM_LIGHT_PROBE_GRIDS ];
// x: 1 while rooms have a light of their own. y: how much of the surroundings' light and reflections stays in them. z: 1 while they can differ in light.
uniform vec3 probesMax[ NUM_LIGHT_PROBE_GRIDS ];
uniform vec3 probesResolution[ NUM_LIGHT_PROBE_GRIDS ];

// three.js asks these for grids of its own.
bool isInsideLightProbeGrid( vec3 worldPos, vec3 worldNormal, vec3 lo, vec3 hi, vec3 res ) { return false; }
vec3 getLightProbeGridIrradiance( highp sampler2D sh, vec3 lo, vec3 hi, vec3 res, vec3 worldPos, vec3 worldNormal ) { return vec3( 0.0 ); }

vec3 roomLightOf( const in vec4 texel ) {
	return texel.rgb * exp2( floor( texel.a * 255.0 + 0.5 ) - 128.0 );
}

// How much of a room's light reaches a place this high over its floor, by one cell of the map.
float coverIn( const in vec4 texel, const in float high ) {
	float reach = floor( texel.a * 255.0 + 0.5 ) * 0.01;
	// Something right over the cell covers all that is under it. What stands beside it covers less the higher it is.
	return reach > ${f(FOOT_M + 0.005)} ? ( high < reach ? texel.b : 1.0 ) : mix( texel.b, 1.0, saturate( high / ${f(FOOT_M)} ) );
}

// Where the light of the room at this place is in the picture, x -1 for none. And how much of any light in the room gets there.
ivec2 roomAt( const in vec3 surface, const in vec3 facing, out float open ) {
	open = 1.0;
	// Past the surface: at half a wall it would be the wrong room.
	vec3 at = surface + facing * ${f(OUT_M)};
	vec2 place = at.xz / ${f(CELL_M)} - probesMin[ 0 ].xz;
	ivec2 cell = ivec2( floor( place ) );
	int high = int( floor( ( at.y - probesMin[ 0 ].y ) / ${f(HEIGHT_STEP_M)} ) );
	if ( cell.x < 0 || cell.y < 0 || cell.x >= ${SIDE} || cell.y >= ${SIDE} || high < 0 || high >= ${MAP_WIDTH} ) return ivec2( - 1 );
	int storey = int( texelFetch( probesSH[ 0 ], ivec2( high, ${TABLE_ROW} ), 0 ).r * 255.0 + 0.5 ) - 1;
	if ( storey < 0 ) return ivec2( - 1 );
	ivec2 corner = ivec2( storey % ${MAP_WIDTH / SIDE}, storey / ${MAP_WIDTH / SIDE} ) * ${SIDE};
	vec2 id = floor( texelFetch( probesSH[ 0 ], cell + corner, 0 ).rg * 255.0 + 0.5 );
	int room = int( id.x + id.y * 256.0 );
	if ( room == 0 ) return ivec2( - 1 );
	ivec2 row = ivec2( ( room * ${ROOM_TEXELS} ) % ${MAP_WIDTH}, ${TABLE_ROW + 1} + ( room * ${ROOM_TEXELS} ) / ${MAP_WIDTH} );
	// What faces up is in the room only up to its ceiling: over that it is a roof.
	vec4 reach = floor( texelFetch( probesSH[ 0 ], row + ivec2( 2, 0 ), 0 ) * 255.0 + 0.5 );
	vec2 top = facing.y > 0.5 ? reach.rg : reach.ba;
	if ( ( at.y - probesMin[ 0 ].y ) * 100.0 >= top.x + top.y * 256.0 ) return ivec2( - 1 );
	vec2 ground = floor( texelFetch( probesSH[ 0 ], row + ivec2( 3, 0 ), 0 ).rg * 255.0 + 0.5 );
	// A hair off the surface, so a thin top isn't under itself.
	float over = max( 0.0, surface.y + facing.y * 0.02 - probesMin[ 0 ].y - ( ground.x + ground.y * 256.0 ) * 0.01 );
	if ( over < ${f(HEAD_M)} ) {
		// Between the four cells round it, leaving out those of other rooms.
		vec2 first = floor( place - 0.5 ), part = place - 0.5 - first;
		float sum = 0.0, weights = 0.0;
		for ( int i = 0; i < 4; i ++ ) {
			ivec2 next = ivec2( i & 1, i >> 1 );
			vec4 texel = texelFetch( probesSH[ 0 ], clamp( ivec2( first ) + next, ivec2( 0 ), ivec2( ${SIDE - 1} ) ) + corner, 0 );
			vec2 share = mix( 1.0 - part, part, vec2( next ) );
			float weight = share.x * share.y * ( floor( texel.rg * 255.0 + 0.5 ) == id ? 1.0 : 0.0 );
			sum += weight * coverIn( texel, over );
			weights += weight;
		}
		if ( weights > 0.0 ) open = sum / weights;
	}
	return row;
}

ivec4 edgeTexel( const in int at ) {
	return ivec4( texelFetch( probesSH[ 0 ], ivec2( at % ${MAP_WIDTH}, ${EDGE_ROW} + at / ${MAP_WIDTH} ), 0 ) * 255.0 + 0.5 );
}

// Near where a room is open to another, its light goes over to what both have on the line between them.
void meetRooms( const in vec3 surface, const in vec3 facing, const in ivec2 row, inout vec3 above, inout vec3 below ) {
	ivec4 ground = ivec4( texelFetch( probesSH[ 0 ], row + ivec2( 3, 0 ), 0 ) * 255.0 + 0.5 );
	int count = min( ground.a >> 4, ${MOST_EDGES_OF_ROOM} );
	if ( count == 0 ) return;
	int first = ( ground.b + ( ground.a & 15 ) * 256 ) * ${EDGE_TEXELS};
	vec3 at = surface + facing * ${f(OUT_M)};
	at.xz -= probesMin[ 0 ].xz * ${f(CELL_M)};
	at.y -= probesMin[ 0 ].y + float( ground.r + ground.g * 256 ) * 0.01;
	float sum = 1.0;
	for ( int i = 0; i < count; i ++ ) {
		int edge = first + i * ${EDGE_TEXELS};
		ivec4 one = edgeTexel( edge ), two = edgeTexel( edge + 1 ), high = edgeTexel( edge + 2 );
		if ( high.b == 0 ) continue;
		vec2 from = vec2( one.rb + one.ga * 256 ) * ${f(EDGE_STEP_M)} - ${f(EDGE_BEFORE_M)}, to = vec2( two.rb + two.ga * 256 ) * ${f(EDGE_STEP_M)} - ${f(EDGE_BEFORE_M)};
		vec2 run = to - from, off = at.xz - from;
		off -= run * saturate( dot( off, run ) / max( dot( run, run ), 1e-4 ) );
		float past = max( max( float( high.r ) * ${f(EDGE_HIGH_STEP_M)} - at.y, at.y - float( high.g ) * ${f(EDGE_HIGH_STEP_M)} ), 0.0 );
		float near = saturate( 1.0 - length( vec3( off, past ) ) / ( float( high.b ) * ${f(EDGE_REACH_STEP_M)} ) );
		if ( near == 0.0 ) continue;
		near *= near;
		// On the line itself it is all there is, so both rooms are alike there, whatever else is near.
		float share = near / max( 1.0 - near, 1e-4 );
		above += share * roomLightOf( texelFetch( probesSH[ 0 ], ivec2( ( edge + 3 ) % ${MAP_WIDTH}, ${EDGE_ROW} + ( edge + 3 ) / ${MAP_WIDTH} ), 0 ) );
		below += share * roomLightOf( texelFetch( probesSH[ 0 ], ivec2( ( edge + 4 ) % ${MAP_WIDTH}, ${EDGE_ROW} + ( edge + 4 ) / ${MAP_WIDTH} ), 0 ) );
		sum += share;
	}
	above /= sum;
	below /= sum;
}

#endif
`;

/** Before the lights: which room it is in, for those that throw no shadow and for the even light. */
const FIND = /* glsl */ `
float roomOpen = 1.0;
ivec2 roomRow = ivec2( - 1 );
vec3 roomPlace, roomFacing;
#if NUM_LIGHT_PROBE_GRIDS > 0
if ( probesMax[ 0 ].x > 0.0 ) {
	roomPlace = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
	roomFacing = transformNormalByInverseViewMatrix( nonPerturbedNormal, viewMatrix );
	roomRow = roomAt( roomPlace, roomFacing, roomOpen );
}
#endif
`;

/** A lamp that throws no shadow shines under a table as well. */
const COVER = /* glsl */ `
		#if ! defined( USE_SHADOWMAP ) || UNROLLED_LOOP_INDEX >= NUM_SPOT_LIGHT_SHADOWS
		directLight.color *= roomOpen;
		#endif
`;

/** Takes the place of the even light, never on top of it. Metal mirrors its room, where it would mirror the sky. */
const USE = /* glsl */ `
#if defined( RE_IndirectDiffuse ) && NUM_LIGHT_PROBE_GRIDS > 0
if ( roomRow.x >= 0 ) {
	vec4 roomSky = texelFetch( probesSH[ 0 ], roomRow, 0 );
	// Else it has no light of its own, and keeps the scene's.
	if ( roomSky.a > 0.0 ) {
		vec3 roomAbove = roomLightOf( roomSky ), roomBelow = roomLightOf( texelFetch( probesSH[ 0 ], roomRow + ivec2( 1, 0 ), 0 ) );
		if ( probesMax[ 0 ].z > 0.0 ) meetRooms( roomPlace, roomFacing, roomRow, roomAbove, roomBelow );
		irradiance = mix( roomBelow, roomAbove, 0.5 + 0.5 * transformNormalByInverseViewMatrix( geometryNormal, viewMatrix ).y );
		iblIrradiance *= probesMax[ 0 ].y;
		#if defined( RE_IndirectSpecular ) && defined( STANDARD )
			#ifdef USE_ENVMAP
				radiance *= probesMax[ 0 ].y;
				clearcoatRadiance *= probesMax[ 0 ].y;
			#else
				radiance = vec3( 0.0 );
			#endif
			vec3 roomMirrored = transformNormalByInverseViewMatrix( reflect( - geometryViewDir, geometryNormal ), viewMatrix );
			radiance += material.metalness * RECIPROCAL_PI * mix( roomBelow, roomAbove, 0.5 + 0.5 * roomMirrored.y );
		#endif
	}
	irradiance *= roomOpen;
	iblIrradiance *= roomOpen;
	#if defined( RE_IndirectSpecular )
		radiance *= roomOpen;
		clearcoatRadiance *= roomOpen;
	#endif
}
#endif
`;

/** Teach three.js's lit materials to read it, before anything is drawn. Safe to call again, and needed after a `CSM` is made: that puts lines of its own in place of some of these. */
export function readRoomLight(): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  chunks.lightprobes_pars_fragment = READ;
  const maps = chunks.lights_fragment_maps;
  if (maps && !maps.includes("roomRow")) chunks.lights_fragment_maps = maps + USE;
  const begin = chunks.lights_fragment_begin;
  if (begin && !begin.includes("roomRow")) chunks.lights_fragment_begin = begin.replace("IncidentLight directLight;", (at) => FIND + at).replace("#undef SPOT_LIGHT_MAP_INDEX", (at) => at + COVER);
}

/**
 * The scene object three.js reads the picture and the vectors from. It is there
 * from the start, off, since adding it later would build every shader again.
 */
export class RoomLightGrid extends THREE.Light {
  readonly isLightProbeGrid = true;
  readonly priority = 0;
  readonly boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
  readonly resolution = new THREE.Vector3(1, 1, 1);
  readonly texture: THREE.DataTexture;
  /** The graphics card is still to get all of the picture, so sending parts of it would leave the rest behind. */
  private wholeDue = true;

  constructor(private readonly map: RoomMap) {
    super(0xffffff, 1);
    this.texture = new THREE.DataTexture(map.data, MAP_WIDTH, MAP_HEIGHT);
    this.texture.needsUpdate = true;
    this.texture.onUpdate = () => { this.wholeDue = false; };
    this.name = "room-light";
    this.userData.nonPickable = true;
  }

  get shown(): boolean {
    return this.boundingBox.max.x > 0;
  }

  set shown(on: boolean) {
    this.boundingBox.max.x = on ? 1 : 0;
  }

  /** How much of the surroundings' light and reflections is left in rooms, 0 to 1. */
  set keep(share: number) {
    this.boundingBox.max.y = share;
  }

  /** Whether one room can have another light than the next. By day all have the same. */
  set differ(on: boolean) {
    this.boundingBox.max.z = on ? 1 : 0;
  }

  /** Have what is new in the map on the graphics card with the next picture. True when there was something. */
  send(): boolean {
    const { map: { news, originX, baseY, originZ }, texture } = this;
    this.boundingBox.min.set(originX, baseY, originZ);
    if (!news.whole && news.runs.length === 0) return false;
    if (news.whole) {
      this.wholeDue = true;
      texture.clearUpdateRanges();
    } else if (!this.wholeDue) {
      for (const { first, count } of news.runs) texture.addUpdateRange(first * 4, count * 4);
    }
    news.whole = false;
    news.runs.length = 0;
    texture.needsUpdate = true;
    return true;
  }

  override dispose(): void {
    super.dispose();
    this.texture.dispose();
  }
}
