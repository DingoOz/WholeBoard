"""Multi-board products: several board specs in one project folder, a harness.json listing
board-to-board connector pairs, interconnect checks, and one combined quote."""

from __future__ import annotations

import json
import re
from pathlib import Path

from . import design, sim
from .jlc import quote

GND_RE = re.compile(r"^(A|D|P|S|C)?GND\w*$|^VSS\w*$|^0V$", re.I)


def save_project(folder: Path, boards: dict[str, dict], harness: dict) -> Path:
    """Save a multi-board project: boards/<id>/design.json plus harness.json."""
    folder.mkdir(parents=True, exist_ok=True)
    bdir = folder / "boards"
    bdir.mkdir(exist_ok=True)
    for bid, spec in boards.items():
        d = bdir / bid
        d.mkdir(exist_ok=True)
        (d / "design.json").write_text(json.dumps(spec, indent=1))
    hpath = folder / "harness.json"
    hpath.write_text(json.dumps({**harness, "boards": sorted(boards.keys())}, indent=1))
    return hpath


def load_project(folder: Path) -> tuple[dict[str, dict], dict]:
    """Load boards/<id>/design.json and harness.json from a multi-board project folder."""
    hpath = folder / "harness.json"
    harness = json.loads(hpath.read_text()) if hpath.exists() else {"links": []}
    boards: dict[str, dict] = {}
    bdir = folder / "boards"
    if bdir.is_dir():
        for d in sorted(bdir.iterdir()):
            sp = d / "design.json"
            if d.is_dir() and sp.exists():
                boards[d.name] = json.loads(sp.read_text())
    return boards, harness


def _connector_pins(spec: dict, ref: str) -> dict[str, str]:
    """Map pad -> net name for connector `ref` in `spec`."""
    pin_net = design.pin_net_map(design.normalise(spec))
    prefix = f"{ref}."
    return {k[len(prefix):]: v for k, v in pin_net.items() if k.startswith(prefix)}


def _has_comp(spec: dict, ref: str) -> bool:
    return any(c.get("ref") == ref for c in spec.get("components") or [])


def check_harness(boards: dict[str, dict], harness: dict) -> dict:
    """Verify every board-to-board link in harness.json:
    - both boards and connectors exist
    - mapped pins exist on both connectors
    - ground connects to ground and power rail voltages match (e.g. +5V must not mate to +3V3)
    """
    errors: list[str] = []
    warnings: list[str] = []
    link_reports: list[dict] = []

    for i, link in enumerate(harness.get("links") or []):
        lname = link.get("name") or f"link_{i + 1}"
        src, dst = link.get("from") or {}, link.get("to") or {}
        ba, ca = src.get("board"), src.get("connector")
        bb, cb = dst.get("board"), dst.get("connector")
        if ba not in boards:
            errors.append(f"{lname}: source board '{ba}' not found")
            continue
        if bb not in boards:
            errors.append(f"{lname}: target board '{bb}' not found")
            continue
        if not _has_comp(boards[ba], ca):
            errors.append(f"{lname}: connector {ca} not found on board '{ba}'")
            continue
        if not _has_comp(boards[bb], cb):
            errors.append(f"{lname}: connector {cb} not found on board '{bb}'")
            continue

        pins_a = _connector_pins(boards[ba], ca)
        pins_b = _connector_pins(boards[bb], cb)
        pmap = link.get("pin_map")
        if not pmap:
            # Default 1:1 pin mapping over all connected pins
            all_pins = sorted(set(pins_a) | set(pins_b))
            pmap = {p: p for p in all_pins}

        pin_rows: list[dict] = []
        for pa, pb in pmap.items():
            na, nb = pins_a.get(str(pa)), pins_b.get(str(pb))
            status = "ok"
            note = ""
            if na is None and nb is None:
                continue
            if na is None or nb is None:
                status = "warn"
                note = f"pin {pa} ({na or 'NC'}) on {ba}.{ca} mates to pin {pb} ({nb or 'NC'}) on {bb}.{cb}"
                warnings.append(f"{lname}: {note}")
            else:
                ga, gb = bool(GND_RE.match(na)), bool(GND_RE.match(nb))
                va, vb = sim.net_volts(na), sim.net_volts(nb)
                if ga != gb:
                    status = "error"
                    note = f"ground/signal mismatch: {ba}.{ca}.{pa} ({na}) ↔ {bb}.{cb}.{pb} ({nb})"
                    errors.append(f"{lname}: {note}")
                elif va is not None and vb is not None and abs(va - vb) > 0.25:
                    status = "error"
                    note = f"voltage mismatch: {ba}.{ca}.{pa} ({na}, {va:g} V) ↔ {bb}.{cb}.{pb} ({nb}, {vb:g} V)"
                    errors.append(f"{lname}: {note}")
                elif na.upper() != nb.upper() and not (ga and gb):
                    status = "warn"
                    note = f"net names differ: {na} ↔ {nb}"
                    warnings.append(f"{lname}: {ba}.{ca}.{pa} ({na}) ↔ {bb}.{cb}.{pb} ({nb}) — {note}")
            pin_rows.append({"from_pin": str(pa), "from_net": na, "to_pin": str(pb), "to_net": nb,
                             "status": status, "note": note})
        link_reports.append({
            "name": lname,
            "kind": link.get("kind") or "cable",
            "length_mm": link.get("length_mm"),
            "from": f"{ba}.{ca}",
            "to": f"{bb}.{cb}",
            "pins": pin_rows,
        })

    return {"ok": not errors, "errors": errors, "warnings": warnings, "links": link_reports}


