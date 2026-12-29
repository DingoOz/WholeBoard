"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULTS = {
  mode: "local",
  remoteUrl: "",
  recentUrls: [],
  windowBounds: { width: 1360, height: 880 },
};

function configPath(userDataDir) {
  return path.join(userDataDir, "desktop-config.json");
}

function loadConfig(userDataDir) {
  try {
    const raw = fs.readFileSync(configPath(userDataDir), "utf8");
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULTS,
      ...parsed,
      windowBounds: { ...DEFAULTS.windowBounds, ...(parsed.windowBounds || {}) },
      recentUrls: Array.isArray(parsed.recentUrls) ? parsed.recentUrls.slice(0, 8) : [],
    };
  } catch {
    return { ...DEFAULTS, windowBounds: { ...DEFAULTS.windowBounds }, recentUrls: [] };
  }
}

function saveConfig(userDataDir, cfg) {
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(configPath(userDataDir), JSON.stringify(cfg, null, 2), "utf8");
}

function normalizeServerUrl(input) {
  let s = String(input || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = "http://" + s;
  const u = new URL(s);
  return u.origin + u.pathname.replace(/\/+$/, "");
}

module.exports = { DEFAULTS, loadConfig, saveConfig, normalizeServerUrl };
