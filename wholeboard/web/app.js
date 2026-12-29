// WholeBoard front end.
"use strict";

const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k.nodeType ? k : String(k));
  return e;
};
const api = async (path, opts = {}) => {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts,
                                body: opts.body && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body });
  if (r.status === 401 && path !== "/api/login") { location.href = "/login"; throw new Error("log in first"); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.detail || data.errors?.join("\n") || r.statusText), { data });
  return data;
};
const money = v => (v === null || v === undefined) ? "–" : "$" + Number(v).toFixed(2);

// A short message in the corner instead of the browser's alert().
function toast(text, kind = "info", ms = 7000) {
  const t = el("div", { class: "toast " + kind, role: kind === "error" ? "alert" : null }, text);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), ms);
}

// A confirmation in the page instead of the browser's confirm(); resolves true for OK.
function ask(text, { ok = "OK", danger = false } = {}) {
  const d = $("#askDialog"), btn = $("#askOk");
  $("#askText").textContent = text;
  btn.textContent = ok;
  btn.classList.toggle("danger-ok", danger);
  d.returnValue = "";
  d.showModal();
  if (danger) d.querySelector('[value="cancel"]').focus(); else btn.focus();
  return new Promise(res => d.addEventListener("close", () => res(d.returnValue === "ok"), { once: true }));
}

const EXAMPLES = [
  ["USB-C LED board", "A small USB-C powered board (power only) with a 3.3 V regulator, a power LED and three user LEDs driven from a 4-pin header. As small as practical."],
  ["ESP32-C3 sensor", "An ESP32-C3 sensor node: USB-C for power and programming, BME280 temperature/humidity/pressure sensor on I2C, a status LED, a boot and reset button, and a 4-pin I2C expansion header. About 40 x 30 mm."],
  ["555 blinker", "A classic NE555 astable LED blinker running from a 9 V battery connector, about 1 Hz, with two alternating LEDs."],
  ["RP2040 breakout", "An RP2040 microcontroller board with USB-C, 16 MB QSPI flash, 12 MHz crystal, 3.3 V LDO, reset and boot buttons, and all GPIO on two 2.54 mm headers. Feather-like size."],
];

const S = { status: null, steps: [], projects: [], pid: null, project: null, ws: null, visuals: {},
            selStep: null, follow: true, lastSeq: 0, logs: [], questions: {}, qa: [], pending: new Set(), finish: null, title: "", lastStamp: 0 };

// "3 min ago" for the boards list
const ago = t => {
  if (!t) return "";
  const s = Date.now() / 1000 - t;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(t * 1000).toLocaleDateString();
};

// ------------------------------------------------------------------ status and home
async function loadStatus(refresh = false) {
  S.status = await api("/api/status" + (refresh ? "?refresh=1" : ""));
  S.steps = S.status.steps;
  const st = S.status, chips = $("#statusChips");
  chips.innerHTML = "";
  const chip = ([ok, text, title]) => el("span", { class: "chip " + (ok ? "ok" : "bad"), title }, text);
  const tools = [
    [!!st.kicad_version, st.kicad_version ? `KiCad ${st.kicad_version}` : "KiCad missing", st.kicad_cli || "kicad-cli not found"],
    [!!st.tracemaker_version, st.tracemaker_version || "TraceMaker missing", st.tracemaker || "tracemaker not found"],
    [!!st.freecad_version, st.freecad_version ? `FreeCAD ${st.freecad_version}` : "FreeCAD missing", st.freecad || "FreeCAD not found (needed for enclosures)"],
    [!!st.ngspice_version, st.ngspice_version ? `ngspice ${st.ngspice_version.replace(" (Docker)", "")}` : "ngspice missing", st.ngspice || "ngspice not found (needed for simulation)"],
    [st.libs.footprints > 0, st.libs.footprints ? `${st.libs.footprints.toLocaleString()} footprints` : "No KiCad libraries", st.libs.footprint_dir || ""],
  ];
  // Tools that work fold into one chip (click it for the list); missing ones stay in view.
  const bad = tools.filter(t => !t[0]), ready = tools.length - bad.length;
  const pop = el("div", { class: "status-pop", id: "statusPop", hidden: true }, tools.map(chip));
  const sum = el("button", { class: "chip ok summary", type: "button", "aria-expanded": "false", "aria-controls": "statusPop",
                             title: tools.filter(t => t[0]).map(t => t[1]).join(" · ") },
    bad.length ? `${ready} of ${tools.length} tools ready` : "Workbench ready");
  sum.onclick = e => { e.stopPropagation(); pop.hidden = !pop.hidden; sum.setAttribute("aria-expanded", String(!pop.hidden)); };
  chips.append(...bad.map(chip), ready ? sum : "", pop,
    chip([st.ai.ready, st.ai.label, st.ai.ready ? "The AI model doing the design" : "AI not configured: open Settings"]));
  renderSetup();
  loadClaudeCode();
}

function renderSetup() {
  const st = S.status, box = $("#setup");
  const row = (ok, k, v, fix) => el("li", {}, el("span", { class: "chip " + (ok ? "ok" : "bad") }, ok ? "ready" : "needed"),
                                       el("span", { class: "k" }, k), el("span", { class: "v" }, v), fix || "");
  const open = el("button", { class: "btn ghost", type: "button", onclick: () => openSettings() }, "Settings");
  box.innerHTML = "";
  box.append(el("h3", {}, "Workbench setup"), el("ul", {},
    row(!!st.kicad_version, "KiCad", st.kicad_version ? `${st.kicad_version} · ${st.kicad_cli}` : "Install KiCad 9 or 10 (kicad-cli is used for checks, renders and fab files)."),
    row(!!st.tracemaker_version, "TraceMaker", st.tracemaker_version ? `${st.tracemaker_version} · ${st.tracemaker}` : "Build TraceMaker (Linux/macOS) or run it in WSL on Windows, then set its path."),
    row(st.libs.footprints > 0, "KiCad libraries", st.libs.footprints ? `${st.libs.footprints.toLocaleString()} footprints · ${st.libs.footprint_dir}` : "Not found: download them in Settings."),
    row(!!st.freecad_version, "FreeCAD", st.freecad_version ? `${st.freecad_version} · ${st.freecad.split(" ")[0]}` : "Needed for enclosures: install it or download it in Settings."),
    row(!!st.ngspice_version, "ngspice", st.ngspice_version ? `${st.ngspice_version} · ${st.ngspice}` : "Needed for circuit simulation: run the installer, or install it in Settings."),
    row(st.ai.ready, "AI", st.ai.ready ? st.ai.label : "Add a Claude API key or a local OpenAI-compatible server, or design from Claude Code.", st.ai.ready ? "" : open),
    el("li", {}, el("span", { class: "chip " + (S.cc?.added ? "ok" : "") }, S.cc?.added ? "added" : "optional"),
      el("span", { class: "k" }, "Claude Code"),
      el("span", { class: "v" }, S.cc?.added ? "WholeBoard is in your Claude Code: ask it for a board." : "Design boards from Claude Code, on your Claude plan."),
      el("button", { class: "btn ghost", type: "button", onclick: () => openClaudeCode() }, S.cc?.added ? "How" : "Set up")),
  ));
}

// ------------------------------------------------------------------ design with Claude Code
const CC_EXAMPLE = "Design a board with WholeBoard: a USB-C powered ESP32-C3 sensor node with a BME280 on I²C, a status LED and a 4-pin header. About 40 × 30 mm.";

async function loadClaudeCode() {
  try { S.cc = await api("/api/claude-code"); } catch { return; }
  renderSetup();
  if ($("#claudeDialog").open) renderClaudeCode();
}

// Copy to the clipboard, falling back to a hidden textarea where the page is not a secure origin (another computer over http).
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  const t = el("textarea", { style: "position:fixed;opacity:0" });
  t.value = text; document.body.append(t); t.select();
  const ok = document.execCommand("copy");
  t.remove();
  return ok;
}

function cmdBox(text) {
  const btn = el("button", { class: "btn small", type: "button" }, "Copy");
  btn.onclick = async () => { btn.textContent = await copyText(text) ? "Copied" : "Select and copy"; setTimeout(() => btn.textContent = "Copy", 2000); };
  return el("div", { class: "cmd" }, el("code", {}, text), btn);
}

async function openClaudeCode() {
  $("#settings").close();
  renderClaudeCode();
  $("#claudeDialog").showModal();
  loadClaudeCode();
}

function renderClaudeCode() {
  const cc = S.cc, box = $("#ccSteps");
  box.innerHTML = "";
  if (!cc) { box.append(el("li", {}, el("p", {}, "Looking for Claude Code on this computer…"))); return; }
  const step = (done, title, ...body) => el("li", { class: done ? "done" : "" }, el("h3", {}, title), ...body);
  const status = (ok, text) => el("span", { class: "chip " + (ok ? "ok" : "warn") }, text);
  const elsewhere = cc.local ? "" : el("p", {}, "You're viewing WholeBoard from another computer. Do this on the computer running WholeBoard.");
  let adding = "";
  if (cc.local && cc.claude && !cc.added) {
    adding = el("button", { class: "btn primary small", type: "button" }, "Add it for me");
    adding.onclick = async () => {
      adding.disabled = true; adding.textContent = "Adding…";
      try {
        await api("/api/claude-code/add", { method: "POST" });
        toast("WholeBoard is added to Claude Code. Start a new Claude Code session to use it.", "ok");
      } catch (e) { toast(e.message, "error", 12000); }
      loadClaudeCode();
    };
  }
  const used = cc.last_used ? `Claude Code last worked on a board here ${ago(cc.last_used)} (${cc.boards} board${cc.boards === 1 ? "" : "s"} so far).` : "";
  box.append(
    step(!!cc.claude, ["Install Claude Code and sign in", cc.local ? status(!!cc.claude, cc.claude ? "installed" : "not found") : ""],
      el("p", {}, "Install Claude Code, then run ", el("code", {}, "claude"), " in a terminal once and sign in with your Claude account."),
      cc.claude ? el("p", {}, "Found at ", el("code", {}, cc.claude), ".") : ""),
    step(cc.added, ["Add WholeBoard to Claude Code", cc.local ? status(cc.added, cc.added ? "added" : "not yet") : ""],
      el("p", {}, "Once only. Run this in a terminal, or let WholeBoard do it:"),
      cmdBox(cc.command), elsewhere,
      adding ? el("div", { class: "row" }, adding) : ""),
    step(true, ["Keep WholeBoard running", status(true, "running")],
      el("p", {}, "Claude Code reaches it at ", el("code", {}, cc.url), ". Start a new Claude Code session after adding it, or check it with ", el("code", {}, "/mcp"), ".")),
    step(!!cc.last_used, "Ask Claude Code for a board",
      el("p", {}, "Describe the board and mention WholeBoard. For example:"),
      cmdBox(CC_EXAMPLE),
      el("p", {}, "Claude Code asks you its questions in the terminal and gives you the board's link.")),
    step(!!cc.last_used, "Watch it here",
      el("p", {}, "The board appears in your list as it is designed. Type in its chat to steer it: Claude Code reads your message with its next step. Stop ends a build."),
      used ? el("p", {}, used) : ""),
  );
}

function renderExamples() {
  const box = $("#examples");
  for (const [label, text] of EXAMPLES)
    box.append(el("button", { class: "chip", type: "button", onclick: () => { $("#prompt").value = text; $("#prompt").focus(); } }, label));
}

// ------------------------------------------------------------------ projects
async function loadProjects() {
  S.projects = await api("/api/projects");
  renderProjects();
}

function renderProjects() {
  const q = $("#boardSearch").value.trim().toLowerCase();
  const all = S.projects.filter(p => !p.hidden), cleared = S.projects.length - all.length;
  const shown = q ? all.filter(p => `${p.title} ${p.prompt || ""}`.toLowerCase().includes(q)) : all;
  const ul = $("#projectList");
  ul.innerHTML = "";
  if (!shown.length) ul.append(el("li", { class: "muted empty" }, q ? "No boards match" : cleared ? "List cleared" : "No boards yet"));
  $("#clearListBtn").hidden = !all.length;
  $("#boardSearch").hidden = all.length < 6 && !q;
  $("#restoreListBtn").hidden = !cleared;
  $("#restoreListBtn").textContent = `Show ${cleared} cleared board${cleared === 1 ? "" : "s"}`;
  for (const p of shown) {
    const open = () => { document.body.classList.remove("boards-open"); openProject(p.id); };
    ul.append(el("li", { class: p.id === S.pid ? "on" : "", tabindex: 0, role: "link", "aria-current": p.id === S.pid ? "page" : null,
                         title: p.prompt || p.title, onclick: open,
                         onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } } },
      p.thumb ? el("img", { class: "thumb", src: p.thumb, alt: "", loading: "lazy" }) : el("span", { class: "thumb none", "aria-hidden": "true" }, "▦"),
      el("span", { class: "t" }, p.title),
      el("span", { class: "s" }, el("span", {}, p.status || "", el("span", { class: "when" }, ago(p.updated))),
        el("span", {}, p.total ? money(p.total) : ""))));
  }
}

