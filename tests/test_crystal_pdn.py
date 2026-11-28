"""Post-route checks: crystal load capacitors and oscillator pins (issue #28), decoupling inductance (issue #30)."""

import pytest

from wholeboard import checks, crystal, design, pdn


def _smd(ref, name, x, y, net):
    return {"ref": ref, "name": name, "x": x, "y": y, "w": 0.8, "h": 0.9, "rot": 0, "kind": "smd", "net": net}


def _rp2040_crystal(cap_dx: float = 1.5, y_dx: float = 4.0, rules: dict | None = None):
    """The RP2040 block's oscillator: Y1 on XIN, and on XTAL, which reaches XOUT through R1; C1/C2 load caps."""
    comps = [{"ref": "U1", "value": "RP2040", "footprint": "Package_DFN_QFN:QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm"},
             {"ref": "Y1", "value": "12MHz", "footprint": "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm",
              "symbol": "Device:Crystal_GND24"},
             {"ref": "C1", "value": "22pF", "footprint": "Capacitor_SMD:C_0603_1608Metric"},
             {"ref": "C2", "value": "22pF", "footprint": "Capacitor_SMD:C_0603_1608Metric"},
             {"ref": "C3", "value": "100nF", "footprint": "Capacitor_SMD:C_0603_1608Metric"},
             {"ref": "R1", "value": "1k", "footprint": "Resistor_SMD:R_0603_1608Metric"}]
    spec = design.normalise({"name": "t", "board": {"width_mm": 40, "height_mm": 30}, "components": comps,
                             "rules": rules or {},
                             "nets": [{"name": "XIN", "pins": ["U1.20", "Y1.1", "C1.1"]},
                                      {"name": "XOUT", "pins": ["U1.21", "R1.1"]},
                                      {"name": "XTAL", "pins": ["R1.2", "Y1.3", "C2.1"]},
                                      {"name": "+3V3", "class": "power", "pins": ["U1.1", "C3.1"]},
                                      {"name": "GND", "class": "power", "pins": ["Y1.2", "Y1.4", "C1.2", "C2.2", "C3.2",
                                                                                 "U1.57"]}]})
    yx = 10 + y_dx
    pads = [_smd("U1", "20", 10, 10, "XIN"), _smd("U1", "21", 10, 11, "XOUT"), _smd("U1", "1", 10, 14, "+3V3"),
            _smd("U1", "57", 8, 12, "GND"),
            _smd("Y1", "1", yx, 10, "XIN"), _smd("Y1", "2", yx + 2, 10, "GND"),
            _smd("Y1", "3", yx + 2, 12, "XTAL"), _smd("Y1", "4", yx, 12, "GND"),
            _smd("C1", "1", yx - cap_dx, 8, "XIN"), _smd("C1", "2", yx - cap_dx, 7, "GND"),
            _smd("C2", "1", yx + 2 + cap_dx, 13, "XTAL"), _smd("C2", "2", yx + 2 + cap_dx, 14, "GND"),
            _smd("C3", "1", 11, 14, "+3V3"), _smd("C3", "2", 11, 15, "GND"),
            _smd("R1", "1", yx + 1, 13.5, "XOUT"), _smd("R1", "2", yx + 2, 13.5, "XTAL")]
    return spec, {"pads": pads, "tracks": [], "arcs": [], "vias": []}


def test_a_tight_crystal_layout_passes():
    spec, geo = _rp2040_crystal()
    r = crystal.check(spec, geo, "GND")
    assert r["warnings"] == []
    rows = {x["net"]: x for x in r["crystals"]}
    assert set(rows) == {"XIN", "XTAL"}                          # the crystal's ground pads are not crystal nets
    assert rows["XIN"]["cap"] == "C1" and rows["XIN"]["pin"] == "U1.20" and rows["XIN"]["pin_mm"] == 4.0
    assert rows["XTAL"]["cap"] == "C2" and rows["XTAL"]["pin"] == "U1.21"   # through the 1 kΩ series resistor


def test_far_load_caps_and_a_far_crystal_are_warned():
    spec, geo = _rp2040_crystal(cap_dx=6)
    w = crystal.check(spec, geo, "GND")["warnings"]
    assert len(w) == 2 and all("load capacitor" in x and "rules.crystal_cap_mm" in x for x in w)
    assert "Y1's load capacitor C1 (on XIN)" in w[0]
    spec, geo = _rp2040_crystal(y_dx=14)
    w = crystal.check(spec, geo, "GND")["warnings"]
    assert any("Y1 is 14.0 mm from U1's oscillator pin 20 (XIN)" in x for x in w)
    spec, geo = _rp2040_crystal(y_dx=14, rules={"crystal_pin_mm": 20, "crystal_cap_mm": 8})
    assert crystal.check(spec, geo, "GND")["warnings"] == []


def test_the_crystal_check_runs_with_the_board_checks():
    spec, geo = _rp2040_crystal(cap_dx=6)
    r = checks.run(spec, geo)
    assert {x["ref"] for x in r["crystals"]} == {"Y1"}
    assert any("Y1's load capacitor" in w for w in r["warnings"])


