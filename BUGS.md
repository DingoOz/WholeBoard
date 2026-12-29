# Bugs found while designing the 10-port PoE++ switch (board 20261027-015953-38a2)

Noted 2026-10-27 for later correction. Each entry says where, what happens, and how it was seen.

## 1. Test-point placer ignores 180° and 270° rotations of fixed parts

`wholeboard/design.py`, `_place_test_points`: a fixed part's courtyard box is only adjusted for rotations of
90° (and that adjustment just swaps x and y, without the sign flip a real rotation needs). A part at 180° keeps
its unrotated box, so test pads are placed on top of it.

Seen: J1 (Phoenix MKDS-3 terminal) at rotation 180 → `J1 overlaps TP5` from `simulate_design`. Its real
courtyard was x 13.9..25.0, the placer thought 18.96..30.1.

Fix: rotate the four courtyard corners by the placement angle (as the board builder does) and take the
bounding box.

**Fixed 2026-10-31** (uncommitted): the test-pad placer and `_fixed_boxes` both use `design._placed_courtyard`, which
turns the four corners by the placement angle (and flips them for the bottom side), as `_check_fixed` does.

## 2. Simulator's LED-drive guess treats GND and supply rails as LED nets

`wholeboard/sim.py`, the loop that fills `led_pins` (around line 780): an LED's anode or cathode net
is recorded even when it is a rail (`+3V3`, `GND`). Then any IC pin with a resistor to that rail is "driven
high/low to light its LED". Pull-ups, pull-downs, current-set and current-sense resistors all count.

Seen: `U10 pin 127 (ISET) driven low`, `U10 pin 96 (RESET_N) driven high`, `U20 pin 2/6/9/13 (SEN1..)
driven low`. These come from the 6.04 k ISET resistor, the reset pull-up and the 0.2 Ω sense resistors. The
status LED's cathode is GND and the port LEDs' anodes are +3V3.

Fix: skip rail and ground nets (`self.is_power(net)` or `net == self.ground`) when building `led_pins`.

**Fixed 2026-10-31** (uncommitted): `_auto_drive` skips an LED's anode or cathode net when it is a rail or ground.

## 3. TPS563201 block has no `sim.vref`, so its output is simulated at 3.46 V, not 3.3 V

`wholeboard/blocks.py`, `buck_tps563201_*`: U1 has no `"sim": {"vref": 0.768}`. The simulator falls back to
0.8 V, which turns the 33.2 k / 10 k divider into 3.46 V (and the 5 V variant into 5.19 V).

Seen: `U2: feedback reference assumed 0.8 V (set sim.vref)` /
`switching regulator simulated as an ideal 3.46 V supply`.

Fix: add `"sim": {"vref": 0.768}` to the block's U1.

**Fixed 2026-10-31** (uncommitted): both variants' U1 have `"sim": {"vref": 0.768}`.

## 4. A regulator the simulator can't recognise leaves its rail floating at nonsense voltages

`wholeboard/sim.py`, `_m_converter`: pins are found only by symbol pin names. A part with no KiCad symbol
(here LM5164, U1) is "switching regulator pins not recognised; left out", even with `sim.vout` / `sim.vref` set.
Its output rail (+12 V) then has loads but no source, and ngspice settles it at about −1002 V. Every part on that
rail is then reported as overstressed (`C13 sees 1001.8 V but is rated 50 V`, `R6 dissipates 1798 mW`, ...),
which buries the real cause.

Fix ideas: (a) when a converter can't be modelled, report "+12V has no source in the simulation (U1 left out)"
and skip rating checks on that rail; (b) let `sim` name the pins for parts without a symbol (for example
`"sim": {"pins_map": {"VIN": "2", "FB": "5", "GND": "1", "EN": "3"}}`), or accept `sim.vout` plus a `sim.in` and
`sim.out` net.

**Fixed 2026-10-31** (uncommitted), both ideas: (b) `sim.pins_map` names a part's pins for the converter and LDO
models (`{"VIN": "2", "FB": "5", "GND": "1", "EN": "3"}`), and the "left out" note says so; (a) when a regulator is
still left out, `Netlist.floating_rails` finds the power nets near it (through its inductor or feedback divider) that
nothing else feeds. The simulation then reports `+12V has no source in the simulation: U1 could not be modelled ...`
once, and skips the rail's voltage and every rating check on parts touching it.

