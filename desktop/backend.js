"use strict";

const fs = require("fs");
const http = require("http");
const https = require("https");
const net = require("net");
const path = require("path");
const { spawn } = require("child_process");

const MAX_LOG_LINES = 400;

function findFreePort(preferred = 8770, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      const srv = net.createServer();
      srv.unref();
      srv.on("error", () => {
        if (port !== 0) tryPort(0);
        else reject(new Error("Could not find a free local TCP port"));
      });
      srv.listen(port, host, () => {
        const chosen = srv.address().port;
        srv.close(() => resolve(chosen));
      });
    };
    tryPort(preferred);
  });
}

function resolvePython(repoRoot) {
  if (process.env.WHOLEBOARD_PYTHON) return process.env.WHOLEBOARD_PYTHON;
  const candidates = process.platform === "win32"
    ? [
        path.join(repoRoot, ".venv", "Scripts", "python.exe"),
        "python",
        "py",
      ]
    : [
        path.join(repoRoot, ".venv", "bin", "python"),
        path.join(repoRoot, ".venv", "bin", "python3"),
        "python3",
        "python",
      ];
  for (const c of candidates) {
    if (path.isAbsolute(c)) {
      if (fs.existsSync(c)) return c;
    } else {
      return c;
    }
  }
  return "python3";
}

function probeUrl(baseUrl, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL("/api/status", baseUrl.endsWith("/") ? baseUrl : baseUrl + "/");
    } catch {
      resolve({ ok: false, error: "Invalid URL" });
      return;
    }
    const mod = target.protocol === "https:" ? https : http;
    const req = mod.get(target, { timeout: timeoutMs }, (res) => {
      res.resume();
      // 200 = ready, 401 = ready (password-protected remote server)
      resolve({ ok: res.statusCode === 200 || res.statusCode === 401, statusCode: res.statusCode });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "Connection timed out" });
    });
    req.on("error", (err) => {
      resolve({ ok: false, error: err.message });
    });
  });
}

class LocalBackend {
  constructor(repoRoot) {
    this.repoRoot = repoRoot;
    this.proc = null;
    this.url = null;
    this.port = null;
    this.logs = [];
    this._stopping = false;
  }

  _appendLog(stream, chunk) {
    const lines = String(chunk).split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      this.logs.push(`[${stream}] ${line}`);
    }
    if (this.logs.length > MAX_LOG_LINES) {
      this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
    }
  }

  getLogs() {
    return this.logs.join("\n");
  }

  async start({ preferredPort = 8770, timeoutMs = 25000, onStatus = () => {} } = {}) {
    if (this.proc && !this.proc.killed && this.url) {
      const check = await probeUrl(this.url, 1500);
      if (check.ok) return this.url;
    }
    await this.stop();
    this._stopping = false;
    this.logs = [];

    const python = resolvePython(this.repoRoot);
    const port = await findFreePort(preferredPort);
    this.port = port;
    this.url = `http://127.0.0.1:${port}`;

    onStatus(`Starting local WholeBoard server on port ${port}…`);
    this._appendLog("desktop", `Spawning ${python} -m wholeboard --no-browser --host 127.0.0.1 --port ${port}`);

    const proc = spawn(python, ["-m", "wholeboard", "--no-browser", "--host", "127.0.0.1", "--port", String(port)], {
      cwd: this.repoRoot,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = proc;

    let exitInfo = null;
    proc.stdout.on("data", (d) => this._appendLog("stdout", d));
    proc.stderr.on("data", (d) => this._appendLog("stderr", d));
    proc.on("exit", (code, sig) => {
      exitInfo = { code, sig };
      this._appendLog("desktop", `Backend exited (code=${code}, signal=${sig})`);
      if (this.proc === proc) this.proc = null;
    });
    proc.on("error", (err) => {
      exitInfo = { error: err.message };
      this._appendLog("desktop", `Failed to spawn backend: ${err.message}`);
    });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exitInfo) {
        const tail = this.logs.slice(-12).join("\n");
        throw new Error(`WholeBoard server exited before becoming ready (${JSON.stringify(exitInfo)}).\n${tail}`);
      }
      const res = await probeUrl(this.url, 1000);
      if (res.ok) {
        onStatus("Connected to local WholeBoard server.");
        return this.url;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    await this.stop();
    throw new Error(`Timed out waiting for WholeBoard server at ${this.url}.\n${this.logs.slice(-12).join("\n")}`);
  }

  async stop() {
    this._stopping = true;
    const proc = this.proc;
    this.proc = null;
    if (!proc || proc.killed) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      proc.once("exit", finish);
      try {
        proc.kill("SIGTERM");
      } catch {
        finish();
      }
      setTimeout(() => {
        if (!done) {
          try { proc.kill("SIGKILL"); } catch { /* ignore */ }
          finish();
        }
      }, 2500);
    });
  }
}

module.exports = { LocalBackend, findFreePort, resolvePython, probeUrl };