// Rename the open board in place: Enter saves, Esc cancels, an empty name goes back to the designer's own.
function startRename() {
  const h = $("#wsTitle");
  if (!S.pid || h.isContentEditable) return;
  const old = h.textContent;
  h.contentEditable = "true";
  h.focus();
  getSelection().selectAllChildren(h);
  const finish = async save => {
    h.contentEditable = "false";
    h.onkeydown = h.onblur = null;
    const t = h.textContent.trim();
    if (!save || t === old) { h.textContent = old; return; }
    try {
      const r = await api(`/api/projects/${S.pid}`, { method: "PATCH", body: { title: t } });
      S.title = h.textContent = r.title;
      if (S.selStep === "summary") renderStage();
      signal();
      loadProjects();
    } catch (e) { h.textContent = old; toast(e.message, "error"); }
  };
  h.onkeydown = e => {
    if (e.key === "Enter") { e.preventDefault(); h.blur(); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  };
  h.onblur = () => finish(true);
}

function showHome() {
  if (S.ws) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
  S.pid = null; S.pending.clear();
  $("#home").hidden = false; $("#workspace").hidden = true;
  history.replaceState(null, "", "#");
  signal();
  loadProjects();
}

async function openProject(pid) {
  if (S.ws) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
  S.pid = pid; S.visuals = {}; S.selStep = null; S.follow = true; S.lastSeq = 0; S.logs = []; S.questions = {}; S.lastStamp = 0;
  S.qa = []; S.pending.clear(); S.finish = null; S.liveBoard = null; S.liveViewer = false;
  for (const k in liveShown) { liveShown[k]?.view?.destroy(); delete liveShown[k]; }
  $("#live").innerHTML = "";
  $("#home").hidden = true; $("#workspace").hidden = false;
  $("#chat").innerHTML = ""; $("#log").textContent = "";
  history.replaceState(null, "", "#" + pid);
  const data = await api(`/api/projects/${pid}`);
  S.project = data.state;
  S.title = $("#wsTitle").textContent = data.title || S.project.title;
  showUsage(S.project.usage);
  const cc = S.project.driver === "claude-code";
  $("#chatInput").placeholder = cc ? "Message Claude Code: it reads this with its next step"
    : "Message the designer… (Enter to send, Shift+Enter for a new line)";
  renderStepper();
  setStatus(S.project.status, S.project.status_note);
  for (const e of data.events) handleEvent(e, true);
  scrollChat();
  const built = S.project.steps.outputs?.status === "done" && S.project.status !== "running";
  if (!S.selStep) selectStep(built ? "summary" : lastStepWithVisual() || "brief", false);
  else renderStage();
  renderLive();
  signal();
  loadProjects();
  connect();
}

function connect() {
  const pid = S.pid;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/projects/${pid}/ws?after=${S.lastSeq}`);
  S.ws = ws;
  ws.onmessage = m => handleEvent(JSON.parse(m.data), false);
  ws.onclose = e => { if (e.code === 4401) { location.href = "/login"; return; } if (S.pid === pid) setTimeout(() => { if (S.pid === pid) connect(); }, 1500); };
}

// ------------------------------------------------------------------ events
function handleEvent(e, replay) {
  if (e.seq <= S.lastSeq) return;
  S.lastSeq = e.seq;
  if (["chat", "tool", "question", "finish"].includes(e.type)) chatStamp(e.t);
  switch (e.type) {
    case "chat": addMsg(e.role, e.text); break;
    case "tool": addMsg("tool", e.text); break;
    case "question": addQuestion(e, replay); break;
    case "answer": markAnswered(e.id, e.text); break;
    case "finish": addFinish(e.text, replay); break;
    case "status":
      setStatus(e.status, e.note);
      if (!replay) { loadProjects(); if (["done", "error"].includes(e.status)) notifyUser(e.status === "done" ? "Your board is ready" : "The build stopped with an error", e.note || S.title); }
      break;
    case "usage": showUsage(e); break;
    case "stock": S.project.stock = e; if (S.selStep === "quote") renderStage(); break;
    case "step":
      S.project.steps[e.key] = { status: e.status, detail: e.detail };
      updateStep(e.key);
      if (e.key === "outputs") updateStep("summary");
      if (!replay && e.status === "running" && S.follow) selectStep(e.key, false);
      break;
    case "log": addLog(e.step, e.text, replay); break;
    case "simlab": if (!replay && e.action === "video") { S.simlabVideo = true; S.follow = false; selectStep("sim", true); } break;
    case "visual":
      (S.visuals[e.step] ||= {})[e.kind] = e;
      if (e.kind === "board") S.liveBoard = e;
      if (e.step === "quote") updateStep("summary");
      if (e.kind === "viewer") S.liveViewer = true;     // on replay too: setStatus clears it once that build ended
      if (!replay && S.follow) selectStep(e.step, false);
      else if (S.selStep === e.step) renderStage();
      break;
  }
  if (!replay) { scrollChat(); signal(); if (["visual", "step", "status"].includes(e.type)) renderLive(); }
}

// The time above a chat message, when more than 15 seconds have passed since the last time shown.
function chatStamp(t) {
  if (!t || t - S.lastStamp <= 15) return;
  S.lastStamp = t;
  const d = new Date(t * 1000), time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const day = d.toDateString() === new Date().toDateString() ? "" : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) + ", ";
  chatAppend(el("div", { class: "stamp" }, el("time", { datetime: d.toISOString(), title: d.toLocaleString() }, day + time)));
}

function scrollChat() { const c = $("#chat"); c.scrollTop = c.scrollHeight; }

function chatAppend(node) {
  const dots = $("#typing");
  if (dots) $("#chat").insertBefore(node, dots); else $("#chat").append(node);
}

// Minimal, safe Markdown for AI messages: escape first, then bold, code, and bulleted or numbered lists.
const mdEsc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mdInline = s => mdEsc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
function md(text) {
  const out = [];
  let list = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)$/);
    const kind = m ? (m[1] ? "ul" : "ol") : null;
    if (list && kind !== list) { out.push(`</${list}>`); list = null; }
    if (m) { if (!list) { out.push(`<${kind}>`); list = kind; } out.push("<li>" + mdInline(m[2]) + "</li>"); continue; }
    out.push(line.trim() ? "<p>" + mdInline(line) + "</p>" : "");
  }
  if (list) out.push(`</${list}>`);
  const div = document.createElement("div");
  div.className = "md";
  div.innerHTML = out.join("");
  return div;
}

function addMsg(role, text) {
  chatAppend(el("div", { class: "msg " + role }, role === "assistant" ? md(text) : text));
}

function addQuestion(e, replay) {
  const box = el("div", { class: "question", id: "q-" + e.id });
  const send = text => { if (!text.trim()) return; api(`/api/projects/${S.pid}/answer`, { method: "POST", body: { id: e.id, text } }); };
  const input = el("input", { placeholder: "Type your answer…" });
  input.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); send(input.value); } });
  box.append(el("div", { class: "q" }, e.question));
  if (e.options?.length) box.append(el("div", { class: "opts" }, e.options.map(o => el("button", { class: "chip", type: "button", onclick: () => send(o) }, o))));
  box.append(el("div", { class: "free" }, input, el("button", { class: "btn", type: "button", onclick: () => send(input.value) }, "Answer")));
  chatAppend(box);
  S.questions[e.id] = box;
  S.qa.push({ id: e.id, q: e.question, a: null });
  S.pending.add(e.id);
  if (!replay) { setTimeout(() => input.focus(), 50); notifyUser("The designer has a question", e.question); }
}

// Once answered, a question shrinks to one line: the question, then the answer.
function markAnswered(id, text) {
  S.pending.delete(id);
  const qa = S.qa.find(x => x.id === id);
  if (qa) qa.a = text;
  const box = S.questions[id];
  if (!box) return;
  box.classList.add("answered");
  box.replaceChildren(el("div", { class: "q" }, qa?.q || ""), el("div", { class: "ans" }, text));
  if (S.selStep === "brief") renderStage();
}

function addFinish(text, replay) {
  S.finish = text;
  const lead = text.split("\n").find(l => l.trim() && !/^\s*([-*•]|\d+[.)])\s/.test(l)) || "";
  chatAppend(el("div", { class: "finish" }, el("b", {}, "Board ready"), md(lead),
    el("div", { class: "row-actions" }, el("button", { class: "btn primary", type: "button", onclick: () => goStep("summary") }, "Open the summary")),
    el("details", {}, el("summary", {}, "All the designer's notes"), md(text))));
  updateStep("summary");
  if (!replay && S.follow) selectStep("summary", false);
}

function showUsage(u) {
  const chip = $("#wsUsage");
  if (!u || !u.turns) {
    // a board Claude Code designed: its tokens count against the user's Claude plan, not here
    chip.hidden = S.project?.driver !== "claude-code";
    chip.textContent = "Claude Code";
    chip.title = "Designed in Claude Code through WholeBoard's MCP tools. Its tokens count against your Claude plan.";
    return;
  }
  const k = n => n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n);
  const tokens = (u.input || 0) + (u.cache_read || 0) + (u.cache_write || 0);
  chip.hidden = false;
  chip.textContent = `AI ${k(tokens)} in · ${k(u.output || 0)} out` + (u.priced ? ` · $${(u.cost || 0).toFixed(2)}` : "");
  chip.title = `${u.turns} AI turns with ${u.model || "the AI"}\nInput ${(u.input || 0).toLocaleString()} tokens, cache reads ${(u.cache_read || 0).toLocaleString()}, cache writes ${(u.cache_write || 0).toLocaleString()}\nOutput ${(u.output || 0).toLocaleString()} tokens`
    + (u.priced ? `\nAbout $${(u.cost || 0).toFixed(4)} at list prices` : "\nPrice unknown for this model: set it in Settings")
    + (Object.keys(u.by_model || {}).length > 1 ? "\n" + Object.entries(u.by_model).map(([m, x]) => `${m}: ${x.turns} turns, $${x.cost.toFixed(3)}`).join("\n") : "");
}

function setStatus(status, note) {
  S.project.status = status;
  const pill = $("#wsStatus");
  pill.className = "pill " + (status || "");
  pill.textContent = status || "";
  $("#wsNote").textContent = note || "";
  const busy = status === "running" || status === "waiting";
  $("#stopBtn").hidden = !busy;
  $("#deleteBtn").hidden = busy;
  let dots = $("#typing");
  if (status === "running") {
    if (!dots) dots = el("div", { id: "typing", class: "typing" }, el("span"), el("span"), el("span"));
    dots.title = note || "";
    $("#chat").append(dots);
  } else if (dots) dots.remove();
  if (!busy && S.liveViewer) { S.liveViewer = false; if (S.selStep === "route") renderStage(); }
}

function addLog(step, text, replay) {
  S.logs.push([step, text]);
  if (S.logs.length > 4000) S.logs.splice(0, 1000);
  // replaying a long build (thousands of lines) one line at a time froze the page: selectStep fills it after
  if (!replay && (!S.selStep || S.selStep === step)) {
    const pre = $("#log");
    pre.textContent += text + "\n";
    if (pre.textContent.length > 200000) pre.textContent = pre.textContent.slice(-150000);
    pre.scrollTop = pre.scrollHeight;
  }
}

// ------------------------------------------------------------------ stepper and stage
// The Summary is the last step: it exists only in the page, once the board is built.
const SUMMARY = { key: "summary", title: "Summary of the finished board", short: "Summary" };
const allSteps = () => [...S.steps, SUMMARY];
const quoteOf = () => S.visuals.quote?.quote?.quote;

function stepState(key) {
  if (key !== "summary") return S.project.steps[key] || { status: "pending" };
  const built = S.project.steps.outputs?.status === "done", q = quoteOf();
  return { status: built ? "done" : "pending", detail: built ? (q ? `${money(q.total)} · ready to order` : "ready") : "" };
}

// A finished step that still reported warnings or problems gets an amber dot, not a green one.
function stepClass(st) {
  if (st.status === "done" && /\b[1-9]\d* (warnings?|problems?|errors?)\b/i.test(st.detail || "")) return "warn";
  return st.status;
}

function renderStepper() {
  const ol = $("#stepper");
  ol.innerHTML = "";
  allSteps().forEach((s, i) => {
    const li = el("li", { id: "step-" + s.key, role: "tab", "aria-controls": "stage", tabindex: -1,
                          onclick: () => goStep(s.key) },
      el("span", { class: "n" }, s.key === "summary" ? "★" : `${i + 1}`), el("span", { class: "t" }, s.short || s.title), el("span", { class: "d" }));
    ol.append(li);
    updateStep(s.key);
  });
}

function updateStep(key) {
  const li = $("#step-" + key);
  if (!li) return;
  const st = stepState(key), s = allSteps().find(x => x.key === key);
  li.className = stepClass(st) + (S.selStep === key ? " sel" : "");
  li.querySelector(".d").textContent = st.detail || "";
  li.title = s.title + (st.detail ? `\n${st.detail}` : "");
  li.setAttribute("aria-label", `${s.title}: ${{ done: "done", warn: "done with warnings", error: "failed", running: "running", pending: "not started" }[stepClass(st)] || st.status}${st.detail ? ". " + st.detail : ""}`);
}

function lastStepWithVisual() {
  let last = null;
  for (const s of S.steps) if (S.visuals[s.key]) last = s.key;
  return last;
}

// A step the user chose: stop following the build until they come back to its latest step.
function goStep(key) { S.follow = false; selectStep(key, true); }

function selectStep(key, user) {
  S.selStep = key;
  document.querySelectorAll(".stepper li").forEach(li => {
    const on = li.id === "step-" + key;
    li.classList.toggle("sel", on);
    li.setAttribute("aria-selected", String(on));
    li.tabIndex = on ? 0 : -1;
  });
  if (user && key === lastStepWithVisual()) S.follow = true;
  renderStage();
  const pre = $("#log");
  pre.textContent = S.logs.filter(([s]) => s === key).map(([, t]) => t).join("\n");
  $("#logStep").textContent = "· " + (allSteps().find(s => s.key === key)?.title || "");
}

// Arrow keys move along the steps; Home and End jump to the ends.
function moveStep(delta, to) {
  const keys = allSteps().map(s => s.key);
  const i = to != null ? to : Math.max(0, Math.min(keys.length - 1, keys.indexOf(S.selStep) + delta));
  goStep(keys[(i + keys.length) % keys.length]);
  $("#step-" + keys[(i + keys.length) % keys.length])?.focus();
}

const STEP_HELP = {
  brief: "The designer reads your request and asks questions in the chat if it needs to.",
  parts: "The designer searches JLCPCB's parts library and KiCad's footprints and symbols.",
  netlist: "The design is checked: footprints exist, pads are right, nets make sense, parts are in stock.",
  schematic: "A KiCad schematic is drawn from the design and checked with KiCad's electrical rules check (ERC).",
  sim: "ngspice simulates the circuit: rail voltages, supply current and battery life, oscillators, and every part against its ratings.",
  review: "The AI looks at the 3D renders like a reviewer would: parts, connectors, LEDs and buttons where they should be.",
  layout: "A KiCad board is created with the outline, mounting holes and footprints.",
  place: "TraceMaker places the parts on the board.",
  route: "TraceMaker routes every connection.",
  drc: "A ground pour is added, KiCad's design rule check runs, and tracks are checked for heating, voltage drop and decoupling distance.",
  outputs: "3D renders and the Gerber, drill, BOM and placement files for JLCPCB.",
  enclosure: "Once the board is finished, the designer plans a 3D-printable box around it and FreeCAD builds and checks it.",
  quote: "The full JLCPCB quote: PCB, assembly, parts and shipping.",
};

function renderStage() {
  const stage = $("#stage");
  stage.innerHTML = "";
  const key = S.selStep;
  if (key === "summary") { stage.append(renderSummary()); return; }
  const vis = S.visuals[key] || {};
  const order = ["import", "viewer", "live", "board", "svg", "erc", "sim", "power", "netlist", "drc", "checks", "impedance", "mains", "antenna", "antennasim", "images", "files", "panel", "report", "bringup", "firmware", "review", "case", "enclosure", "quote"];
  const kinds = Object.keys(vis).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (key === "sim" && vis.sim?.result?.ran && S.visuals.outputs?.files) kinds.unshift("simlab");
  if (key === "sim" && S.visuals.drc?.antenna?.report?.antennas?.some(a => a.kind !== "connector") && !kinds.includes("antennasim")) kinds.push("antennasim");
  if (key === "route" && !S.liveViewer) { const i = kinds.indexOf("viewer"); if (i >= 0) kinds.splice(i, 1); }
  if (key === "place" && !placing()) { const i = kinds.indexOf("live"); if (i >= 0) kinds.splice(i, 1); }
  const extra = key === "brief" ? briefCard() : key === "parts" ? partsCard() : null;
  if (extra) stage.append(extra);
  if (!kinds.length) {
    const st = S.project.steps[key] || {};
    if (extra) {
      if (st.status === "running") stage.append(el("p", { class: "muted" }, STEP_HELP[key] + " Follow the conversation on the left."));
      return;
    }
    stage.append(el("div", { class: "empty" }, el("p", {}, STEP_HELP[key] || ""), st.detail ? el("p", {}, el("b", {}, st.detail)) : ""));
    if (key === "brief" || key === "parts") stage.lastChild.append(el("p", { class: "muted" }, "Follow the conversation on the left."));
    return;
  }
  for (const kind of kinds) {
    const v = vis[kind] || {};
    const fn = RENDER[kind];
    if (!fn) continue;
    const node = fn(v);
    const first = node.nodeType === 11 ? node.firstElementChild : node;     // some renderers return several cards
    if (first?.dataset) first.dataset.kind = kind;
    stage.append(node);
  }
}

// ------------------------------------------------------------------ live view
const placing = () => S.project?.steps.place?.status === "running";

// The schematic, the board and the 3D render side by side, each replaced as soon as a newer one is made.
const LIVE = [
  { key: "sch", title: "Schematic", steps: ["schematic"], wait: "Drawn after the design check." },
  { key: "pcb", title: "Board", steps: ["layout", "place", "route", "drc"], wait: "Shown once the footprints are on the board." },
  { key: "3d", title: "3D", steps: ["outputs"], wait: "Rendered after routing." },
];
const liveShown = {};    // tile key -> what it shows now, so a tile is only rebuilt when that changes

function liveSource(key) {
  if (key === "sch") { const v = S.visuals.schematic?.svg; return v && { id: v.url, step: "schematic", v }; }
  if (key === "pcb") {
    const pl = S.visuals.place?.live;
    if (pl && placing()) return { id: "placelive" + pl.seq, step: "place", v: pl, placeLive: true };
    const viewer = S.visuals.route?.viewer;
    if (viewer && S.liveViewer && S.project.steps.route?.status === "running") return { id: "viewer" + viewer.seq, step: "route", v: viewer, viewer: true };
    const v = S.liveBoard;
    return v && { id: v.url, step: v.step, v };
  }
  const v = S.visuals.outputs?.images;
  return v?.images?.length && { id: v.images.map(i => i.url).join(), step: "outputs", v };
}

function liveBody(key, src) {
  if (key === "sch") {
    const box = el("div", { class: "zoomimg" }), img = el("img", { src: src.v.url, alt: "Schematic" });
    box.append(img); zoomable(box, img);
    return box;
  }
  if (key === "pcb" && src.placeLive) {
    const host = el("div");
    liveShown.pcb.view = new PlaceLive(host, src.v, { compact: true, running: placing });
    return host;
  }
  if (key === "pcb" && src.viewer) {
    const url = `${location.protocol}//${location.hostname}:${src.v.port}/` + (src.v.token ? `?token=${encodeURIComponent(src.v.token)}` : "");
    return el("iframe", { class: "viewer-frame", src: url, title: "TraceMaker routing live" });
  }
  if (key === "pcb") {
    const host = el("div");
    fetch(src.v.url).then(r => r.json()).then(geo => {
      if (liveShown.pcb?.id !== src.id) return;      // a newer board arrived while this one loaded
      liveShown.pcb.view = new BoardView(host, geo, { compact: true, ratsnest: src.step === "place" || src.step === "layout" });
    });
    return host;
  }
  const imgs = src.v.images, iso = imgs.find(i => i.view === "iso") || imgs[0];
  const img = el("img", { class: "live-render", src: iso.url, alt: "3D render, " + iso.view });
  const views = el("div", { class: "live-views" }, imgs.map(i => el("button", {
    class: "chip toggle" + (i === iso ? " on" : ""), type: "button", onclick: ev => {
      img.src = i.url; img.alt = "3D render, " + i.view;
      views.querySelectorAll("button").forEach(b => b.classList.toggle("on", b === ev.currentTarget));
    } }, i.view)));
  return el("div", { class: "live-3d" }, img, views);
}

function renderLive() {
  const box = $("#live");
  if (box.hidden || !S.project) return;
  if (!box.children.length) {
    for (const t of LIVE) box.append(el("section", { class: "live-tile", "data-live": t.key, "aria-label": t.title },
      el("h4", {}, el("button", { class: "link-btn live-title", type: "button", title: `Open the ${t.title.toLowerCase()} step` }, t.title),
        el("span", { class: "live-state" })),
      el("div", { class: "live-body" })));
  }
  for (const t of LIVE) {
    const tile = box.querySelector(`[data-live="${t.key}"]`), src = liveSource(t.key);
    const running = t.steps.find(k => S.project.steps[k]?.status === "running");
    const step = running || src?.step || t.steps[0];
    tile.querySelector(".live-title").onclick = () => goStep(step);
    // a build is under way and has not reached this tile's steps yet: what it shows is from the build before
    const stale = !running && src && S.project.status === "running" && t.steps.every(k => (S.project.steps[k]?.status || "pending") === "pending");
    tile.classList.toggle("running", !!running);
    tile.classList.toggle("stale", !!stale);
    const st = tile.querySelector(".live-state");
    st.textContent = running === "route" && !src?.viewer ? "routing; shown when it finishes"
      : running ? (src?.viewer ? "routing now" : src ? "updating…" : "working…") : stale ? "from the last build" : src ? src.v.title : "";
    st.title = st.textContent;
    if (liveShown[t.key]?.id === (src?.id || null)) continue;
    liveShown[t.key]?.view?.destroy();
    liveShown[t.key] = { id: src?.id || null };
    const body = tile.querySelector(".live-body");
    body.innerHTML = "";
    body.append(src ? liveBody(t.key, src) : el("p", { class: "live-wait" }, t.wait));
  }
}

function setLive(on) {
  const box = $("#live");
  box.hidden = !on;
  $("#liveToggle").setAttribute("aria-pressed", String(on));
  $("#liveToggle").classList.toggle("on", on);
  try { localStorage.setItem("wb-live", on ? "1" : ""); } catch (e) { /* storage blocked */ }
  if (!on) { for (const k in liveShown) { liveShown[k]?.view?.destroy(); delete liveShown[k]; } box.innerHTML = ""; }
  renderLive();
}

// The Requirements step: the request, the answers given, and what the designer took from them.
function briefCard() {
  const body = el("div", {}, el("h5", {}, "Your request"), el("p", { class: "brief-text" }, S.project.prompt || ""));
  if (S.qa.length) body.append(el("h5", {}, "Your answers"), el("ul", { class: "list-note" }, S.qa.map(x =>
    el("li", {}, el("span", { class: "muted" }, x.q + " "), x.a ? el("b", {}, x.a) : el("i", { class: "muted" }, "waiting for your answer")))));
  const sum = S.project.spec?.summary;
  if (sum) body.append(el("h5", {}, "What the designer is making"), el("p", {}, sum));
  return card("Requirements", body);
}

// Footprints that are only copper or holes on the board: nothing to buy (as design.COPPER_ONLY).
const copperOnly = fp => /^(MountingHole|TestPoint|Fiducial|NetTie|Jumper:SolderJumper)/.test(fp || "");

// The Parts step: every part with its JLCPCB number, library type and stock once the quote has them.
function partsCard() {
  const comps = S.visuals.netlist?.netlist?.components || S.project.spec?.components;
  if (!comps?.length) return null;
  const byRef = {};
  for (const l of quoteOf()?.components?.lines || []) for (const r of l.refs) byRef[r] = l;
  const copper = comps.filter(c => copperOnly(c.footprint)).length;
  const lines = new Set(comps.filter(c => c.lcsc).map(c => c.lcsc)).size;
  const rank = { basic: 0, preferred: 1, extended: 2 };
  const rows = comps.map(c => {
    const l = byRef[c.ref], cu = copperOnly(c.footprint), pkg = (c.footprint || "").split(":").pop();
    const cells = [el("b", {}, c.ref), c.value || "", el("span", { class: "pins" }, pkg),
      c.lcsc ? el("a", { href: `https://jlcpcb.com/partdetail/${c.lcsc}`, target: "_blank", rel: "noopener" }, c.lcsc) : el("span", { class: "muted" }, cu ? "no part needed" : "–"),
      l?.library_type ? el("span", { class: "tag " + l.library_type }, l.library_type) : (!c.lcsc && !cu ? el("span", { class: "tag warn" }, "fit by hand") : ""),
      l?.stock != null ? l.stock.toLocaleString() : "", el("span", { class: "muted" }, c.description || "")];
    // what each column sorts by: values by size, LCSC numbers and stock as numbers, types basic first
    cells.keys = [c.ref, siValue(c.value) ?? c.value ?? "", pkg, c.lcsc ? +c.lcsc.slice(1) : null,
      l?.library_type ? rank[l.library_type] ?? 3 : null, l?.stock ?? null, c.description || ""];
    return cells;
  });
  return card(`Parts (${comps.length})`, el("div", {},
    el("p", { class: "muted parts-note" }, `${lines} JLCPCB part numbers` + (copper ? `; ${copper} copper-only (jumpers, test pads, holes) with nothing to buy` : "") +
      (quoteOf() ? "." : ". Library type and stock appear once the quote is made.")),
    sortableTable("parts", ["Ref", "Value", "Package", "LCSC", "Type", "Stock", "Description"], rows)));
}

// "10k", "4.7uF", "100nF", "4k7" as a number, so values sort by size; null for anything else ("red", "ESP32").
function siValue(v) {
  const m = String(v ?? "").trim().match(/^(\d+(?:\.\d+)?)\s*([pnuµmkKMGR]?)(\d*)\s*(?:[ΩFHVAW]|ohms?)?\b/i);
  if (!m) return null;
  const mult = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, R: 1, r: 1 }[m[2]] ?? 1;
  return parseFloat(m[1] + (m[3] ? "." + m[3] : "")) * mult;     // 4k7 is 4.7k
}

// A table whose column headings sort it: once ascending, again descending. Each row is its cells with a
// .keys array (what each column sorts by); empty keys go last. The order is kept per table name while the
// page is open, so it survives the stage being redrawn.
const tableSort = {};
function sortableTable(name, head, rows) {
  const tbody = el("tbody");
  const ths = head.map((h, i) => el("th", { "aria-sort": "none" },
    el("button", { type: "button", class: "th-sort", onclick: () => {
      const s = tableSort[name];
      tableSort[name] = { col: i, dir: s?.col === i && s.dir === 1 ? -1 : 1 };
      fill();
    } }, h, el("span", { class: "th-arrow", "aria-hidden": "true" }))));
  const cmp = (a, b) => typeof a === "number" && typeof b === "number" ? a - b
    : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  const fill = () => {
    const s = tableSort[name];
    let shown = rows;
    if (s) {
      shown = rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => {
        const ka = a.keys?.[s.col], kb = b.keys?.[s.col], blank = x => x === null || x === undefined || x === "";
        if (blank(ka) !== blank(kb)) return blank(ka) - blank(kb);          // blanks last, either way round
        const typed = typeof ka === typeof kb ? cmp(ka, kb) : typeof ka === "number" ? -1 : 1;
        return typed * s.dir || i - j;
      }).map(([r]) => r);
    }
    ths.forEach((th, i) => {
      const on = s?.col === i;
      th.setAttribute("aria-sort", on ? (s.dir === 1 ? "ascending" : "descending") : "none");
      th.querySelector(".th-arrow").textContent = on ? (s.dir === 1 ? "▲" : "▼") : "";
    });
    tbody.replaceChildren(...shown.map(r => el("tr", {}, r.map(c => el("td", {}, c ?? "–")))));
  };
  fill();
  return el("table", { class: "sortable" }, el("thead", {}, el("tr", {}, ths)), tbody);
}

// The Summary step: the finished board on one page.
function renderSummary() {
  const frag = document.createDocumentFragment();
  if (S.project.steps.outputs?.status !== "done") {
    frag.append(el("div", { class: "empty" }, el("p", {}, "The summary appears here once the board is built: the render, the price, every check and the files to order with.")));
    return frag;
  }
  const out = S.visuals.outputs || {}, q = quoteOf(), img = out.images?.images?.[0];
  const facts = el("div", { class: "summary-facts" },
    el("h3", {}, S.title),
    el("p", { class: "muted" }, [S.project.steps.layout?.detail, S.project.steps.parts?.detail].filter(Boolean).join(" · ")),
    q ? el("div", {}, el("div", { class: "summary-price" }, money(q.total)),
      el("div", { class: "muted" }, `${money(q.per_board)} per ${q.assembly ? "assembled " : ""}board · ${q.quantity} boards` + (q.assembly ? `, ${q.assembly.boards} assembled` : ""))) : "",
    el("div", { class: "row-actions" },
      out.files ? el("a", { class: "btn primary", href: q?.order_url || "https://cart.jlcpcb.com/quote", target: "_blank", rel: "noopener" }, "Order at JLCPCB ↗") : "",
      out.report ? el("a", { class: "btn", href: out.report.url, target: "_blank" }, "Open the report") : "",
      el("button", { class: "btn", type: "button", onclick: () => goStep("quote") }, "Quote details")));
  frag.append(card("Your board", el("div", { class: "summary-top" },
    img ? el("img", { class: "summary-hero", src: img.url, alt: `3D render of ${S.title}` }) : el("div"), facts)));
  const tiles = ["netlist", "schematic", "sim", "drc", "review", "quote", "enclosure"].map(k => {
    const s = S.steps.find(x => x.key === k), st = stepState(k);
    return el("button", { type: "button", class: "check-tile " + stepClass(st), onclick: () => goStep(k) },
      el("b", {}, s?.title || k), el("span", { title: st.detail || "" }, st.detail || (st.status === "pending" ? "not run" : st.status)));
  });
  frag.append(card("Checks", el("div", { class: "check-grid" }, tiles)));
  if (S.finish) {
    const { todo, rest } = splitTodo(S.finish);
    if (todo.length) frag.append(card("Things to check before ordering", todoList(todo)));
    if (rest.trim()) frag.append(card("The designer's notes", md(rest)));
  }
  if (out.files) frag.append(card("Files for JLCPCB", el("div", { class: "files" },
    out.files.files.map(f => el("a", { class: "btn", href: f.url, download: f.name }, "⬇ " + f.name)))));
  return frag;
}

