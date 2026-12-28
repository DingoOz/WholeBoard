"""Tests covering all open issues (#26, #27, #29, #31, #32, #33, #34, #35, #37, #38)."""

from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest

from wholeboard import blocks, bringup, design, firmware, multiboard, revisions, sim, spice, thermal_copper, variants
from wholeboard.ai.providers import AnthropicSession, OpenAISession
from wholeboard.jlc import advisor, quote, stock
from wholeboard.kicad import dru, libs, schematic
from wholeboard.project import Project

HAVE_LIBS = libs.load_footprint("Resistor_SMD:R_0603_1608Metric") is not None


def _bme_esp_spec() -> dict:
    return blocks.expand({
        "name": "env-node",
        "board": {"width_mm": 45, "height_mm": 35, "layers": 2},
        "blocks": [
            {"block": "usb_c_power", "name": "USB", "connect": {"VBUS": "VBUS", "GND": "GND"}},
            {"block": "ldo_ap2112k_3v3", "name": "REG", "connect": {"VIN": "VBUS", "VOUT": "+3V3", "GND": "GND"}},
            {"block": "esp32c3_wroom02", "name": "MCU", "connect": {"IO4": "SDA", "IO5": "SCL", "IO2": "LED_DRV"}},
            {"block": "sensor_bme280", "name": "ENV", "connect": {"SDA": "SDA", "SCL": "SCL"}},
            {"block": "sensor_sht40", "name": "HUM", "connect": {"SDA": "SDA", "SCL": "SCL"}},
            {"block": "led_indicator", "name": "LED", "connect": {"IN": "LED_DRV"}},
        ],
    })


# ---- #27: BOM-aware firmware ----
@pytest.mark.skipif(not HAVE_LIBS, reason="KiCad libraries not installed")
def test_bom_aware_firmware_generates_sensor_drivers(tmp_path):
    spec = _bme_esp_spec()
    fw = firmware.generate(spec, tmp_path / "fw")
    assert fw is not None
    kinds = {p["kind"] for p in fw["peripherals"]}
    assert "bme280" in kinds
    assert "sht40" in kinds
    cpp = (tmp_path / "fw" / "src" / "main.cpp").read_text()
    assert "readBME280(0x76" in cpp
    assert "readSHT40(0x44" in cpp
    assert 'cmd == "ping"' in cpp
    assert 'cmd == "scan"' in cpp
    assert 'cmd == "read"' in cpp


# ---- #32: Serial bring-up ----
def test_serial_bringup_matches_i2c_and_diagnoses_missing_ack():
    spec = _bme_esp_spec()
    spec["components"].append({
        "ref": "TP1", "value": "+3V3", "footprint": "TestPoint:TestPoint_Pad_D1.0mm",
        "symbol": "Connector:TestPoint", "test_point_for": "+3V3",
    })
    # Case 1: both BME280 (0x76) and SHT40 (0x44) ACK
    ok_log = "Hello from WholeBoard\nI2C device at 0x44\nI2C device at 0x76\nI2C_SCAN_DONE\nGPIO_OK\n"
    res_ok = bringup.evaluate_serial(spec, ok_log)
    assert res_ok["ok"] is True
    assert "Program it" in res_ok["tick_steps"]
    assert "Interfaces" in res_ok["tick_steps"]
    assert "Signals and indicators" in res_ok["tick_steps"]

    # Case 2: BME280 missing ACK -> specific diagnostic naming decoupling cap and test pad
    bad_log = "Hello from WholeBoard\nI2C device at 0x44\nI2C_SCAN_DONE\n"
    res_bad = bringup.evaluate_serial(spec, bad_log)
    assert res_bad["ok"] is False
    fails = [c for c in res_bad["checks"] if c["status"] == "fail"]
    assert any("BME280" in c["detail"] and "not ACK'ing" in c["detail"] and "TP1" in c["detail"] for c in fails)


