"""Decoupling inductance after routing: can the mounted capacitors hold each chip's rail through a current step?

When a radio transmits or an MCU wakes, its supply current steps up faster than the regulator can follow; for the
first tens of nanoseconds the decoupling capacitors supply it. What limits them then is not their capacitance but the
inductance of the loop each one makes with the chip's pins: the capacitor's own ESL, the track from the pin to the
capacitor, and the via to the ground plane. The rail holds while that impedance, 2πfL, stays under the target

    Z_target = V × rules.pdn_ripple_pct (5 %) / I_step

(or rules.pdn_z_mohm when the design gives one). I_step is the chip's peak current over its typical current, from the
simulation (the peak alone when the two are the same), shared between its supply nets.

The estimate, for each chip's supply net, takes every capacitor of 22 µF or less from that net to ground:
- ESL by case size: 0.3 nH (0201), 0.4 (0402), 0.6 (0603), 0.8 (0805), 1.0 (1206 and larger); typical MLCC figures.
- Track: the straight distance from the capacitor to the chip's nearest pin on that net, at the inductance per mm of a
  rules.power_track_mm wide microstrip over the nearest plane, L' = Z₀√ε_eff / c (IPC-2141 Z₀; about 0.7 nH/mm on a
  2-layer board, 0.3 nH/mm on JLCPCB's 4-layer stack-up).
- Via: one via to the plane at the capacitor's ground pad, L = 5.08 h (ln(4h/d) + 1) nH, h and d in inches (Howard
  Johnson, High-Speed Digital Design), h the depth of the plane, d rules.via_drill_mm.
The capacitors act in parallel. A chip's net is warned when the frequency up to which they hold the target, f_max =
Z_target / 2πL, is below rules.pdn_f_mhz (50 MHz; above that the chip's package and die capacitance take over).
It is a comparison between layouts, like the converter hot-loop figure: no plane resonance, no capacitor resonance,
no spreading inductance in the plane. Modules (RF_Module: and Module: footprints) carry their own decoupling and
are left out.
"""

from __future__ import annotations

import math
import re

from . import impedance

RIPPLE_PCT = 5.0
F_MHZ = 50.0
MAX_CAP_F = 22e-6
ESL_NH = (("0201", 0.3), ("0402", 0.4), ("0603", 0.6), ("0805", 0.8))
ESL_LARGE_NH = 1.0
C_MM_NS = 299.792458          # mm per ns
MODULE_LIBS = ("RF_Module:", "Module:")


def esl_nh(footprint: str) -> float:
    """A capacitor's ESL (nH) by its case size: 0603 in "C_0603_1608Metric"."""
    for size, nh in ESL_NH:
        if re.search(rf"(?<!\d){size}(?!\d)", footprint or ""):
            return nh
    return ESL_LARGE_NH


def track_nh_per_mm(w_mm: float, h_mm: float, er: float) -> float:
    """Inductance per mm of a microstrip, from its impedance: L' = Z₀ √ε_eff / c."""
    z0 = max(impedance.microstrip(w_mm, h_mm, er), 10.0)
    e_eff = (er + 1) / 2 + (er - 1) / 2 / math.sqrt(1 + 12 * h_mm / w_mm)
    return z0 * math.sqrt(e_eff) / C_MM_NS


def via_nh(h_mm: float, drill_mm: float) -> float:
    """A via's inductance (nH) through h_mm of board: Johnson's 5.08 h (ln(4h/d) + 1), h and d in inches."""
    h, d = h_mm / 25.4, max(drill_mm, 0.05) / 25.4
    return max(5.08 * h * (math.log(4 * h / d) + 1), 0.0)


