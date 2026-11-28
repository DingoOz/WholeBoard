"""Crystal layout after routing: load capacitors at the crystal's pins, and the crystal next to its oscillator pins.

A crystal's load capacitors and its traces to the chip are part of the oscillator: every millimetre adds stray
capacitance (pulling the frequency) and an antenna that picks up noise or radiates the clock. The chip makers' layout
notes all say the same (ST AN2867 "Oscillator design guide", Raspberry Pi "Hardware design with RP2040"): crystal and
load capacitors as close to the oscillator pins as they go, short traces, nothing else in between.

What is checked, for each passive crystal (a Crystal: footprint or Device:Crystal symbol):
- Load capacitors: each capacitor from one of the crystal's signal nets to ground. Its pad is warned more than
  rules.crystal_cap_mm (3 mm) from the crystal's pad on that net. A crystal with no load capacitor (a chip with
  them built in) is not warned.
- Oscillator pins: the chip pin on each of the crystal's signal nets, directly or through one series resistor (the
  RP2040's 1 kΩ on XOUT). The crystal's pad is warned more than rules.crystal_pin_mm (10 mm) from it.
Distances are pad centre to pad centre, in a straight line. The figures are WholeBoard's: the notes give no number.
Oscillator modules (with their own supply pin) and copper in the keep-out are not checked yet.
"""

from __future__ import annotations

import math
import re

from . import sim

CAP_MM = 3.0      # default rules.crystal_cap_mm
PIN_MM = 10.0     # default rules.crystal_pin_mm
LOAD_MAX_F = 100e-12
_GND = re.compile(r"^(A|D|P|S|C)?GND\w*$|^VSS\w*$|^0V$", re.I)


def is_crystal(c: dict) -> bool:
    fp, sym = str(c.get("footprint") or ""), str(c.get("symbol") or "")
    return fp.startswith("Crystal:") or sym.startswith("Device:Crystal") or \
        (bool(re.match(r"^Y\d", str(c.get("ref") or ""))) and not fp.startswith("Oscillator:"))


def check(spec: dict, geo: dict, ground: str | None = None) -> dict:
    """Rows for each crystal net, and the warnings. spec: a normalised spec."""
    cap_limit = float(spec["rules"].get("crystal_cap_mm") or CAP_MM)
    pin_limit = float(spec["rules"].get("crystal_pin_mm") or PIN_MM)
    comps = {c["ref"]: c for c in spec["components"]}
    pads = [p for p in geo.get("pads") or [] if p.get("net")]
    gnd = lambda n: n == ground or bool(_GND.match(n))  # noqa: E731
    pads_of: dict[str, list[dict]] = {}
    nets_of: dict[str, set] = {}
    for p in pads:
        pads_of.setdefault(p["ref"], []).append(p)
        nets_of.setdefault(p["ref"], set()).add(p["net"])

    def nearest(a: list[dict], b: list[dict]):
        pairs = [(math.dist((p["x"], p["y"]), (q["x"], q["y"])), p, q) for p in a for q in b]
        return min(pairs, key=lambda t: t[0]) if pairs else None

    rows, warnings = [], []
    for ref, c in sorted(comps.items()):
        if not is_crystal(c) or ref not in pads_of:
            continue
        for net in sorted(n for n in nets_of[ref] if not gnd(n)):
            mine = [p for p in pads_of[ref] if p["net"] == net]
            row = {"ref": ref, "net": net, "cap": None, "cap_mm": None, "pin": None, "pin_mm": None}
            # load capacitors: net to ground, small
            caps = []
            for cref, nets in nets_of.items():
                if not re.match(r"^C\d", cref) or net not in nets or not any(gnd(n) for n in nets):
                    continue
                v = sim.parse_value(comps.get(cref, {}).get("value"))
                if v is not None and v > LOAD_MAX_F:
                    continue
                d = nearest(mine, [p for p in pads_of[cref] if p["net"] == net])
                if d:
                    caps.append((d[0], cref))
            for d, cref in sorted(caps):
                if row["cap"] is None:
                    row.update(cap=cref, cap_mm=round(d, 1))
                if d > cap_limit:
                    warnings.append(f"{ref}'s load capacitor {cref} (on {net}) is {d:.1f} mm from {ref}'s pin; keep "
                                    f"it within {cap_limit:g} mm, right beside the crystal (rules.crystal_cap_mm)")
            # the oscillator pin: a chip on this net, or through one series resistor
            reach = {net}
            for rref, nets in nets_of.items():
                if re.match(r"^R\d", rref) and net in nets and len(pads_of[rref]) == 2 and len(nets) == 2:
                    reach |= {n for n in nets if not gnd(n) and not sim.net_volts(n)}    # not a pull-up's rail
            chip = [p for p in pads if re.match(r"^(U|IC)\d", p["ref"]) and p["net"] in reach]
            d = nearest(mine, chip)
            if d:
                row.update(pin=f"{d[2]['ref']}.{d[2]['name']}", pin_mm=round(d[0], 1))
                if d[0] > pin_limit:
                    warnings.append(f"{ref} is {d[0]:.1f} mm from {d[2]['ref']}'s oscillator pin {d[2]['name']} "
                                    f"({net}); keep the crystal within {pin_limit:g} mm of the chip, with short "
                                    f"traces and nothing routed between them (rules.crystal_pin_mm)")
            rows.append(row)
    return {"crystals": rows, "warnings": warnings, "cap_limit_mm": cap_limit, "pin_limit_mm": pin_limit}