# ---- #31: Curated SPICE models ----
def test_curated_spice_models_tps563201_and_fallback():
    assert spice.resolve("tps563201") is not None
    assert spice.resolve("ams1117_3v3") is not None
    spec = blocks.expand({
        "name": "buck-test",
        "board": {"width_mm": 40, "height_mm": 30, "layers": 2},
        "blocks": [
            {"block": "buck_tps563201_3v3", "name": "BUCK", "connect": {"VIN": "VIN_12V", "VOUT": "+3V3", "GND": "GND"}},
        ],
        "simulation": {"sources": [{"net": "VIN_12V", "volts": 12.0, "kind": "bench", "max_ma": 2000}]},
    })
    nl = sim.Netlist(spec)
    text = nl.build()
    assert ".subckt TPS563201" in text
    assert "X_U1" in text
    assert any("TPS563201" in a for a in nl.assumptions)

    # Missing model falls back cleanly with a warning
    spec["components"][0]["sim"]["model"] = "nonexistent_model.sub"
    nl2 = sim.Netlist(spec)
    nl2.build()
    assert any("falling back to behavioural model" in w for w in nl2.warnings)


# ---- #29: Second-source and lifecycle flags ----
def test_second_source_and_lifecycle_flags():
    spec = {
        "name": "supply-test",
        "board": {"width_mm": 30, "height_mm": 25, "layers": 2},
        "components": [
            {"ref": "U1", "value": "STM32F103", "footprint": "Package_QFP:LQFP-48_7x7mm_P0.5mm", "lcsc": "C8734"},
            {"ref": "U2", "value": "OLD_IC", "footprint": "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm", "lcsc": "C9999"},
            {"ref": "R1", "value": "10k", "footprint": "Resistor_SMD:R_0603_1608Metric", "lcsc": "C25804"},
        ],
        "nets": [],
    }
    fake_db = {
        "C8734": {"stock": 5000, "buyable": True, "alternative": "C111111"},
        "C9999": {"stock": 0, "buyable": False, "no_buy_reason": "EOL discontinued"},
        "C25804": {"stock": 50000, "buyable": True},
    }
    warns = stock.annotate_second_sources(spec, lookup_fn=fake_db.get)
    u1, u2, r1 = spec["components"]
    assert u1["alt_lcsc"] == "C111111"
    assert u1["single_source"] is False
    assert u2["lifecycle"] == "eol"
    assert u2["single_source"] is True
    assert r1["single_source"] is False
    assert any("EOL" in w for w in warns)
    assert any("no second source" in w for w in warns)


# ---- #26: One-click JLCPCB cart handoff ----
def test_jlcpcb_cart_handoff():
    spec = {
        "name": "cart-board",
        "board": {"width_mm": 50, "height_mm": 40, "layers": 4, "thickness_mm": 1.6},
        "components": [],
        "nets": [],
        "impedance": [{"nets": ["USB_DP", "USB_DN"], "kind": "diff", "profile": "usb2_hs"}],
    }
    q = quote.full_quote(spec, {"quantity": 5, "assembly": False, "solder_mask": "black", "surface_finish": "enig"})
    ch = q["cart_handoff"]
    assert ch["url"].startswith("https://cart.jlcpcb.com/quote?")
    assert "layer=4" in ch["url"]
    assert "color=black" in ch["url"]
    opts_map = {c["option"]: c["value"] for c in ch["checklist"]}
    assert "4 layers" in opts_map["Base Material / Layers"]
    assert opts_map["Impedance Control"].startswith("Yes")
    assert "JLCPCB Cart Options" in ch["clipboard_text"]


# ---- #33: Schematic wires instead of only net labels ----
@pytest.mark.skipif(not HAVE_LIBS, reason="KiCad libraries not installed")
def test_schematic_draws_wires_for_local_signal_nets(tmp_path):
    spec = {
        "name": "blinker",
        "board": {"width_mm": 30, "height_mm": 20, "layers": 2},
        "components": [
            {"ref": "R1", "value": "330", "footprint": "Resistor_SMD:R_0603_1608Metric", "symbol": "Device:R"},
            {"ref": "D1", "value": "Green", "footprint": "LED_SMD:LED_0603_1608Metric", "symbol": "Device:LED"},
        ],
        "nets": [
            {"name": "LED_A", "pins": ["R1.2", "D1.2"]},
            {"name": "GND", "class": "power", "pins": ["D1.1", "R1.1"]},
        ],
    }
    res = schematic.build(spec, tmp_path)
    sch_text = (tmp_path / "blinker.kicad_sch").read_text()
    assert "(wire" in sch_text
    # LED_A should be wired with a single label instead of two separate pin labels
    assert sch_text.count('(label "LED_A"') == 1
    assert any(it["k"] == "wire" for it in res["nets"]["nets"]["LED_A"]["items"])


