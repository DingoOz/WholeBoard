# Checks

Everything WholeBoard checks before you order, in the order the build runs them. A check marked **stops** sends the
result back to the designer to fix; the others are warnings shown with the build.

| Check | When | What | Stops |
|---|---|---|---|
| Design check | Before drawing | Footprints and symbols exist; pad names exist; every pad is in a net or `no_connect`; parts are in stock; block ports are connected | yes |
| Mains design | Before drawing | A fuse on the mains input; an isolation barrier when `isolated`; nets that look like mains with mains parts must be declared | yes |
| Antenna placement | Before drawing | An antenna module with no fixed placement, or with its antenna away from the board edge | warning |
| Fiducials | Before drawing | Parts at 0.5 mm pitch or finer with no fiducials and no panel | warning |
| ERC | After the schematic | KiCad's electrical rules check. Findings that only reflect how WholeBoard draws schematics are filtered out | warning |
| Simulation | After the schematic | ngspice: supplies, ratings (resistor power, LED current, capacitor voltage, regulator heat and dropout), parts outside their supply range, failed `expect` entries | yes |
| Placement | After placement | Every part fits on the board | yes |
| Routing | After routing | Every connection routed | yes |
| DRC | After the copper pour | KiCad's DRC with the board's net classes and `.kicad_dru` ([JLCPCB limits](jlc-limits.md), impedance, mains) | yes |
| Mains spacing | After DRC | Clearance and creepage measured across the barrier, round slots ([Mains requirements](mains.md)) | yes |
| Trace heating | After DRC | Temperature rise of each track for the simulated current, IPC-2152 (or IPC-2221 with `rules.trace_heating: "ipc2221"`) | warning |
| Voltage drop | After DRC | Each tracked power rail solved as a resistor network through its routed tracks and vias: the voltage at every load pin at the simulated peak current, warned more than `rules.rail_drop_pct` (2 %) below the rail. Rails with a pour or plane, and boards without a simulation, get the older estimate (the drop between the two farthest pads) | warning |
| Decoupling | After DRC | Decoupling capacitors too far from their IC's supply pin | warning |
| Decoupling inductance | After DRC | Each chip's mounted decoupling (capacitor ESL, the track to the pin, the via to the plane) against its target impedance, the rail's voltage × `rules.pdn_ripple_pct` (5 %) over the simulated current step (or `rules.pdn_z_mohm`): warned when it holds only below `rules.pdn_f_mhz` (50 MHz). Modules are left out | warning |
| Crystals | After DRC | Each crystal's load capacitors further than `rules.crystal_cap_mm` (3 mm) from its pins, and the crystal further than `rules.crystal_pin_mm` (10 mm) from the chip's oscillator pin (directly or through a series resistor) | warning |
| Converter hot loop | After DRC | The area (and a rough inductance) of each buck converter's input loop, VIN pin through the input capacitor to the GND pin, above `rules.hot_loop_mm2` (20 mm²) | warning |
| Interface routing | After DRC | Length, skew within and between pairs, bus matching, vias and stubs against [interface profiles](profiles.md) | warning |
| Crosstalk spacing | After DRC | Other signal tracks running beside a controlled net closer than 3 of its track widths, centre to centre, for more than 5 mm (the 3W rule; `spacing_w` and `max_parallel_mm` in its `impedance` entry) | warning |
| Return path | After DRC | Each controlled net keeps a ground or power plane under it on a neighbouring layer: stretches with no plane longer than `max_void_mm` (1 mm), and crossings from one plane's net to another's | warning |
| Antennas | After DRC | Each antenna's end at a board edge, no copper under it, no tall or metal parts in its keep-out or in front of it, ground under the module, a pi network on chip antennas and connectors, against the vendor's numbers ([how-to](../how-to/antenna.md)) | warning |
| CPL rotations | Fab outputs | JLCPCB's rotation for each package (SOT-23, SOIC, QFN …); a component's `cpl` entry overrides it | – |
| Visual review | After a clean build | The AI looks at the renders for parts off the board, blocked connectors, hidden LEDs. Models that cannot see images skip it; *Settings → AI → Vision* turns it off | – |
| Stock | Quote, and *Check stock* | Live JLCPCB stock for the boards to be assembled, with replacements | warning |
| Enclosure | After the enclosure build | Collisions between parts and the box; heat in the box; each antenna's distance to the walls, lid, floor and metal screws, and metal cases | yes (collisions) |
