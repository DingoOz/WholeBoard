"""Generate thermal vias and local copper pour specs under hot parts from the thermal report."""

from __future__ import annotations

import re
import uuid
from pathlib import Path

from . import sexpr

HOT_TEMP_C = 55.0
HOT_POWER_MW = 250.0


def plan_thermal_vias(spec: dict, thermal_rows: list[dict], geo: dict | None = None,
                      threshold_c: float = HOT_TEMP_C) -> list[dict]:
    """Plan grounded thermal via arrays under hot components from the thermal report.
    Returns a list of {ref, value, temp_c, power_mw, x_mm, y_mm, vias: [{x, y, drill, size, net}], pour_mm}."""
    fps = {f["ref"]: f for f in (geo or {}).get("footprints") or []}
    comps = {c["ref"]: c for c in spec.get("components") or []}
    gnd_net = next((n["name"] for n in spec.get("nets") or []
                    if re.match(r"^(GND|PGND|AGND|VSS)$", n["name"], re.I)), "GND")
    plans: list[dict] = []
    for row in thermal_rows or []:
        temp = float(row.get("temp_c") or 0)
        pwr = float(row.get("power_mw") or 0)
        if temp < threshold_c and pwr < HOT_POWER_MW:
            continue
        ref = row.get("ref")
        if not ref or ref not in comps:
            continue
        fp = fps.get(ref)
        pl = comps[ref].get("placement") or {}
        cx = float(fp["x"] if fp and "x" in fp else pl.get("x_mm", 0))
        cy = float(fp["y"] if fp and "y" in fp else pl.get("y_mm", 0))
        if cx == 0 and cy == 0 and not fp and not pl:
            continue
        # 2x2 grid for moderately hot parts, 3x3 grid for >= 75 C or >= 600 mW
        n = 3 if (temp >= 75.0 or pwr >= 600.0) else 2
        pitch = 1.0
        half = (n - 1) * pitch / 2.0
        vias = []
        for ix in range(n):
            for iy in range(n):
                vias.append({
                    "x": round(cx - half + ix * pitch, 3),
                    "y": round(cy - half + iy * pitch, 3),
                    "drill": 0.3,
                    "size": 0.6,
                    "net": gnd_net,
                })
        plans.append({
            "ref": ref,
            "value": row.get("value") or comps[ref].get("value") or "",
            "temp_c": round(temp, 1),
            "power_mw": round(pwr, 1),
            "x_mm": round(cx, 3),
            "y_mm": round(cy, 3),
            "vias": vias,
            "pour_mm": round(n * pitch + 2.0, 2),
        })
    return plans


def inject_thermal_vias(pcb_path: Path, plans: list[dict]) -> int:
    """Insert planned thermal vias into a KiCad .kicad_pcb file on the GND net. Returns count inserted."""
    if not plans or not pcb_path.exists():
        return 0
    tree = sexpr.parse(pcb_path.read_text(encoding="utf-8"))
    nets = {str(n[2]): int(n[1]) for n in sexpr.find_all(tree, "net") if len(n) >= 3}
    added = 0
    for pl in plans:
        for v in pl.get("vias") or []:
            net_id = nets.get(v["net"])
            if net_id is None:
                continue
            node = [
                sexpr.Sym("via"),
                sexpr.S(sexpr.Sym("at"), v["x"], v["y"]),
                sexpr.S(sexpr.Sym("size"), v["size"]),
                sexpr.S(sexpr.Sym("drill"), v["drill"]),
                sexpr.S(sexpr.Sym("layers"), "F.Cu", "B.Cu"),
                sexpr.S(sexpr.Sym("net"), net_id),
                [sexpr.Sym("uuid"), str(uuid.uuid4())],
            ]
            tree.append(node)
            added += 1
    if added:
        pcb_path.write_text(sexpr.dumps(tree), encoding="utf-8")
    return added
