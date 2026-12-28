"""Revision history: a summary of every build, comparisons between two designs, and restoring one."""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

from .project import Project


def _spec(rdir: Path) -> dict | None:
    try:
        return json.loads((rdir / "design.json").read_text())
    except (OSError, ValueError):
        return None


def rev_dirs(p: Project) -> list[tuple[int, Path]]:
    out = []
    for d in p.root.glob("rev*"):
        m = re.fullmatch(r"rev(\d+)", d.name)
        if m and d.is_dir() and (d / "design.json").exists():
            out.append((int(m.group(1)), d))
    return sorted(out)


def record(p: Project, rev: int, result: dict, started: float) -> dict:
    """Write rev<N>/summary.json after a build (successful or not)."""
    rdir = p.root / f"rev{rev}"
    spec = _spec(rdir) or {}
    b = spec.get("board") or {}
    try:
        q = json.loads((rdir / "quote.json").read_text())
    except (OSError, ValueError):
        q = None
    prev = None
    for n, d in reversed(rev_dirs(p)):
        if n < rev:
            prev = _spec(d)
            break
    s = {
        "revision": rev, "time": time.time(), "build_s": round(time.time() - started, 1),
        "ok": bool(result.get("ok")), "stage": result.get("stage"),
        "errors": [str(e) for e in (result.get("errors") or [])][:6],
        "board": {"width_mm": b.get("width_mm"), "height_mm": b.get("height_mm"), "layers": b.get("layers")},
        "parts": len(spec.get("components") or []), "nets": len(spec.get("nets") or []),
        "total": (q or {}).get("total"), "per_board": (q or {}).get("per_board"),
        "image": f"rev{rev}/render-iso.png" if (rdir / "render-iso.png").exists() else None,
        "changes": brief(compare(prev, spec)) if prev else "first design",
        "by": result.get("by") or "",
    }
    ke = result.get("kicad_edits")
    if ke:
        s["kicad_edits"] = {k: ke.get(k) for k in ("hand_placed", "held", "nets", "new")}
    (rdir / "summary.json").write_text(json.dumps(s, indent=1))
    return s


def listing(p: Project) -> list[dict]:
    out = []
    for n, d in rev_dirs(p):
        try:
            s = json.loads((d / "summary.json").read_text())
        except (OSError, ValueError):
            spec = _spec(d) or {}
            s = {"revision": n, "time": (d / "design.json").stat().st_mtime, "ok": None,
                 "parts": len(spec.get("components") or []), "nets": len(spec.get("nets") or []),
                 "board": {k: (spec.get("board") or {}).get(k) for k in ("width_mm", "height_mm", "layers")},
                 "image": f"rev{n}/render-iso.png" if (d / "render-iso.png").exists() else None, "changes": ""}
        s["current"] = n == p.state.get("revision")
        out.append(s)
    return out


def compare(a: dict | None, b: dict | None) -> dict:
    """What changed from design a to design b: parts, values, footprints, LCSC numbers, nets, board."""
    a, b = a or {}, b or {}
    ca = {c["ref"]: c for c in a.get("components") or []}
    cb = {c["ref"]: c for c in b.get("components") or []}
    changed = []
    for r in sorted(set(ca) & set(cb), key=_ref_key):
        diffs = {k: [ca[r].get(k), cb[r].get(k)] for k in ("value", "footprint", "lcsc", "symbol")
                 if (ca[r].get(k) or "") != (cb[r].get(k) or "")}
        pa, pb = ca[r].get("placement") or {}, cb[r].get("placement") or {}
        if pa != pb and (pa or pb):
            diffs["placement"] = [pa or None, pb or None]
        if diffs:
            changed.append({"ref": r, "changes": diffs})
    na = {n["name"]: set(n.get("pins") or []) for n in a.get("nets") or []}
    nb = {n["name"]: set(n.get("pins") or []) for n in b.get("nets") or []}
    net_changes = []
    for n in sorted(set(na) & set(nb)):
        if na[n] != nb[n]:
            net_changes.append({"net": n, "added": sorted(nb[n] - na[n]), "removed": sorted(na[n] - nb[n])})
    ba, bb = a.get("board") or {}, b.get("board") or {}
    board = {k: [ba.get(k), bb.get(k)] for k in sorted(set(ba) | set(bb)) if ba.get(k) != bb.get(k)}
    rules = {k: [(a.get("rules") or {}).get(k), (b.get("rules") or {}).get(k)]
             for k in sorted(set(a.get("rules") or {}) | set(b.get("rules") or {}))
             if (a.get("rules") or {}).get(k) != (b.get("rules") or {}).get(k)}
    return {"parts_added": [_part(cb[r]) for r in sorted(set(cb) - set(ca), key=_ref_key)],
            "parts_removed": [_part(ca[r]) for r in sorted(set(ca) - set(cb), key=_ref_key)],
            "parts_changed": changed,
            "nets_added": [{"net": n, "pins": sorted(nb[n])} for n in sorted(set(nb) - set(na))],
            "nets_removed": [{"net": n, "pins": sorted(na[n])} for n in sorted(set(na) - set(nb))],
            "nets_changed": net_changes, "board": board, "rules": rules}