// Pull the "Things to check" list out of the designer's final message.
function splitTodo(text) {
  const lines = text.split("\n"), todo = [], rest = [];
  let inList = false;
  for (const line of lines) {
    const item = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (/things to (check|verify|confirm|watch)/i.test(line) && !item) { inList = true; continue; }
    if (inList && item) { todo.push(item[1]); continue; }
    if (inList && line.trim()) inList = false;
    rest.push(line);
  }
  return { todo, rest: rest.join("\n") };
}

// A checklist whose ticks are remembered in this browser, per board and revision.
function todoList(items) {
  const key = `wb-todo-${S.pid}-${S.project.revision || 0}`;
  let done = [];
  try { done = JSON.parse(localStorage.getItem(key) || "[]"); } catch (e) { /* storage blocked */ }
  return el("ul", { class: "todo" }, items.map((t, i) => {
    const box = el("input", { type: "checkbox", checked: done.includes(i) });
    const li = el("li", { class: done.includes(i) ? "done-item" : "" }, el("label", {}, box, el("span", {})));
    li.querySelector("span").innerHTML = mdInline(t);
    box.addEventListener("change", () => {
      done = box.checked ? [...done, i] : done.filter(x => x !== i);
      li.classList.toggle("done-item", box.checked);
      try { localStorage.setItem(key, JSON.stringify(done)); } catch (e) { /* storage blocked */ }
    });
    return li;
  }));
}

function card(title, body, opts = {}) {
  return el("div", { class: "vis" + (opts.fill ? " fill" : "") }, el("h4", {}, el("span", {}, title), opts.right || ""), el("div", { class: "body" }, body));
}

// ------------------------------------------------------------------ findings
// A problem or warning a check reported, as a list item the user can open for more about it.
function finding(content, f) {
  const open = () => showFinding(f);
  return el("li", { class: "finding", tabindex: 0, role: "button", title: "More about this", onclick: open,
                    onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } } }, content);
}
const findings = (xs, source, severity) => xs.map(x => finding(x, { source, severity, text: x }));

// What each check does, for findings that carry no rule of their own.
const CHECK_HELP = {
  import: ["Import", "WholeBoard reads the KiCad project's schematic and board, and lists what it could not bring across or what must be fixed before the board can be built."],
  netlist: ["Design check", "Before anything is drawn, WholeBoard checks the design: each footprint exists and its pads match the symbol's pins, each net joins at least two pins, and each part is in stock at JLCPCB."],
  erc: ["Electrical rules check", "KiCad reads the schematic for outputs driving each other, inputs left floating, power pins with nothing to power them and wires that go nowhere."],
  drc: ["Design rule check", "KiCad measures the finished board against JLCPCB's limits: copper spacing, track widths, hole sizes, the board edge and the silkscreen."],
  checks: ["Board checks", "WholeBoard works out the current in each track (from the simulation, or estimated), then how much it heats, how much voltage it loses, how far each chip's supply pins are from a decoupling capacitor, whether those capacitors can hold the rail through the chip's current steps, how close each crystal sits to its load capacitors and its chip, and how big each switching regulator's input loop is."],
  impedance: ["Controlled impedance", "Traces that need a set impedance (USB, Ethernet, fast buses) are measured: their width, length, vias and stubs, and how closely the pairs and buses match in length."],
  mains: ["Mains spacing", "Mains voltage needs wide gaps. WholeBoard measures the clearance through the air and the creepage along the board between mains copper and everything else."],
  antenna: ["Antenna placement", "Each antenna is checked against its vendor's numbers (or a generic figure, labelled so, where the vendor gives none): its end at a board edge, no copper under it, no tall or metal parts in its keep-out or in front of it, ground plane under the rest of the module, and enough room to the enclosure's walls, lid and metal screws. Plastic close to an antenna lowers its frequency; metal detunes and blocks it. Measure the real board with a VNA to be sure."],
  case: ["Case fit", "The board is fitted into the chosen case: the parts must clear the lid, and the connectors must line up with holes in its walls."],
  heat: ["Heat in the box", "How warm the air and the parts get inside the enclosure, from the power the board uses and how much heat leaves through the walls and vents."],
  review: ["Visual review", "The AI looks at the 3D renders of the board as a reviewer would, for parts, connectors, LEDs and buttons that are missing, crowded or facing the wrong way."],
  sim: ["Simulation", "ngspice simulates the circuit: the rail voltages, the supply current, the oscillators, and each part against its ratings."],
  power: ["Power budget", "The current each part draws from each rail is added up, and each regulator is checked for whether it can supply it and how hot it gets."],
};

// KiCad's rule names, in words: what the rule means and the usual way to fix it.
const RULE_HELP = {
  clearance: ["Two pieces of copper on different nets are closer than the board's minimum spacing.", "Move the track or via away, narrow the track there, or route it on the other layer."],
  hole_clearance: ["A drilled hole is too close to copper on another net.", "Move the track or via away from the hole."],
  hole_to_hole: ["Two drilled holes are closer than the drill can make them.", "Move the via, or the part with the hole, so the holes are further apart."],
  copper_edge_clearance: ["Copper is too close to the board edge, where the board is cut out.", "Move the part, track or pour back from the edge."],
  edge_clearance: ["Copper is too close to the board edge, where the board is cut out.", "Move the part, track or pour back from the edge."],
  tracks_crossing: ["Two tracks on different nets cross on the same layer, which shorts them.", "Reroute one of them, or move it to the other layer with vias."],
  shorting_items: ["Copper of two different nets touches: a short circuit.", "Reroute so the two nets no longer touch."],
  unconnected_items: ["Two pads that should be joined are not connected by copper.", "Route the missing connection, or let the ground pour reach it if it is a ground pad."],
  track_width: ["A track is narrower or wider than the board's track width rule allows.", "Change the track to a width inside the limits."],
  connection_width: ["Copper narrows to less than the minimum width somewhere along a connection.", "Widen the narrow neck, or move what is crowding it."],
  annular_width: ["The copper ring around a hole is thinner than JLCPCB can make reliably.", "Use a larger pad or via diameter, or a smaller drill."],
  drill_out_of_range: ["A hole is smaller or larger than the drills JLCPCB offers.", "Change the hole to a drill size inside the limits."],
  via_diameter: ["A via is smaller than the minimum via size.", "Use a larger via."],
  courtyards_overlap: ["Two parts' keep-out outlines overlap, so they may not fit side by side when assembled.", "Move the parts apart."],
  missing_courtyard: ["A footprint has no courtyard, so its keep-out area is unknown.", "Usually harmless; check by eye that nothing is crowded against the part."],
  malformed_courtyard: ["A footprint's courtyard outline is not a closed shape.", "Usually harmless; check by eye that nothing is crowded against the part."],
  pth_inside_courtyard: ["A plated hole sits inside another part's courtyard.", "Move the hole or the part."],
  npth_inside_courtyard: ["A mounting or locating hole sits inside another part's courtyard.", "Move the hole or the part."],
  items_not_allowed: ["Something sits in a keep-out area where it is not allowed.", "Move it out of the keep-out."],
  zone_has_empty_net: ["A copper pour is not on any net.", "Give the pour a net (usually GND) or remove it."],
  starved_thermal: ["A pad joins the pour through fewer thermal spokes than the rule asks.", "Clear room around the pad so more spokes reach it, or add a track to it."],
  isolated_copper: ["A piece of pour is not joined to anything, an island of copper.", "Usually harmless; add a via to stitch it to its net, or remove the island."],
  track_dangling: ["A track ends without reaching a pad or via.", "Remove the stub or finish the connection."],
  via_dangling: ["A via is connected on only one layer, or none.", "Remove the via or connect it on both sides."],
  silk_overlap: ["Two pieces of silkscreen overlap and will be hard to read.", "Move the labels apart. This is cosmetic."],
  silk_over_copper: ["Silkscreen runs over a pad, where it is cut away when the board is made.", "Move the label off the pad. This is cosmetic."],
  silk_edge_clearance: ["Silkscreen runs over the board edge and is clipped.", "Move the label inwards. This is cosmetic."],
  text_height: ["Silkscreen text is smaller than JLCPCB can print legibly.", "Make the text larger. This is cosmetic."],
  text_thickness: ["Silkscreen text strokes are thinner than JLCPCB can print legibly.", "Make the text strokes thicker. This is cosmetic."],
  solder_mask_bridge: ["The solder mask between two pads of different nets is too narrow to hold, so solder may bridge them.", "Spread the pads, or accept the risk for fine-pitch chips where it is normal."],
  invalid_outline: ["The board outline is not a single closed shape.", "Fix the outline so it closes."],
  duplicate_footprints: ["Two footprints share a reference.", "Rename one of them."],
  extra_footprint: ["A footprint is on the board but not in the schematic.", "Remove it, or add it to the schematic."],
  missing_footprint: ["A part in the schematic has no footprint on the board.", "Add the footprint to the board."],
  net_conflict: ["A pad's net on the board is not the net the schematic gives it.", "Update the board from the schematic."],
  length_out_of_range: ["A track is longer or shorter than its length rule allows.", "Reroute it shorter, or add length tuning."],
  skew_out_of_range: ["The traces of a matched pair or bus differ in length by more than allowed.", "Lengthen the shorter traces to match."],
  too_many_vias: ["A connection uses more vias than its rule allows.", "Reroute it with fewer layer changes."],
  diff_pair_gap_out_of_range: ["The two traces of a differential pair are further apart or closer than their impedance needs.", "Route the pair together at the set gap."],
  creepage: ["The distance along the board surface between two nets is shorter than the creepage rule asks.", "Move the copper apart, or cut a slot between them."],
  pin_not_connected: ["A pin is not connected to anything and has no no-connect marker.", "Wire it, or mark it as not connected if it is meant to be unused."],
  pin_not_driven: ["An input pin is connected, but nothing drives the net it is on.", "Connect it to an output, a pull-up or pull-down, or a power rail."],
  power_pin_not_driven: ["A power input pin is on a net with no power output on it.", "Usually a schematic flag: it is fine when the rail comes from a connector or a regulator."],
  pin_to_pin: ["Two pins that should not be joined are on the same net, for example two outputs.", "Check the wiring between them."],
  no_connect_connected: ["A pin marked as not connected is wired to something.", "Remove the wire or the no-connect marker."],
  no_connect_dangling: ["A no-connect marker is not on a pin.", "Remove it or move it onto the pin."],
  label_dangling: ["A label is not on a wire or pin.", "Move it onto the wire it names."],
  global_label_dangling: ["A global label is not on a wire or pin.", "Move it onto the wire it names."],
  wire_dangling: ["A wire ends without reaching a pin or another wire.", "Finish the wire or remove it."],
  unconnected_wire_endpoint: ["A wire end is not connected to anything.", "Finish the wire or remove it."],
  multiple_net_names: ["One net has two different names.", "Use one name for it."],
  duplicate_reference: ["Two symbols share a reference.", "Rename one of them."],
  similar_labels: ["Two labels differ only in upper and lower case, which is easy to mix up.", "Rename one, or make them the same net."],
  missing_power_pin: ["A symbol's power pins are hidden or missing from the schematic.", "Check the chip's supply pins are wired."],
  missing_unit: ["A part with several units has some units missing from the schematic.", "Place the missing units, or connect their pins."],
  four_way_junction: ["Four wires meet at one point, which is easy to misread.", "Offset one of the joins. This is cosmetic."],
};

// the parts and nets of this board that a finding names
function namedIn(text) {
  const nl = S.visuals.netlist?.netlist || {};
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const has = name => new RegExp(`(^|[^\\w+/.-])${esc(name)}(?![\\w])`).test(text);
  return { parts: (nl.components || []).filter(c => has(c.ref)), nets: (nl.nets || []).filter(n => n.name.length > 1 && has(n.name)) };
}

function showFinding(f) {
  const d = $("#findingDialog"), body = $("#findingBody");
  const [checkTitle, checkHelp] = CHECK_HELP[f.source] || ["Check", ""];
  const label = { error: "error", problem: "problem", warning: "warning", note: "note", unconnected: "unconnected pads" }[f.severity] || f.severity;
  const rule = RULE_HELP[f.type];
  const all = [f.text, ...(f.items || [])].join("\n");
  const { parts, nets } = namedIn(all);
  body.replaceChildren(
    el("p", { class: "finding-kind" }, el("span", { class: "tag " + (["error", "problem", "unconnected"].includes(f.severity) ? "bad" : "warn") }, `${checkTitle} ${label}`),
      f.type ? el("code", {}, f.type) : ""),
    el("h2", { id: "findingTitle" }, f.text));
  if (f.items?.length) body.append(el("h5", {}, "What it involves"), el("ul", {}, f.items.map(x => el("li", {}, x))));
  body.append(el("h5", {}, "What this means"), el("p", {}, rule ? rule[0] : checkHelp));
  if (rule) body.append(el("h5", {}, "The usual fix"), el("p", {}, rule[1]));
  if (rule && checkHelp) body.append(el("p", { class: "muted" }, `${checkTitle}: ${checkHelp}`));

  // where it is on the board: the points the check gave, or else the parts it names
  const geoUrl = S.visuals.drc?.board?.url || S.liveBoard?.url;
  const points = f.points?.length ? f.points : f.pos ? [f.pos] : [];
  if (geoUrl && (points.length || parts.length)) {
    const host = el("div", { class: "finding-board" });
    body.append(el("h5", {}, "Where it is on the board"), host);
    fetch(geoUrl).then(r => r.json()).then(geo => {
      if (!d.open || !host.isConnected) return;
      const refs = new Set(parts.map(c => c.ref));
      const marks = points.length ? points : geo.footprints.filter(fp => refs.has(fp.ref)).map(fp => ({ x: fp.x, y: fp.y }));
      if (!marks.length) { host.previousSibling.remove(); host.remove(); return; }
      // the board is dark in either theme, so the marks use bright colours of their own
      d._view = new BoardView(host, geo, { marks, markColor: f.severity === "warning" || f.severity === "note" ? "#ffc83d" : "#ff4d6d" });
    }).catch(() => { host.textContent = "The board could not be loaded."; });
  }
  const traceThen = req => el("button", { type: "button", class: "trace-from", title: "Show it in the schematic and follow it round the sheets",
    onclick: () => { d.close(); traceInSchematic(req); } }, "Trace");
  const canTrace = !!traceStep();
  if (parts.length) body.append(el("h5", {}, "Parts it names"), table(["Ref", "Value", "Footprint", "LCSC", "Description"],
    parts.map(c => [el("span", {}, el("b", {}, c.ref), canTrace ? traceThen({ part: c.ref }) : ""), c.value || "", el("span", { class: "pins" }, c.footprint),
      c.lcsc ? el("a", { href: `https://jlcpcb.com/partdetail/${c.lcsc}`, target: "_blank", rel: "noopener" }, c.lcsc) : "–", el("span", { class: "muted" }, c.description || "")])));
  if (nets.length) body.append(el("h5", {}, "Nets it names"), table(["Net", "Pins"],
    nets.slice(0, 8).map(n => [el("span", {}, el("b", {}, n.name), canTrace ? traceThen({ net: n.name }) : ""), el("span", { class: "pins" }, n.pins.join("  "))])));

  $("#findingAsk").onclick = () => {
    d.close();
    if ($(".ws-body").classList.contains("chat-hidden")) $("#chatToggle").click();
    const input = $("#chatInput");
    input.value = `About the ${checkTitle.toLowerCase()} ${label} “${f.text}${f.items?.length ? " (" + f.items.join(" ↔ ") + ")" : ""}”: `;
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  };
  d.onclose = () => { d._view?.destroy(); d._view = null; };
  d.showModal();
}

// ------------------------------------------------------------------ net tracing
// The step whose schematic can trace nets: the drawn schematic, or an imported project's own one.
function traceStep() {
  if (S.visuals.schematic?.svg?.nets) return "schematic";
  if (S.visuals.brief?.svg?.nets) return "brief";
  return null;
}

// Open the schematic and trace a net ({net}) or part ({part}) in it.
function traceInSchematic(req) {
  const step = traceStep();
  if (!step) { toast("There is no schematic to trace in yet."); return; }
  const t = SchematicTracer.current;
  if (S.selStep === step && t?.wrap.isConnected) { t.trace(req); t.box.focus(); return; }
  SchematicTracer.pending = req;
  goStep(step);
}

// A net name or part reference that traces it in the schematic when clicked (plain text when there is none).
function traceLink(req, content) {
  if (!traceStep()) return content;
  return el("button", { type: "button", class: "trace-link", title: `Trace ${req.net || req.part} in the schematic`,
    onclick: () => traceInSchematic(req) }, content);
}

