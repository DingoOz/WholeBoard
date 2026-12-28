"""The bring-up guide: a checklist for powering a new board for the first time, from the simulation."""

from __future__ import annotations

import re

from . import design, firmware

FLASH = {
    "ESP32": "Hold BOOT, tap RESET (or plug in USB while holding BOOT), release BOOT, then `pio run -t upload`, "
             "over the chip's own USB port, the board's USB-serial bridge, or a 3.3 V USB-serial adapter on the "
             "UART0 pins.",
    "RP2040": "Hold BOOTSEL while plugging in USB: an RPI-RP2 drive appears. Copy firmware.uf2 onto it, or run "
              "`pio run -t upload`. With a blank flash the drive appears without the button.",
    "RP2350": "Hold BOOTSEL while plugging in USB: an RP2350 drive appears. Copy firmware.uf2 onto it, or run "
              "`pio run -t upload`.",
    "STM32": "Connect an ST-Link to SWDIO, SWCLK, GND and 3V3, then `pio run -t upload`.",
    "ATmega328P": "Connect a USBasp to the ISP pins (MOSI, MISO, SCK, RESET, VCC, GND); set the fuses once with "
                  "`pio run -t fuses`, then `pio run -t upload`.",
    "ATmega32U4": "Plug in USB; if the bootloader is missing, burn it once with an ISP programmer. Then "
                  "`pio run -t upload`.",
    "ATtiny85": "Connect a USBasp to the ISP pins, then `pio run -t upload`.",
}
FINE_PITCH = re.compile(r"QFN|DFN|QFP|BGA|LGA|P0\.[45]mm|P0\.65mm|WSON|USB_C|ESP32|RF_Module", re.I)
POLAR = re.compile(r"^(D|LED)\d|^C\d.*(Tantalum|Elec|CP_)|^(BT|BAT)\d", re.I)


def _f(v, unit: str, digits: int = 3) -> str:
    if v is None:
        return "–"
    return f"{float(v):.{digits}g} {unit}"


def _antenna_step(antennas: list[dict], boxed: bool) -> dict | None:
    """Measure the antenna's match with a VNA, in the box and out of it."""
    radiators = [a for a in antennas if a["kind"] != "connector"]
    connectors = [a for a in antennas if a["kind"] == "connector"]
    if not antennas:
        return None
    items, rows = [], []
    for a in radiators or connectors:
        lo, hi = a["band_mhz"]
        rows.append([a["ref"], f"{lo:g}–{hi:g} MHz", "−10 dB or better", "", ""])
    items.append("Calibrate a VNA (a NanoVNA is enough) across the band with open, short and load standards at the end of "
                 "the cable you will connect, then sweep the return loss (S11) and note the resonance and the worst "
                 "value inside the band.")
    if connectors:
        items.append("Connect the VNA through " + ", ".join(a["ref"] for a in connectors) + " (the u.FL or SMA "
                     "connector), with the board's radio held in reset so it does not transmit into the VNA.")
    chips = [a for a in radiators if a["kind"] == "chip"]
    modules = [a for a in radiators if a["kind"] == "module"]
    if chips:
        items.append("For " + ", ".join(a["ref"] for a in chips) + ": solder a short 50 Ω pigtail (thin coax with a "
                     "u.FL plug) at the antenna feed, the shield to the nearest ground pad, and calibrate at its end. "
                     "Lift the series 0 Ω part so the VNA sees only the antenna side.")
    if modules:
        items.append("For " + ", ".join(a["ref"] for a in modules) + ": the feed is under the module's shield. "
                     "Measure where the module brings it out (its u.FL version, or a test pad); otherwise compare "
                     "the received signal strength (RSSI) against a known-good board at a fixed distance, in and out "
                     "of the box.")
    items.append(("Measure with the board fitted in its enclosure, lid closed, and again outside it. "
                  if boxed else "Measure on the bare board, and again in its final enclosure, lid closed. ")
                 + "Plastic close to the antenna pulls the resonance down; metal detunes it and blocks it.")
    if chips or connectors:
        items.append("If the resonance is off, tune the pi network (the series 0 Ω part and the two unfitted shunt "
                     "pads): read the impedance on the Smith chart at the band centre, work out an L or C match, fit it "
                     "and measure again.")
    if modules:
        items.append("A module's antenna cannot be re-tuned. If it fails, move the module so its antenna overhangs the "
                     "board edge, give it more room in the box or a plastic window, or use the module's u.FL version "
                     "with an external antenna.")
    items.append("Enter the measured resonance and S11 in WholeBoard (under this guide) so the report keeps them with "
                 "this revision.")
    return {"title": "Antenna match (VNA)", "items": items,
            "table": {"head": ["Antenna", "Band", "Target", "In the box", "Outside"], "rows": rows}}


