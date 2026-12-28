# Check native wall and door parity

The local parity fixture starts with one synthetic level at revision 0. It
compares editor input commands, an isolated kit runner with the same server
feature set, and actual core MCP check, preview and apply. It uses no model
provider, benchmark holdout, or scored agent runs.

    npx jest --runInBand --runTestsByPath packages/bim-bench/__tests__/native-architecture-parity.test.ts

A wall drawn 16 feet long and a 36-inch door centred six feet from its start
must produce the expected native IDs, dimensions, host and mark. The resulting
IFC is byte-identical with fixed project metadata and timestamp. The report
checks independently that opening void and fill relations exist, that preview
does not save and that the accepted change advances exactly one revision.

An overwide door must be refused without an edit. The editor must withhold the
command and indicate fit failure. The runner and MCP must both return the
kernel refusal and host ID. Additional controls cover the exact fractional
station at either wall end. Editor mouse input can clamp to a valid station;
the script's explicit distance is not silently moved.

This fixture exercises the editor's actual input and command logic, not
browser pixel picking. It does not claim linked-model, routing, or general
IFC parity.
