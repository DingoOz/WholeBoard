"use strict";

const path = require("path");
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require("electron");
const { LocalBackend, probeUrl } = require("./backend");
const { loadConfig, saveConfig, normalizeServerUrl } = require("./config");

const REPO_ROOT = path.resolve(__dirname, "..");
const SPLASH_FILE = path.join(__dirname, "splash.html");

let mainWindow = null;
let backend = new LocalBackend(REPO_ROOT);
let cfg = null;
let activeUrl = null;
let activeMode = "local";
let lastStatus = { text: "Starting WholeBoard…", error: false };

function parseCliArgs(argv) {
  const out = { url: null, port: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--url" && argv[i + 1]) out.url = argv[++i];
    else if (argv[i].startsWith("--url=")) out.url = argv[i].slice(6);
    else if (argv[i] === "--port" && argv[i + 1]) out.port = parseInt(argv[++i], 10) || null;
    else if (argv[i].startsWith("--port=")) out.port = parseInt(argv[i].slice(7), 10) || null;
  }
  return out;
}

function setStatus(text, error = false) {
  lastStatus = { text, error };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("wb:status", lastStatus);
  }
}

function isSameOrigin(targetUrl, baseUrl) {
  if (!baseUrl) return false;
  try {
    return new URL(targetUrl).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

function setupSerialPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((_wc, permission) => {
    if (permission === "serial" || permission === "clipboard-sanitized-write" || permission === "clipboard-read") {
      return true;
    }
    return true;
  });
  ses.setDevicePermissionHandler((details) => {
    return details.deviceType === "serial";
  });
  ses.on("select-serial-port", async (event, portList, webContents, callback) => {
    event.preventDefault();
    if (!portList || !portList.length) {
      callback("");
      return;
    }
    if (portList.length === 1) {
      callback(portList[0].portId);
      return;
    }
    const win = BrowserWindow.fromWebContents(webContents) || mainWindow;
    const buttons = portList.map((p) => {
      const label = p.displayName || p.portName || p.portId;
      return p.portName && p.displayName && p.displayName !== p.portName
        ? `${p.displayName} (${p.portName})`
        : label;
    });
    buttons.push("Cancel");
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      title: "Select USB Serial Port",
      message: "Choose the board's serial port for flashing or bring-up:",
      buttons,
      cancelId: buttons.length - 1,
    });
    if (response >= 0 && response < portList.length) {
      callback(portList[response].portId);
    } else {
      callback("");
    }
  });
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Board",
          accelerator: "CmdOrCtrl+N",
          click: () => {
            if (activeUrl && mainWindow) mainWindow.loadURL(activeUrl + "/");
          },
        },
        { type: "separator" },
        {
          label: "Connect to Remote Server…",
          accelerator: "CmdOrCtrl+Shift+C",
          click: () => showConnectionScreen("Choose local server or enter a remote WholeBoard URL."),
        },
        {
          label: "Switch to Local Server",
          click: () => connectLocal(),
        },
        { type: "separator" },
        {
          label: "Open Current Page in Web Browser",
          click: () => {
            if (activeUrl) shell.openExternal(activeUrl);
          },
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      label: "Help",
      submenu: [
        {
          label: "View Local Backend Logs",
          click: async () => {
            const logs = backend.getLogs() || "(local backend is not running or has no log output yet)";
            await dialog.showMessageBox(mainWindow, {
              type: "info",
              title: "WholeBoard Backend Logs",
              message: activeMode === "local" ? `Local server: ${activeUrl || "stopped"}` : `Remote server: ${activeUrl}`,
              detail: logs.slice(-4000),
            });
          },
        },
        {
          label: "WholeBoard Documentation",
          click: () => shell.openExternal("https://dingooz.github.io/WholeBoard/"),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function showConnectionScreen(message = "WholeBoard Desktop", isError = false) {
  setStatus(message, isError);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.loadFile(SPLASH_FILE);
  }
}

async function connectLocal(preferredPort = 8770) {
  try {
    setStatus("Starting local WholeBoard server…");
    const url = await backend.start({
      preferredPort,
      onStatus: (m) => setStatus(m, false),
    });
    activeUrl = url;
    activeMode = "local";
    cfg.mode = "local";
    saveConfig(app.getPath("userData"), cfg);
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(url + "/");
    }
    return { ok: true, url };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    showConnectionScreen(msg, true);
    return { ok: false, error: msg };
  }
}

async function connectRemote(rawUrl) {
  let norm;
  try {
    norm = normalizeServerUrl(rawUrl);
    if (!norm) throw new Error("Server URL is empty");
  } catch (err) {
    return { ok: false, error: `Invalid URL: ${err.message}` };
  }
  setStatus(`Checking ${norm}…`);
  const probe = await probeUrl(norm, 4000);
  if (!probe.ok) {
    const msg = `Could not reach WholeBoard at ${norm} (${probe.error || "HTTP " + probe.statusCode}).`;
    setStatus(msg, true);
    return { ok: false, error: msg };
  }
  await backend.stop();
  activeUrl = norm;
  activeMode = "remote";
  cfg.mode = "remote";
  cfg.remoteUrl = norm;
  cfg.recentUrls = [norm, ...cfg.recentUrls.filter((u) => u !== norm)].slice(0, 8);
  saveConfig(app.getPath("userData"), cfg);
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(norm + "/");
  }
  return { ok: true, url: norm };
}

