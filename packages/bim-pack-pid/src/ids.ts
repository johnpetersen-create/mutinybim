/** The add-on's names. Stored in models, so a name never changes once released. */
export const PACK_ID = "pid";
export const PACK_VERSION = "0.1.0";

/** The live diagram's kind, as a view stores it. Its `systemScope` hint names the P&ID it draws. */
export const PID_KIND = "pid.diagram";

/** What a P&ID keeps of its own: where things sit on the paper, and what no device or pipe in the model can say. */
export const PID_RECORD = {
  sheet: "pid.sheet",
  tag: "pid.tag",
  line: "pid.line",
  markup: "pid.markup",
} as const;
export type PidRecordKind = (typeof PID_RECORD)[keyof typeof PID_RECORD];

export const PLACE_ON_PID = "pid.place";

/** The values a P&ID reads from the model's own devices and pipes, unless its sheet record names others. */
export const PID_VALUE = {
  drawnOn: "pid.drawn_on",
  normalPosition: "pid.normal_position",
  lineNumber: "pid.line_number",
} as const;

export const PID_RULE = "pid.out_of_step";
export const PID_STATUS_READ = "pid.status";
export const SHOWCASE_READ = "pid.showcase_commands";
