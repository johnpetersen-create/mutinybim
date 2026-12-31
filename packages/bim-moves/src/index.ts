export {
  checkResolvedSliderTravel, checkStraightMove, isMoveAnswerCurrent, type MoveAnswer, type MovePrefix, type MoveUncertainty, type StraightMove,
} from "./moves";
export { checkTurnMove, type TurnBracket, type TurnMove, type TurnMoveAnswer } from "./move-turn";
export { checkMoveSequence, type MoveSequence, type MoveSequenceAnswer, type MoveStep } from "./move-sequence";
export {
  checkVehicleMove, checkVehiclePair, type DeclaredObstacle, type DriveSegment, type SteeredVehicle, type VehicleContact, type VehicleMove, type VehicleMoveAnswer, type VehiclePiece,
} from "./move-vehicle";
export { checkTimedVehiclePair, type TimedVehicle, type TimedVehicleDeclaration, type TimedVehicleAnswer, type TimedVehicleLeg } from "./timed-vehicle-pair";
export { openDrive, type DriveCheck, type DriveStop } from "./move-drive";
export { openJoints, type JointCheck, type JointStep } from "./move-joints";
export type { DriveForks, ForkScene, ForksUnder, LoadShift } from "./move-load";
export { checkUseMove, openUses, type UseCheck, type UseMove, type UseMoveAnswer, type UseObstacle, type UsePerson } from "./use-room";
export {
  checkSafetyZoneMove,
  type PathSafetyMotion,
  type SafetyZoneBreach,
  type SafetyZoneCheckAnswer,
  type SafetyZoneCheckRequest,
  type SafetyZoneMotion,
  type SafetyZonePermitted,
  type SafetyZoneWhen,
  type SafetyZoneWitness,
  type StandingSafetyMotion,
} from "./safety-zones";
export { checkSectionalDuct, type SectionalDuctCheck } from "./sectional-duct";
export { slideContactInterval } from "./slide-contact";
export { linkedMoveBounds, type MoveLink } from "./linked-bounds";
export { checkJointPathMove, type JointPathAnswer } from "./move-joint-path";
export type { JointPathMove, PinAllowance } from "./joint-path-model";

// Declared-scene planar steering proofs. These do not read model or link inventories.
export { solveVehicleSteer, type VehicleSteerWitness } from "./geometry/steering/vehicle-steer";
export { checkVehicleSteerWitness, readVehicleSteerWitness, type VehicleSteerWitnessCheck, type VehicleSteerWitnessError } from "./geometry/steering/vehicle-steer-witness";
export type { VehicleSteerInput, RoadCrabInput, RoadHingeInput, DifferentialInput, MecanumInput, SteerRect, WheelRates } from "./geometry/steering/vehicle-steer-types";
export { inspectRoutedTension, readRoutedTension, solveRoutedTension, type RoutedTensionFixture, type RoutedTensionReceipt } from "./geometry/routed-tension";
export type { RoutedTensionMember, TensionAnchor, TensionRoute } from "./geometry/routed-tension-witness";
// Equal-span stationary-front-axle hinge slew, not arbitrary steering transitions.
export { proveSteerSlew, type SteerSlewInput, type SteerSlewWitness } from "./geometry/steering/steer-slew";
export { checkSteerSlewWitness } from "./geometry/steering/steer-slew-witness";
export { checkDeclaredTierWitness, paveTier, tierPoseAt, type TierAnswer } from "./geometry/tier-pave";
export {
  tierProblem, type TierBody, type TierCheck, type TierDrive, type TierDriver,
  type TierFixture, type TierJoint, type TierMeasure, type TierObstacle, type TierProof, type TierRequirement,
  type TierResult, type TierRow, type TierStop, type TierSummary, type TierTravel, type TierVerdict, type TierWitness,
} from "./geometry/tier-pave-witness";
// Declared centered-hitch scalar angle enclosure; no vehicle clearance claim.
export { proveTrailerHitch, type TrailerHitchAnswer } from "./geometry/trailer-hitch";
export { readTrailerHitchWitness, type TrailerHitchInput, type TrailerHitchSegment, type TrailerHitchWitness, type TrailerHitchRead, type TrailerHitchVerdict } from "./geometry/trailer-hitch-witness";
export { checkDeclaredHeldTrackWitness, proveHeldTrack, type HeldTrackInput, type HeldTrackWitness } from "./geometry/held-track";
export {
  proveLoadedHandover, type LoadHandoverInput, type Holder as LoadHandoverHolder, type Status as LoadedHandoverStatus,
} from "./geometry/loaded-handover";
export { checkLoadedHandoverForRequest } from "./geometry/loaded-handover-witness";

// Declared symmetric scissor section, interpreted by the existing joint graph.
export { proveScissorLift, readScissorLiftWitness, type ScissorLiftInput, type ScissorLiftSectionRect, type ScissorLiftAnswer } from "./geometry/scissor-lift";
// Declared continuous articulated chassis; does not inspect model inventories.
export { proveArticulatedYard, type ArticulatedYardInput, type ArticulatedYardLeg, type ArticulatedYardReceipt } from "./geometry/steering/articulated-yard";
export { readArticulatedYardWitness } from "./geometry/steering/articulated-yard-witness";
export { solveDockLeveller, readDockLeveller, type DockLevellerFixture, type DockLevellerReceipt } from "./geometry/dock-leveller";

// Declared static deck-hinge moment margin, interpreted by the existing joint graph.
export { proveMomentBalance, readMomentBalanceWitness, type MomentBalanceInput, type MomentBalanceAnswer } from "./geometry/moment-balance";

// Declared guided blind/shade section; no model inventory read.
export { flexBlindFixture, flexShadeFixture, proveFlexPave, type FlexPaveInput, type FlexBox } from "./geometry/flex-pave";
export { checkDeclaredFlexPaveWitness, type FlexPaveCheck } from "./geometry/flex-pave-witness";
export { checkPartPlacement, type PartPlacementSpec, type PartPlacementAnswer } from "./part-placement";