function createWindow() {
  const b = cfg.windowBounds || { width: 1360, height: 880 };
  mainWindow = new BrowserWindow({
    width: b.width,
    height: b.height,
    x: b.x,
    y: b.y,
    minWidth: 900,
    minHeight: 620,
    title: "WholeBoard",
    backgroundColor: "#0f1318",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on("close", () => {
    if (!mainWindow.isMinimized() && !mainWindow.isMaximized()) {
      cfg.windowBounds = mainWindow.getBounds();
      saveConfig(app.getPath("userData"), cfg);
    }
  });

  // External links (JLCPCB cart, datasheets, GitHub, docs) open in the user's system browser.
  // Same-origin links (PDF reports, assembly HTML, print templates) open in a clean child window or tab.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameOrigin(url, activeUrl)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 1100,
          height: 780,
          webPreferences: { contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith("file://")) return;
    if (isSameOrigin(url, activeUrl)) return;
    event.preventDefault();
    shell.openExternal(url);
  });

  mainWindow.loadFile(SPLASH_FILE);
}

ipcMain.handle("wb:get-state", () => ({
  mode: activeMode,
  activeUrl,
  remoteUrl: cfg.remoteUrl,
  recentUrls: cfg.recentUrls,
  status: lastStatus.text,
  error: lastStatus.error,
}));
ipcMain.handle("wb:connect-local", () => connectLocal());
ipcMain.handle("wb:connect-remote", (_ev, url) => connectRemote(url));
ipcMain.handle("wb:get-logs", () => backend.getLogs());
ipcMain.handle("wb:open-connect", () => showConnectionScreen("Choose local server or enter a remote WholeBoard URL."));

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    cfg = loadConfig(app.getPath("userData"));
    setupSerialPermissions();
    buildMenu();
    createWindow();

    const cli = parseCliArgs(process.argv.slice(1));
    if (cli.url) {
      const res = await connectRemote(cli.url);
      if (!res.ok) showConnectionScreen(res.error, true);
    } else if (cfg.mode === "remote" && cfg.remoteUrl) {
      const res = await connectRemote(cfg.remoteUrl);
      if (!res.ok) {
        // Fall back to connection screen so user can either retry remote or click "Use local server"
        showConnectionScreen(`${res.error}\nClick "Use local server" to run locally instead.`, true);
      }
    } else {
      await connectLocal(cli.port || 8770);
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app.on("before-quit", async (event) => {
    if (backend && backend.proc) {
      event.preventDefault();
      await backend.stop();
      app.exit(0);
    }
  });
}