def quote_product(boards: dict[str, dict], harness: dict, opts: dict | None = None,
                  log=lambda *_: None) -> dict:
    """Quote all boards in the product together plus interconnect cables/harnesses."""
    opts = opts or {"quantity": 5, "assembly": True, "assembly_quantity": 2}
    qty = int(opts.get("assembly_quantity") or opts.get("quantity") or 5)
    board_quotes: dict[str, dict] = {}
    pcb_sum = asm_sum = comp_sum = ship_sum = 0.0
    for bid, spec in boards.items():
        q = quote.full_quote(spec, opts, log=log)
        board_quotes[bid] = q
        pcb_sum += (q.get("pcb") or {}).get("subtotal") or 0.0
        asm_sum += (q.get("assembly") or {}).get("subtotal") or 0.0
        comp_sum += (q.get("components") or {}).get("subtotal") or 0.0
        ship_sum += (q.get("shipping") or {}).get("subtotal") or 0.0

    # One combined shipment saves duplicate base shipping (take max shipping + 30% per extra board)
    ship_list = [((q.get("shipping") or {}).get("subtotal") or 0.0) for q in board_quotes.values()]
    combined_ship = (max(ship_list) + 0.3 * (sum(ship_list) - max(ship_list))) if ship_list else 0.0

    harness_lines: list[dict] = []
    harness_total = 0.0
    for link in harness.get("links") or []:
        unit_cost = float(link.get("cost_usd") or 1.50)
        line_total = round(unit_cost * qty, 2)
        harness_total += line_total
        harness_lines.append({
            "name": link.get("name") or "interconnect",
            "kind": link.get("kind") or "cable",
            "length_mm": link.get("length_mm"),
            "qty": qty,
            "unit_usd": unit_cost,
            "subtotal": line_total,
        })

    total = round(pcb_sum + asm_sum + comp_sum + combined_ship + harness_total, 2)
    return {
        "boards": {bid: {"total": q["total"], "per_board": q["per_board"],
                         "pcb": q["pcb"]["subtotal"],
                         "assembly": (q.get("assembly") or {}).get("subtotal", 0.0),
                         "components": (q.get("components") or {}).get("subtotal", 0.0)}
                   for bid, q in board_quotes.items()},
        "harness": {"lines": harness_lines, "subtotal": round(harness_total, 2)},
        "shipping": round(combined_ship, 2),
        "total": total,
        "per_product": round(total / max(1, qty), 2),
        "check": check_harness(boards, harness),
    }