const RENDER = {
  board(v) {
    const host = el("div");
    const c = card(v.title, host, { fill: true });
    fetch(v.url).then(r => r.json()).then(geo => {
      const isPlace = S.selStep === "place" || S.selStep === "layout";
      new BoardView(host, geo, { ratsnest: isPlace, courtyards: S.selStep === "layout" });
    });
    return c;
  },
  live(v) {
    // the placer's frames as it works (the step view drops this card once placement is over)
    const host = el("div");
    new PlaceLive(host, v, { running: placing });
    return card(v.title, host, { fill: true });
  },
  viewer(v) {
    // The viewer runs on the WholeBoard machine, so point at whatever host this page was loaded from.
    const url = v.port ? `${location.protocol}//${location.hostname}:${v.port}/` + (v.token ? `?token=${encodeURIComponent(v.token)}` : "") : v.url;
    const frame = el("iframe", { class: "viewer-frame", src: url, title: "TraceMaker live viewer" });
    return card(v.title, frame, { fill: true, right: el("a", { href: url, target: "_blank" }, "open in new tab") });
  },
  svg(v) {
    if (v.nets) {
      // the schematic with net tracing: click a net or part, or type one, and follow it round the sheets
      const host = el("div", { class: "trace-host" });
      const open = el("a", { href: v.url, target: "_blank" }, "open SVG");
      const c = card(v.title, host, { fill: true, right: open });
      new SchematicTracer(host, v, { pid: S.pid, el });
      return c;
    }
    const box = el("div", { class: "zoomimg" });
    const img = el("img", { src: v.url, alt: v.title });
    box.append(img);
    zoomable(box, img);
    const open = el("a", { href: v.url, target: "_blank" }, "open SVG");
    if (!v.pages?.length) return card(v.title, box, { fill: true, right: open });
    // a hierarchical schematic: one tab per sheet
    const tabs = el("div", { class: "sheet-tabs", role: "tablist" });
    const show = (pg, b) => {
      img.src = pg.url; open.href = pg.url;
      tabs.querySelectorAll("button").forEach(x => x.setAttribute("aria-selected", x === b ? "true" : "false"));
    };
    v.pages.forEach((pg, i) => {
      const b = el("button", { type: "button", role: "tab", "aria-selected": i === 0 ? "true" : "false",
        title: `${pg.parts ?? "?"} parts` }, pg.title);
      b.onclick = () => show(pg, b);
      tabs.append(b);
    });
    return card(v.title, el("div", { class: "sheet-wrap" }, tabs, box), { fill: true, right: open });
  },
  netlist(v) {
    const body = el("div");
    if (v.errors?.length) body.append(el("b", {}, "Problems the designer must fix"), el("ul", { class: "list-err" }, findings(v.errors, "netlist", "problem")));
    if (v.warnings?.length) body.append(el("b", {}, "Notes"), el("ul", { class: "list-warn" }, findings(v.warnings, "netlist", "note")));
    body.append(el("table", {}, el("thead", {}, el("tr", {}, ["Ref", "Value", "Footprint", "LCSC", "Alt / Lifecycle", "Description"].map(h => el("th", {}, h)))),
      el("tbody", {}, v.components.map(c => {
        const flags = [];
        if (c.alt_lcsc) flags.push(el("a", { href: `https://jlcpcb.com/partdetail/${c.alt_lcsc}`, target: "_blank", title: "Second source" }, c.alt_lcsc));
        if (c.lifecycle && c.lifecycle !== "ok" && c.lifecycle !== "unknown") flags.push(el("span", { class: "tag bad", style: "margin-left:4px" }, c.lifecycle.toUpperCase()));
        if (c.single_source) flags.push(el("span", { class: "tag extended", style: "margin-left:4px" }, "single source"));
        return el("tr", {}, el("td", {}, traceLink({ part: c.ref }, el("b", {}, c.ref))), el("td", {}, c.value || ""),
          el("td", { class: "pins" }, c.footprint), el("td", {}, c.lcsc ? el("a", { href: `https://jlcpcb.com/partdetail/${c.lcsc}`, target: "_blank" }, c.lcsc) : "–"),
          el("td", {}, flags.length ? flags : el("span", { class: "muted" }, "–")),
          el("td", { class: "muted" }, c.description || ""));
      }))));
    body.append(el("h5", {}, `Nets (${v.nets.length})`), el("table", {}, el("tbody", {}, v.nets.map(n =>
      el("tr", {}, el("td", {}, traceLink({ net: n.name }, el("b", {}, n.name)), n.class === "power" ? el("span", { class: "tag preferred", style: "margin-left:6px" }, "power") : ""),
        el("td", { class: "pins" }, n.pins.join("  ")))))));
    return card(v.title, body);
  },
  drc(v) {
    const r = v.report;
    const stat = (val, label, good) => el("div", { class: "stat " + (good ? "good" : "bad") }, el("div", { class: "v" }, val), el("div", { class: "l" }, label));
    const body = el("div", {}, el("div", { class: "stats" },
      stat(r.errors, "errors", r.errors === 0), stat(r.unconnected, "unconnected", r.unconnected === 0),
      el("div", { class: "stat" }, el("div", { class: "v" }, r.warnings), el("div", { class: "l" }, "warnings"))));
    const item = (x, severity) => finding(`${x.description}: ${x.items.join(" ↔ ")}`,
      { source: "drc", severity, text: x.description, type: x.type || (severity === "unconnected" ? "unconnected_items" : null), items: x.items, points: x.points, pos: x.pos });
    const list = [...r.error_list.map(x => item(x, "error")), ...r.unconnected_list.map(x => item(x, "unconnected"))];
    if (list.length) body.append(el("ul", { class: "list-err" }, list));
    if (r.warning_list?.length) body.append(el("details", {}, el("summary", {}, `Warnings (${r.warnings})`),
      el("ul", { class: "list-warn" }, r.warning_list.map(x => item(x, "warning")))));
    return card(v.title, body);
  },
  images(v) {
    return card(v.title, el("div", {}, el("div", { class: "gallery" }, v.images.map(i => el("figure", {}, el("a", { href: i.url, target: "_blank" }, el("img", { src: i.url, alt: i.view })), el("figcaption", {}, i.view)))),
      v.note ? el("p", { class: "muted" }, v.note) : ""));
  },
  panel(v) {
    const host = el("div");
    fetch(v.url).then(r => r.json()).then(geo => new BoardView(host, geo, {}));
    return card(v.title, el("div", {}, el("div", { class: "panel-view" }, host),
      el("div", { class: "files" }, v.files.map(f => el("a", { class: "btn", href: f.url, download: f.name }, "⬇ " + f.name))),
      el("p", { class: "muted" }, v.note || "")));
  },
  files(v) {
    const body = el("div", {}, el("div", { class: "files" }, v.files.map(f => el("a", { class: "btn", href: f.url, download: f.name }, "⬇ " + f.name))),
      el("p", { class: "muted" }, v.note || ""), el("p", { class: "pins" }, v.folder || ""));
    if (v.rotations?.length) body.append(el("details", {}, el("summary", {}, `CPL rotation corrections (${v.rotations.length})`),
      table(["Ref", "Footprint", "KiCad", "JLCPCB", "From"], v.rotations.map(r => [el("b", {}, r.ref), el("span", { class: "pins" }, r.package),
        `${r.kicad_rotation}°`, `${r.jlc_rotation}°` + (r.dx_mm || r.dy_mm ? ` (moved ${r.dx_mm}, ${r.dy_mm} mm)` : ""), r.source]))));
    return card(v.title, body, { right: el("a", { href: "https://cart.jlcpcb.com/quote", target: "_blank" }, "Order at JLCPCB ↗") });
  },
  quote(v) { return renderQuote(v); },
  power(v) { return renderPower(v); },
  impedance(v) {
    const r = v.report, body = el("div");
    if (r.warnings.length) body.append(el("ul", { class: "list-warn" }, findings(r.warnings, "impedance", "warning")));
    for (const g of r.groups) {
      const bus = g.kind === "bus";
      const limits = [g.max_length_mm != null && `under ${g.max_length_mm} mm long`, g.max_vias != null && `at most ${g.max_vias} vias`,
        g.max_stub_mm != null && `stubs under ${g.max_stub_mm} mm`, g.max_match_mm != null && `matched within ${g.max_match_mm} mm`].filter(Boolean);
      body.append(el("h5", {}, el("span", {}, `${g.nets.join(" / ")}: ` + (bus ? "length-matched bus" : `${g.ohms} Ω ${g.kind === "diff" ? "differential pair" : "single-ended"}`)),
        el("span", { class: "muted" }, g.profile_title || g.stackup)),
        bus ? "" : el("p", { class: "muted" }, g.practical ? `Target ${g.width_mm} mm wide` + (g.gap_mm ? `, ${g.gap_mm} mm apart` : "") +
          ` (≈${g.achieved} Ω over ${g.h_mm} mm of dielectric, εr ${g.er})` : g.note || ""),
        limits.length ? el("p", { class: "muted" }, "Limits: " + limits.join(", ")) : "",
        table(["Net", "Length", "Narrowest", "Vias", "Longest stub"], g.members.map(m => [el("b", {}, m.net), `${m.length_mm} mm`,
          m.width_mm != null ? `${m.width_mm} mm` : "–", m.vias, m.stub_mm ? `${m.stub_mm} mm` : "–"])),
        g.skew_mm != null ? el("p", {}, `Length difference ${g.skew_mm} mm (limit ${g.max_skew_mm} mm)`) : "",
        g.match_mm != null ? el("p", {}, `Longest minus shortest ${g.match_mm} mm` + (g.max_match_mm != null ? ` (limit ${g.max_match_mm} mm)` : "")) : "");
    }
    if (r.spacing?.length) body.append(el("h5", {}, "Signals running too close (3W rule)"),
      table(["Net", "Beside", "Layer", "Parallel run", "Closest", "Wanted"], r.spacing.map(s => [el("b", {}, s.net), s.other, s.layer,
        `${s.parallel_mm} mm`, `${s.closest_mm} mm`, `${s.needs_mm} mm`])));
    const rp = r.return_path;
    if (rp?.nets?.length) body.append(el("h5", {}, "Plane under the traces (return path)"),
      table(["Net", "Checked", "Longest stretch with no plane", "Plane splits crossed"], rp.nets.map(n => [el("b", {}, n.net),
        `${n.checked_mm} mm`, n.longest_void_mm ? `${n.longest_void_mm} mm (limit ${n.limit_mm} mm)` : "none",
        n.splits.length ? n.splits.map(s => s.between.join(" → ")).join(", ") : "none"])));
    if (rp?.note) body.append(el("p", { class: "muted" }, rp.note));
    if (r.order_note) body.append(el("p", {}, el("b", {}, r.order_note)));
    return card(v.title, body);
  },
  antenna(v) { return ANTENNA.check(v); },
  antennasim(v) { return ANTENNA.sim(v); },
  mains(v) {
    const r = v.report, q = r.requirements || {}, body = el("div");
    if (q.working_v) body.append(el("p", {}, `${q.working_v} V working (${q.peak_v} V peak, ${q.impulse_v} V transients). ` +
      `Mains nets to other mains-side nets: ${q.functional_outer_mm} mm (inner layers ${q.functional_inner_mm} mm). ` +
      (r.config?.isolated ? `Mains side to low voltage: ${q.clearance_mm} mm clearance and ${q.creepage_mm} mm creepage (reinforced).` :
        "Not isolated: the whole board is live.")));
    if (r.barrier?.length) body.append(el("p", { class: "muted" }, "Isolation barrier: " + r.barrier.map(b => b.ref).join(", ") +
      (r.slots ? `; ${r.slots} milled slot${r.slots > 1 ? "s" : ""}` : "")));
    if (r.problems.length) body.append(el("ul", { class: "list-err" }, findings(r.problems, "mains", "problem")));
    else body.append(el("p", {}, el("b", {}, "Every spacing passes.")));
    if (r.rows?.length) body.append(el("details", {}, el("summary", {}, `Closest approaches (${r.rows.length})`),
      table(["", "From", "To", "Clearance", "Creepage"], r.rows.map(x => [x.ok ? "✓" : "✗", x.a, x.b,
        `${x.clearance_mm} / ${x.need_mm} mm`, x.need_creepage_mm != null ? `${x.creepage_mm} / ${x.need_creepage_mm} mm` : "–"]))));
    if (r.note) body.append(el("p", { class: "muted" }, r.note));
    return card(v.title, body);
  },
  bringup(v) {
    const body = el("div", {}, el("p", { class: "muted" }, "Work through this when the boards arrive." +
      (v.test_points?.length ? ` Test pads: ${v.test_points.map(t => `${t.ref} = ${t.net}`).join(", ")}.` : "")));
    const stepChecks = new Map();
    v.steps.forEach((st, i) => {
      const cbs = [];
      body.append(el("h5", {}, `${i + 1}. ${st.title}`), el("ul", { class: "checklist" }, st.items.map(x => {
        const cb = el("input", { type: "checkbox" });
        cbs.push(cb);
        return el("li", {}, el("label", {}, cb, " ", x));
      })));
      stepChecks.set(st.title, cbs);
      if (st.table?.rows?.length) body.append(table(st.table.head, st.table.rows));
    });
    // Web Serial bring-up verification (#32)
    const serialBox = el("div", { class: "serial-bringup" });
    const serialOut = el("div", { class: "serial-results" });
    const serialLog = el("pre", { class: "log-pre", hidden: true });
    const applySerialRes = res => {
      serialOut.innerHTML = "";
      (res.checks || []).forEach(c => {
        const cls = c.status === "pass" ? "good" : c.status === "fail" ? "bad" : "muted";
        serialOut.append(el("p", { class: cls }, `${c.status === "pass" ? "✓" : c.status === "fail" ? "✗" : "•"} ${c.title}: ${c.detail}`));
      });
      (res.tick_steps || []).forEach(title => {
        (stepChecks.get(title) || []).forEach(cb => { cb.checked = true; });
      });
    };
    const serialBtn = el("button", { class: "btn primary", type: "button" }, "Verify over USB serial");
    serialBtn.disabled = !("serial" in navigator) || !window.isSecureContext;
    serialBtn.onclick = async () => {
      serialLog.hidden = false; serialLog.textContent = "Opening serial port (115200 baud)…\n";
      let port, reader, writer;
      try {
        port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200 });
        const enc = new TextEncoder(), dec = new TextDecoder();
        writer = port.writable.getWriter();
        reader = port.readable.getReader();
        let buf = "";
        await writer.write(enc.encode("ping\nscan\ngpio\n"));
        const deadline = Date.now() + 2500;
        while (Date.now() < deadline) {
          const r = await Promise.race([reader.read(), new Promise(res => setTimeout(() => res({ timeout: true }), 400))]);
          if (r.timeout || r.done) break;
          const chunk = dec.decode(r.value);
          buf += chunk; serialLog.textContent += chunk;
          if (buf.includes("I2C_SCAN_DONE") && buf.includes("GPIO_OK")) break;
        }
        const res = await api(`/api/projects/${S.pid}/bringup/serial`, { method: "POST", body: JSON.stringify({ log: buf }) });
        applySerialRes(res);
      } catch (e) { serialLog.textContent += "Error: " + (e.message || e) + "\n"; }
      finally {
        try { reader?.releaseLock(); writer?.releaseLock(); await port?.close(); } catch (e) { /* closed */ }
      }
    };
    serialBox.append(el("h5", {}, "Serial bring-up check"),
      el("div", { class: "row-actions" }, serialBtn,
        el("span", { class: "muted" }, v.expected_i2c?.length
          ? `Expected I²C: ${v.expected_i2c.map(d => `${d.ref} ${d.value} (${d.address_hex})`).join(", ")}.`
          : "Opens the board's serial port, pings the starter firmware, scans I²C and ticks matching steps.")),
      serialOut, serialLog);
    body.append(serialBox);
    if (v.antennas?.length) body.append(ANTENNA.measure(v));
    return card(v.title, body, { right: el("a", { href: v.url, download: v.name }, "⬇ " + v.name) });
  },
  report(v) {
    const btn = el("button", { class: "btn", type: "button" }, "Make it again");
    btn.onclick = async () => { btn.disabled = true; try { await api(`/api/projects/${S.pid}/report`, { method: "POST" }); } finally { btn.disabled = false; } };
    return card(v.title, el("div", { class: "row-actions" }, el("a", { class: "btn primary", href: v.url, target: "_blank" }, "Open " + v.name), btn,
      el("span", { class: "muted" }, `Summary, renders, cost, BOM, simulation, power, enclosure, bring-up checklist and the schematic. Made ${v.made || ""}.`)));
  },
  case(v) {
    const r = v.result, c = r.case;
    const body = el("div", {}, el("p", {}, `Inside ${c.L} × ${c.W} × ${c.H} mm; the board sits at (${c.ax}, ${c.ay}) mm on ${c.standoff} mm standoffs, with ${r.headroom_mm} mm above the tallest part.`));
    if (r.problems.length) body.append(el("ul", { class: "list-err" }, findings(r.problems, "case", "problem")));
    if (r.warnings.length) body.append(el("ul", { class: "list-warn" }, findings(r.warnings, "case", "warning")));
    if (r.cutouts.length) body.append(table(["Face", "Part", "Hole", "Position (from the face's bottom-left)"], r.cutouts.map(k =>
      [k.face, k.ref, k.shape === "circle" ? `⌀${k.d} mm` : `${k.w} × ${k.h} mm`, k.shape === "circle" ? `centre ${k.u}, ${k.v} mm` : `corner ${k.u}, ${k.v} mm`])));
    body.append(el("div", { class: "files" }, v.files.map(f => el("a", { class: "btn", href: f.url, target: "_blank" }, f.label))));
    if (r.thermal) body.append(boxThermal(r.thermal));
    return card(v.title, body, { right: el("a", { href: v.page, target: "_blank" }, "Print the templates ↗") });
  },
  firmware(v) {
    const f = v.firmware;
    const periphs = f.peripherals?.length
      ? el("p", { class: "muted" }, "Generated peripheral drivers: " + f.peripherals.map(p => p.label).join(" · ") + ".")
      : "";
    return card(v.title, el("div", {}, firmwareBuild(v, f), periphs,
      el("p", { class: "muted" }, `A PlatformIO project (Arduino framework, env ${f.env}). include/pins.h names each pin after its net; src/main.cpp includes BOM peripheral drivers, a serial CLI (ping, scan, read, gpio), LED blink and I²C scan. Upload with: pio run -t upload`),
      f.pins.length ? table(["Macro", "Pin", "Pad", "Symbol pin", "Net", "Use", "Connects to"],
        f.pins.map(r => [el("code", {}, r.macro), String(r.gpio), r.pad, r.pin_name, r.net, r.role.replace("_", " "), r.connects.join(", ")])) : el("p", {}, "No GPIO pins found."),
      f.notes?.length ? el("ul", { class: "assume" }, f.notes.map(n => el("li", {}, n))) : ""),
      { right: el("a", { href: v.url, download: v.name }, "⬇ " + v.name) });
  },
  import(v) {
    const r = v.report, list = (title, xs, cls) => xs?.length ? [el("h5", {}, title), el("ul", { class: "assume " + (cls || "") },
      xs.map(x => title === "Notes" ? el("li", {}, x) : finding(x, { source: "import", severity: cls ? "problem" : "warning", text: x })))] : [];
    return card(v.title, el("div", {},
      el("p", {}, `${r.counts.components} parts and ${r.counts.nets} nets from `, el("b", {}, [r.files.schematic, r.files.board].filter(Boolean).join(" and ")), "."),
      ...list("Notes", r.notes), ...list("Needs fixing", r.errors, "bad"), ...list("Warnings", r.warnings)));
  },
  enclosure(v) { return renderEnclosure(v); },
  sim(v) { return renderSim(v); },
  simlab() { return renderSimLab(); },
  erc(v) {
    const r = v.report;
    const stat = (val, label, good) => el("div", { class: "stat " + (good ? "good" : "bad") }, el("div", { class: "v" }, val), el("div", { class: "l" }, label));
    const body = el("div", {}, el("div", { class: "stats" }, stat(r.errors.length, "errors", !r.errors.length),
      el("div", { class: "stat" }, el("div", { class: "v" }, r.warnings.length), el("div", { class: "l" }, "warnings")),
      el("div", { class: "stat" }, el("div", { class: "v" }, r.ignored), el("div", { class: "l" }, "library notes ignored"))));
    const item = severity => x => finding([`${x.description}`, x.items.length ? el("div", { class: "muted" }, x.items.join(" · ")) : ""],
      { source: "erc", severity, text: x.description, type: x.type, items: x.items });
    if (r.errors.length) body.append(el("ul", { class: "list-err" }, r.errors.map(item("error"))));
    if (r.warnings.length) body.append(el("ul", { class: "list-warn" }, r.warnings.map(item("warning"))));
    if (!r.errors.length && !r.warnings.length) body.append(el("p", { class: "muted" }, "No conflicting outputs, floating inputs or wiring problems."));
    return card(v.title, body);
  },
  checks(v) {
    const r = v.report, body = el("div");
    if (r.problems.length) body.append(el("ul", { class: "list-err" }, findings(r.problems, "checks", "problem")));
    if (r.warnings.length) body.append(el("ul", { class: "list-warn" }, findings(r.warnings, "checks", "warning")));
    if (r.tracks.length) {
      const m = r.method === "ipc2221" ? ["IPC-2221", "ipc2152", "IPC-2152"] : ["IPC-2152", "ipc2221", "IPC-2221"];
      body.append(el("h5", {}, `Track current (${r.source === "simulation" ? "from the simulation" : "estimated"})`),
        table(["Net", "Current", "Narrowest", `Heating (${m[0]})`, m[2], "Copper", "Drop"], r.tracks.map(t => [el("b", {}, t.net), `${t.current_ma} mA`,
          `${t.narrowest_mm} mm ${t.layer}`, `+${t.rise_c} °C`, t[`rise_${m[1]}_c`] != null ? `+${t[`rise_${m[1]}_c`]} °C` : "–",
          `${t.copper_mohm} mΩ`, `${t.drop_mv} mV`])));
    }
    if (r.rails?.length) body.append(el("h5", {}, "Rail voltage at the load pins (through the routed copper)"),
      table(["Rail", "From", "Load", "Lowest pin", "Drop"], r.rails.map(x => [el("b", {}, x.net), x.sources.join(", "),
        `${x.current_ma} mA`, x.worst ? `${x.worst.ref}.${x.worst.pad}: ${x.worst.volts} V` : "–",
        x.worst ? `${x.worst.drop_mv} mV` : "–"])));
    if (r.rails_note) body.append(el("p", { class: "muted" }, r.rails_note));
    if (r.decoupling.length) body.append(el("h5", {}, "Decoupling capacitors"),
      table(["IC pin", "Net", "Nearest cap", "Distance"], r.decoupling.map(d => [`${d.ref}.${d.pad} ${d.pin !== d.pad ? d.pin : ""}`, d.net,
        d.cap || "none", d.distance_mm != null ? `${d.distance_mm} mm` : "–"])));
    if (r.hot_loops?.length) body.append(el("h5", {}, "Converter input loops"),
      table(["Converter", "Loop", "Area", "Inductance (rough)"], r.hot_loops.map(h => [el("b", {}, h.ref),
        h.cap ? `${h.vin} → ${h.cap} → ${h.ground}` : "no input capacitor",
        h.area_mm2 != null ? `${h.area_mm2} mm² (limit ${h.limit_mm2})` : "–", h.loop_nh != null ? `${h.loop_nh} nH` : "–"])));
    if (r.pdn?.length) body.append(el("h5", {}, `Decoupling inductance (holds the target up to, aim ${r.pdn_f_mhz} MHz)`),
      table(["Chip", "Net", "Step", "Target", "Capacitors", "Inductance", "Holds to"], r.pdn.map(x => [el("b", {}, x.ref), x.net,
        x.step_ma != null ? `${x.step_ma} mA` : "–", `${x.target_mohm} mΩ`,
        x.caps.slice(0, 3).map(c => `${c.ref} ${c.distance_mm} mm (${c.nh} nH)`).join(", ") || "none",
        x.l_nh != null ? `${x.l_nh} nH` : "–", x.f_max_mhz != null ? `${x.f_max_mhz} MHz` : "–"])));
    if (r.pdn_note) body.append(el("p", { class: "muted" }, r.pdn_note));
    if (r.crystals?.length) body.append(el("h5", {}, "Crystals"),
      table(["Crystal", "Net", "Load capacitor", "Oscillator pin"], r.crystals.map(x => [el("b", {}, x.ref), x.net,
        x.cap ? `${x.cap}, ${x.cap_mm} mm` : "none", x.pin ? `${x.pin}, ${x.pin_mm} mm` : "–"])));
    return card(v.title, body);
  },
  review(v) {
    const body = el("div", {}, el("p", {}, v.summary || ""));
    const probs = (v.issues || []).filter(i => i.severity === "problem"), notes = (v.issues || []).filter(i => i.severity !== "problem");
    if (probs.length) body.append(el("ul", { class: "list-err" }, findings(probs.map(i => i.text), "review", "problem")));
    if (notes.length) body.append(el("h5", {}, "Notes"), el("ul", { class: "list-note" }, findings(notes.map(i => i.text), "review", "note")));
    if (!probs.length && !notes.length) body.append(el("p", { class: "muted" }, "Nothing to report."));
    return card(v.title, body);
  },
};

function table(head, rows) {
  return el("table", {}, el("thead", {}, el("tr", {}, head.map(h => el("th", {}, h)))),
    el("tbody", {}, rows.map(r => el("tr", {}, r.map(c => el("td", {}, c ?? "–"))))));
}

const n3 = v => v == null ? "–" : (Math.abs(v) >= 100 ? Math.round(v) : +Number(v).toPrecision(3));