## 5. Placement timeout is reported as "did not finish (exit code -9)"

`wholeboard/router.py`, `place`: when the routable placement pass overruns its limit (`place_time_s × 3 + 120`
s), `_stream` kills it. The log then says `Routability-checked placement did not finish (exit code -9)`, which
reads like a crash or out-of-memory, not a timeout (this machine has 184 GB free).

Fix: report "timed out after N s" when the kill came from the timer.

**Fixed 2026-10-31** (uncommitted): `_stream` returns `TIMED_OUT` when its timer killed the tool, and the log says
`did not finish (timed out after 300 s)`; route and place errors say the same.

## 6. TraceMaker: shortest-first variants stall after about 50 connections on a large board

With a 240 × 140 mm, 4-layer board at a 0.1 mm pitch (448 nets, 2129 pads), variants 0, 1, 3 and 4 each routed
exactly 50 connections and then used the rest of their 120 s. The stuck report marks all 1070 remaining
connections, including 0.4 mm hops between neighbouring GND pins, as `not_attempted`. One connection may be
eating the whole budget; a per-connection cap would stop that. Report:
`~/WholeBoardProjects/20261027-015953-38a2-*/rev1/poe_gbe_switch_10p-3-routed.stuck.json`.

## 7. The board link handed to Claude Code only works on the machine running WholeBoard

`wholeboard/mcp.py`, `new_board` / `open_board`: the link handed out is `http://127.0.0.1:8770/#<id>` (from
`_base()`, unless `WHOLEBOARD_URL` is set), so pasting it on another device on the LAN or Tailscale fails even
though the server listens on 0.0.0.0:8770. (The router live view is fine: the web UI rebuilds its link from
`location.hostname` with the viewer token.)

Fix: when WholeBoard is in LAN mode, hand out the LAN address (or a configurable public base URL) alongside the
local one.

**Fixed 2026-10-31** (uncommitted): when WholeBoard listens on 0.0.0.0, `POST /api/projects` and
`GET /api/projects/<id>` also return `lan_urls` (one per LAN address), and `new_board` / `open_board` pass them on with a
note to give those to a user on another machine. The address finder moved to `auth.lan_addresses`.

## 8. Routing failure costs a second full routing run

`wholeboard/pipeline.py`: when the first route is incomplete it runs an ECO placement and routes again with the
same time limit. With `route_time_s` raised for a large board, a failing build takes about twice as long as the
limit suggests. Worth logging up front, or skipping the retry when the first pass ran out of time without
trying most connections (`not_attempted`).

Seen again on rev2: the first pass routed 1184/1194 in 7216 s. The ECO pass then reported `0 parts near 9 failed
connections, 0 legal moves` and `0 footprints moved`, but the retry still removed all 8428 unlocked tracks and
vias and started another full 7200 s route of the same placement. When the ECO moves nothing, the retry could keep
the routed board and only rip up the area round the 10 failures (or be skipped).

**Partly fixed 2026-10-31** (uncommitted): the retry is skipped when the ECO pass moved no footprint (the same placement
routes the same way), and the log says up front how long the retry may take. Also fixed: when the retry routed fewer
connections, the first result was kept but its board had been overwritten by the retry's; the first board is now
restored. Still open: a retry that keeps the routed board and rips up only round the failures (TraceMaker, see 18).