def guide(spec: dict, sim_res: dict | None, budget: dict | None, fw: dict | None,
          antennas: list[dict] | None = None, boxed: bool = False) -> dict:
    spec = design.normalise(spec)
    sim_res = sim_res or {}
    budget = budget or {}
    comps = spec["components"]
    tps = {c["test_point_for"]: c["ref"] for c in comps if c.get("test_point_for")}
    gnd = next((n["name"] for n in spec["nets"] if re.match(r"^(GND|VSS|0V)$", n["name"], re.I)), "GND")
    rails = [r for r in sim_res.get("rails") or [] if r["net"] != gnd]
    supplies = [s for s in sim_res.get("supplies") or [] if s["kind"] != "signal"]
    steps: list[dict] = []

    def where(net: str) -> str:
        if net in tps:
            return f"test point {tps[net]}"
        pins = next((n["pins"] for n in spec["nets"] if n["name"] == net), [])
        return f"pad {pins[0]}" if pins else "–"

    # 1. look before powering
    fine = [c["ref"] for c in comps if FINE_PITCH.search(c.get("footprint") or "")]
    polar = [c["ref"] for c in comps if POLAR.search(f"{c['ref']} {c.get('footprint', '')}")
             or re.search(r"Device:(LED|D|D_Schottky|D_Zener|CP)\b", c.get("symbol") or "")]
    items = ["Check the boards against the 3D render: every part present, none lifted or rotated."]
    if fine:
        items.append(f"Under a magnifier, check for solder bridges between the fine-pitch pins of {', '.join(fine[:10])}.")
    if polar:
        items.append(f"Check the orientation of polarised parts: {', '.join(sorted(set(polar))[:16])} "
                     "(LED pad 1 is the cathode, marked on the silkscreen).")
    items.append("Hand-solder any parts JLCPCB did not fit (the BOM's no-LCSC lines), then clean off the flux.")
    steps.append({"title": "Look before powering", "items": items})

    # 2. resistance checks
    rows = [{"net": r["net"], "where": where(r["net"]), "expect": "more than 100 Ω (rising as capacitors charge)"}
            for r in rails]
    for s in supplies:
        if s["net"] not in [r["net"] for r in rails]:
            rows.insert(0, {"net": s["net"], "where": where(s["net"]), "expect": "more than 100 Ω"})
    steps.append({"title": "Check for shorts (power off)",
                  "items": [f"Set a multimeter to resistance and put the black probe on {gnd}"
                            + (f" ({tps[gnd]})" if gnd in tps else "") + ". Measure each rail below; a few ohms "
                            "or less is a short: find it before powering."],
                  "table": {"head": ["Rail", "Probe at", "Expect"],
                            "rows": [[r["net"], r["where"], r["expect"]] for r in rows]}})

    # 3. first power
    items, table = [], []
    for s in supplies:
        typ, peak = s.get("current_ma") or 0, s.get("peak_ma") or 0
        limit = max(typ * 1.5, typ + 30, 50)
        if s["kind"] == "battery":
            how = f"Use a bench supply at {_f(s.get('volts'), 'V')} instead of the battery for the first power-up"
        elif s["kind"] == "usb":
            how = "Use a current-limited bench supply at 5 V on VBUS, or a USB power meter between the charger and the board"
        else:
            how = f"Use a bench supply at {_f(s.get('volts'), 'V')}"
        items.append(f"{how}, with the current limit at about {limit:.0f} mA. Turn it on and watch the current.")
        table.append([s["net"], _f(s.get("volts"), "V"), f"{typ:.3g} mA", f"{peak:.3g} mA", f"{limit:.0f} mA"])
    items.append("If the supply hits its current limit, turn off at once and look for a short or a part fitted backwards.")
    steps.append({"title": "First power-up, current limited", "items": items,
                  "table": {"head": ["Input", "Voltage", "Expected current", "Peak (radio, motors)", "Set limit"],
                            "rows": table}})

    # 4. rails
    if rails:
        steps.append({"title": "Measure the rails", "items": ["Measure each rail against GND; within ±5 % is fine."],
                      "table": {"head": ["Rail", "Probe at", "Expect", "Range"],
                                "rows": [[r["net"], where(r["net"]), _f(r["volts"], "V"),
                                          f"{r['volts'] * 0.95:.3g} – {r['volts'] * 1.05:.3g} V"] for r in rails]}})

    # 5. heat
    warm = [t for t in budget.get("thermal") or [] if t["temp_c"] >= 40]
    items = ["After a minute, feel around the board (carefully) or use a thermal camera. Nothing should be too hot to "
             "touch, except the parts listed here."]
    for t in warm[:6]:
        items.append(f"{t['ref']} ({t['value']}) runs at about {t['temp_c']:.0f} °C, dissipating {t['power_mw']:.0f} mW.")
    steps.append({"title": "Check for heat", "items": items})

    # 6. signals and LEDs
    sig = [s for s in sim_res.get("signals") or [] if s.get("frequency_hz")]
    leds = [p for p in sim_res.get("parts") or [] if p["kind"] == "led" and (p.get("current_ma") or 0) > 0.3]
    if sig or leds:
        items = [f"{p['ref']} lights ({p['current_ma']:.2g} mA)." for p in leds]
        st = {"title": "Signals and indicators", "items": items}
        if sig:
            st["table"] = {"head": ["Net", "Probe at", "Frequency", "Duty"],
                           "rows": [[s["net"], where(s["net"]), _f(s["frequency_hz"], "Hz"),
                                     f"{s['duty'] * 100:.0f} %" if s.get("duty") is not None else "–"] for s in sig[:8]]}
            st["items"].insert(0, "With an oscilloscope (or a meter with a frequency range), check the signals:")
        steps.append(st)

    # 7. firmware
    if fw:
        fam = fw.get("family", "")
        key = next((k for k in FLASH if fam.startswith(k)), None)
        items = [f"The starter firmware for {fw.get('mcu')} ({fam}) is in the firmware zip.",
                 FLASH.get(key, "Flash it with `pio run -t upload`."),
                 "Open the serial monitor (`pio device monitor`, 115200 baud): it prints the pins it knows, blinks the "
                 "LEDs, reports button presses and scans I²C."]
        if fw.get("pins"):
            outs = [r for r in fw["pins"] if r.get("role") in ("led", "output")]
            if outs:
                items.append("Expect these outputs to toggle: " + ", ".join(f"{r['macro']} ({r['net']})" for r in outs[:8]) + ".")
        steps.append({"title": "Program it", "items": items})

    # 8. interfaces
    bus = [n["name"] for n in spec["nets"] if re.search(r"SDA|SCL|TX|RX|CAN|MOSI|MISO|SCK|USB_D|D\+|D-|RS485",
                                                         n["name"], re.I)]
    if bus:
        steps.append({"title": "Interfaces", "items": [
            "Check each interface with real hardware: " + ", ".join(bus[:12]) + ".",
            "I²C: the starter firmware's scan should list every device's address. USB: the board should enumerate "
            "(lsusb / Device Manager). UART/CAN/RS-485: loop back or talk to a known-good device."]})

    # 9. antennas
    st = _antenna_step(antennas or [], boxed)
    if st:
        steps.append(st)

    md = [f"# Bring-up guide: {spec.get('name')}", "", spec.get("summary") or "", ""]
    for i, st in enumerate(steps, 1):
        md += [f"## {i}. {st['title']}", ""]
        md += [f"- [ ] {x}" for x in st["items"]]
        if st.get("table") and st["table"]["rows"]:
            md += ["", "| " + " | ".join(st["table"]["head"]) + " |", "|" + "---|" * len(st["table"]["head"])]
            md += ["| " + " | ".join(str(c) for c in r) + " |" for r in st["table"]["rows"]]
        md.append("")
    return {"steps": steps, "antennas": [{"ref": a["ref"], "band_mhz": a["band_mhz"], "kind": a["kind"]}
                                         for a in antennas or []],
            "test_points": [{"ref": r, "net": n} for n, r in tps.items()],
            "expected_i2c": expected_i2c(spec),
            "markdown": "\n".join(md)}