function renderSim(v) {
  const r = v.result, body = el("div");
  const stat = (val, label, cls) => el("div", { class: "stat " + (cls || "") }, el("div", { class: "v" }, val), el("div", { class: "l" }, label));
  if (!r.ran) {
    body.append(el("p", {}, el("b", {}, r.skipped ? `Not simulated: ${r.skipped}.` : "Not simulated.")));
    if (r.skipped === "ngspice not found") body.append(el("p", { class: "muted" }, "Install ngspice (Settings › Tools) to simulate boards."));
  } else {
    const sup = (r.supplies || []).filter(s => s.kind !== "signal");
    body.append(el("div", { class: "stats" },
      stat(r.problems.length, "problems", r.problems.length ? "bad" : "good"),
      stat(r.warnings.length, "warnings"),
      ...sup.slice(0, 2).map(s => stat(`${n3(s.current_ma)} mA`, `from ${s.net} (${s.volts} V)`)),
      ...sup.filter(s => s.battery_hours).slice(0, 1).map(s => stat(s.battery_hours >= 48 ? `${n3(s.battery_hours / 24)} days` : `${n3(s.battery_hours)} h`, "battery life")),
      ...(r.signals || []).slice(0, 2).map(s => stat(`${n3(s.frequency_hz)} Hz`, `${s.net}, ${Math.round(s.duty * 100)}% high`))));
  }
  if (r.problems?.length) body.append(el("ul", { class: "list-err" }, findings(r.problems, "sim", "problem")));
  if (r.warnings?.length) body.append(el("ul", { class: "list-warn" }, findings(r.warnings, "sim", "warning")));
  if (r.expectations?.length) body.append(el("h5", {}, "What the design should do"),
    table(["", "Expected", "Simulated"], r.expectations.map(e => [el("span", { class: "tag " + (e.ok ? "basic" : "bad") }, e.ok ? "pass" : "fail"), e.text, e.measured])));
  const plotHost = el("div", { class: "plot-host" });
  body.append(plotHost);
  if (v.plot) fetch(v.plot).then(x => x.json()).then(d => {
    if (d.plot?.t?.length) {
      const volts = Object.entries(d.plot.series).filter(([k]) => k.endsWith(" V"));
      const amps = Object.entries(d.plot.series).filter(([k]) => k.endsWith(" mA"));
      if (volts.length) { const h = el("div"); plotHost.append(el("h5", {}, "Voltages"), h); new Plot(h, d.plot.t, volts.map(([name, values]) => ({ name: name.replace(/ V$/, ""), values })), { ylabel: "V", xlabel: "time" }); }
      if (amps.length) { const h = el("div"); plotHost.append(el("h5", {}, "Supply current"), h); new Plot(h, d.plot.t, amps.map(([name, values]) => ({ name: name.replace(/ mA$/, ""), values })), { ylabel: "mA", xlabel: "time", height: 180 }); }
    }
    if (d.ac?.f?.length && Object.keys(d.ac.db).length) {
      const h = el("div"); plotHost.append(el("h5", {}, "Frequency response"), h);
      new Plot(h, d.ac.f, Object.entries(d.ac.db).map(([name, values]) => ({ name, values })), { ylabel: "dB", xlabel: "Hz", logx: true });
    }
  });
  if (r.rails?.length) body.append(el("h5", {}, "Power rails"), table(["Net", "Voltage", "At peak load", "Ripple"],
    r.rails.map(x => [el("b", {}, x.net), `${n3(x.volts)} V`, `${n3(x.peak_load)} V`, `${n3(x.ripple_v * 1000)} mV`])));
  if (r.supplies?.length) body.append(el("h5", {}, "Supplies"), table(["Net", "Kind", "Current", "Peak", "Start-up", "Limit", "Battery"],
    r.supplies.map(s => [el("b", {}, s.net), s.kind, `${n3(s.current_ma)} mA`, `${n3(s.peak_ma)} mA`, `${n3(s.startup_peak_ma)} mA`,
      s.max_ma ? `${s.max_ma} mA` : "–", s.battery_hours ? `${n3(s.battery_hours)} h` : "–"])));
  if (r.signals?.length) body.append(el("h5", {}, "Signals that toggle"), table(["Net", "Frequency", "Duty", "Low → high"],
    r.signals.map(s => [el("b", {}, s.net), `${n3(s.frequency_hz)} Hz`, `${Math.round(s.duty * 100)}%`, `${n3(s.low_v)} → ${n3(s.high_v)} V`])));
  const parts = (r.parts || []).filter(x => x.kind !== "capacitor" || x.rating_v);
  if (parts.length) {
    const detail = x => {
      if (x.kind === "capacitor") return `${n3(x.volts)} V of ${x.rating_v} V`;
      if (x.kind === "led") return `${n3(x.current_ma)} mA of ${n3(x.max_ma)} mA, Vf ${x.vf} V`;
      if (x.kind === "ldo" || x.kind === "converter") return `${n3(x.vin)} → ${n3(x.vout)} V, ${n3(x.current_ma)} mA (peak ${n3(x.peak_ma)} of ${n3(x.max_ma)})` + (x.temp_c ? `, ${n3(x.temp_c)} °C` : "");
      if (x.kind === "resistor") return `${n3(x.current_ma)} mA, ${n3(x.power_mw)} of ${n3(x.rating_mw)} mW`;
      if (x.kind === "ic") return `${n3(x.current_ma)} mA (peak ${n3(x.peak_ma)})` + (x.supply_v != null ? ` at ${n3(x.supply_v)} V` : "");
      return [x.current_ma != null ? `${n3(x.current_ma)} mA` : "", x.power_mw != null ? `${n3(x.power_mw)} mW` : "",
              x.temp_c != null ? `${n3(x.temp_c)} °C` : "", x.supply_v != null ? `${n3(x.supply_v)} V supply` : ""].filter(Boolean).join(", ");
    };
    body.append(el("details", {}, el("summary", {}, `Every part (${parts.length})`),
      table(["Ref", "Value", "Model", "Simulated"], parts.map(x => [el("b", {}, x.ref), x.value || "", x.kind, detail(x)]))));
  }
  const notes = [...(r.notes || []), ...(r.assumptions || [])];
  if (notes.length) body.append(el("details", {}, el("summary", {}, `Assumptions the models made (${notes.length})`),
    el("ul", { class: "assume" }, notes.map(a => el("li", {}, a)))));
  return card(v.title, body, { right: v.netlist ? el("a", { href: v.netlist, target: "_blank" }, "SPICE netlist") : "" });
}

function renderPower(v) {
  const b = v.budget, body = el("div");
  if (b.notes?.length) body.append(el("ul", { class: "list-warn" }, findings(b.notes, "power", "warning")));
  const bar = pct => pct == null ? "–" : el("span", { class: "meter" + (pct > 90 ? " bad" : pct > 75 ? " warn" : "") },
    el("i", { style: `width:${Math.min(pct, 100)}%` }), el("b", {}, `${Math.round(pct)} %`));
  if (b.supplies.length) body.append(el("h5", {}, "Supplies"), table(["Input", "Typical", "Peak", "Can supply", "Used at peak"],
    b.supplies.map(s => [el("b", {}, s.net), `${n3(s.current_ma)} mA`, `${n3(s.peak_ma)} mA`, s.max_ma ? `${s.max_ma} mA` : "–", bar(s.use_pct)])));
  if (b.regulators.length) body.append(el("h5", {}, "Regulators"), table(["Part", "In → out", "Load (typ / peak)", "Rating", "Used", "Heat", "Junction"],
    b.regulators.map(r => [el("b", {}, `${r.ref} ${r.value || ""}`), `${n3(r.vin)} → ${n3(r.vout)} V`, `${n3(r.current_ma)} / ${n3(r.peak_ma)} mA`,
      r.max_ma ? `${r.max_ma} mA` : "–", bar(r.use_pct), r.power_mw != null ? `${n3(r.power_mw)} mW` : "–", r.temp_c != null ? `${Math.round(r.temp_c)} °C` : "–"])));
  for (const r of b.rails) body.append(el("h5", {}, el("span", {}, `${r.net} loads`), el("span", { class: "muted" }, `${n3(r.typ_ma)} mA typical, ${n3(r.peak_ma)} mA peak`)),
    table(["Part", "Typical", "Peak"], r.loads.map(l => [l.ref, `${n3(l.typ_ma)} mA`, `${n3(l.peak_ma)} mA`])));
  for (const bt of b.battery) body.append(el("h5", {}, `Battery on ${bt.net} (${bt.capacity_mah} mAh)`),
    el("p", {}, `${bt.hours_typical ?? "–"} h at the typical draw, ${bt.hours_peak ?? "–"} h flat out` +
      (bt.profile ? `; ${bt.profile.hours} h if active ${bt.profile.active_pct}% of the time and drawing ${bt.profile.sleep_ma} mA asleep.` : ". Add simulation.battery_profile if it sleeps.")));
  if (b.thermal.length) body.append(el("h5", {}, "Hottest parts"), table(["Part", "Dissipates", "Temperature", "Margin"],
    b.thermal.map(t => [`${t.ref} ${t.value || ""}`, `${n3(t.power_mw)} mW`, `${Math.round(t.temp_c)} °C`,
      el("span", { class: t.margin_c < 20 ? "bad-text" : "" }, `${Math.round(t.margin_c)} °C below ${t.limit_c} °C`)])));
  return card(v.title, body);
}

// ------------------------------------------------------------------ Sim Lab
function slValue(p, v) {
  if (p.unit === "Ω") return slOhms(v);
  if (p.marks) return `${Math.round(v)} W/m²K, ` + p.marks.reduce((a, m) => Math.abs(m[0] - v) < Math.abs(a[0] - v) ? m : a)[1];
  if (p.unit === "V") return `${v.toFixed(2)} V`;
  if (p.unit === "mA") return `${n3(v)} mA`;
  if (p.unit === "oz") return `${v} oz`;
  return `${Math.round(v)} ${p.unit}`;
}

function renderSimLab() {
  const host = el("div", { class: "simlab-stage" });
  const side = el("div", { class: "simlab-side" });
  const tourBtn = el("button", { class: "btn", type: "button", disabled: true }, "▶ Play tour");
  const recBtn = el("button", { class: "btn primary", type: "button", disabled: true }, "● Record video");
  const c = card("Sim Lab: the simulation on the 3D board", el("div", { class: "simlab" }, host, side),
    { fill: true, right: el("span", { class: "simlab-actions" }, tourBtn, recBtn) });
  c.classList.add("simlab-card");
  side.append(el("p", { class: "muted" }, "Loading the board and its simulation…"));
  const key = `${S.pid}:${S.project.revision}`;
  const st = S.simlab?.key === key ? S.simlab : (S.simlab = { key, values: {}, scene: null });
  (st.scene ? Promise.resolve(st.scene) : api(`/api/projects/${S.pid}/simlab`)).then(scene => {
    st.scene = scene;
    if (!host.isConnected && !document.contains(c)) return;
    buildSimLab(scene, st, host, side, tourBtn, recBtn);
  }).catch(e => { side.innerHTML = ""; side.append(el("p", { class: "err" }, e.message)); });
  return c;
}

function buildSimLab(scene, st, host, side, tourBtn, recBtn) {
  const lab = new SimLab(host, scene, { onSelect: ref => { selRisk = null; selPart = ref; drawSide(); } });
  if (!lab.gl) return;
  let dyn = st.dyn || scene, selRisk = null, selPart = null, timer = null, busy = 0, touring = false, redraw = false;
  const params = Object.fromEntries(scene.params.map(p => [p.id, p]));
  const value = id => st.values[id] ?? params[id].value;
  const status = el("p", { class: "simlab-status muted" }, "Click a risk or a part to see what changes it.");
  const toggles = el("div", { class: "simlab-toggles" });
  const chips = {};
  const syncChips = () => { for (const [k, b] of Object.entries(chips)) b.classList.toggle("on", !!lab.show[k]); };
  for (const [k, label] of [["flow", "Current flow"], ["heat", "Heat map"], ["glow", "LED glow"], ["labels", "Labels"], ["box", "Enclosure"]]) {
    if (k === "box" && !scene.box) continue;
    const b = chips[k] = el("button", { type: "button", class: "chip toggle" + (lab.show[k] ? " on" : "") }, label);
    b.onclick = () => { lab.show[k] = !lab.show[k]; syncChips(); lab.texDirty = true; };
    toggles.append(b);
  }
  toggles.append(el("button", { type: "button", class: "chip", onclick: () => { lab.focusRefs = []; lab.sel = null; selRisk = selPart = null; lab.home(); drawSide(); } }, "Reset view"));
  if (st.dyn) lab.update(st.dyn);
  for (const id of ["airflow", "copper", "ambient"]) if (st.values[id] != null) lab.setLocal(id, st.values[id]);

  const choice = p => {
    const sel = el("select", {}, p.options.map(([v, label]) => el("option", { value: v }, label)));
    sel.value = value(p.id);
    sel.onchange = () => {
      st.values[p.id] = p.id === "box" ? +sel.value : sel.value;
      if (p.id === "box") { lab.show.box = !!+sel.value; if (lab.show.box) { lab.show.heat = true; lab.show.flow = false; } syncChips(); }
      redraw = true;      // the enclosure's controls and note change with it
      resim();
    };
    return el("label", { class: "simlab-slider simlab-choice" + (value(p.id) !== p.value ? " changed" : "") }, el("span", {}, p.label), sel);
  };
  const slider = p => {
    if (p.kind === "choice") return choice(p);
    const log = !!p.log, toPos = v => log ? Math.log(v / p.min) / Math.log(p.max / p.min) * 1000 : v;
    const fromPos = x => log ? p.min * (p.max / p.min) ** (x / 1000) : +x;
    const out = el("b", {}, slValue(p, value(p.id)));
    const changed = value(p.id) !== p.value;
    const inp = el("input", { type: "range", min: log ? 0 : p.min, max: log ? 1000 : p.max, step: log ? 1 : p.step, value: toPos(value(p.id)) });
    inp.addEventListener("input", () => {
      let v = fromPos(inp.value);
      if (log) v = +v.toPrecision(2);
      st.values[p.id] = v; out.textContent = slValue(p, v);
      if (p.local || p.id === "ambient") lab.setLocal(p.id, v);
      if (!p.local) resim();
    });
    return el("label", { class: "simlab-slider" + (changed ? " changed" : "") }, el("span", {}, p.label), out, inp);
  };
  const resim = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const values = Object.fromEntries(Object.entries(st.values).filter(([id]) => !params[id]?.local));
      const t0 = performance.now(), mine = ++busy;
      status.textContent = "Re-running the simulation…";
      try {
        const d = await api(`/api/projects/${S.pid}/simlab/whatif`, { method: "POST", body: { values } });
        if (mine !== busy) return;
        dyn = st.dyn = d; lab.update(d); syncChips();
        const probs = d.risks.filter(r => r.level === "problem").length;
        status.textContent = `Re-simulated in ${((performance.now() - t0) / 1000).toFixed(1)} s: ` + (probs ? `${probs} problem${probs > 1 ? "s" : ""}` : "no problems") + ".";
        if (redraw) { redraw = false; drawSide(); } else { drawRisks(); if (boxNote) boxNote.textContent = boxNoteText(); }
      } catch (e) { status.textContent = "Simulation failed: " + e.message; }
    }, 350);
  };
  const riskList = el("ul", { class: "simlab-risks" }), adjust = el("div");
  const drawRisks = () => {
    riskList.innerHTML = "";
    if (!dyn.risks.length) riskList.append(el("li", { class: "muted" }, "Nothing to worry about. Try the sliders."));
    for (const r of dyn.risks) {
      const li = el("li", { class: `risk ${r.level}` + (selRisk === r.text ? " sel" : "") }, el("span", { class: "tag" }, r.level === "watch" ? "watch" : r.level), el("span", {}, r.text));
      li.onclick = () => {
        selRisk = r.text; selPart = null; lab.sel = null;
        lab.focusRefs = r.refs;
        if (/°C|heat|hot|dissipat/i.test(r.text)) { lab.show.heat = true; lab.show.flow = false; }
        if (r.source === "Enclosure" && dyn.box_heat?.on) { lab.show.box = true; syncChips(); }
        r.refs.length ? lab.focus(r.refs) : lab.home();
        drawSide();
      };
      riskList.append(li);
    }
  };
  let boxNote = null;
  const boxNoteText = () => {
    const bx = dyn.box_heat;
    if (!bx) return "";
    return bx.on ? `Inside air ${bx.air_c.toFixed(1)} °C. With the cooler walls round it the board sees ${bx.board_env_c.toFixed(1)} °C, and the circuit is simulated at that.`
      + (scene.box.kind === "suggested" ? " No enclosure is designed yet, so this is the box WholeBoard would suggest." : "")
      : `In ${scene.box.name} the air inside would reach ${bx.air_c.toFixed(0)} °C.`;
  };
  const drawAdjust = () => {
    adjust.innerHTML = "";
    let ids = [], title = "";
    const r = selRisk && dyn.risks.find(x => x.text === selRisk);
    if (r) { ids = r.params; title = "What changes this"; }
    else if (selPart) { ids = (dyn.links || scene.links || {})[selPart] || []; title = `${selPart}: ` + lab.describe(selPart).slice(1).join(" · "); }
    const boxOn = !!dyn.box_heat?.on, boxIds = ["box", "vents", "material", "placement"];
    // inside the box the board's cooling comes from the box, not the cooling slider
    const board = ["ambient", ...(boxOn ? [] : ["airflow"]), "copper", ...scene.params.filter(p => p.id.startsWith("src:")).map(p => p.id)];
    ids = ids.filter(id => params[id] && !(boxOn && id === "airflow") && !(!boxOn && boxIds.slice(1).includes(id)));
    if (title) adjust.append(el("h5", {}, title), ids.length ? el("div", {}, ids.map(id => slider(params[id])))
      : el("p", { class: "muted" }, "No slider changes this part directly; try the supply and air below."));
    if (scene.box) {
      const shown = (boxOn ? boxIds : ["box"]).filter(id => !ids.includes(id));
      boxNote = el("p", { class: "muted simlab-note" }, boxNoteText());
      if (shown.length) adjust.append(el("h5", {}, "Enclosure"), el("div", {}, shown.map(id => slider(params[id]))), boxNote);
    }
    adjust.append(el("h5", {}, boxOn ? "Board and room" : "Board and air"), el("div", {}, board.filter(id => !ids.includes(id) && params[id]).map(id => slider(params[id]))));
    const others = scene.params.filter(p => !board.includes(p.id) && !ids.includes(p.id) && !boxIds.includes(p.id) && p.id !== "airflow");
    if (others.length) adjust.append(el("details", {}, el("summary", {}, `Every part value (${others.length})`), others.map(slider)));
    if (Object.keys(st.values).length) adjust.append(el("button", { class: "btn", type: "button", onclick: () => {
      st.values = {}; st.dyn = null; dyn = scene; lab.update(scene); syncChips();
      for (const id of ["airflow", "copper", "ambient"]) lab.setLocal(id, params[id].value);
      status.textContent = "Back to the design's own values."; drawSide();
    } }, "Reset all values"));
  };
  const videos = el("div", { class: "simlab-videos" });
  const drawSide = () => { drawRisks(); drawAdjust(); };
  side.innerHTML = "";
  side.append(toggles, status, el("h5", {}, "Risks and things to watch"), riskList, adjust, videos);
  drawSide();

  const whatif = values => api(`/api/projects/${S.pid}/simlab/whatif`, { method: "POST", body: { values: { ...st.values, ...values } } });
  const runTour = async record => {
    if (touring) { touring = false; return; }
    touring = true;
    tourBtn.textContent = "■ Stop"; recBtn.disabled = tourBtn.disabled = false;
    if (record) { recBtn.disabled = true; tourBtn.disabled = true; }
    const saved = { ...lab.show };
    try {
      if (record) lab.startRecording();
      await slTour(lab, { whatif, stopped: () => !touring || !host.isConnected });
      if (record) {
        const blob = await lab.stopRecording();
        status.textContent = "Saving the video…";
        const local = URL.createObjectURL(blob), ext = blob.type.includes("mp4") ? "mp4" : "webm";
        videos.innerHTML = "";
        videos.append(el("h5", {}, "Your video"), el("video", { src: local, controls: true, class: "simlab-video" }));
        try {
          const r = await fetch(`/api/projects/${S.pid}/simlab/video`, { method: "POST", headers: { "Content-Type": blob.type }, body: blob }).then(x => x.json());
          videos.append(el("div", { class: "files" }, (r.files || []).map(f => el("a", { class: "btn", href: f.url, download: f.name }, "⬇ " + f.name))));
          status.textContent = "Video saved with the project's files.";
        } catch (e) {
          videos.append(el("a", { class: "btn", href: local, download: `simlab.${ext}` }, "⬇ Download video"));
          status.textContent = "Could not save it on the server; download it here.";
        }
      }
    } catch (e) { status.textContent = e.message; if (lab.rec) await lab.stopRecording(); }
    lab.show = saved; lab.texDirty = true; touring = false;
    tourBtn.textContent = "▶ Play tour"; tourBtn.disabled = recBtn.disabled = false;
  };
  tourBtn.disabled = recBtn.disabled = false;
  tourBtn.onclick = () => runTour(false);
  recBtn.onclick = () => runTour(true);
  if (S.simlabVideo) { S.simlabVideo = false; setTimeout(() => runTour(true), 600); }
}

