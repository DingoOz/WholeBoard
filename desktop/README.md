# WholeBoard Desktop Client

Native Electron desktop client for WholeBoard with full parity with the web browser UI (3D PCB & enclosure viewer, Sim Lab, Web Serial ESP32 flashing and bring-up, downloads, and live streaming).

## Features

- **Auto-managed local server**: launches `python -m wholeboard --no-browser` automatically on a free local port and shuts it down cleanly when you quit.
- **Remote server mode**: connect to any WholeBoard server on your LAN or remotely via `File → Connect to Remote Server…` (`Ctrl/Cmd+Shift+C`) or `--url http://host:8770`.
- **Web Serial support**: native USB serial port picker for browser-based ESP32 flashing and serial bring-up verification.
- **Native integration**: remembers window size/position, opens external links (JLCPCB cart, datasheets, GitHub) in your default browser, and exposes local backend logs under `Help → View Local Backend Logs`.

## Quick start

```bash
./run-desktop.sh
```

Or directly inside `desktop/`:

```bash
cd desktop
npm install
npm start
```

Connect directly to a remote WholeBoard server:

```bash
cd desktop
npm start -- --url http://192.168.1.50:8770
```

## Packaging

Build a distributable installer/AppImage/DMG:

```bash
cd desktop
npm run dist
```