def expected_i2c(spec: dict) -> list[dict]:
    """I2C devices expected on the bus from the BOM, with their supply rail, decoupling cap and test pad."""
    spec = design.normalise(spec)
    comps = {c["ref"]: c for c in spec["components"]}
    tps = {c["test_point_for"]: c["ref"] for c in spec["components"] if c.get("test_point_for")}
    out = []
    for p in firmware.detect_peripherals(spec):
        if "address" not in p:
            continue
        ref = p["ref"]
        rail = None
        caps: list[str] = []
        sheet = (comps.get(ref) or {}).get("sheet")
        for n in spec["nets"]:
            refs_on_net = {pin.split(".", 1)[0] for pin in n.get("pins") or []}
            if ref in refs_on_net and re.match(r"^(\+?3V3|\+?5V|VDD|VCC|VBUS)", n["name"], re.I):
                rail = n["name"]
                for r in sorted(refs_on_net):
                    c = comps.get(r)
                    if c and re.match(r"^C\d+", r) and (not sheet or c.get("sheet") == sheet):
                        caps.append(r)
                break
        out.append({
            "ref": ref,
            "value": p["value"],
            "address": p["address"],
            "address_hex": p["address_hex"],
            "rail": rail or "+3V3",
            "caps": caps[:2],
            "test_point": tps.get(rail or "+3V3"),
        })
    return out


