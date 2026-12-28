"""Board variants (SKUs): produce multiple BOMs, CPLs and quotes from one schematic and PCB.

Supports two equivalent notations on a design spec:
1. Top-level `variants` dict or list:
   "variants": {
     "no_radio": {"name": "Without Radio", "dnp": ["U2", "C10", "ANT1"]},
     "poe": {"name": "With PoE", "fit": ["U10", "J3"]}
   }
2. Per-component `dnp` map:
   {"ref": "U2", ..., "dnp": {"default": false, "no_radio": true}}

The "default" variant keeps KiCad's single boolean `dnp` flag so existing projects rebuild unchanged.
"""

from __future__ import annotations

import copy
import csv
import re
from pathlib import Path

from . import design, revisions
from .jlc import quote


def _is_dnp_default(c: dict) -> bool:
    d = c.get("dnp")
    if isinstance(d, dict):
        return bool(d.get("default", False))
    return bool(d)


def list_variants(spec: dict) -> list[dict]:
    """Return all declared variants as [{id, name, dnp_refs, fit_refs}], always starting with 'default'
    when any non-default variant exists. Returns [] when the spec has no variants."""
    spec = design.normalise(spec)
    found: dict[str, dict] = {}
    raw = spec.get("variants")
    if isinstance(raw, dict):
        for vid, cfg in raw.items():
            vid_s = re.sub(r"[^A-Za-z0-9_-]+", "_", str(vid)).strip("_") or "variant"
            cfg = cfg if isinstance(cfg, dict) else {}
            found[vid_s] = {
                "id": vid_s,
                "name": str(cfg.get("name") or vid),
                "dnp": set(cfg.get("dnp") or []),
                "fit": set(cfg.get("fit") or []),
            }
    elif isinstance(raw, list):
        for cfg in raw:
            if not isinstance(cfg, dict) or not cfg.get("id"):
                continue
            vid_s = re.sub(r"[^A-Za-z0-9_-]+", "_", str(cfg["id"])).strip("_") or "variant"
            found[vid_s] = {
                "id": vid_s,
                "name": str(cfg.get("name") or cfg["id"]),
                "dnp": set(cfg.get("dnp") or []),
                "fit": set(cfg.get("fit") or []),
            }
    # Per-component dnp maps
    for c in spec.get("components") or []:
        d = c.get("dnp")
        if isinstance(d, dict):
            for vid, is_dnp in d.items():
                if vid == "default":
                    continue
                vid_s = re.sub(r"[^A-Za-z0-9_-]+", "_", str(vid)).strip("_") or "variant"
                entry = found.setdefault(vid_s, {"id": vid_s, "name": str(vid), "dnp": set(), "fit": set()})
                if is_dnp:
                    entry["dnp"].add(c["ref"])
                else:
                    entry["fit"].add(c["ref"])
    if not found:
        return []
    default_dnp = sorted(c["ref"] for c in spec.get("components") or [] if _is_dnp_default(c))
    out = [{"id": "default", "name": "Default", "dnp": default_dnp, "fit": []}]
    for vid, v in found.items():
        if vid == "default":
            continue
        out.append({"id": vid, "name": v["name"], "dnp": sorted(v["dnp"]), "fit": sorted(v["fit"])})
    return out


def apply(spec: dict, variant_id: str) -> dict:
    """Return a copy of `spec` with every component's `dnp` resolved to a concrete bool for `variant_id`."""
    out = copy.deepcopy(design.normalise(spec))
    vlist = {v["id"]: v for v in list_variants(out)}
    v = vlist.get(variant_id)
    dnp_set = set(v["dnp"]) if v else set()
    fit_set = set(v["fit"]) if v else set()
    for c in out["components"]:
        ref = c["ref"]
        raw_dnp = c.get("dnp")
        if isinstance(raw_dnp, dict):
            if variant_id in raw_dnp:
                is_dnp = bool(raw_dnp[variant_id])
            else:
                is_dnp = bool(raw_dnp.get("default", False))
        else:
            is_dnp = bool(raw_dnp)
        if variant_id != "default":
            if ref in dnp_set:
                is_dnp = True
            elif ref in fit_set:
                is_dnp = False
        c["dnp"] = is_dnp
    return out


def filter_cpl(cpl_path: Path, dnp_refs: set[str], out_path: Path) -> Path:
    """Write a variant CPL CSV excluding any reference in `dnp_refs`."""
    with open(cpl_path, newline="") as fin, open(out_path, "w", newline="") as fout:
        r = csv.reader(fin)
        w = csv.writer(fout)
        header = next(r, None)
        if header:
            w.writerow(header)
        for row in r:
            if row and row[0].strip() not in dnp_refs:
                w.writerow(row)
    return out_path


def build_all(spec: dict, fab_dir: Path, opts: dict, cpl_path: Path | None = None,
              geo: dict | None = None, log=lambda *_: None) -> list[dict]:
    """Generate per-variant BOM CSV, CPL CSV (when master CPL exists) and quote for every variant."""
    vlist = list_variants(spec)
    if not vlist:
        return []
    name = design.normalise(spec)["name"]
    fab_dir.mkdir(parents=True, exist_ok=True)
    results: list[dict] = []
    for v in vlist:
        vid = v["id"]
        vspec = apply(spec, vid)
        dnp_refs = {c["ref"] for c in vspec["components"] if c.get("dnp")}
        fitted = [c["ref"] for c in vspec["components"] if not c.get("dnp") and not design.copper_only(c.get("footprint"))]
        rows = quote.bom_rows(vspec)
        bom_path = quote.write_bom(rows, fab_dir / f"{name}-{vid}-bom.csv")
        vcpl = None
        if cpl_path and cpl_path.exists():
            vcpl = filter_cpl(cpl_path, dnp_refs, fab_dir / f"{name}-{vid}-cpl.csv")
        q = quote.full_quote(vspec, opts, log, geo)
        results.append({
            "id": vid,
            "name": v["name"],
            "fitted": len(fitted),
            "dnp": sorted(dnp_refs),
            "bom": str(bom_path),
            "cpl": str(vcpl) if vcpl else None,
            "total": q["total"],
            "per_board": q["per_board"],
            "quote": q,
        })
    return results


def compare_variants(spec: dict, a_id: str, b_id: str) -> dict:
    """Compare two variants of the same spec (fitted vs DNP parts and BOM differences)."""
    sa, sb = apply(spec, a_id), apply(spec, b_id)
    fit_a = {c["ref"] for c in sa["components"] if not c.get("dnp")}
    fit_b = {c["ref"] for c in sb["components"] if not c.get("dnp")}
    return {
        "a": a_id,
        "b": b_id,
        "fitted_only_in_a": sorted(fit_a - fit_b),
        "fitted_only_in_b": sorted(fit_b - fit_a),
        "diff": revisions.compare(sa, sb),
    }