**More fixed 2026-11-22** (issue #11): the route step says before the first run that a second one may follow and how
long it can take. The retry, and the ECO pass before it, are skipped when the router used up its time before trying
most of the open connections (`not_attempted` in the stuck report): the same limit would stop the same way, so the log
says to raise `route_time_s` instead. The route-and-retry logic moved to `pipeline._route_board`, with tests.
## 9. (Feature gap) `find_passive` can't filter by voltage rating

`find_passive` rejects values like `100nF 100V` or `1nF 2kV`. PoE and 54 V designs need voltage-rated
ceramics, so they fall back to `search_parts` keyword searches. A `volts` (minimum rating) argument would help.

**Fixed 2026-10-31** (uncommitted): `find_passive` takes `volts` (the lowest rating to accept), and reads one written
into the value (`100nF 100V`, `1nF 2kV`). jlcsearch ignores a voltage filter, so its candidates are filtered on their
`voltage_rating` (or the description).

## 10. Custom rules in the `.kicad_dru` turn off TraceMaker's GPU fields and per-class cache

**Fixed 2026-10-27** on TraceMaker branch `cache-safe-custom-rules` (D139, not merged): exact mode now only for clearance
rules that name nets and for net-aware physical_hole_clearance rules; cached via codes probe a via.

TraceMaker `src/drc/rule_engine.cpp` (around line 489) sets `needs_exact_` for any rule with an unreadable condition
and for any constraint other than `disallow` (or a net-blind `physical_hole_clearance`). The router then runs with
`use_cache = false` (`router.cpp:349`), and `use_field` requires `use_cache` (`router.cpp:1568`), so no cost-to-go
field is built, on the GPU or the CPU. WholeBoard writes its JLCPCB rules (`wholeboard/jlc/capabilities.json`) into
every board's `.kicad_dru`, and they are `track_width`, `clearance`, `hole_to_hole` and similar, so every
WholeBoard board routes this way. One of them, `"JLCPCB: Hole to hole"`, also uses `A.Net != B.Net`, which
TraceMaker can't evaluate (`condition uses Net ... rule not applied`).

Seen: rev2 of this board, 8 variants × 7200 s, every variant logged `fields 0 GPU + 0 CPU` and about 4×10⁹
exact legality checks. The P100 and V100 held a 256 / 308 MiB context at 0 % use the whole time. The NE555 board
(20261026-204243-6881) shows the same. Older boards (no saved routed `.kicad_dru` to compare) did log CPU fields.

Fix ideas: most of these JLCPCB limits are looser than the board's own net-class rules (0.09 mm clearance against
0.15 mm), so they never bind; TraceMaker could fold a rule into the per-class cache when it is a plain minimum
with no positional condition, and keep exact mode for rules that can actually bind. Teach the condition parser
`A.Net` / `B.Net`. (The older boards' CPU fields with 0 GPU fallbacks mean those runs had no GPU device selected, `gpu_device = -1`;
now the first card is picked up (both get a context from device listing), so fixing the cache would put fields on the GPU.)

Measured 2026-10-27 on the rev2 placed board, 300 s per run, same machine: with WholeBoard's `.kicad_dru` the
eight variants routed 116, 116, 221, 116, 116, 1079, 116 and 92 connections (no fields, 1189 commits). Without it
they routed 829, 984, 1050, 963, 820, 1098, 990 and 403 (7059 GPU fields, 0 fallbacks, 8117 commits). The best
variant gains little, but every other variant is 4–9× further along. (Dropping the file also drops limits that
can bind, such as 0.5 mm hole-to-hole and 0.3 mm to the edge, so the fix must keep those, not delete the file.)

## 11. WholeBoard's JLCPCB clearance rule lowered every board's clearance to the board minimum

`wholeboard/kicad/dru.py` wrote `(rule "JLCPCB: Copper clearance" (condition "A.Type != 'Zone' && B.Type != 'Zone'")
(constraint clearance (min 0.09mm)))`. In KiCad (and TraceMaker) a custom clearance rule replaces the net-class
clearance, it is not a floor. So this board's 0.15 mm classes were routed and DRC-checked at 0.127 mm (the
`min_clearance` board minimum) for everything but zones. It also made six of TraceMaker's eight variants crawl
(see 13).

**Fixed 2026-10-27** (uncommitted): the rule is no longer written; `min_clearance` in the design settings (never below
JLCPCB's) is the floor. `tests/test_fab.py` checks no clearance constraint is written.

## 12. TraceMaker's router ignores custom `hole_to_hole`, `hole_clearance` and `edge_clearance` rules

`src/route/obstacles.cpp` (`holes_edges_state`, `fixed_code`, `fixed_via_code`) uses only the board minimums
(`r_.minimums.hole_clearance`, `hole_to_hole`, `copper_edge_clearance`). WholeBoard's rules ask for 0.254 mm hole to
copper (board minimum 0.2) and 0.5 mm hole to hole between nets (board minimum 0.25), so the router can place vias the
KiCad DRC then flags. Doc 05 line 137 lists these among the rules the router honours. (The 0.5 mm rule also uses
`A.Net`, which TraceMaker can't read, so TraceMaker's own DRC skips it too.)

Fix: read the custom minimums through `RuleEngine::hole_clearance` / `hole_to_hole` / `edge_clearance` (unconditional
ones can simply raise the minimums the cache uses); teach the condition parser `Net`. Workaround: put the stricter
values in the project's design settings minimums.

## 13. TraceMaker variants stall when a rule's clearance is below the net class's

Measured with D139's engine (records in TraceMaker `bench/records/d139/`): a non-zone clearance rule of 0.09 mm
(effective 0.127 mm) under 0.15 mm classes left variants 0, 1, 3, 4, 6 and 7 at about 116 connections after 300 s;
without the rule they reach 880–1000. Checking the condition costs nothing measurable; the smaller clearance does,
most when zones keep the class's 0.15 mm. Probably something sized from the class clearance (lattice margin,
escapes, diff-pair geometry) disagreeing with the rule engine. Open.