def brief(d: dict) -> str:
    """One line for a comparison, e.g. '+2 parts, R3 value 10k → 4k7, board 40 → 45 mm wide'."""
    bits = []
    if d["parts_added"]:
        bits.append(f"+{len(d['parts_added'])} part{'s' if len(d['parts_added']) != 1 else ''} "
                    f"({', '.join(x['ref'] for x in d['parts_added'][:4])})")
    if d["parts_removed"]:
        bits.append(f"−{len(d['parts_removed'])} part{'s' if len(d['parts_removed']) != 1 else ''} "
                    f"({', '.join(x['ref'] for x in d['parts_removed'][:4])})")
    for c in d["parts_changed"][:4]:
        k, (old, new) = next((k, v) for k, v in c["changes"].items() if k != "placement") \
            if any(k != "placement" for k in c["changes"]) else ("placement", (None, None))
        bits.append(f"{c['ref']} moved" if k == "placement" else f"{c['ref']} {k} {old or '–'} → {new or '–'}")
    if len(d["parts_changed"]) > 4:
        bits.append(f"{len(d['parts_changed']) - 4} more parts changed")
    nn = len(d["nets_added"]) + len(d["nets_removed"]) + len(d["nets_changed"])
    if nn:
        bits.append(f"{nn} net{'s' if nn != 1 else ''} changed")
    for k, (old, new) in list(d["board"].items())[:3]:
        if not isinstance(old, (dict, list)) and not isinstance(new, (dict, list)):
            bits.append(f"board {k.replace('_mm', '').replace('_', ' ')} {old} → {new}")
        else:
            bits.append(f"board {k.replace('_', ' ')} changed")
    if d["rules"]:
        bits.append("design rules changed")
    return ", ".join(bits) or "no design changes (rebuilt)"


def _part(c: dict) -> dict:
    return {k: c.get(k) for k in ("ref", "value", "footprint", "lcsc")}


def _ref_key(ref: str):
    m = re.match(r"([A-Za-z_]+)(\d+)", ref)
    return (m.group(1), int(m.group(2))) if m else (ref, 0)


def load(p: Project, rev: int) -> dict:
    spec = _spec(p.root / f"rev{int(rev)}")
    if spec is None:
        raise KeyError(f"revision {rev} not found")
    return spec


def _board_geo(p: Project, rev: int) -> dict:
    """Read board geometry for revision `rev` (from routed/placed .kicad_pcb, or fall back to design.json)."""
    rdir = p.root / f"rev{int(rev)}"
    pcbs = sorted(rdir.glob("*-routed.kicad_pcb")) or sorted(rdir.glob("*.kicad_pcb"))
    if pcbs:
        from .kicad import geometry
        try:
            return geometry.read(pcbs[0])
        except Exception:  # noqa: BLE001
            pass
    spec = _spec(rdir) or {}
    b = spec.get("board") or {}
    fps = []
    for c in spec.get("components") or []:
        pl = c.get("placement") or {}
        if "x_mm" in pl and "y_mm" in pl:
            fps.append({"ref": c["ref"], "x": float(pl["x_mm"]), "y": float(pl["y_mm"]),
                        "rot": float(pl.get("rotation") or 0), "side": "B.Cu" if pl.get("side") == "bottom" else "F.Cu"})
    return {"outline": {"w": float(b.get("width_mm") or 0), "h": float(b.get("height_mm") or 0)},
            "footprints": fps, "tracks": [], "vias": []}


def compare_boards(p: Project, rev_a: int, rev_b: int) -> dict:
    """3D / board overlay diff between two revisions: moved parts, added/removed parts, extra tracks and outline."""
    ga, gb = _board_geo(p, rev_a), _board_geo(p, rev_b)
    fa = {f["ref"]: f for f in ga.get("footprints") or []}
    fb = {f["ref"]: f for f in gb.get("footprints") or []}
    moved = []
    for ref in sorted(set(fa) & set(fb), key=_ref_key):
        a, b = fa[ref], fb[ref]
        dx, dy = float(b.get("x", 0)) - float(a.get("x", 0)), float(b.get("y", 0)) - float(a.get("y", 0))
        drot = (float(b.get("rot", 0)) - float(a.get("rot", 0))) % 360
        dist = (dx * dx + dy * dy) ** 0.5
        if dist > 0.05 or drot > 0.5 or a.get("side") != b.get("side"):
            moved.append({"ref": ref,
                          "from": {"x": a.get("x", 0), "y": a.get("y", 0), "rot": a.get("rot", 0), "side": a.get("side", "F.Cu")},
                          "to": {"x": b.get("x", 0), "y": b.get("y", 0), "rot": b.get("rot", 0), "side": b.get("side", "F.Cu")},
                          "delta_mm": round(dist, 2)})

    def _trk_key(t: dict) -> tuple:
        a, b = t.get("a") or [0, 0], t.get("b") or [0, 0]
        p1, p2 = (round(float(a[0]), 2), round(float(a[1]), 2)), (round(float(b[0]), 2), round(float(b[1]), 2))
        if p2 < p1:
            p1, p2 = p2, p1
        return (t.get("layer", ""), t.get("net", ""), p1, p2)

    ta = {_trk_key(t): t for t in ga.get("tracks") or []}
    tb = {_trk_key(t): t for t in gb.get("tracks") or []}
    oa, ob = ga.get("outline") or {}, gb.get("outline") or {}
    outline_a = [round(float(oa.get("w") or 0), 2), round(float(oa.get("h") or 0), 2)]
    outline_b = [round(float(ob.get("w") or 0), 2), round(float(ob.get("h") or 0), 2)]
    return {
        "rev_a": rev_a, "rev_b": rev_b,
        "outline": {"a": outline_a, "b": outline_b, "changed": outline_a != outline_b},
        "moved_parts": moved,
        "added_parts": [fb[r] for r in sorted(set(fb) - set(fa), key=_ref_key)],
        "removed_parts": [fa[r] for r in sorted(set(fa) - set(fb), key=_ref_key)],
        "added_tracks": [tb[k] for k in set(tb) - set(ta)],
        "removed_tracks": [ta[k] for k in set(ta) - set(tb)],
    }
