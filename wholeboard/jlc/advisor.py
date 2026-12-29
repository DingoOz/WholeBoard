"""Stackup and cost advisor: propose cheaper build options that still meet the design's rules."""

from __future__ import annotations

import copy

from .. import design
from . import panel, quote


def advise(spec: dict, current_quote: dict, opts: dict | None = None) -> list[dict]:
    """Evaluate cheaper stackup, outline, impedance and panel options against `current_quote`.
    Returns a list of suggestions sorted by largest saving first."""
    spec = design.normalise(spec)
    opts = dict(opts or {})
    P = quote.pricing()
    b = spec["board"]
    w, h, layers = float(b["width_mm"]), float(b["height_mm"]), int(b["layers"])
    qty = int(current_quote.get("quantity") or opts.get("quantity") or 5)
    opts_full = {**opts, "thickness_mm": b.get("thickness_mm", 1.6)}
    cur_pcb = float((current_quote.get("pcb") or {}).get("subtotal") or quote.pcb_price(w, h, layers, qty, opts_full, P)[1])
    has_imp = bool(spec.get("impedance"))
    n_parts = len(spec.get("components") or [])
    n_nets = len(spec.get("nets") or [])
    suggestions: list[dict] = []

    # 1. Layer count reduction (6 -> 4, or 4 -> 2 when impedance/density allow)
    if layers == 6:
        _, p4 = quote.pcb_price(w, h, 4, qty, opts_full, P)
        if cur_pcb - p4 > 0.5:
            suggestions.append({
                "kind": "layers",
                "title": "Switch from 6 layers to 4 layers",
                "saving_usd": round(cur_pcb - p4, 2),
                "new_pcb_usd": round(p4, 2),
                "note": "4 layers is substantially cheaper at JLCPCB; verify routing still completes cleanly.",
                "patch": {"board": {"layers": 4}},
            })
    if layers == 4 and not has_imp and n_parts <= 45 and n_nets <= 45:
        _, p2 = quote.pcb_price(w, h, 2, qty, opts_full, P)
        if cur_pcb - p2 > 0.5:
            suggestions.append({
                "kind": "layers",
                "title": "Switch from 4 layers to 2 layers",
                "saving_usd": round(cur_pcb - p2, 2),
                "new_pcb_usd": round(p2, 2),
                "note": "No controlled-impedance nets are declared and part density fits 2 layers.",
                "patch": {"board": {"layers": 2}},
            })

    # 2. Impedance control toggle (if enabled in opts but no impedance rules on spec)
    if opts.get("impedance_control") and not has_imp:
        o2 = {**opts_full, "impedance_control": False}
        _, p_no_imp = quote.pcb_price(w, h, layers, qty, o2, P)
        if cur_pcb - p_no_imp > 0.5:
            suggestions.append({
                "kind": "impedance",
                "title": "Turn off paid impedance control",
                "saving_usd": round(cur_pcb - p_no_imp, 2),
                "new_pcb_usd": round(p_no_imp, 2),
                "note": "No controlled-impedance nets are specified in the design rules.",
                "patch": {"options": {"impedance_control": False}},
            })

    # 3. Smaller outline to fit JLCPCB's 100 x 100 mm promotional tier
    if (w > 100 or h > 100) and w <= 120 and h <= 120:
        nw, nh = min(w, 99.0), min(h, 99.0)
        _, p_small = quote.pcb_price(nw, nh, layers, qty, opts_full, P)
        if cur_pcb - p_small > 0.5:
            suggestions.append({
                "kind": "outline",
                "title": f"Shrink outline from {w:g}×{h:g} mm to {nw:g}×{nh:g} mm (≤100×100 mm tier)",
                "saving_usd": round(cur_pcb - p_small, 2),
                "new_pcb_usd": round(p_small, 2),
                "note": "Boards within 100×100 mm qualify for JLCPCB's small-board price tier.",
                "patch": {"board": {"width_mm": nw, "height_mm": nh}},
            })

    # 4. Panelisation savings (if a panel option gives a lower per-board price)
    pan_raw = current_quote.get("panel_options") or panel.options(
        spec, opts_full, lambda pw, ph, n: quote.pcb_price(pw, ph, layers, n, opts_full, P)[1]
    )
    pan_opts = pan_raw.get("options", []) if isinstance(pan_raw, dict) else (pan_raw if isinstance(pan_raw, list) else [])
    cur_per_board = cur_pcb / max(1, qty)
    best_pan = None
    for po in pan_opts:
        if not isinstance(po, dict):
            continue
        if (po.get("nx", 1) * po.get("ny", 1)) >= 2 and po.get("per_board") is not None:
            if po["per_board"] < cur_per_board - 0.05:
                if best_pan is None or po["per_board"] < best_pan["per_board"]:
                    best_pan = po
    if best_pan:
        save_per = round(cur_per_board - best_pan["per_board"], 2)
        suggestions.append({
            "kind": "panel",
            "title": f"Panelise {best_pan['nx']}×{best_pan['ny']} ({best_pan.get('boards')} boards)",
            "saving_usd": round(save_per * max(1, qty), 2),
            "per_board_usd": best_pan["per_board"],
            "note": f"Drops bare-board cost from ${cur_per_board:.2f} to ${best_pan['per_board']:.2f}/board.",
            "patch": {"options": {"panel": {"nx": best_pan["nx"], "ny": best_pan["ny"]}}},
        })

    suggestions.sort(key=lambda s: -float(s.get("saving_usd") or 0))
    return suggestions