## 14. Cancel does not stop a running TraceMaker route

`wholeboard/router.py`, `_stream`: the cancel event is only checked when the child prints a line. `tracemaker route`
prints nothing for the whole run, so `POST /api/projects/<id>/cancel` returned ok and the router kept going (seen
2026-10-27: still running 2+ minutes after cancel; stopped with `kill`). Fix: poll the event on a timer (or a
thread waiting on it) and kill the process from there, as the timeout timer already does.

**Fixed 2026-10-29** (commit c8103e0): a watcher thread kills the process within half a second of the cancel.

## 15. TraceMaker's per-class caches have no memory bound; WholeBoard made one class per impedance pair

TraceMaker `src/route/router.cpp`, `cache_for`: each (net class, track width) gets three whole-board arrays
(`margin`, `tight`, `via`; about 120 MB at 240 x 140 mm, 4 layers, 0.1 mm), per variant. WholeBoard's
`impedance.netclasses` wrote one class per impedance group, so this board had 83 classes. Once D139 turned the cache
on, the eight variants reached 181 GB of 184 GB after 17 minutes of routing (seen 2026-10-27 07:15; the router was
killed by hand before the OOM killer acted, and Claude Code's background shells were reaped for memory).

**WholeBoard side fixed 2026-10-27** (uncommitted): groups with the same impedance, width, gap and kind share one
class (80 pairs → 1 class here); `tests/test_fab.py` covers it. TraceMaker side open: share caches between classes
with identical values, bound the total, or size the arrays to the routed windows.

## 16. (Feature gap) Nothing checks the circuit again once the traces are laid out

`wholeboard/pipeline.py`: ngspice runs once, on the schematic netlist before placement (line 198), with ideal wires
and switching regulators as ideal supplies. After routing, `checks.run` reuses that simulation's per-net currents
for trace heating, voltage drop and decoupling, and `impedance.check` measures pair widths and lengths. Nothing
re-simulates with the routed copper, and nothing looks at layout-dependent behaviour of converters or fast buses.
Ideas, cheapest first:

- **Post-layout re-simulation.** Put each power net's routed copper resistance (already computed by
  `checks._graph_drop`) into the ngspice netlist as series resistors between the source and each load pin, and
  simulate again: rail voltages at the real pins, not at an ideal node. On this board: do the 1.22 V core rails
  hold at the far KSZ9897 pins?
- **Converter hot-loop check.** For each switching regulator block, the area (and rough inductance) of the loop
  from input capacitor to switch node to ground return, warned above a limit from the datasheet's layout guidance.
- **Bus length matching.** Match lengths across a whole bus such as RGMII (TX_CTL/TXD0-3/TXC, RX side the same),
  not only within a pair; `impedance.check` already measures lengths.