def test_what_counts_as_a_crystal():
    assert crystal.is_crystal({"ref": "Y1", "footprint": "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm"})
    assert crystal.is_crystal({"ref": "X1", "symbol": "Device:Crystal"})
    assert not crystal.is_crystal({"ref": "Y2", "footprint": "Oscillator:Oscillator_SMD_Abracon_ASE-4Pin_3.2x2.5mm"})
    assert not crystal.is_crystal({"ref": "U1", "footprint": "Package_SO:SOIC-8"})


# ---------------------------------------------------------------- decoupling inductance

def _radio(cap_mm: float, layers: int = 2, rules: dict | None = None, fp: str = "Package_DFN_QFN:QFN-32"):
    spec = design.normalise({"name": "t", "board": {"width_mm": 40, "height_mm": 30, "layers": layers},
                             "rules": rules or {},
                             "components": [{"ref": "U1", "value": "RADIO", "footprint": fp},
                                            {"ref": "C1", "value": "100nF", "footprint": "Capacitor_SMD:C_0603_1608Metric"},
                                            {"ref": "C2", "value": "10uF", "footprint": "Capacitor_SMD:C_0805_2012Metric"},
                                            {"ref": "C3", "value": "100uF", "footprint": "Capacitor_SMD:C_1206_3216Metric"}],
                             "nets": [{"name": "+3V3", "class": "power", "pins": ["U1.1", "C1.1", "C2.1", "C3.1"]},
                                      {"name": "GND", "class": "power", "pins": ["U1.2", "C1.2", "C2.2", "C3.2"]}]})
    pads = [_smd("U1", "1", 10, 10, "+3V3"), _smd("U1", "2", 10, 12, "GND"),
            _smd("C1", "1", 10 + cap_mm, 10, "+3V3"), _smd("C1", "2", 10 + cap_mm, 11, "GND"),
            _smd("C2", "1", 11 + cap_mm, 10, "+3V3"), _smd("C2", "2", 11 + cap_mm, 11, "GND"),
            _smd("C3", "1", 10, 9, "+3V3"), _smd("C3", "2", 10, 8, "GND")]           # bulk: not counted
    return spec, {"pads": pads, "tracks": [], "arcs": [], "vias": []}


SIM = {"loads": [{"ref": "U1", "nets": ["+3V3"], "typ_ma": 80, "peak_ma": 350}]}


def test_the_inductance_estimates():
    assert pdn.esl_nh("Capacitor_SMD:C_0402_1005Metric") == 0.4
    assert pdn.esl_nh("Capacitor_SMD:C_0603_1608Metric") == 0.6
    assert pdn.esl_nh("Capacitor_SMD:C_1206_3216Metric") == 1.0
    two, four = pdn.track_nh_per_mm(0.5, 1.53, 4.5), pdn.track_nh_per_mm(0.5, 0.2104, 4.4)
    assert 0.5 < two < 0.9 and 0.15 < four < 0.35          # a plane 0.2 mm down halves the track's inductance
    assert pdn.via_nh(1.53, 0.3) == pytest.approx(1.23, abs=0.02)   # Johnson: 1.6 mm board, 0.3 mm drill
    assert pdn.via_nh(0.21, 0.3) < 0.1


def test_close_capacitors_hold_the_radios_step():
    spec, geo = _radio(1)
    r = checks.run(spec, geo, sim_res=SIM)
    row = r["pdn"][0]
    assert (row["ref"], row["net"], row["step_ma"]) == ("U1", "+3V3", 270.0)    # peak over typical
    assert row["target_mohm"] == pytest.approx(3.3 * 0.05 / 0.27 * 1000, abs=0.1)
    assert [c["ref"] for c in row["caps"]] == ["C1", "C2"]                       # not the 100 µF bulk capacitor
    assert row["f_max_mhz"] > 50 and not any("its decoupling" in w for w in r["warnings"])


def test_far_capacitors_on_a_two_layer_board_are_warned():
    spec, geo = _radio(8)
    r = checks.run(spec, geo, sim_res=SIM)
    assert r["pdn"][0]["f_max_mhz"] < 50
    w = next(w for w in r["warnings"] if "its decoupling" in w)
    assert w.startswith("U1 on +3V3: its decoupling (C1 8 mm, C2 9 mm)") and "rules.pdn_f_mhz" in w
    spec, geo = _radio(8, layers=4)                                      # a plane 0.2 mm under the top: fine
    assert not any("its decoupling" in w for w in checks.run(spec, geo, sim_res=SIM)["warnings"])
    spec, geo = _radio(8, rules={"pdn_f_mhz": 20})
    assert not any("its decoupling" in w for w in checks.run(spec, geo, sim_res=SIM)["warnings"])


def test_a_fixed_target_works_without_a_simulation():
    spec, geo = _radio(1)
    r = checks.run(spec, geo)
    assert r["pdn"] == [] and "rules.pdn_z_mohm" in r["pdn_note"]
    spec, geo = _radio(1, rules={"pdn_z_mohm": 100})
    r = checks.run(spec, geo)
    assert r["pdn"][0]["target_mohm"] == 100 and any("rules.pdn_z_mohm 100 mΩ" in w for w in r["warnings"])


def test_modules_carry_their_own_decoupling():
    spec, geo = _radio(8, fp="RF_Module:ESP32-C3-WROOM-02")
    assert checks.run(spec, geo, sim_res=SIM)["pdn"] == []
