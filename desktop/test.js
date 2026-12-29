"use strict";

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const { LocalBackend, findFreePort, resolvePython, probeUrl } = require("./backend");
const { loadConfig, saveConfig, normalizeServerUrl } = require("./config");

async function fetchText(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    }).on("error", reject);
  });
}

async function run() {
  // 1. Config persistence & URL normalization
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-desktop-test-"));
  const def = loadConfig(tmpDir);
  assert.strictEqual(def.mode, "local");
  saveConfig(tmpDir, { ...def, mode: "remote", remoteUrl: "http://10.0.0.5:8770", recentUrls: ["http://10.0.0.5:8770"] });
  const reloaded = loadConfig(tmpDir);
  assert.strictEqual(reloaded.mode, "remote");
  assert.strictEqual(reloaded.remoteUrl, "http://10.0.0.5:8770");
  assert.strictEqual(normalizeServerUrl("192.168.1.10:8770/"), "http://192.168.1.10:8770");
  assert.strictEqual(normalizeServerUrl("https://wb.example.com///"), "https://wb.example.com");
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log("PASS: config load/save/normalize");

  // 2. Port allocation and Python resolution
  const repoRoot = path.resolve(__dirname, "..");
  const py = resolvePython(repoRoot);
  assert.ok(py && py.length > 0, "resolvePython returned empty");
  const port = await findFreePort(0);
  assert.ok(port > 0, "findFreePort returned invalid port");
  console.log(`PASS: resolvePython=${py}, freePort=${port}`);

  // 3. LocalBackend full lifecycle against the real WholeBoard FastAPI server
  const backend = new LocalBackend(repoRoot);
  try {
    const url = await backend.start({ preferredPort: 0, timeoutMs: 20000 });
    assert.ok(url.startsWith("http://127.0.0.1:"), `unexpected url: ${url}`);
    const probe = await probeUrl(url);
    assert.strictEqual(probe.ok, true, "probeUrl failed on running backend");

    const index = await fetchText(url + "/");
    assert.strictEqual(index.status, 200);
    assert.ok(index.body.includes("WholeBoard"), "index HTML missing WholeBoard title");

    const status = await fetchText(url + "/api/status");
    assert.strictEqual(status.status, 200);
    const parsed = JSON.parse(status.body);
    assert.ok(parsed && typeof parsed === "object", "/api/status did not return JSON object");
    console.log(`PASS: LocalBackend started at ${url} and served UI + /api/status`);
  } finally {
    await backend.stop();
  }
  assert.strictEqual(backend.proc, null, "backend process not cleared after stop()");
  console.log("PASS: LocalBackend stopped cleanly");
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
