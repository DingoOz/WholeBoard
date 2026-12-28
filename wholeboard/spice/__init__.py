"""Curated SPICE subcircuit library for known WholeBoard building blocks."""

from __future__ import annotations

from pathlib import Path

SPICE_DIR = Path(__file__).parent

# Known named models shipped in wholeboard/spice/
MODELS = {
    "tps563201": {
        "file": "tps563201.sub",
        "subckt": "TPS563201",
        "fallback": "converter",
        "source": "Curated closed-loop averaged buck model (TI TPS563201, Vref=0.768 V, UVLO=4.3 V, 3 A limit)",
    },
    "ams1117_3v3": {
        "file": "ams1117_3v3.sub",
        "subckt": "AMS1117_3V3",
        "fallback": "ldo",
        "source": "Curated linear regulator model (AMS1117-3.3, 1.1 V dropout, 5 mA Iq, 1 A limit)",
    },
    "ap2112k_3v3": {
        "file": "ap2112k_3v3.sub",
        "subckt": "AP2112K_3V3",
        "fallback": "ldo",
        "source": "Curated LDO model (Diodes AP2112K-3.3, 0.25 V dropout, 55 uA Iq, 600 mA limit)",
    },
    "ch224k": {
        "file": "ch224k.sub",
        "subckt": "CH224K",
        "fallback": "ic",
        "source": "Curated USB-PD sink controller model (WCH CH224K)",
    },
    "tp4056": {
        "file": "tp4056.sub",
        "subckt": "TP4056",
        "fallback": "ic",
        "source": "Curated LiPo charger model (TP4056, 4.2 V CV regulation)",
    },
    "sn65hvd230": {
        "file": "sn65hvd230.sub",
        "subckt": "SN65HVD230",
        "fallback": "ic",
        "source": "Curated 3.3 V CAN transceiver model (TI SN65HVD230)",
    },
    "drv8833": {
        "file": "drv8833.sub",
        "subckt": "DRV8833",
        "fallback": "ic",
        "source": "Curated dual H-bridge driver model (TI DRV8833)",
    },
    "lan8720": {
        "file": "lan8720.sub",
        "subckt": "LAN8720",
        "fallback": "ic",
        "source": "Curated 10/100 Ethernet PHY model (Microchip LAN8720A)",
    },
    "bme280": {
        "file": "bme280.sub",
        "subckt": "BME280",
        "fallback": "ic",
        "source": "Curated environmental sensor model (Bosch BME280)",
    },
}


def resolve(name_or_path: str) -> tuple[Path, str | None, str] | None:
    """Resolve a model name in wholeboard/spice/ or a path to a .lib/.sub file.
    Returns (path, subckt_name_or_None, description) or None."""
    key = str(name_or_path).strip()
    low = key.lower().removesuffix(".sub").removesuffix(".lib")
    if low in MODELS:
        m = MODELS[low]
        p = SPICE_DIR / m["file"]
        if p.exists():
            return p, m["subckt"], m["source"]
    p = Path(key)
    if p.exists() and p.is_file() and p.suffix.lower() in (".sub", ".lib", ".cir", ".sp", ".spice"):
        return p, None, f"External SPICE model {p.name}"
    p2 = SPICE_DIR / key
    if p2.exists() and p2.is_file():
        return p2, None, f"SPICE library model {p2.name}"
    return None