def check(spec: dict, geo: dict, nl, parts: dict, sim_res: dict | None) -> dict:
    """spec: normalised; nl: its sim.Netlist; parts: ref -> classified sim.Part."""
    from . import sim
    rules, board = spec["rules"], spec["board"]
    ripple = float(rules.get("pdn_ripple_pct") or RIPPLE_PCT)
    f_mhz = float(rules.get("pdn_f_mhz") or F_MHZ)
    fixed_z = float(rules["pdn_z_mohm"]) / 1000 if rules.get("pdn_z_mohm") else None
    st = impedance.stackup(int(board.get("layers") or 2), float(board.get("thickness_mm") or 1.6))
    per_mm = track_nh_per_mm(float(rules.get("power_track_mm") or 0.5), st["h"], st["er"])
    l_via = via_nh(st["h"], float(rules.get("via_drill_mm") or 0.3))
    comps = {c["ref"]: c for c in spec["components"]}
    pads = [p for p in geo.get("pads") or [] if p.get("net")]
    ground = nl.ground
    steps: dict[tuple, float] = {}
    for ld in (sim_res or {}).get("loads") or []:
        peak, typ = float(ld.get("peak_ma") or 0), float(ld.get("typ_ma") or 0)
        step = peak - typ if peak > typ > 0 else peak
        for net in ld.get("nets") or []:
            steps[(ld["ref"], net)] = steps.get((ld["ref"], net), 0.0) + step / len(ld["nets"])
    if not steps and fixed_z is None:
        return {"pdn": [], "warnings": [], "note": "No simulation results and no rules.pdn_z_mohm, so the "
                "decoupling was not checked against a target impedance.", "f_mhz": f_mhz}

    rows, warnings = [], []
    cap_nets: dict[str, set] = {}
    for p in pads:
        if re.match(r"^C\d", p["ref"]):
            cap_nets.setdefault(p["ref"], set()).add(p["net"])
    for ref, part in sorted(parts.items()):
        if not re.match(r"^(U|IC)\d", ref) or part.kind in ("skip", "connector", "unsupported", "ldo", "converter"):
            continue
        if str(comps.get(ref, {}).get("footprint") or "").startswith(MODULE_LIBS):
            continue          # a module carries its own decoupling inside
        for net in sorted({part.pads[pd] for pd in nl._supply_pads(part) if part.pads.get(pd)}):
            step_ma = steps.get((ref, net))
            volts = sim.net_volts(net) or next((r["volts"] for r in (sim_res or {}).get("rails") or []
                                                if r["net"] == net), None)
            if (fixed_z is None and not step_ma) or not volts:
                continue
            pins = [p for p in pads if p["ref"] == ref and p["net"] == net]
            if not pins:
                continue
            caps = []
            for cref, nets in cap_nets.items():
                v = sim.parse_value(comps.get(cref, {}).get("value"))
                if not {net, ground} <= nets or (v is not None and v > MAX_CAP_F):
                    continue
                d = min(math.dist((a["x"], a["y"]), (b["x"], b["y"])) for a in pins
                        for b in pads if b["ref"] == cref and b["net"] == net)
                nh = esl_nh(comps.get(cref, {}).get("footprint", "")) + per_mm * d + l_via
                caps.append({"ref": cref, "distance_mm": round(d, 1), "nh": round(nh, 2)})
            caps.sort(key=lambda c: c["nh"])
            target = fixed_z if fixed_z is not None else volts * ripple / 100 / (step_ma / 1000)
            row = {"ref": ref, "net": net, "volts": volts, "step_ma": round(step_ma, 1) if step_ma else None,
                   "target_mohm": round(target * 1000, 1), "caps": caps[:8], "l_nh": None, "f_max_mhz": None}
            if caps:
                l_eff = 1 / sum(1 / c["nh"] for c in caps)
                f_max = target / (2 * math.pi * l_eff * 1e-9) / 1e6
                row.update(l_nh=round(l_eff, 2), f_max_mhz=round(f_max, 1))
                if f_max < f_mhz:
                    near = ", ".join(f"{c['ref']} {c['distance_mm']:g} mm" for c in caps[:3])
                    why = (f"a {step_ma:.0f} mA step within {ripple:g} %" if fixed_z is None
                           else f"rules.pdn_z_mohm {target * 1000:g} mΩ")
                    warnings.append(f"{ref} on {net}: its decoupling ({near}) adds up to about {l_eff:.1f} nH, which "
                                    f"holds {target * 1000:.0f} mΩ ({why}) only up to {f_max:.0f} MHz, short of "
                                    f"{f_mhz:g} MHz. Move the 100 nF capacitors to the pins, add one per pin, or "
                                    f"bring a ground plane closer (rules.pdn_f_mhz)")
            rows.append(row)          # no capacitor at all: the decoupling check warns it
    return {"pdn": rows, "warnings": warnings, "note": "", "f_mhz": f_mhz,
            "track_nh_per_mm": round(per_mm, 2), "via_nh": round(l_via, 2)}