function firmwareBuild(v, f) {
  const b = v.build || {}, box = el("div", { class: "fw-build" });
  const build = el("button", { class: "btn" + (b.status ? "" : " primary"), type: "button" }, b.status === "running" ? "Compiling…" : b.status ? "Compile again" : "Compile with PlatformIO");
  build.disabled = b.status === "running";
  build.onclick = async () => {
    build.disabled = true;
    try { await api(`/api/projects/${S.pid}/firmware/build`, { method: "POST" }); }
    catch (e) {
      if (/not installed/i.test(e.message) && await ask("PlatformIO is not installed. Install it now? It takes about a minute.", { ok: "Install" })) {
        await api("/api/tools/platformio/install", { method: "POST" }); await api(`/api/projects/${S.pid}/firmware/build`, { method: "POST" });
      } else if (!/not installed/i.test(e.message)) toast(e.message, "error");
    }
  };
  box.append(el("div", { class: "row-actions" }, build,
    el("span", { class: "muted" }, b.status === "running" ? "The first build of a chip family downloads its compiler; follow it in the log." :
      b.status === "done" ? `Compiled in ${b.seconds} s. ${(b.usage || []).join(" · ")}` : b.status === "failed" ? "It did not compile:" : "Proves the starter firmware compiles, then flash it from here.")));
  if (b.status === "failed" && b.error) box.append(el("pre", { class: "log-pre" }, b.error));
  if (b.status === "done") {
    if (b.kind === "esp") box.append(flashEsp(b));
    else if (b.files?.length) box.append(el("p", {}, ...b.files.map(x => el("a", { class: "btn", href: x.url, download: x.name }, "⬇ " + x.name)), " ",
      el("span", { class: "muted" }, b.kind === "uf2" ? "Hold BOOTSEL while plugging in USB, then drop firmware.uf2 on the drive that appears." :
        b.kind === "hex" ? "Flash it with avrdude or your ISP programmer (pio run -t upload does this)." : "Flash it with an ST-Link or pio run -t upload.")));
  }
  return box;
}

function flashEsp(b) {
  const out = el("div", { class: "flash" }), log = el("pre", { class: "log-pre", hidden: true });
  const btn = el("button", { class: "btn primary", type: "button" }, `Flash over USB (${b.chip})`);
  const why = !("serial" in navigator) ? "Your browser has no Web Serial: use Chrome, Edge or Opera on a desktop." :
    !window.isSecureContext ? `Web Serial needs a secure page: open WholeBoard as http://localhost:${location.port || 80} on the computer the board is plugged into.` : "";
  btn.disabled = !!why;
  btn.onclick = async () => {
    log.hidden = false; log.textContent = "";
    const say = t => { log.textContent += t + "\n"; log.scrollTop = log.scrollHeight; };
    let transport;
    try {
      const { ESPLoader, Transport } = await import("https://unpkg.com/esptool-js@0.5.7/bundle.js");
      const port = await navigator.serial.requestPort();
      transport = new Transport(port, true);
      const term = { clean() {}, writeLine: say, write: t => { log.textContent += t; } };
      const loader = new ESPLoader({ transport, baudrate: 460800, romBaudrate: 115200, terminal: term });
      say("Connecting… (if it hangs, hold BOOT and tap RESET)");
      say("Chip: " + await loader.main());
      const files = [];
      for (const f of b.files) {
        const buf = new Uint8Array(await (await fetch(f.url)).arrayBuffer());
        let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        files.push({ data: s, address: f.offset });
      }
      await loader.writeFlash({ fileArray: files, flashSize: "keep", flashMode: "keep", flashFreq: "keep", eraseAll: false, compress: true,
        reportProgress: (i, done, total) => { btn.textContent = `Flashing ${b.files[i].name} ${Math.round(100 * done / total)} %`; } });
      await loader.after("hard_reset");
      say("Done: the board has restarted with the new firmware.");
    } catch (e) { say("Failed: " + (e.message || e)); }
    finally { try { await transport?.disconnect(); } catch (e) { /* already closed */ } btn.textContent = `Flash over USB (${b.chip})`; }
  };
  out.append(el("div", { class: "row-actions" }, btn, el("span", { class: "muted" }, why || "Plug the board in by USB, click, and pick its serial port."),
    ...b.files.map(x => el("a", { href: x.url, download: x.name, class: "muted", title: `at 0x${x.offset.toString(16)}` }, x.name))), log);
  return out;
}

function renderStock(q) {
  const st = S.project.stock, box = el("div", { class: "stock" });
  const btn = el("button", { class: "btn primary", type: "button" }, st ? "Check again" : "Check stock now");
  btn.onclick = async () => { btn.disabled = true; btn.textContent = "Checking…"; try { await api(`/api/projects/${S.pid}/stock`, { method: "POST" }); } catch (e) { toast(e.message, "error"); btn.disabled = false; } };
  box.append(el("h5", {}, el("span", {}, "Before you order: live stock"), el("span", { class: "muted" }, st ? `checked ${st.checked_at}` : "")),
    el("div", { class: "row-actions" }, btn, el("span", { class: "muted" }, "Stock changes daily: check right before ordering.")));
  if (st) {
    const bad = st.lines.filter(l => l.status !== "ok");
    box.append(el("p", { class: st.ok ? "good-text" : "bad-text" }, st.ok ? `All ${st.lines.length} lines in stock for ${st.boards} boards` + (st.low ? `; ${st.low} running low.` : ".") :
      `${st.problems} line${st.problems > 1 ? "s" : ""} cannot be supplied for ${st.boards} boards.`));
    if (bad.length) box.append(table(["Refs", "Part", "Status", "Stock", "Need", "Note"], bad.map(l => [l.refs.join(", "), l.lcsc || "–",
      el("span", { class: "tag " + (["short", "unavailable", "not found"].includes(l.status) ? "bad" : "extended") }, l.status), l.stock?.toLocaleString?.() ?? "–", l.order_qty ?? l.need, l.note || ""])));
    if (st.replacements?.length) box.append(el("p", {}, "In-stock replacements: ", ...st.replacements.map(x => el("span", { class: "chip" }, `${x.refs.join(", ")} → ${x.to.lcsc} ${x.to.mpn || ""}`))),
      el("p", { class: "muted" }, "Apply them from the Cheaper parts list above, or ask the designer."));
  }
  return box;
}

function renderFabs(q) {
  if (!q.fabs?.length) return "";
  return el("details", {}, el("summary", {}, "Other fabs and assemblers"),
    table(["Fab", "Boards", "Price", "Assembly", "Shipping", "Lead time", "Notes"], q.fabs.map(x => [el("a", { href: x.url, target: "_blank" }, x.fab), x.boards ?? "–",
      x.total != null ? money(x.total) + (x.kind === "indicative" ? " (indicative)" : "") : (x.kind === "quote" ? "–" : "quote online"),
      x.assembly_total != null ? money(x.assembly_total) : (x.kind === "quote" ? "quote online" : "–"), x.shipping || "–", x.lead_time || "–",
      el("span", { class: "muted" }, (x.basis ? x.basis + ". " : "") + (x.assembly_basis ? "Assembly: " + x.assembly_basis + ". " : "") + (x.notes || ""))])));
}

// Quotes saved before copper-only parts were left out still list them: hide those lines.
function boughtNothing(line) {
  if (line.lcsc || line.total) return false;
  const comps = S.visuals.netlist?.netlist?.components || S.project?.spec?.components || [];
  const fp = Object.fromEntries(comps.map(c => [c.ref, c.footprint]));
  return line.refs.every(r => copperOnly(fp[r]));
}

function renderQuote(v) {
  const q = v.quote, o = v.options || {};
  const sec = (title, part) => part ? [el("h5", {}, el("span", {}, title), el("span", {}, money(part.subtotal))),
    el("table", {}, el("tbody", {}, part.lines.map(l => el("tr", {}, el("td", {}, l.item, l.note ? el("div", { class: "muted" }, l.note) : ""), el("td", { class: "num" }, money(l.amount))))))] : [];
  const left = el("div", { class: "quote" });
  if (q.cart_handoff) {
    const ch = q.cart_handoff;
    const fabVis = (S.project.visuals || []).find(x => x.kind === "files");
    const fabBtns = (fabVis?.files || []).filter(f => /\.(zip|csv)$/i.test(f.name))
      .map(f => el("a", { class: "btn", href: f.url, download: f.name }, "⬇ " + f.name));
    const openBtn = el("button", { class: "btn primary", type: "button" }, "Open JLCPCB cart + copy options ↗");
    openBtn.onclick = async () => {
      try { await navigator.clipboard?.writeText(ch.clipboard_text); toast("Cart options copied to clipboard."); } catch (e) { /* clipboard optional */ }
      window.open(ch.url, "_blank", "noopener");
    };
    left.append(el("details", { class: "cart-handoff", open: false },
      el("summary", {}, "JLCPCB cart handoff checklist"),
      el("div", { class: "row-actions", style: "margin:8px 0" }, openBtn, ...fabBtns),
      el("ul", { class: "checklist" }, (ch.checklist || []).map(item =>
        el("li", {}, el("label", {}, el("input", { type: "checkbox" }), " ", el("b", {}, item.option + ": "), item.value)))),
      el("p", { class: "muted" }, "Upload the Gerber zip, then BOM and CPL CSVs on cart.jlcpcb.com. JLCPCB's cart is the real price.")));
  }
  left.append(...sec("PCB fabrication", q.pcb));
  if (q.advisor?.length) {
    left.append(el("h5", {}, el("span", {}, "Stackup & cost advisor"), el("span", {}, `${q.advisor.length} idea${q.advisor.length > 1 ? "s" : ""}`)),
      table(["Option", "Saves", "Notes"], q.advisor.map(a => [el("b", {}, a.title), a.saving_usd ? money(a.saving_usd) : "–", a.note || ""])));
  }
  if (q.variants?.length) {
    left.append(el("h5", {}, el("span", {}, "Board variants (SKUs)"), el("span", {}, `${q.variants.length} BOMs`)),
      table(["Variant", "Fitted", "DNP", "Total", "Per board", "Files"], q.variants.map(vr => [
        el("b", {}, vr.name || vr.id), String(vr.fitted), (vr.dnp || []).join(", ") || "–",
        money(vr.total), money(vr.per_board),
        el("span", {}, vr.bom_url ? el("a", { href: vr.bom_url, download: "" }, "BOM") : "",
          vr.cpl_url ? [" · ", el("a", { href: vr.cpl_url, download: "" }, "CPL")] : "")])));
  }
  if (q.assembly) left.append(...sec(`Assembly (${q.assembly.type}, ${q.assembly.boards} boards)`, q.assembly));
  if (q.components) {
    left.append(el("h5", {}, el("span", {}, "Components"), el("span", {}, money(q.components.subtotal))),
      el("table", {}, el("thead", {}, el("tr", {}, ["Refs", "Part", "Type", "Stock", "Qty", "Unit", "Total"].map((h, i) => el("th", { class: i > 2 ? "num" : "" }, h)))),
        el("tbody", {}, q.components.lines.filter(l => !boughtNothing(l)).map(l => el("tr", {},
          el("td", {}, l.refs.join(", ")),
          el("td", {}, l.lcsc ? el("a", { href: `https://jlcpcb.com/partdetail/${l.lcsc}`, target: "_blank" }, l.lcsc) : "–", " ", el("span", { class: "muted" }, l.mpn || l.value || "")),
          el("td", {}, l.library_type ? el("span", { class: "tag " + l.library_type }, l.library_type) : "", l.status !== "ok" ? el("span", { class: "tag bad" }, l.status) : ""),
          el("td", { class: "num" }, l.stock?.toLocaleString?.() ?? "–"), el("td", { class: "num" }, l.order_qty),
          el("td", { class: "num" }, l.unit != null ? "$" + l.unit.toFixed(4) : "–"), el("td", { class: "num" }, money(l.total)))))));
  }
  const su = q.suppliers;
  if (su?.parts?.length) {
    left.append(el("h5", {}, el("span", {}, "Parts JLCPCB cannot fit"), el("span", {}, su.total != null ? money(su.total) : "")),
      table(["Refs", "Part", "Why", "Best offer", "Stock", "Unit", "Total"], su.parts.map(r => {
        const o = r.offers?.[0];
        const look = r.links ? el("span", { class: "muted" }, " ", el("a", { href: r.links.mouser, target: "_blank" }, "Mouser"), " · ",
          el("a", { href: r.links.digikey, target: "_blank" }, "DigiKey")) : "";
        return [r.refs.join(", "), el("span", {}, r.mpn || r.value || "–", look), r.why,
          o ? el("a", { href: o.url || "#", target: "_blank" }, `${o.supplier} ${o.sku || ""}`) : (r.errors?.[0] || (su.keys ? "not found" : "add API keys in Settings")),
          o ? o.stock.toLocaleString() : "–", o?.unit != null ? "$" + o.unit.toFixed(4) : "–", o ? money(o.total) : "–"];
      })),
      el("p", { class: "muted" }, "Order these and fit them by hand, or send them to JLCPCB as consigned parts. " +
        (su.keys ? "Prices from the suppliers' APIs." : "Add Mouser or DigiKey API keys in Settings to see live prices.")));
  }
  const sv = q.savings;
  if (sv?.suggestions?.length) {
    const boxes = sv.suggestions.map(() => el("input", { type: "checkbox", checked: true }));
    const btn = el("button", { class: "btn primary", type: "button" }, "Use the ticked parts");
    btn.addEventListener("click", async () => {
      const swaps = sv.suggestions.filter((_, i) => boxes[i].checked).map(x => ({ refs: x.refs, lcsc: x.to.lcsc }));
      if (!swaps.length) return;
      btn.disabled = true;
      try { await api(`/api/projects/${S.pid}/swaps`, { method: "POST", body: { swaps } }); } finally { btn.disabled = false; }
    });
    left.append(el("h5", {}, el("span", {}, "Cheaper parts"), el("span", {}, sv.total_saving ? "save " + money(sv.total_saving) : "")),
      table(["", "Refs", "Now", "Use instead", "Why", "Saves"], sv.suggestions.map((x, i) => [boxes[i], x.refs.join(", "),
        el("span", {}, x.from.lcsc || "–", " ", x.from.library_type ? el("span", { class: "tag " + x.from.library_type }, x.from.library_type) : ""),
        el("span", {}, el("a", { href: `https://jlcpcb.com/partdetail/${x.to.lcsc}`, target: "_blank" }, x.to.lcsc), " ",
          el("span", { class: "tag " + x.to.library_type }, x.to.library_type), el("div", { class: "muted" }, x.to.mpn || "")),
        x.reason, x.saving ? money(x.saving) : "–"])),
      el("div", { class: "row-actions" }, btn,
        el("span", { class: "muted" }, " Same value and package, or the same part number. The BOM and CPL files are rewritten; the board is unchanged.")));
  }
  const po = q.panel_options;
  if (po?.layouts?.length && !q.panel) {
    const r = po.recommended;
    left.append(el("h5", {}, el("span", {}, "Panel"), el("span", {}, r ? `${r.nx} × ${r.ny} suggested` : "")),
      r ? el("p", {}, po.reason, " ", el("span", { class: "muted" }, po.how)) : el("p", { class: "muted" }, "Single boards are the cheapest way to make these. " + po.how),
      el("details", {}, el("summary", {}, "Panel layouts compared"),
        table(["Layout", "Panel size", "Separation", "Panels", "Boards", "PCB cost", "Per board"],
          [[`single boards`, "", "", "", po.single.boards, money(po.single.pcb_cost), "$" + po.single.per_board.toFixed(3)],
           ...po.layouts.map(l => [`${l.nx} × ${l.ny}`, `${l.width_mm} × ${l.height_mm} mm`, l.method, l.panels, l.boards, money(l.pcb_cost), "$" + l.per_board.toFixed(3)])])));
  }
  const want = q.panel || po?.recommended;
  if (want) {
    const pb = el("button", { class: "btn", type: "button" }, `Make the ${want.nx} × ${want.ny} panel files`);
    pb.onclick = async () => {
      pb.disabled = true; pb.textContent = "KiKit is drawing the panel…";
      try {
        const r = await api(`/api/projects/${S.pid}/panel`, { method: "POST", body: { nx: want.nx, ny: want.ny } });
        if (r.ok) selectStep("outputs", true); else toast(r.errors.join("\n"), "error");
      } finally { pb.disabled = false; pb.textContent = `Make the ${want.nx} × ${want.ny} panel files`; }
    };
    left.append(el("div", { class: "row-actions" }, pb, el("span", { class: "muted" },
      " Rails, tooling holes, fiducials, panel Gerbers, BOM and CPL, drawn with KiKit. Shown under Outputs.")));
  }
  left.append(...sec("Shipping", q.shipping));
  left.append(el("div", { class: "quote-total" }, el("span", {}, "Total"), el("span", {}, money(q.total))),
    el("div", { class: "muted" }, `${money(q.per_board)} per ${q.assembly ? "assembled" : ""} board`),
    el("ul", { class: "assume" }, q.assumptions.map(a => el("li", {}, a))), renderFabs(q), renderStock(q));

  const f = el("form", { class: "quote-form" });
  const field = (label, input) => el("label", {}, label, input);
  const num = (name, val) => el("input", { name, type: "number", min: 1, value: val });
  const sel = (name, opts, val) => { const s = el("select", { name }, opts.map(x => el("option", { value: x }, x))); s.value = val; return s; };
  f.append(el("b", {}, "Quote options"),
    field("Boards wanted", num("quantity", o.quantity ?? q.quantity)),
    field("Panel (Panel by JLCPCB)", (() => {
      const choices = [["", "single boards"], ...(po?.layouts || []).map(l => [`${l.nx}x${l.ny}`, `${l.nx} × ${l.ny} (${l.method})`])];
      if (o.panel && !choices.some(c => c[0] === `${o.panel.nx}x${o.panel.ny}`)) choices.push([`${o.panel.nx}x${o.panel.ny}`, `${o.panel.nx} × ${o.panel.ny}`]);
      const s2 = el("select", { name: "panel" }, choices.map(([v, t]) => el("option", { value: v }, t)));
      s2.value = o.panel ? `${o.panel.nx}x${o.panel.ny}` : "";
      return s2;
    })()),
    field("Assembly", sel("assembly", ["yes", "no"], o.assembly === false ? "no" : "yes")),
    field("Boards assembled", num("assembly_quantity", o.assembly_quantity ?? 2)),
    field("Assembly type", sel("pcba_type", ["economic", "standard"], o.pcba_type || "economic")),
    field("Surface finish", sel("surface_finish", ["HASL(with lead)", "LeadFree HASL", "ENIG"], o.surface_finish || "HASL(with lead)")),
    field("Solder mask", sel("solder_mask", ["Green", "Red", "Yellow", "Blue", "White", "Black", "Purple"], o.solder_mask || "Green")),
    field("Shipping", sel("shipping_method", ["Global Standard Direct", "DHL Express", "FedEx International"], o.shipping_method || "Global Standard Direct")),
    el("button", { class: "btn primary", type: "submit" }, "Update quote"));
  f.addEventListener("submit", async ev => {
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    d.quantity = +d.quantity; d.assembly_quantity = +d.assembly_quantity; d.assembly = d.assembly === "yes";
    d.panel = d.panel ? { nx: +d.panel.split("x")[0], ny: +d.panel.split("x")[1] } : null;
    d.shipping_country = o.shipping_country;
    f.querySelector("button").disabled = true;
    try { await api(`/api/projects/${S.pid}/quote`, { method: "POST", body: d }); } finally { f.querySelector("button").disabled = false; }
  });
  return card(v.title, el("div", { class: "quote-grid" }, left, f), { right: el("a", { href: q.order_url, target: "_blank" }, "Check on JLCPCB ↗") });
}