- **High-speed spacing.** A spacing rule between fast traces (3W or similar), as a stand-in for crosstalk.
- **Return path.** Warn when a fast or critical trace crosses a void or split in its reference plane; TraceMaker's
  router already knows where the plane voids are (critical nets over voids, issue #24).

**Post-layout rail voltages done 2026-11-22** (without ngspice): `railvolts.solve`, called from `checks.run`, makes each
tracked power rail a resistor network of its routed tracks (split at tees) and plated vias, holds the rail's source
(an LDO's output pin, the inductor after a switching regulator, or else a connector) at the simulated rail voltage,
draws each IC's peak current at its own supply pins and each regulator's input current at its VIN pin, and solves it
exactly. A pin more than `rules.rail_drop_pct` (2 %) below the rail is warned. Rails with a pour or plane are left to
the older estimate, since the zone fill is not modelled.

Not proposed: field-solver signal- or power-integrity simulation (openEMS and the like). It is slow, needs IBIS
models that JLCPCB parts rarely have, and is hard to run unattended; boards that need it belong in a dedicated tool.

**Partly done 2026-11-22** (issue #14): two of the ideas. *Converter hot loop*: `checks.run` measures each buck
converter's input loop (its VIN pads, the input capacitor between VIN and ground that makes the smallest loop, its GND
pads), reports the area and a rough inductance under `hot_loops`, and warns above `rules.hot_loop_mm2` (20 mm²). Boosts
are left out (their hot loop is on the output). *High-speed spacing*: `impedance.check` reports `spacing`, the other
signal tracks that run beside a controlled net on the same layer closer than `spacing_w` (3) of its track widths,
centre to centre, for more than `max_parallel_mm` (5 mm); ground, power and a pair's own halves don't count. *Bus
length matching* was already there (`"kind": "bus"` with `max_match_mm`). Still open: post-layout re-simulation and the
return-path check (it needs TraceMaker's plane voids, DingoOz/TraceMaker#24).

**Return path done 2026-11-22**: it did not need TraceMaker. After KiCad's DRC refills and saves the zones, the board
has their filled copper, which `geometry.read` already returns. `returnpath.check` (called from `impedance.check`)
samples each controlled net's tracks every 0.2 mm and looks for a ground or power fill on a neighbouring copper layer.
It warns about a stretch with no plane longer than `max_void_mm` (1 mm), and about a crossing from one plane's net to
another's when no neighbouring layer carries the same plane across it. The net's own vias and through-hole pads are
skipped. On kookabus-13 and -15 (4 layers, In2.Cu split VBUS/3V3) it takes 0.05 s and finds only 0.2 mm gaps at
other nets' antipads.

## 17. Placement packs a large chip's decoupling caps onto one side, across its signal escapes

On the PoE switch, `tracemaker-place` put all 27 of each KSZ9897's 100 nF caps in a cluster beside the chip's
right side (x 72–81 mm for U10), the same side where port 5's MDI pairs and the RGMII bus leave. The caps
pull toward their supply pins' centroid, which works for a small chip but for a 128-pin TQFP lands on top of
the escape routes. Routing then stalled at 1185–1186/1189 on two full 2-hour runs, and every failure was a pin on
that side (`P5_C_P/N -> U10.39/40`, `P10_C_P -> U11.39`, `RG_B2A_TXD1/2`, `+2V5A_AN U10.22 -> U10.33`).
Tried on this board: lock each cap on the bottom side under its own pin. That was worse (1145/1189): the caps
sit exactly where the pins' fan-out vias and bottom-layer escapes need to go, and the failures moved to the
supply pins and the MDI pairs on the bottom edge. It also makes assembly double-sided, which costs more at JLCPCB.
Fix ideas: have the placer pull each decap toward its own supply pin (not the group centroid) and spread them
round the chip, keep a no-place band along the escape edges of fine-pitch chips with many signal pins (here the
port-5 side and the RGMII side), or leave bottom-side space under the chip outline free for fan-out vias.

## 18. TraceMaker can't finish a nearly routed board without routing all of it again

`tracemaker route` without `--reroute` keeps every existing track and via as fixed copper. On this board's rev6
(1186/1189 routed) it could not route the last three: `boxed in (target); ... fixed copper encloses the pin`, since the
neighbours' fan-outs wall in the stuck pins and they may not be ripped. Removing the tracks within 2.5 mm of the stuck
pins by hand (364 segments, 44 vias) and routing for 15 minutes left 11 open instead of 3. The only other choice is
`--reroute`, a fresh two-hour run. WholeBoard's ECO retry (8) has the same problem.
Fix idea: a repair mode that keeps the routed board but may rip up existing unlocked connections near the failures
(negotiated rip-up limited to a window that grows on each failure), then reroutes what it ripped.

## 19. A footprint whose own pads sit closer than the board clearance fails DRC only after routing

The PoE switch's PSE MOSFETs (CSD19538Q3A, `Package_SON:VSON-8_3.3x3.3mm_P0.65mm_NexFET`) have 0.14 mm between
pads 3 (source sense) and 4 (gate), and the board's clearance is 0.15 mm. KiCad's DRC reported all eight FETs as
clearance errors, but only at the DRC step, after a two-hour route. `check_design` doesn't look at footprint pad gaps.
Fix ideas: have `check_design` measure the gaps between a footprint's pads on different nets and warn when they are
below `rules.clearance_mm` (naming the parts and the largest clearance that fits), or write a `.kicad_dru` rule that
allows those footprints' own pad gaps (check it does not slow TraceMaker, see 13).

**Fixed 2026-10-31** (uncommitted), the first idea: `check_design` (`design._check_pad_gaps`) measures the gaps between
a footprint's pads on different nets (rounded corners and rotations included) and reports an error naming the parts,
the pads, the gap and the largest clearance that fits. Checked against KiCad's DRC: the NexFET's pads 3 and 4 at
0.140 mm under 0.15 mm in both, and no false alarm on the LAN8720A's VQFN-24 at 0.2 mm.

## 20. A plane connection stranded in a sliver of the plane passes routing and fails DRC

On the 5-port switch's rev10, U20 pad 17 (+54V) reached the In2.Cu +54V plane through a via at (117.75, 181.3). There
the plane is a 0.85 × 12 mm sliver walled off from the rest by the antipads of neighbouring vias, so KiCad's DRC
reported it unconnected. TraceMaker saw it: `route.json` has `unconnected_after_refill: 6` and its refill repair
failed (`kept: false`). But `routed == connections`, so WholeBoard showed "661/661 connections" and the route step
done, and went on to DRC instead of the ECO retry.
Fix ideas: WholeBoard's route step should count `unconnected_after_refill` as unrouted (warn, and run the ECO retry);
TraceMaker should count a plane connection as made only if its via lands in the plane's main body, or route on to one
that does.

**WholeBoard side fixed 2026-10-31** (uncommitted): `router.route` counts `unconnected_after_refill` as open
(`refill_open`), so the route step runs the ECO retry. If every connection is routed but some are still cut off after
the retry, the step warns and goes on to KiCad's DRC, which refills and decides. TraceMaker side open.

## 21. Most of the switch-chip-side MDI pairs routed as two single traces

Routed with `--diff-pairs` and every pair in an impedance group, the 5-port switch's rev10 still has `coupled_share`
under 0.02 on 14 of the 20 KSZ9897-to-magnetics pairs (all of ports 3, 4 and 5, and port 1's C and D pairs), with
up to 5 mm skew. The line-side pairs and ports 1A/1B and 2 are coupled at 0.7–0.99. Uncoupled 100 Ω pairs of
33–58 mm are an EMI and return-loss risk for gigabit.
Not looked into yet: whether the router gave up on pairing because of the congestion at the chip.

## 22. The route step fails a board whose only open connections are ground pads that the pour joins

The outer ground pour is added after routing (`board.add_ground_pour`), so TraceMaker can't see it. The 5-port switch
rebuilt from rev10's copper (rev16) left 4 of 5 connections open, all `GND: <pad> -> zone` (C115.2, C119.2, C123.2,
U10.84, boxed in by fixed copper). The pipeline stopped at "1 of 5 connections routed", but with the pour added,
KiCad's DRC was clean (0 errors, 0 unconnected).
**Fixed 2026-10-29** (uncommitted): `pipeline._left_to_pour` notices when every open connection is a pad of the pour's
net to a zone. The route step then warns, skips the ECO retry and goes on to DRC, whose refill decides.
**Then fixed properly 2026-10-29** (uncommitted): when TraceMaker has `route --pour`, WholeBoard passes
`--pour GND@F.Cu --pour GND@B.Cu` (from `board.ground_pour`), so the router pours before routing, routes against the pour
(soft zones) and counts these pads itself. `add_ground_pour` now adds a pour only on layers the router did not pour (an
older TraceMaker), the ECO retry drops the first route's pours before routing again, and `_left_to_pour` applies only
without the router's pour. KiCad's DRC with refill is still the final check.

## 23. The design check treated every fixed part's pads as squares of their longest side

`design._check_fixed` boxed each pad as a square of its longest side, so a 0603 near the board edge (C17 on the 5-port
switch) was reported off the board when its real pad was well inside.
**Fixed 2026-10-29** (uncommitted): each pad's box comes from its four rotated corners.

## 24. The track-heating check gave a chip's whole supply current to every one of its signal nets

`sim.simulate`'s per-net currents gave each part's current to the net of every one of its pads. The KSZ9897 (1.4 A)
then made SPI_SCK, SW_INT_N, the MDI pairs and its other signal nets "1400 mA, heats its 0.15 mm track by 48 °C": 63
false problems on the 5-port switch.
**Fixed 2026-10-29** (uncommitted): an IC's current goes only to its supply nets (`nl.loads`), split as the model splits
it. A regulator's output current still applies where it is larger. Two-pin parts are unchanged.

## 25. Firmware picked a diode as the microcontroller because its description named the ESP32

`firmware.detect` matched the family patterns against every part's description too, so D23 ("Switch reset from the
ESP32") came first and firmware was generated for D23 (pins "not a GPIO").
**Fixed 2026-10-29** (uncommitted): descriptions count only on chip-like references (U, IC, M, MOD).

## 26. A footprint's antenna keep-out stays at the board origin, so nothing enforces it

`wholeboard/kicad/board.py`, `footprint_instance`: a footprint's own `zone` is copied as is, while `pad` and
`property` children are rotated and placed relative to the footprint. In a `.kicad_pcb`, a footprint's zone polygon
is in board coordinates, so the keep-out stays at the library's local coordinates however the part is placed. The
router, the pour and KiCad's DRC all see it off the board, and copper is allowed under the antenna with no warning.
The block notes saying "the footprint keeps copper out from under it" (`blocks.py`) are therefore not true.

Seen: Lunchbox Logger (board 20261031-010553-b035) rev4, a clean build with 0 DRC errors. U5
(`RF_Module:ESP32-C3-WROOM-02`) is at (122.25, 118.4), but its keep-out is still `(-14 -7.1) (14 -7.1) (14 -18.1)
(-14 -18.1)` where it should cover x 108.25..136.25, y 100.3..111.3. Inside that area are ESPC_EN and ESPC_BOOT on
F.Cu and ground pour (a sampled box over the antenna, x 13..32, y 0..12 from the board corner, is 85 % covered on F.Cu
and 96 % on B.Cu). Wi-Fi range would suffer. The latest revisions of 20261021-112503-b521 and 20261021-113012-6703 have
the same untransformed zone. Any footprint with its own zone is likely affected.

Fix: transform a footprint's zone polygons (rotate, flip for the bottom side, translate) to board coordinates in
`footprint_instance`, and again wherever a later step moves the footprint. Check the placer and router then honour the
keep-out, and add a test that a placed module's keep-out covers its antenna and that copper there fails DRC. Boards
already built need rebuilding.
Workaround: leave the antenna off the board. Lunchbox Logger rev5 cuts a notch in `board.outline` under it.

**Fixed 2026-10-31** (uncommitted): `footprint_instance` moves a footprint's zones to board coordinates
(`_place_zone`: flipped for the bottom, turned, moved). TraceMaker's placer keeps footprints that own a keep-out fixed,
so no later step moves them. Checked with KiCad: Lunchbox Logger rev4 with the moved keep-out fails DRC with six
`items_not_allowed` (the ESPC_EN and ESPC_BOOT tracks under the antenna). `tests/test_more.py` covers 0, 90 and 180
degrees and the bottom side. Boards built before this keep the wrong keep-out until rebuilt.
## 27. A part's height from its KiCad STEP model can be hundreds of metres

`wholeboard/models3d.py`, `step_bbox`: the bounding box is taken over every `CARTESIAN_POINT` in the STEP file. Those
include the origins of axis placements and the control points of the surfaces, which can sit far outside the solid,
so the box (and the height from `model_height`) can be wildly wrong.

Seen: Lunchbox Logger (board 20261031-010553-b035) rev9, enclosure rebuilt on 2026-11-14 in a scratch copy. SW3
(`Button_Switch_SMD:SW_SPDT_Shouhan_MSK12C02`) gets a bbox of `[-3.9, -291598.46, -0.5, 3.9, 2.85, 400000.8]` from
`SW_SPDT_Shouhan_MSK12C02.step`, so the enclosure job has a 400000.8 mm tall block for it and the 3D preview draws a
black bar through the lid. The original build of rev9 (before that model was installed) used EasyEDA's 1.5 mm.

Fix: take the box over the points the faces actually use (vertex points, or the points of the edge curves), or drop
outliers far from the rest, and sanity-check the height against the footprint's courtyard and the EasyEDA height.
Workaround: set the part's height in the enclosure's `part_heights`.
