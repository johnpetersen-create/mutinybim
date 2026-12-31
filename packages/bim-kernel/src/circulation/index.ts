// SPDX-License-Identifier: Apache-2.0
export { bodyFootprintInBand, type BodyFootprint, type FootprintPiece } from "./body-footprint";
export {
  OPENING_OBSTACLE_POINT, openingObstacleRowProblems, openingObstaclesOf,
  type OpeningObstacleOutcome, type OpeningObstaclePiece, type OpeningObstacleRow,
} from "./opening-obstacle-point";
export { convexHull2D, convexPlanOverlapExceeds, doorwayObstructions, expectsBody, openingOutline, planObstaclesInBand, type HeightBand, type PlanObstacle, type PlanObstacleOptions, type PlanObstacleRead, type PlanOpening } from "./plan-obstacles";
export {
  findPathsOfTravel, measureRouteOfTravel, openingThroat, pointOutlineDistance, segmentOutlineDistance, standingPoint,
  type PathOfTravel, type PathOfTravelInput, type PathOfTravelNarrowest, type PathOfTravelPoint, type PathOfTravelThroat, type PathsOfTravel,
  type RouteOfTravel, type RouteOfTravelBlock, type RouteOfTravelInput,
} from "./path-of-travel";
export { standingSpots, STANDING_SPOTS_BAND, type LookPoint, type StandingSpot, type StandingSpotRefusal, type StandingSpots, type StandingSpotsInput } from "./standing-spots";
export { largestClearCircle, turningSpace, type ClearCircle, type TurningSpace, type TurningSpaceLimit, type TurningSpaceQuery } from "./turning-space";
