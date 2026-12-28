"""Live stock check before ordering: JLCPCB's stock moves daily, so check again right before you order."""

from __future__ import annotations

import re
import time
from concurrent.futures import ThreadPoolExecutor

from . import parts as jparts, savings
from .quote import bom_rows, pricing

EOL_RE = re.compile(r"\b(EOL|END\s+OF\s+LIFE|OBSOLETE|DISCONTINUED)\b", re.I)
NRND_RE = re.compile(r"\b(NRND|NOT\s+RECOMMENDED\s+FOR\s+NEW\s+DESIGNS?|LAST\s+TIME\s+BUY|LTB)\b", re.I)
PASSIVE_REF_RE = re.compile(r"^(R|C|L|FB|RN|RA|D|LED|TP|H|MH|FID)\d+", re.I)


def lifecycle_flag(part: dict | None, order_qty: int = 1) -> str:
    """Return 'eol', 'nrnd', 'low-stock', or 'ok' from JLCPCB part metadata."""
    if not part or part == "error":
        return "unknown"
    text = f"{part.get('no_buy_reason') or ''} {part.get('description') or ''} {part.get('status') or ''}"
    if EOL_RE.search(text) or (part.get("buyable") is False and not NRND_RE.search(text)):
        return "eol"
    if NRND_RE.search(text):
        return "nrnd"
    stock_n = int(part.get("stock") or 0)
    if stock_n < max(5 * order_qty, 100):
        return "low-stock"
    return "ok"


def annotate_second_sources(spec: dict, lookup_fn=None) -> list[str]:
    """Populate `alt_lcsc` and `lifecycle` on bought components when JLCPCB lists a drop-in,
    and return supply-chain warnings for EOL/NRND/low-stock or single-source unique parts."""
    lookup_fn = lookup_fn or jparts.lookup
    warnings: list[str] = []
    for c in spec.get("components") or []:
        if c.get("dnp"):
            continue
        lcsc = (c.get("lcsc") or "").strip()
        if not lcsc:
            continue
        try:
            part = lookup_fn(lcsc)
        except Exception:  # noqa: BLE001
            part = None
        if isinstance(part, dict):
            if not c.get("alt_lcsc") and part.get("alternative"):
                c["alt_lcsc"] = str(part["alternative"])
            flag = lifecycle_flag(part, 1)
            c["lifecycle"] = flag
            if flag == "eol":
                warnings.append(f"{c['ref']} ({c.get('value') or lcsc}): part {lcsc} is EOL/discontinued"
                                + (f" (alternate: {c['alt_lcsc']})" if c.get("alt_lcsc") else " with no second source"))
            elif flag == "nrnd":
                warnings.append(f"{c['ref']} ({c.get('value') or lcsc}): part {lcsc} is NRND"
                                + (f" (alternate: {c['alt_lcsc']})" if c.get("alt_lcsc") else ""))
            elif flag == "low-stock":
                warnings.append(f"{c['ref']} ({c.get('value') or lcsc}): low JLCPCB stock ({part.get('stock', 0)} left)")
        is_unique = not PASSIVE_REF_RE.match(str(c.get("ref") or ""))
        if is_unique and not c.get("alt_lcsc") and not c.get("alt_mpn"):
            c["single_source"] = True
            warnings.append(f"{c['ref']} ({c.get('value') or lcsc}): unique part with no second source (alt_lcsc)")
        else:
            c["single_source"] = False
    return warnings


def _fresh(code: str):
    try:
        return jparts.lookup(code, fresh=True)
    except Exception:  # noqa: BLE001 - unreachable counts as unknown, not as out of stock
        return "error"


def check(spec: dict, opts: dict, log=lambda *_: None) -> dict:
    """Every BOM line against JLCPCB's live stock for the boards being assembled."""
    asm = pricing()["assembly"].get(opts.get("pcba_type") or "economic") or {}
    boards = max(int(opts.get("assembly_quantity") or 2), int(asm.get("min_boards") or 2)) if opts.get("assembly", True) \
        else int(opts.get("quantity") or 5)
    rows = bom_rows(spec)
    codes = sorted({r["lcsc"] for r in rows if r["lcsc"]})
    log(f"Checking live JLCPCB stock for {len(codes)} parts")
    with ThreadPoolExecutor(max_workers=6) as ex:
        info = dict(zip(codes, ex.map(_fresh, codes)))
    lines, to_replace = [], []
    for r in rows:
        per = len(r["refs"])
        need = per * boards
        line = {"refs": r["refs"], "value": r["value"], "lcsc": r["lcsc"] or None,
                "footprint": r["footprint"].split(":")[-1], "per_board": per, "need": need}
        part = info.get(r["lcsc"]) if r["lcsc"] else None
        if not r["lcsc"]:
            line.update(status="no LCSC number", note="JLCPCB cannot assemble it; fit it by hand or add an LCSC part")
        elif part == "error":
            line.update(status="unknown", note="JLCPCB did not answer; try again")
        elif not part:
            line.update(status="not found", note="JLCPCB does not list this part number")
        else:
            order = max(need, part.get("min_order") or 1)
            line.update(mpn=part.get("mpn"), library_type=part.get("library_type"), stock=part["stock"],
                        order_qty=order, unit=jparts.unit_price(part, order))
            if not part.get("buyable", True):
                line.update(status="unavailable", note=part.get("no_buy_reason") or "JLCPCB no longer sells it")
            elif part["stock"] < order:
                line.update(status="short", note=f"only {part['stock']} in stock, {order} needed"
                            + (f"; restock expected {part['restock_date']}" if part.get("restock_date") else ""))
            elif part["stock"] < max(5 * order, 100):
                line.update(status="low", note=f"{part['stock']} left: it could sell out before your order is placed")
            else:
                line["status"] = "ok"
            if part.get("alternative"):
                line["jlc_alternative"] = part["alternative"]
            line["alt_lcsc"] = r.get("alt_lcsc") or part.get("alternative") or None
            line["lifecycle"] = lifecycle_flag(part, order)
            line["single_source"] = (not any(PASSIVE_REF_RE.match(ref) for ref in r["refs"])) and not line["alt_lcsc"]
            if line["status"] == "ok" and part.get("library_type") == "extended":
                line["note"] = f"extended part: ${asm.get('extended_part_fee', 3.0):g} feeder fee"
        lines.append(line)
        if line["status"] in ("short", "unavailable", "not found", "low"):
            to_replace.append({**line, "status": "short stock" if line["status"] != "low" else "low",
                               "total": (line.get("unit") or 0) * (line.get("order_qty") or 0)})
    replacements = []
    if to_replace:
        log(f"Looking for in-stock replacements for {len(to_replace)} parts")
        fake = {"components": {"lines": [{**l, "status": "short stock"} for l in to_replace]},
                "assembly": {"boards": boards, "type": opts.get("pcba_type") or "economic"}}
        try:
            replacements = savings.find(fake, spec, log)["suggestions"]
        except Exception as e:  # noqa: BLE001
            log(f"Replacement search failed: {e}")
    bad = [l for l in lines if l["status"] in ("short", "unavailable", "not found")]
    return {"checked_at": time.strftime("%Y-%m-%d %H:%M"), "boards": boards, "lines": lines,
            "ok": not bad, "problems": len(bad), "low": sum(l["status"] == "low" for l in lines),
            "extended": sum(l.get("library_type") == "extended" for l in lines),
            "replacements": replacements}