const fmtHours = h => { const m = Math.round(h * 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };

function renderEnclosure(v) {
  const frag = document.createDocumentFragment();
  const s = v.summary;
  if (!s) return frag;
  const host = el("div", { class: "mesh-host" });
  const bar = el("div", { class: "board-bar" });
  const dl = el("span", { class: "dl" }, (v.files || []).map(f => el("a", { href: f.url, download: f.name, title: f.name }, "⬇ " + (f.label || f.name))));
  frag.append(card(v.title, el("div", { class: "mesh-wrap" }, host, bar), { fill: true, right: dl }));
  fetch(v.preview).then(r => r.json()).then(data => {
    const mv = new MeshView(host, data);
    const groups = [["base", "Base"], ["lid", "Lid"], ["board", "Board"]];
    if (data.meshes.some(m => m.group === "antenna")) groups.push(["antenna", "Antenna keep-out"]);
    for (const [key, label] of groups) {
      const b = el("button", { class: "chip toggle on", type: "button" }, label);
      b.addEventListener("click", () => { mv.show[key] = !mv.show[key]; b.classList.toggle("on", mv.show[key]); mv.draw(); });
      bar.append(b);
    }
    const rng = el("input", { type: "range", min: 0, max: 1.5, step: 0.05, value: mv.explode, title: "Lift the lid" });
    rng.addEventListener("input", () => { mv.explode = +rng.value; mv.draw(); });
    bar.append(el("label", { class: "chip" }, "Lid lift ", rng), el("span", { class: "chip" }, "drag to turn · wheel to zoom"));
  });
  const row = (k, val) => val || val === 0 ? el("tr", {}, el("td", {}, k), el("td", {}, val)) : null;
  const mm = a => a.map(x => (+x).toFixed(1)).join(" × ") + " mm";
  const info = el("div", { class: "enc-info" });
  if (s.collisions?.length) {
    info.append(el("div", { class: "enc-bad" }, el("b", {}, "Collisions found by FreeCAD"),
      el("ul", {}, s.collisions.map(c => el("li", {}, `${c.part} overlaps the ${c.with} by ${c.overlap_mm3} mm³`)))));
  }
  info.append(el("table", { class: "kv" }, el("tbody", {},
    row("Outside (with lid)", mm(s.outer_mm)), row("Inside", mm(s.inner_mm)),
    row("Board standoff", s.board_standoff_mm + " mm"), row("Board top to lid", s.board_top_to_lid_mm + " mm"),
    row("Tallest part", s.tallest_part), row("Holding the board", s.board_fixing), row("Lid", s.lid),
    row("Wall openings", s.openings?.length ? s.openings.map(x => `${x.for} (${x.wall} wall, ${x.width_mm} × ${x.height_mm} mm${x.shape === "round" ? ", round" : ""})`).join(", ") : "none"),
    row("Lid holes", s.lid_holes?.length ? s.lid_holes.map(x => `${x.for} ${x.size}`).join(", ") : "none"),
    row("Extras", s.extras?.length ? s.extras.join(", ") : null),
    row("Material", s.print ? `${s.print_volume_cm3} cm³, about ${s.print.grams} g of ${s.print.material}` : `${s.print_volume_cm3} cm³, about ${s.filament_g} g of PLA`),
    row("Printing", s.print ? `about ${fmtHours(s.print.hours)}, ${money(s.print.total)} (filament ${money(s.print.filament_cost)}, power ${money(s.print.power_cost)}`
      + (s.print.machine_cost ? `, machine ${money(s.print.machine_cost)}` : "") + ")" : null))));
  const notes = [...(s.notes || []), ...(s.freecad_notes || []), ...(s.warnings || [])];
  if (notes.length) info.append(el("ul", { class: "assume" }, notes.map(n => el("li", {}, n))));
  if (s.thermal) info.append(boxThermal(s.thermal));
  info.append(el("p", { class: "muted" }, "Print the base open side up and the lid flat side down, without supports. ",
    "PLA or PETG at 0.2 mm layers works well. Check the openings against your parts' datasheets before printing."));
  const side = el("div", { class: "quote-form" }, el("b", {}, "Change the enclosure"),
    el("p", { class: "muted" }, "Ask the designer in the chat, for example “screw the lid on”, “add vents” or “engrave BLINKER on the lid”."),
    el("button", { class: "btn", type: "button", onclick: () => openSpecDialog("enclosure", v.spec) }, "Edit enclosure JSON"),
    el("p", { class: "muted" }, "The FreeCAD model and macro open in FreeCAD for hand editing."));
  frag.append(card("Enclosure details", el("div", { class: "quote-grid" }, info, side)));
  return frag;
}

// how warm the board runs in its box (from boxheat, via the enclosure step)
function boxThermal(t) {
  const c = x => `${(+x).toFixed(0)} °C`;
  const box = el("div", { class: "box-heat" + (t.warnings.length ? " warm" : "") },
    el("h5", {}, "Heat in the box"),
    el("p", {}, `With the board's ${n3(t.power_mw)} mW inside, the air in the box settles at `, el("b", {}, c(t.air_c)),
      ` in a ${c(t.room_c)} room (${t.rise_k.toFixed(0)} °C warmer). The lid sits at ${c(t.surface_c.lid)}, the walls at ${c(t.surface_c.sides)}. `
      + `Vents: ${t.vents}; ${t.through_openings_pct}% of the heat leaves through openings, the rest through the ${t.material} walls.`
      + (t.with_vents_c < t.air_c - 1 ? ` Lid and side vents would bring the inside to ${c(t.with_vents_c)}.` : "")),
    t.parts.length ? table(["Part", "In the box", "Limit"], t.parts.slice(0, 4).map(x => [x.ref, c(x.temp_c), c(x.limit_c)])) : "",
    t.warnings.length ? el("ul", { class: "list-warn" }, findings(t.warnings, "heat", "warning")) : "",
    el("button", { class: "btn", type: "button", onclick: () => { S.follow = false; selectStep("sim", true); } }, "See it in the Sim Lab"));
  return box;
}

async function openHistory() {
  const list = $("#historyList"), cmp = $("#historyCompare"), btn = $("#historyCompareBtn");
  list.textContent = "Loading…"; cmp.innerHTML = ""; btn.disabled = true;
  $("#historyDialog").showModal();
  const data = await api(`/api/projects/${S.pid}/revisions`);
  const ticked = [];
  list.innerHTML = "";
  if (!data.revisions.length) { list.textContent = "No builds yet."; return; }
  for (const r of [...data.revisions].reverse()) {
    const box = el("input", { type: "checkbox" });
    box.addEventListener("change", () => {
      if (box.checked) { ticked.push(r.revision); if (ticked.length > 2) { const old = ticked.shift(); list.querySelector(`[data-rev="${old}"]`).checked = false; } }
      else ticked.splice(ticked.indexOf(r.revision), 1);
      btn.disabled = ticked.length !== 2;
    });
    box.dataset.rev = r.revision;
    const restore = el("button", { class: "btn small", type: "button" }, r.current ? "Rebuild" : "Restore");
    restore.addEventListener("click", async () => {
      if (!await ask(`Rebuild revision ${r.revision} as a new revision? Nothing is deleted.`, { ok: "Rebuild" })) return;
      $("#historyDialog").close();
      await api(`/api/projects/${S.pid}/revisions/${r.revision}/restore`, { method: "POST" });
    });
    const b = r.board || {};
    const status = r.ok === true ? el("span", { class: "tag ok" }, "built") : r.ok === false ? el("span", { class: "tag bad" }, r.stage || "failed") : "";
    list.append(el("div", { class: "rev" + (r.current ? " current" : "") },
      el("label", { class: "check" }, box),
      r.image_url ? el("img", { src: r.image_url, alt: "" }) : el("div", { class: "rev-noimg" }, "no render"),
      el("div", { class: "rev-main" },
        el("div", {}, el("b", {}, `Revision ${r.revision}`), r.current ? el("span", { class: "tag" }, "current") : "", status,
          r.edited_in_kicad ? el("span", { class: "tag warn", title: "Changed by hand in KiCad after it was built; the next revision kept the changes" }, "edited in KiCad") : "",
          r.kicad_edits ? el("span", { class: "tag", title: `Hand-placed: ${r.kicad_edits.hand_placed.join(", ") || "none"}. Hand-routed nets: ${r.kicad_edits.nets.join(", ") || "none"}.` },
            `keeps KiCad edits (${r.kicad_edits.hand_placed.length} parts, ${r.kicad_edits.nets.length} nets)`) : "",
          el("span", { class: "muted" }, " " + new Date(r.time * 1000).toLocaleString() + (r.by ? ` · ${r.by}` : ""))),
        el("div", { class: "muted" }, `${b.width_mm ?? "?"} × ${b.height_mm ?? "?"} mm, ${b.layers ?? "?"} layers, ${r.parts} parts, ${r.nets} nets` + (r.total != null ? ` · ${money(r.total)}` : "")),
        r.changes ? el("div", {}, r.changes) : "",
        r.errors?.length ? el("div", { class: "err" }, r.errors.join("; ")) : ""),
      restore));
  }
  btn.onclick = async () => {
    const [a, b2] = [...ticked].sort((x, y) => x - y);
    const d = await api(`/api/projects/${S.pid}/revisions/compare?a=${a}&b=${b2}`);
    const part = p => `${p.ref} ${p.value || ""} ${p.footprint ? "(" + p.footprint.split(":").pop() + ")" : ""}`;
    const fmt = v => v == null ? "–" : typeof v === "object" ? (v.x_mm != null ? `${v.x_mm}, ${v.y_mm} mm ${v.rotation || 0}° ${v.side || ""}` : JSON.stringify(v)) : String(v);
    const rows = [
      ...d.parts_added.map(p => ["Part added", part(p), ""]),
      ...d.parts_removed.map(p => ["Part removed", part(p), ""]),
      ...d.parts_changed.flatMap(c => Object.entries(c.changes).map(([k, [o, n]]) => [`${c.ref} ${k}`, fmt(o), fmt(n)])),
      ...d.nets_added.map(n => ["Net added", n.net, n.pins.join(" ")]),
      ...d.nets_removed.map(n => ["Net removed", n.net, n.pins.join(" ")]),
      ...d.nets_changed.map(n => [`Net ${n.net}`, n.removed.length ? "− " + n.removed.join(" ") : "", n.added.length ? "+ " + n.added.join(" ") : ""]),
      ...Object.entries(d.board).map(([k, [o, n]]) => [`Board ${k}`, fmt(o), fmt(n)]),
      ...Object.entries(d.rules).map(([k, [o, n]]) => [`Rule ${k}`, fmt(o), fmt(n)]),
    ];
    cmp.innerHTML = "";
    cmp.append(el("h5", {}, `Revision ${a} → revision ${b2}`),
      rows.length ? table(["What", `Rev ${a}`, `Rev ${b2}`], rows) : el("p", { class: "muted" }, "The two designs are the same."));
    cmp.scrollIntoView({ behavior: "smooth" });
  };
}

function openSpecDialog(mode, data) {
  S.specMode = mode;
  $("#specTitle").textContent = mode === "enclosure" ? "Enclosure JSON" : "Design JSON";
  $("#specHint").textContent = mode === "enclosure"
    ? "Edit the enclosure and rebuild it in FreeCAD without the AI. Walls are left, right, top and bottom as seen in the board view."
    : "Edit the design and rebuild it without the AI. The same checks run first.";
  $("#specText").value = JSON.stringify(data, null, 2);
  $("#specErr").textContent = "";
  $("#specDialog").showModal();
}

function zoomable(box, img) {
  let s = 1, x = 0, y = 0, drag = null;
  const apply = () => img.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  img.onload = () => {
    const w = box.clientWidth, h = box.clientHeight;
    s = Math.min(w / img.naturalWidth, h / img.naturalHeight) * 0.95 || 1;
    x = (w - img.naturalWidth * s) / 2; y = (h - img.naturalHeight * s) / 2; apply();
  };
  box.addEventListener("wheel", e => {
    e.preventDefault();
    const r = box.getBoundingClientRect(), z = wbZoom(), mx = (e.clientX - r.left) / z, my = (e.clientY - r.top) / z, k = Math.exp(-e.deltaY * 0.0015);
    x = mx - (mx - x) * k; y = my - (my - y) * k; s *= k; apply();
  }, { passive: false });
  box.addEventListener("pointerdown", e => { drag = [e.clientX, e.clientY]; box.setPointerCapture(e.pointerId); });
  box.addEventListener("pointerup", () => drag = null);
  box.addEventListener("pointermove", e => { if (!drag) return; const z = wbZoom(); x += (e.clientX - drag[0]) / z; y += (e.clientY - drag[1]) / z; drag = [e.clientX, e.clientY]; apply(); });
}

// ------------------------------------------------------------------ publish to GitHub
const bytes = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`;

async function openPublish() {
  const d = $("#publishDialog"), go = $("#pubGo");
  $("#pubErr").textContent = ""; $("#pubAccount").textContent = "Checking your GitHub account…";
  $("#pubDone").hidden = true; go.disabled = true;
  d.showModal();
  const [acct, pv] = await Promise.allSettled([api("/api/github"), api(`/api/projects/${S.pid}/publish`)]);
  const a = acct.value || { ok: false, error: acct.reason?.message };
  $("#pubAccount").textContent = a.ok ? `Publishing as ${a.login} on GitHub` + (a.source === "gh" ? " (signed in with the gh command)." : " (the token in Settings).") : a.error;
  if (pv.status === "rejected") { $("#pubErr").textContent = pv.reason.message; return; }
  const p = pv.value, done = p.published;
  $("#pubName").value = done ? done.repo.split("/")[1] : p.name;
  $("#pubDesc").value = p.description;
  $("#pubNameHint").hidden = !done;
  if (done) {
    $("#pubDone").hidden = false;
    $("#pubDone").replaceChildren("Revision ", String(done.revision), " is on GitHub at ",
      el("a", { href: done.url, target: "_blank", rel: "noopener" }, done.repo), done.private ? " (private), " : " (public), ", ago(done.published), ".");
  }
  const syncGo = () => {
    const same = done && $("#pubName").value.trim() === done.repo.split("/")[1];
    go.textContent = same ? `Publish revision ${S.project.revision ?? ""}` : "Create repository";
    $("#pubVis").hidden = same; $("#pubDesc").disabled = same;
  };
  $("#pubName").oninput = syncGo; syncGo();
  $("#pubFiles summary").textContent = `What goes in it: ${p.files.length} files, ${bytes(p.total)}`;
  $("#pubFiles ul").replaceChildren(...p.files.map(f => el("li", {}, el("code", {}, f.path), el("span", { class: "muted" }, bytes(f.size)))));
  $("#pubReadme pre").textContent = p.readme;
  go.disabled = !a.ok;
  go.onclick = async () => {
    const name = $("#pubName").value.trim();
    if (!/^[A-Za-z0-9._-]+$/.test(name)) { $("#pubErr").textContent = "Use letters, digits, '.', '-' and '_' in the name."; return; }
    const isPublic = !$("#pubVis").hidden && d.querySelector('[name="pubVis"]:checked').value === "public";
    if (isPublic && !await ask(`Make “${name}” public? Anyone will be able to see the design, its parts and your original request.`, { ok: "Publish publicly" })) return;
    $("#pubErr").textContent = "";
    go.disabled = true; const label = go.textContent; go.textContent = "Publishing…";
    try {
      const r = await api(`/api/projects/${S.pid}/publish`, { method: "POST", body: { name, description: $("#pubDesc").value, private: !isPublic } });
      d.close();
      S.project.github = r;
      toast(el("span", {}, "Published to ", el("a", { href: r.url, target: "_blank", rel: "noopener" }, r.repo), "."), "ok", 12000);
    } catch (e) { $("#pubErr").textContent = e.message; go.textContent = label; go.disabled = false; }
  };
}

// ------------------------------------------------------------------ settings
async function openSettings() {
  const cfg = await api("/api/config");
  const form = $("#settingsForm");
  for (const input of form.querySelectorAll("[name]")) {
    const v = input.name.split(".").reduce((o, k) => o?.[k], cfg);
    if (input.type === "checkbox") input.checked = !!v; else input.value = v ?? "";
  }
  syncShow();
  $("#localModels").hidden = true; $("#findLocalOut").textContent = "";
  $("#settings").showModal();
}

function syncShow() {
  const form = $("#settingsForm");
  for (const box of form.querySelectorAll("[data-show]")) {
    const [name, val] = box.dataset.show.split("=");
    const ctl = form.querySelector(`[name="${name}"]`);
    box.hidden = (ctl.type === "checkbox" ? String(ctl.checked) : ctl.value) !== val;
  }
}

async function saveSettings() {
  const form = $("#settingsForm"), patch = {};
  for (const input of form.querySelectorAll("[name]")) {
    const keys = input.name.split(".");
    let v = input.type === "checkbox" ? input.checked : input.value;
    if (input.type === "number") v = Number(v);
    const leaf = keys.pop();
    keys.reduce((o, k) => (o[k] ||= {}), patch)[leaf] = v;
  }
  await api("/api/config", { method: "POST", body: patch });
  $("#settings").close();
  await loadStatus(true);
}

// Search the computer running WholeBoard (or the other computers in its subnet) for model servers
// and offer each chat model.
async function findLocalModels(lan = false) {
  const form = $("#settingsForm"), out = $("#findLocalOut"), box = $("#localModels");
  const btn = lan ? $("#findLanBtn") : $("#findLocalBtn"), both = [$("#findLocalBtn"), $("#findLanBtn")];
  const field = n => form.querySelector(`[name="ai.${n}"]`);
  out.textContent = "";
  both.forEach(b => b.disabled = true);
  btn.classList.add("busy"); btn.setAttribute("aria-busy", "true");
  btn.replaceChildren(el("span", { class: "spinner" }), "Searching…");
  box.hidden = false;
  box.replaceChildren(el("div", { class: "lm searching", role: "status" }, el("span", { class: "spinner" }), lan
    ? "Checking every address in this computer's subnet for model servers… this takes a few seconds."
    : "Looking for Ollama, LM Studio, llama.cpp, Strata, vLLM, Jan and other model servers on the computer running WholeBoard…"));
  let r;
  try {
    // keep the spinner up long enough to be seen when every server answers at once
    [r] = await Promise.all([lan ? api("/api/ai/lan-models", { method: "POST" })
                                 : api("/api/ai/local-models", { method: "POST", body: { url: field("openai_base_url").value } }),
                             new Promise(ok => setTimeout(ok, 500))]);
  } catch (e) { box.hidden = true; out.textContent = "✗ " + e.message; return; }
  finally {
    both.forEach(b => b.disabled = false);
    btn.classList.remove("busy"); btn.removeAttribute("aria-busy");
    btn.textContent = lan ? "Search the LAN again" : "Search again";
  }
  box.innerHTML = "";
  box.hidden = !r.models.length;
  const nets = (r.networks || []).map(n => n.whole ? `${n.network} (the part of ${n.whole} around this computer)` : n.network).join(", ");
  if (lan && !r.networks.length) { out.textContent = "This computer has no address on a LAN (10.x, 172.16–31.x or 192.168.x), so there is nothing to search."; return; }
  if (!r.models.length) {
    out.textContent = lan
      ? `No model servers answered on ${nets}. Ollama, LM Studio and llama.cpp only listen on their own computer `
        + "unless told to serve the network: set OLLAMA_HOST=0.0.0.0 for Ollama, turn on Serve on Local Network in "
        + "LM Studio, or start llama.cpp or Strata with --host 0.0.0.0."
      : "No local models found. Start Ollama, LM Studio or llama.cpp on the computer running WholeBoard, "
        + "or type its Server URL below, then search again.";
    return;
  }
  const servers = new Set(r.models.map(m => m.base_url)).size;
  out.textContent = `Found ${r.models.length} model${r.models.length === 1 ? "" : "s"} on ${servers} server${servers === 1 ? "" : "s"}`
    + (lan ? ` in ${nets}.` : ".");
  const current = field("provider").value === "openai" ? [field("openai_base_url").value, field("openai_model").value] : [];
  for (const m of r.models) {
    const tools = m.tools === true ? el("span", { class: "chip ok", title: "The model supports tool calling" }, "tools")
      : m.tools === false ? el("span", { class: "chip warn", title: "WholeBoard needs tool calling; this model may not design boards" }, "no tools") : "";
    const row = el("div", { class: "lm" + (current[0] === m.base_url && current[1] === m.model ? " on" : "") },
      el("div", { class: "n" }, el("b", { title: m.model }, m.model), el("span", {}, [m.server, m.detail].filter(Boolean).join(" · "))),
      tools,
      el("button", { class: "btn", type: "button", onclick: () => {
        field("provider").value = "openai";
        field("openai_base_url").value = m.base_url;
        field("openai_model").value = m.model;
        field("openai_price_in").value = 0; field("openai_price_out").value = 0;   // local models cost nothing per token
        field("openai_context").value = 0;                                         // ask this server for its window
        const dl = $("#openaiModels"); dl.innerHTML = "";
        for (const x of r.models.filter(x => x.base_url === m.base_url)) dl.append(el("option", { value: x.model }));
        syncShow();
        box.querySelectorAll(".lm").forEach(x => x.classList.toggle("on", x === row));
        out.textContent = `Using ${m.model} on ${m.server}. Click Save, then Test connection.`;
      } }, "Use"));
    box.append(row);
  }
}

// ------------------------------------------------------------------ attention: tab title, icon, notifications
const ICON = (() => { const i = new Image(); i.src = "/static/icon.svg"; return i; })();
let unseen = null;          // "done" or "error" that happened while the page was in the background

// The tab's title and icon say what the open board needs: an answer, a running build, or a result.
function signal() {
  const st = S.pid ? S.project?.status : null;
  const mark = S.pending.size ? ["?", "#e0a23a"] : unseen === "error" ? ["!", "#ef6a63"] : unseen === "done" ? ["✓", "#37b37b"]
    : st === "running" ? ["…", "#6aa5f5"] : null;
  document.title = (mark ? `(${mark[0]}) ` : "") + (S.pid && S.title ? `${S.title} – ` : "") + "WholeBoard";
  const link = document.querySelector('link[rel="icon"]');
  if (!mark) { link.href = "/static/icon.svg"; return; }
  const draw = () => {
    const c = document.createElement("canvas"); c.width = c.height = 64;
    const g = c.getContext("2d");
    g.drawImage(ICON, 0, 0, 64, 64);
    g.beginPath(); g.arc(48, 48, 15, 0, Math.PI * 2); g.fillStyle = mark[1]; g.fill();
    g.lineWidth = 3; g.strokeStyle = "#fff"; g.stroke();
    link.href = c.toDataURL("image/png");
  };
  ICON.complete ? draw() : ICON.addEventListener("load", draw, { once: true });
}

const notifyOn = () => { try { return localStorage.getItem("wb-notify") === "1"; } catch (e) { return false; } };

// A desktop notification, only while the page is in the background and only if the user turned them on.
function notifyUser(title, body) {
  if (!document.hidden) return;
  if (/ready|error/i.test(title)) unseen = /error/i.test(title) ? "error" : "done";
  signal();
  if (!notifyOn() || !("Notification" in window) || Notification.permission !== "granted") return;
  const n = new Notification(title, { body: (body || "").slice(0, 180), icon: "/static/icon.svg", tag: "wholeboard-" + S.pid });
  n.onclick = () => { window.focus(); n.close(); };
}

document.addEventListener("visibilitychange", () => { if (!document.hidden && unseen) { unseen = null; signal(); } });

// ------------------------------------------------------------------ wiring
function init() {
  renderExamples();
  $("#homeLink").onclick = e => { e.preventDefault(); showHome(); };
  $("#newBtn").onclick = () => { showHome(); $("#prompt").focus(); };
  $("#settingsBtn").onclick = () => openSettings();
  if (window.wholeboardDesktop?.isDesktop) {
    const srvBtn = el("button", { class: "btn ghost", type: "button", title: "Switch between local and remote WholeBoard servers" }, "⇄ Server");
    srvBtn.onclick = () => window.wholeboardDesktop.openConnectDialog();
    $("#settingsBtn")?.before(srvBtn);
  }
  $("#tourBtn").onclick = () => startTour();
  document.querySelectorAll("[data-claude-code]").forEach(b => b.onclick = () => openClaudeCode());
  $("#saveSettings").onclick = () => saveSettings();
  $("#settingsForm").querySelector('[name="ai.provider"]').onchange = syncShow;
  document.querySelectorAll("#settingsTabs button").forEach(b => b.onclick = () => {
    document.querySelectorAll("#settingsTabs button").forEach(x => x.classList.toggle("on", x === b));
    document.querySelectorAll("#settingsForm .tab").forEach(t => t.hidden = t.dataset.tab !== b.dataset.tab);
  });
  $("#aiTestBtn").onclick = async () => {
    const out = $("#aiTestOut");
    out.textContent = "Saving and testing…";
    await saveSettings().catch(() => {});
    $("#settings").showModal();
    const r = await api("/api/ai/test", { method: "POST" });
    out.textContent = r.ok ? `✓ ${r.model} replied: ${r.reply}` : `✗ ${r.error}`;
  };
  document.querySelectorAll("[data-preset]").forEach(b => b.onclick = () => {
    const form = $("#settingsForm");
    form.querySelector('[name="ai.provider"]').value = "openai";
    form.querySelector('[name="ai.openai_base_url"]').value = b.dataset.preset;
    form.querySelector('[name="ai.openai_model"]').value = "";
    $("#openaiModels").innerHTML = "";
    syncShow();
    $("#modelsOut").textContent = b.dataset.preset.startsWith("https://")
      ? `Paste your ${b.textContent} API key, click Save, then List models.`
      : `Start ${b.textContent} on this computer, click Save, then List models.`;
  });
  $("#findLocalBtn").onclick = () => findLocalModels();
  $("#findLanBtn").onclick = () => findLocalModels(true);
  document.querySelectorAll("[data-list-models]").forEach(b => b.onclick = async () => {
    const out = $("#modelsOut");
    out.textContent = "Saving and asking the provider for its models…";
    b.disabled = true;
    try {
      await saveSettings().catch(() => {});
      $("#settings").showModal();
      const r = await api("/api/ai/models", { method: "POST" });
      if (!r.ok) { out.textContent = "✗ " + r.error; return; }
      const dl = document.getElementById(b.dataset.listModels);
      dl.innerHTML = "";
      for (const id of r.models) dl.append(el("option", { value: id }));
      out.textContent = `✓ ${r.models.length} models available. Click the Model box to pick one, then Save.`;
      const input = b.previousElementSibling;
      input.value = ""; input.focus();
    } finally { b.disabled = false; }
  });
  $("#freecadFetch").onclick = async () => {
    const out = $("#libOut"), b = $("#freecadFetch");
    out.textContent = "Downloading FreeCAD… this is about 800 MB and can take a while.";
    b.disabled = true;
    try {
      const r = await api("/api/tools/freecad/fetch", { method: "POST" });
      out.textContent = r.log.join("\n") + (r.ok ? `\nDone: ${r.freecad}` : "\nFailed.");
      loadStatus(true);
    } catch (e) { out.textContent = e.message; } finally { b.disabled = false; }
  };
  $("#ngspiceFetch").onclick = async () => {
    const out = $("#libOut"), b = $("#ngspiceFetch");
    out.textContent = "Installing ngspice…";
    b.disabled = true;
    try {
      const r = await api("/api/tools/ngspice/fetch", { method: "POST" });
      out.textContent = r.log.join("\n") + (r.ok ? "\nDone." : "");
      loadStatus(true);
    } catch (e) { out.textContent = e.message; } finally { b.disabled = false; }
  };
  document.querySelectorAll("[data-fetch]").forEach(b => b.onclick = async () => {
    const out = $("#libOut");
    out.textContent = "Working… this can take a few minutes.";
    b.disabled = true;
    try {
      const r = await api("/api/libs/fetch", { method: "POST", body: { source: b.dataset.fetch } });
      out.textContent = r.log.join("\n") + (r.ok ? `\nDone: ${r.status.footprints} footprints.` : "\nFailed.");
      loadStatus(true);
    } catch (e) { out.textContent = e.message; } finally { b.disabled = false; }
  });

  const promptImages = [];
  const renderPromptThumbs = () => {
    const box = $("#promptThumbs");
    if (!box) return;
    box.innerHTML = "";
    box.hidden = !promptImages.length;
    promptImages.forEach((im, idx) => {
      const rm = el("button", { type: "button", class: "btn", title: "Remove image", onclick: () => { promptImages.splice(idx, 1); renderPromptThumbs(); } }, "×");
      box.append(el("span", { class: "tag" }, `📎 ${im.name} `, rm));
    });
  };
  const addImageFiles = async files => {
    for (const f of files) {
      if (!/^image\/(png|jpeg|webp)$/i.test(f.type)) continue;
      const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
      const b64 = String(dataUrl).split(",")[1] || "";
      if (b64) promptImages.push({ name: f.name || "pasted.png", media_type: f.type, data: b64 });
    }
    renderPromptThumbs();
  };
  $("#promptImages")?.addEventListener("change", async e => {
    await addImageFiles([...e.target.files]);
    e.target.value = "";
  });
  $("#prompt")?.addEventListener("paste", async e => {
    const imgs = [...(e.clipboardData?.files || [])].filter(f => /^image\/(png|jpeg|webp)$/i.test(f.type));
    if (imgs.length) await addImageFiles(imgs);
  });
  $("#promptForm").addEventListener("submit", async e => {
    e.preventDefault();
    const prompt = $("#prompt").value.trim();
    if (!prompt && !promptImages.length) return;
    if (!S.status.ai.ready && !await ask("The AI is not configured yet, so nothing will design the board. Start anyway?", { ok: "Start anyway" })) return;
    const p = await api("/api/projects", { method: "POST", body: { prompt, images: promptImages.slice() } });
    $("#prompt").value = "";
    promptImages.length = 0; renderPromptThumbs();
    openProject(p.id);
  });
  $("#importFile").addEventListener("change", async e => {
    const picked = [...e.target.files];
    e.target.value = "";
    if (!picked.length) return;
    let ai = S.status.ai.ready;
    if (!ai && !await ask("The AI is not configured, so the imported design will be built as it is. Continue?", { ok: "Import" })) return;
    const read = f => new Promise((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok({ name: f.name, data: String(r.result).split(",", 2)[1] || "" });
      r.onerror = () => bad(r.error);
      r.readAsDataURL(f);
    });
    try {
      const files = await Promise.all(picked.map(read));
      const p = await api("/api/import", { method: "POST", body: { files, ai } });
      openProject(p.id);
    } catch (err) { toast("Import failed: " + err.message, "error"); }
  });
  $("#chatForm").addEventListener("submit", async e => {
    e.preventDefault();
    const text = $("#chatInput").value.trim();
    if (!text || !S.pid) return;
    $("#chatInput").value = "";
    await api(`/api/projects/${S.pid}/message`, { method: "POST", body: { text } });
  });
  $("#chatInput").addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chatForm").requestSubmit(); }
  });
  const netState = () => {
    const a = S.status?.auth || {};
    $("#netState").textContent = (a.enabled ? "A password is set." : "No password: anyone who can reach this computer can use WholeBoard.")
      + (a.local ? "" : " Only the computer running WholeBoard can change it.");
    for (const id of ["#netSet", "#netClear", "#netPassword"]) $(id).disabled = !a.local;
  };
  $("#settingsTabs").addEventListener("click", e => { if (e.target.dataset.tab === "net") netState(); });
  $("#settingsTabs").addEventListener("click", async e => {
    if (e.target.dataset.tab !== "github") return;
    $("#ghState").textContent = "Checking…";
    const a = await api("/api/github").catch(err => ({ ok: false, error: err.message }));
    $("#ghState").textContent = a.ok ? `Signed in as ${a.login}` + (a.source === "gh" ? " through the gh command." : " with the token below.") : a.error;
  });
  const setPw = async password => {
    try {
      const r = await api("/api/auth/password", { method: "POST", body: { password } });
      S.status.auth.enabled = r.enabled; $("#netPassword").value = "";
      $("#netMsg").textContent = r.enabled ? "Password set. Other computers must log in." : "Password removed.";
      netState();
    } catch (err) { $("#netMsg").textContent = err.message; }
  };
  $("#netSet").onclick = () => { const v = $("#netPassword").value; if (v.length < 6) { $("#netMsg").textContent = "Use at least 6 characters."; return; } setPw(v); };
  $("#netClear").onclick = async () => { if (await ask("Remove the password? Anyone on the network can then use WholeBoard.", { ok: "Remove", danger: true })) setPw(""); };
  $("#historyBtn").onclick = () => openHistory().catch(e => { $("#historyList").textContent = e.message; });
  $("#wsTitle").addEventListener("dblclick", startRename);
  $("#renameBtn").onclick = startRename;
  $("#boardSearch").addEventListener("input", renderProjects);
  $("#stepper").addEventListener("keydown", e => {
    const map = { ArrowRight: [1], ArrowLeft: [-1], Home: [0, 0], End: [0, allSteps().length - 1] };
    if (!map[e.key]) return;
    e.preventDefault();
    moveStep(...map[e.key]);
  });

  // the "⋯" menu: board outline, design JSON, folder, delete
  const menu = $("#moreMenu"), more = $("#moreBtn");
  const closeMenu = () => { menu.hidden = true; more.setAttribute("aria-expanded", "false"); };
  more.onclick = e => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    more.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) menu.querySelector("button:not([hidden])").focus();
  };
  menu.addEventListener("click", closeMenu);
  menu.addEventListener("keydown", e => {
    const items = [...menu.querySelectorAll("button:not([hidden])")], i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === "Escape") { e.preventDefault(); closeMenu(); more.focus(); }
  });
  document.addEventListener("click", e => {
    if (!menu.hidden && !menu.contains(e.target)) closeMenu();
    const pop = $("#statusPop");
    if (pop && !pop.hidden && !pop.contains(e.target)) { pop.hidden = true; $(".chip.summary")?.setAttribute("aria-expanded", "false"); }
    if (document.body.classList.contains("boards-open") && !e.target.closest("#sidebar, #boardsToggle")) toggleBoards(false);
  });

  // the boards drawer on narrow screens
  const toggleBoards = open => {
    document.body.classList.toggle("boards-open", open);
    $("#boardsToggle").setAttribute("aria-expanded", String(open));
    if (open) ($("#boardSearch").hidden ? $("#projectList li[tabindex]") : $("#boardSearch"))?.focus();
  };
  $("#boardsToggle").onclick = () => toggleBoards(!document.body.classList.contains("boards-open"));

  // hide or show the chat, remembered in this browser
  const setChat = hidden => {
    $(".ws-body").classList.toggle("chat-hidden", hidden);
    $("#chatToggle").textContent = hidden ? "Show chat" : "Hide chat";
    $("#chatToggle").setAttribute("aria-pressed", String(hidden));
    try { localStorage.setItem("wb-chat-hidden", hidden ? "1" : ""); } catch (e) { /* storage blocked */ }
  };
  try { setChat(localStorage.getItem("wb-chat-hidden") === "1"); } catch (e) { setChat(false); }
  $("#chatToggle").onclick = () => setChat(!$(".ws-body").classList.contains("chat-hidden"));
  try { setLive(localStorage.getItem("wb-live") === "1"); } catch (e) { setLive(false); }
  $("#liveToggle").onclick = () => setLive($("#live").hidden);

  // desktop notifications (Settings › Appearance)
  const nt = $("#notifyToggle");
  const canNotify = "Notification" in window && window.isSecureContext;
  nt.checked = canNotify && notifyOn() && Notification.permission === "granted";
  nt.disabled = !canNotify;
  if (!canNotify) $("#notifyHint").textContent = "The tab's title and icon always change. Desktop notifications need WholeBoard opened as http://localhost on this computer.";
  nt.onchange = async () => {
    let on = nt.checked;
    if (on && Notification.permission !== "granted") on = (await Notification.requestPermission()) === "granted";
    nt.checked = on;
    try { localStorage.setItem("wb-notify", on ? "1" : ""); } catch (e) { /* storage blocked */ }
    if (nt.checked !== on || (!on && Notification.permission === "denied")) $("#notifyHint").textContent = "The browser blocked notifications for this page; allow them in its site settings.";
  };

  // keyboard shortcuts (press ? for the list)
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      if (!menu.hidden) { closeMenu(); more.focus(); }
      if (document.body.classList.contains("boards-open")) toggleBoards(false);
      return;
    }
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest("input, textarea, select, [contenteditable='true']") || document.querySelector("dialog[open]")) return;
    const k = e.key;
    if (k === "?") $("#keysDialog").showModal();
    else if (k === "/") { if (S.pid) { setChat(false); $("#chatInput").focus(); } else $("#prompt").focus(); }
    else if ((k === "ArrowRight" || k === "ArrowLeft") && S.pid) moveStep(k === "ArrowRight" ? 1 : -1);
    else if ((k === "s" || k === "S") && S.pid) { goStep("summary"); $("#step-summary").focus(); }
    else if ((k === "c" || k === "C") && S.pid) setChat(!$(".ws-body").classList.contains("chat-hidden"));
    else if ((k === "l" || k === "L") && S.pid) setLive($("#live").hidden);
    else if (k === "b" || k === "B") { if (innerWidth / wbZoom() <= 1000) toggleBoards(true); else { $("#boardSearch").hidden = false; $("#boardSearch").focus(); } }
    else if (k === "n" || k === "N") $("#newBtn").click();
    else return;
    e.preventDefault();
  });
  $("#outlineBtn").onclick = () => $("#outlineFile").click();
  $("#outlineFile").onchange = async ev => {
    const file = ev.target.files[0]; ev.target.value = "";
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    try { await api(`/api/projects/${S.pid}/outline`, { method: "POST", body: { name: file.name, data: btoa(bin) } }); }
    catch (e) { toast(e.message, "error"); }
  };
  $("#clearListBtn").onclick = async () => {
    if (!await ask("Clear the boards list? The boards and their files stay on disk, and you can show them again.", { ok: "Clear the list" })) return;
    await api("/api/projects/clear", { method: "POST", body: {} });
    loadProjects();
  };
  $("#restoreListBtn").onclick = async () => { await api("/api/projects/clear", { method: "POST", body: { restore: true } }); loadProjects(); };
  $("#stopBtn").onclick = () => api(`/api/projects/${S.pid}/cancel`, { method: "POST" });
  $("#deleteBtn").onclick = async () => {
    if (!await ask(`Delete “${$("#wsTitle").textContent}” and all its files? This cannot be undone.`, { ok: "Delete", danger: true })) return;
    try { await api(`/api/projects/${S.pid}`, { method: "DELETE" }); showHome(); toast("Board deleted.", "ok"); }
    catch (e) { toast(e.message, "error"); }
  };
  $("#publishBtn").onclick = () => openPublish();
  $("#folderBtn").onclick = async () => {
    const r = await api(`/api/projects/${S.pid}/open-folder`, { method: "POST" });
    if (!r.ok) toast("The board's folder is " + r.folder);
  };
  $("#editSpecBtn").onclick = async () => {
    const data = await api(`/api/projects/${S.pid}`);
    if (!data.state.spec) { toast("There is no design yet."); return; }
    openSpecDialog("design", data.state.spec);
  };
  $("#specSave").onclick = async () => {
    let spec;
    try { spec = JSON.parse($("#specText").value); } catch (e) { $("#specErr").textContent = "Not valid JSON: " + e.message; return; }
    try {
      const what = S.specMode === "enclosure" ? "enclosure" : "spec";
      $("#specDialog").close();
      const r = await api(`/api/projects/${S.pid}/${what}`, { method: "PUT", body: spec });
      if (what === "enclosure" && r.errors?.length) { $("#specErr").textContent = r.errors.join("\n"); $("#specDialog").showModal(); }
    } catch (e) { $("#specErr").textContent = e.message; }
  };

  loadStatus().then(() => {
    const pid = location.hash.slice(1);
    loadProjects();
    if (pid) openProject(pid).catch(() => showHome());
  });
  // a pasted or bookmarked board link, or the browser's back button
  window.addEventListener("hashchange", () => {
    const pid = location.hash.slice(1);
    if (pid && pid !== S.pid) openProject(pid).catch(() => showHome());
    else if (!pid && S.pid) showHome();
  });
}

init();

// ---- colour themes
(function themes() {
  const sel = document.getElementById("themeSelect");
  let cur = "auto";
  try { cur = localStorage.getItem("wb-theme") || "auto"; } catch (e) { /* storage blocked */ }
  if (![...sel.options].some(o => o.value === cur)) cur = "auto";
  const apply = t => {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("wb-theme", t); } catch (e) { /* storage blocked */ }
    window.dispatchEvent(new Event("wb-theme"));
  };
  sel.value = cur;
  apply(cur);
  sel.addEventListener("change", () => apply(sel.value));
})();

// ---- zoom the whole interface
(function zoom() {
  const steps = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
  const label = $("#zoomReset");
  const apply = z => {
    document.documentElement.style.zoom = z === 1 ? "" : z;
    label.textContent = Math.round(z * 100) + "%";
    $("#zoomOut").disabled = z <= steps[0]; $("#zoomIn").disabled = z >= steps[steps.length - 1];
    try { localStorage.setItem("wb-zoom", z); } catch (e) { /* storage blocked */ }
    window.dispatchEvent(new Event("wb-zoom"));   // canvases re-size their backing stores
    window.dispatchEvent(new Event("resize"));    // and the tour re-places its spotlight
  };
  const step = dir => {
    const z = wbZoom();
    apply(dir > 0 ? (steps.find(s => s > z + 1e-3) ?? z) : ([...steps].reverse().find(s => s < z - 1e-3) ?? z));
  };
  $("#zoomIn").onclick = () => step(1);
  $("#zoomOut").onclick = () => step(-1);
  label.onclick = () => apply(1);
  // Ctrl+Alt with + / - / 0, so the browser's own zoom keys still work
  window.addEventListener("keydown", e => {
    if (!e.ctrlKey || !e.altKey) return;
    if (e.key === "=" || e.key === "+") step(1);
    else if (e.key === "-") step(-1);
    else if (e.key === "0") apply(1);
    else return;
    e.preventDefault();
  });
  apply(wbZoom());
})();

// ---- drag handles that resize the prompt and message boxes
(function resizers() {
  for (const grip of document.querySelectorAll(".resize-grip")) {
    const ta = document.getElementById(grip.dataset.for), key = ta.dataset.resize, up = grip.hasAttribute("data-up");
    try { const h = parseFloat(localStorage.getItem(key)); if (h > 0) ta.style.height = h + "px"; } catch (e) { /* storage blocked */ }
    let start = null;
    grip.addEventListener("pointerdown", e => {
      start = [e.clientY, ta.getBoundingClientRect().height / wbZoom()];
      grip.setPointerCapture(e.pointerId); grip.classList.add("drag"); e.preventDefault();
    });
    grip.addEventListener("pointermove", e => {
      if (!start) return;
      const dy = (e.clientY - start[0]) / wbZoom();
      const max = window.innerHeight / wbZoom() * 0.7;
      ta.style.height = Math.max(36, Math.min(max, start[1] + (up ? -dy : dy))) + "px";
    });
    const end = () => {
      if (!start) return;
      start = null; grip.classList.remove("drag");
      try { localStorage.setItem(key, parseFloat(ta.style.height)); } catch (e) { /* storage blocked */ }
    };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("dblclick", () => { ta.style.height = ""; try { localStorage.removeItem(key); } catch (e) { /* storage blocked */ } });
  }
})();

// ---- the divider between the chat and the build: drag, arrow keys, double-click to reset
(function split() {
  const grip = $("#splitGrip"), pane = $("#chatPane"), body = $(".ws-body");
  const set = w => document.documentElement.style.setProperty("--chat-w", Math.round(w) + "px");
  const save = () => { try { localStorage.setItem("wb-chat-w", parseFloat(getComputedStyle(pane).width)); } catch (e) { /* storage blocked */ } };
  const clamp = w => Math.max(300, Math.min(body.clientWidth * 0.7, w));
  try { const w = parseFloat(localStorage.getItem("wb-chat-w")); if (w > 0) set(w); } catch (e) { /* storage blocked */ }
  let start = null;
  grip.addEventListener("pointerdown", e => {
    start = [e.clientX, pane.getBoundingClientRect().width / wbZoom()];
    grip.setPointerCapture(e.pointerId); grip.classList.add("drag"); e.preventDefault();
  });
  grip.addEventListener("pointermove", e => { if (start) set(clamp(start[1] + (e.clientX - start[0]) / wbZoom())); });
  const end = () => { if (!start) return; start = null; grip.classList.remove("drag"); save(); };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
  grip.addEventListener("keydown", e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    set(clamp(pane.getBoundingClientRect().width / wbZoom() + (e.key === "ArrowRight" ? 24 : -24))); save();
  });
  grip.addEventListener("dblclick", () => {
    document.documentElement.style.removeProperty("--chat-w");
    try { localStorage.removeItem("wb-chat-w"); } catch (e) { /* storage blocked */ }
  });
})();
