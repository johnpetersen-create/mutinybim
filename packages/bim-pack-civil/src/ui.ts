/**
 * What a host's screens show for the Civil add-on, as plain data: the
 * Civil ribbon tab (Site & Grading, Utilities, E&SC & Landscape, Schedules),
 * its always-mounted workflow host, and the schedule templates it brings.
 * No code and no UI library; a host pairs each id with its own screen behind `import()`.
 */
export const ADDON_UI = {
  addon: "civil",
  name: "Civil",
  tabs: [{ id: "civil", label: "Civil", placement: "ribbon", plan: "civil", scheduleStart: "generic", discipline: "civil" }],
  commands: [],
  slots: [{ slot: "workflow-host", id: "civil-workflow", label: "Civil tools", subject: "civil" }],
  scheduleTemplates: [
    { key: "civil_storm_structures", name: "Storm drainage structures" },
    { key: "civil_storm_pipes", name: "Storm drainage pipes" },
    { key: "civil_catchments", name: "Drainage catchments" },
    { key: "civil_grading_surfaces", name: "Grading surfaces" },
    { key: "civil_utility_pipes", name: "Site utility pipes" },
    { key: "civil_utility_structures", name: "Site utility structures" },
    { key: "civil_parking_summary", name: "Parking summary" },
    { key: "civil_easement_schedule", name: "Easement schedule" },
    { key: "civil_plant_schedule", name: "Plant schedule" },
  ],
} as const;