# ---- #35: Board variants ----
def test_board_variants_produce_multiple_boms_cpls_and_quotes(tmp_path):
    spec = {
        "name": "sensor-sku",
        "board": {"width_mm": 40, "height_mm": 30, "layers": 2},
        "components": [
            {"ref": "R1", "value": "10k", "footprint": "Resistor_SMD:R_0603_1608Metric", "lcsc": "C25804"},
            {"ref": "U2", "value": "ESP32-C3", "footprint": "RF_Module:ESP32-C3-WROOM-02", "lcsc": "C2934560",
             "dnp": {"default": False, "no_radio": True}},
        ],
        "nets": [],
        "variants": {"no_radio": {"name": "No Radio", "dnp": ["U2"]}},
    }
    vlist = variants.list_variants(spec)
    assert [v["id"] for v in vlist] == ["default", "no_radio"]
    master_cpl = tmp_path / "sensor-sku-cpl.csv"
    master_cpl.write_text("Designator,Mid X,Mid Y,Layer,Rotation\nR1,10,10,top,0\nU2,20,15,top,0\n")
    built = variants.build_all(spec, tmp_path / "fab", {"quantity": 5, "assembly": False}, cpl_path=master_cpl)
    assert len(built) == 2
    by_id = {b["id"]: b for b in built}
    assert by_id["default"]["fitted"] == 2
    assert by_id["no_radio"]["fitted"] == 1
    assert "U2" in by_id["no_radio"]["dnp"]
    assert "U2" not in Path(by_id["no_radio"]["cpl"]).read_text()
    cmp = variants.compare_variants(spec, "default", "no_radio")
    assert cmp["fitted_only_in_a"] == ["U2"]


# ---- #34: Multi-board products and harness ----
def test_multiboard_harness_check_and_combined_quote(tmp_path):
    power_board = {
        "name": "power-bd",
        "board": {"width_mm": 40, "height_mm": 30, "layers": 2},
        "components": [{"ref": "J1", "value": "Conn_01x02", "footprint": "Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical"}],
        "nets": [{"name": "+5V", "class": "power", "pins": ["J1.1"]}, {"name": "GND", "class": "power", "pins": ["J1.2"]}],
    }
    compute_board = {
        "name": "compute-bd",
        "board": {"width_mm": 50, "height_mm": 40, "layers": 2},
        "components": [{"ref": "J1", "value": "Conn_01x02", "footprint": "Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical"}],
        "nets": [{"name": "+5V", "class": "power", "pins": ["J1.1"]}, {"name": "GND", "class": "power", "pins": ["J1.2"]}],
    }
    harness = {
        "links": [{"name": "pwr_cable", "kind": "jst_xh_2p", "length_mm": 100, "cost_usd": 2.0,
                   "from": {"board": "power", "connector": "J1"}, "to": {"board": "compute", "connector": "J1"}}]
    }
    multiboard.save_project(tmp_path, {"power": power_board, "compute": compute_board}, harness)
    loaded_boards, loaded_harness = multiboard.load_project(tmp_path)
    chk = multiboard.check_harness(loaded_boards, loaded_harness)
    assert chk["ok"] is True

    # Voltage mismatch should be caught!
    compute_bad = json.loads(json.dumps(compute_board))
    compute_bad["nets"][0]["name"] = "+3V3"
    chk_bad = multiboard.check_harness({"power": power_board, "compute": compute_bad}, harness)
    assert chk_bad["ok"] is False
    assert any("voltage mismatch" in e for e in chk_bad["errors"])

    pq = multiboard.quote_product(loaded_boards, loaded_harness, {"quantity": 5, "assembly": False})
    assert pq["harness"]["subtotal"] == 10.0
    assert pq["total"] > pq["harness"]["subtotal"]


# ---- #37: Photo or sketch input to designer ----
def test_vision_image_attachment_in_sessions():
    img = {"media_type": "image/png", "data": base64.b64encode(b"\x89PNG\r\n\x1a\n").decode()}
    cs = AnthropicSession({"api_key": "fake-key", "model": "claude-sonnet-4-5"}, "sys", [])
    cs.add_user("Copy this breadboard", images=[img])
    assert isinstance(cs.messages[-1]["content"], list)
    assert cs.messages[-1]["content"][1]["type"] == "image"

    osess = OpenAISession({"base_url": "http://localhost:1/v1", "api_key": "key", "model": "gpt-4o"}, "sys", [])
    osess.add_user("Copy this sketch", images=[img])
    assert osess.messages[-1]["_images"] is True
    assert osess.messages[-1]["content"][1]["type"] == "image_url"
    # Model without vision drops images cleanly
    assert osess._drop_images() is True