def evaluate_serial(spec: dict, log_text: str) -> dict:
    """Parse serial monitor output from the starter firmware and match I2C ACKs / GPIO sanity to the BOM."""
    exp = expected_i2c(spec)
    found_addrs = sorted({int(m.group(1), 16) for m in re.finditer(r"I2C\s+device\s+at\s+0x([0-9a-fA-F]{1,2})", log_text)})
    fw_alive = bool(re.search(r"Hello from WholeBoard|WB_OK", log_text))
    gpio_ok = bool(re.search(r"GPIO_OK|pressed", log_text))
    checks: list[dict] = [
        {"id": "firmware", "title": "Firmware running", "status": "pass" if fw_alive else "fail",
         "detail": "Received starter firmware banner/ping over serial." if fw_alive
                   else "No response from firmware — check USB cable, baud rate (115200) and reset button."}
    ]
    tick_steps: list[str] = []
    if fw_alive:
        tick_steps.append("Program it")

    all_i2c_ok = True
    for d in exp:
        if d["address"] in found_addrs:
            checks.append({"id": f"i2c_{d['ref']}", "title": f"{d['ref']} ({d['value']}) at {d['address_hex']}",
                           "status": "pass", "detail": f"ACK received at {d['address_hex']}."})
        else:
            all_i2c_ok = False
            hints = []
            if d["caps"]:
                hints.append(", ".join(d["caps"]))
            tp_part = f"the {d['rail']} test pad ({d['test_point']})" if d["test_point"] else f"the {d['rail']} rail"
            hints.append(tp_part)
            checks.append({
                "id": f"i2c_{d['ref']}",
                "title": f"{d['ref']} ({d['value']}) at {d['address_hex']}",
                "status": "fail",
                "detail": f"{d['ref']} ({d['value']}) not ACK'ing at {d['address_hex']} — check {' and '.join(hints)}.",
            })
    exp_addrs = {d["address"] for d in exp}
    extra = [f"0x{a:02X}" for a in found_addrs if a not in exp_addrs]
    if extra:
        checks.append({"id": "i2c_extra", "title": "Additional I²C devices", "status": "info",
                       "detail": "Also responded on I²C: " + ", ".join(extra) + "."})
    if exp and all_i2c_ok:
        tick_steps.append("Interfaces")
    elif not exp and found_addrs:
        tick_steps.append("Interfaces")
    if gpio_ok:
        checks.append({"id": "gpio", "title": "GPIO / LED / button check", "status": "pass",
                       "detail": "Firmware reported GPIO sanity OK."})
        tick_steps.append("Signals and indicators")
    return {
        "firmware_alive": fw_alive,
        "found_addresses": [f"0x{a:02X}" for a in found_addrs],
        "checks": checks,
        "tick_steps": tick_steps,
        "ok": fw_alive and all_i2c_ok,
    }