# ---- #38: Cost advisor, DFM profiles, thermal vias, 3D board diff ----
def test_issue38_cost_advisor_dfm_profiles_thermal_vias_and_board_diff(tmp_path):
    # 1. Stackup / cost advisor
    spec4 = {
        "name": "advisor-test",
        "board": {"width_mm": 105, "height_mm": 80, "layers": 4},
        "components": [{"ref": "R1", "value": "10k", "footprint": "Resistor_SMD:R_0603_1608Metric"}],
        "nets": [],
    }
    q4 = quote.full_quote(spec4, {"quantity": 5, "assembly": False})
    ideas = advisor.advise(spec4, q4, {"quantity": 5, "assembly": False})
    kinds = {i["kind"] for i in ideas}
    assert "layers" in kinds or "outline" in kinds

    # 2. Company DFM profiles (PCBWay and House no_0402)
    profs = {p["id"] for p in dru.list_profiles()}
    assert {"jlcpcb", "pcbway", "no_0402"}.issubset(profs)
    pcbway_dru = dru.text(2, 1.6, profile="pcbway")
    assert 'rule "PCBWay: Track width"' in pcbway_dru
    spec_0402 = {
        "name": "no0402-test",
        "board": {"width_mm": 30, "height_mm": 20, "layers": 2},
        "rules": {"dfm_profile": "no_0402"},
        "components": [{"ref": "R1", "value": "10k", "footprint": "Resistor_SMD:R_0402_1005Metric"}],
        "nets": [],
    }
    errs = dru.check_profile(spec_0402)
    assert any("0402" in e for e in errs)

    # 3. Thermal vias under hot parts
    hot_spec = {
        "name": "hot-board",
        "board": {"width_mm": 40, "height_mm": 30, "layers": 2},
        "components": [{"ref": "U1", "value": "AMS1117-3.3", "footprint": "Package_TO_SOT_SMD:SOT-223-3_TabPin2",
                        "placement": {"x_mm": 15, "y_mm": 12}}],
        "nets": [{"name": "GND", "class": "power", "pins": ["U1.1"]}],
    }
    plans = thermal_copper.plan_thermal_vias(hot_spec, [{"ref": "U1", "value": "AMS1117-3.3", "temp_c": 82.0, "power_mw": 680.0}])
    assert len(plans) == 1 and len(plans[0]["vias"]) == 9
    pcb = tmp_path / "hot.kicad_pcb"
    pcb.write_text('(kicad_pcb (version 20240108) (net 0 "") (net 1 "GND"))\n')
    n_added = thermal_copper.inject_thermal_vias(pcb, plans)
    assert n_added == 9
    assert pcb.read_text().count("(via") == 9

    # 4. Revision 3D / board diff
    (tmp_path / "proj").mkdir()
    proj = Project(tmp_path / "proj", "p1")
    (proj.root / "rev1").mkdir(parents=True)
    (proj.root / "rev2").mkdir(parents=True)
    (proj.root / "rev1" / "design.json").write_text(json.dumps({
        "name": "b", "board": {"width_mm": 40, "height_mm": 30, "layers": 2},
        "components": [{"ref": "R1", "placement": {"x_mm": 10, "y_mm": 10}}], "nets": [],
    }))
    (proj.root / "rev2" / "design.json").write_text(json.dumps({
        "name": "b", "board": {"width_mm": 45, "height_mm": 30, "layers": 2},
        "components": [{"ref": "R1", "placement": {"x_mm": 15, "y_mm": 10}},
                       {"ref": "C1", "placement": {"x_mm": 20, "y_mm": 12}}], "nets": [],
    }))
    bdiff = revisions.compare_boards(proj, 1, 2)
    assert bdiff["outline"]["changed"] is True
    assert len(bdiff["moved_parts"]) == 1 and bdiff["moved_parts"][0]["delta_mm"] == 5.0
    assert [p["ref"] for p in bdiff["added_parts"]] == ["C1"]
