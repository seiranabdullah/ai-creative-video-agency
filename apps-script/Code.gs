/**
 * AI Creative & Video Marketing Agency — Google Apps Script backend
 * ------------------------------------------------------------------
 * One web app for two front-ends:
 *   1. the campaign site  (index.html)  -> actions: log, email, start, gemini, GET status
 *   2. the Boss Command Center (boss/)  -> actions: login, data, createTask, updateTask, deleteTask,
 *      workNow, chat, chatHistory, sendReport
 *
 * Google Sheet tabs (created by setup()):
 *   Task Ledger : Task ID | Timestamp | Assigned By | Agent Name | Task Description | Priority |
 *                 Status | Output / Result Link | Completion Time | Deadline | Title | Started |
 *                 Completed At | Blocked Reason
 *   Outputs     : Task ID | Agent | Output (the full work of the employee)
 *   Leads       : Timestamp | Task ID | Name | Company | Source | Status | Notes
 *   Posts       : Timestamp | Task ID | Platform | Title | Status | Link
 *   Chat        : Timestamp | Thread | From | Message
 *   Ledger      : the run log of the campaign site (Timestamp | Agent Name | Task Performed | Output Status)
 *
 * Script Properties (Project Settings > Script Properties) — never in the code or on GitHub:
 *   GEMINI_API_KEY  : your Gemini key
 *   BOSS_USER       : login name for the dashboard   (setup() sets "boss" if empty)
 *   BOSS_PASSWORD   : login password                 (setup() sets "Boss2026" if empty)    
 *   REPORT_EMAIL    : where the daily report goes     (default: the owner's Gmail)
 *   DASHBOARD_URL   : public URL of boss/ (for "Output / Result Link")
 *
 * Triggers (setup() creates them):
 *   processQueue  every 1 minute  -> employees pick up Queued tasks and work on them
 *   dailyReport   every day 08:00 -> scannable status bulletin by email
 */

// ---------------------------------------------------------------- settings
const TZ = Session.getScriptTimeZone();
const REPORT_HOUR = 8;
const DAILY_RUN_LIMIT = 20;      // live campaign runs per day (campaign site)
const DAILY_CALL_LIMIT = 400;    // all Gemini calls per day (safety)
const RUN_TTL = 1800;            // seconds a campaign run token lives
const TOKEN_TTL = 21600;         // 6 hours Boss session
const MODELS = ["gemini-flash-lite-latest", "gemini-2.5-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-2.0-flash-lite", "gemini-2.0-flash"];
const DEFAULT_DASHBOARD = "https://seiranabdullah.github.io/ai-creative-video-agency/boss/";
const SHEET_ID = "1kQIthVf84eAV-QY9xxGR8ejcgewBRdvRsMU3WhxDb8o"; // the agency Google Sheet (used when the script is not opened from the Sheet)

const CLIENT = {
  brand: "NovaBrew Coffee",
  product: "NovaBrew Cold Brew, a ready-to-drink cold coffee in a can",
  audience: "students and young professionals aged 18-30 in Europe",
  goal: "launch the cold brew with short videos: 5,000 new followers and 200,000 views on Instagram and TikTok in 4 weeks",
  tone: "energetic, friendly, simple English",
  rules: ["Always write the brand name as NovaBrew", "No health claims", "Videos are 15-30 seconds with a hook in the first 2 seconds"],
  platforms: ["TikTok", "Instagram Reels", "YouTube Shorts", "LinkedIn"]
};

const EMPLOYEES = [
  { id: "project-manager", name: "Project Manager", title: "Chief of Staff", kpi: "tasks tracked and reports sent",
    role: "You lead the agency. You plan work, check the other 7 employees, write status summaries and reports for the Boss." },
  { id: "market-researcher", name: "Market Researcher", title: "Lead Researcher", kpi: "research briefs delivered",
    role: "You research the market, trends, competitors and the target audience, and write short research briefs with clear findings." },
  { id: "marketing-coordinator", name: "Marketing Coordinator", title: "Campaign Planner", kpi: "campaign plans delivered",
    role: "You turn research into campaign plans: content calendar, budget split, timeline and goals." },
  { id: "copywriter", name: "Copywriter", title: "Content Writer", kpi: "scripts and copies written",
    role: "You write video scripts, captions, hooks, LinkedIn posts and ad copy in the brand voice." },
  { id: "graphic-designer", name: "Graphic Designer", title: "Visual Designer", kpi: "design briefs delivered",
    role: "You create visual direction: thumbnails, colour use, layout ideas and design briefs for the brand." },
  { id: "video-editor", name: "Video Editor", title: "Video Producer", kpi: "storyboards and edit plans delivered",
    role: "You plan short videos: storyboards, shot lists, timing, music and edit notes for 15-30 second videos." },
  { id: "social-media-manager", name: "Social Media Manager", title: "Publishing Lead", kpi: "posts published",
    role: "You publish posts to the content calendar on TikTok, Instagram Reels, YouTube Shorts and LinkedIn, with time and caption." },
  { id: "sales-partnerships-manager", name: "Sales & Partnerships Manager", title: "Outbound Strategist", kpi: "leads generated",
    role: "You find partners and leads: creators, cafés, student unions and shops, and add each lead with name, company, source and status." }
];
const EMP = Object.fromEntries(EMPLOYEES.map((e) => [e.id, e]));
const STATUSES = ["Queued", "In Progress", "Blocked", "Completed"];
const PRIORITIES = ["Low", "Medium", "High", "Urgent"];

const TABS = {
  tasks: ["Task ID", "Timestamp", "Assigned By", "Agent Name", "Task Description", "Priority", "Status", "Output / Result Link", "Completion Time", "Deadline", "Title", "Started", "Completed At", "Blocked Reason"],
  outputs: ["Task ID", "Agent", "Output"],
  leads: ["Timestamp", "Task ID", "Name", "Company", "Source", "Status", "Notes"],
  posts: ["Timestamp", "Task ID", "Platform", "Title", "Status", "Link"],
  chat: ["Timestamp", "Thread", "From", "Message"],
  ledger: ["Timestamp", "Agent Name", "Task Performed", "Output Status"]
};
const TAB_NAMES = { tasks: "Task Ledger", outputs: "Outputs", leads: "Leads", posts: "Posts", chat: "Chat", ledger: "Ledger" };

// ---------------------------------------------------------------- setup
function setup() {
  Object.keys(TABS).forEach((k) => sheet_(k));
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty("BOSS_USER")) p.setProperty("BOSS_USER", "boss");
  if (!p.getProperty("BOSS_PASSWORD")) p.setProperty("BOSS_PASSWORD", "Boss2026");
  if (!p.getProperty("DASHBOARD_URL")) p.setProperty("DASHBOARD_URL", DEFAULT_DASHBOARD);
  ScriptApp.getProjectTriggers()
    .filter((t) => ["dailyReport", "processQueue"].indexOf(t.getHandlerFunction()) >= 0)
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("processQueue").timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger("dailyReport").timeBased().everyDays(1).atHour(REPORT_HOUR).create();
  return "Setup done. Tabs ready, employees work every minute, daily report at " + REPORT_HOUR + ":00. Login: " +
    p.getProperty("BOSS_USER") + " / " + p.getProperty("BOSS_PASSWORD");
}

function testEmail() {
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "AI agency bridge test", "The Apps Script bridge can send email.");
}

function testGemini() {
  const r = gemini_("Say OK in one word.", false);
  return "Gemini works with " + r.model + ": " + r.text;
}

// ---------------------------------------------------------------- web app
function doGet() {
  const used = counter_("runs_team");
  return json_({ ok: true, message: "AI agency bridge is running.", service: "AI Creative & Video Marketing Agency", aiReady: !!geminiKey_(), runLimit: DAILY_RUN_LIMIT, runsLeft: Math.max(0, DAILY_RUN_LIMIT - used), boss: true });
}

function doPost(e) {
  let req = {};
  try { req = JSON.parse((e && e.postData && e.postData.contents) || "{}"); } catch (err) { return json_({ ok: false, error: "Bad request" }); }
  try {
    switch (req.action) {
      // ---- campaign site (unchanged protocol)
      case "log": return json_(actLog_(req));
      case "email": return json_(actEmail_(req));
      case "start": return json_(actStart_(req));
      case "gemini": return json_(actGemini_(req));
      // ---- Boss Command Center
      case "login": return json_(actLogin_(req));
      case "data": auth_(req); return json_(actData_());
      case "createTask": auth_(req); return json_(actCreateTask_(req.task || {}, "Boss (dashboard)"));
      case "updateTask": auth_(req); return json_(actUpdateTask_(req));
      case "deleteTask": auth_(req); return json_(actDeleteTask_(req));
      case "workNow": auth_(req); return json_(actWorkNow_(req));
      case "chat": auth_(req); return json_(actChat_(req));
      case "chatHistory": auth_(req); return json_({ ok: true, messages: chatHistory_(req.thread || "project-manager") });
      case "sendReport": auth_(req); return json_({ ok: true, sent: dailyReport(true) });
      default: return json_({ ok: false, error: "Unknown action" });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

// ---------------------------------------------------------------- campaign site actions
function actLog_(req) {
  const rows = (req.rows || []).slice(0, 20).filter((r) => r && r.length >= 4).map((r) => [r[0], r[1], r[2], r[3]].map((v) => String(v == null ? "" : v).slice(0, 300)));
  if (!rows.length) return { ok: true, added: 0 };
  const sh = sheet_("ledger");
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
  // mirror campaign steps into the official Task Ledger as completed work
  rows.forEach((r) => {
    const agent = EMPLOYEES.find((x) => x.name.toLowerCase() === String(r[1]).toLowerCase());
    if (!agent) return;
    const st = /fail/i.test(r[3]) ? "Blocked" : "Completed";
    appendTask_({ by: "Campaign run (site)", agent: agent.id, title: String(r[2]).slice(0, 80), description: String(r[2]), priority: "Medium", status: st, completedAt: st === "Completed" ? new Date() : "", started: new Date(), reason: st === "Blocked" ? String(r[3]) : "" });
  });
  return { ok: true, added: rows.length };
}

function actEmail_(req) {
  const owner = Session.getEffectiveUser().getEmail();
  const to = String(req.to || owner).trim();
  // emails to other addresses only during a live run from the website (one email per run)
  if (to.toLowerCase() !== String(owner).toLowerCase()) {
    const c = CacheService.getScriptCache(), k = "run_" + String(req.runId || "").slice(0, 64);
    const run = req.runId ? c.get(k) : null;
    if (!run) return { ok: false, error: "This email needs a live run from the website." };
    if (c.get(k + "_mailed")) return { ok: false, error: "This run already sent its email." };
    c.put(k + "_mailed", "1", RUN_TTL);
  }
  MailApp.sendEmail({ to: to, subject: String(req.subject || "Daily Status Bulletin").slice(0, 200), htmlBody: req.html || "", body: req.text || "" });
  return { ok: true, sent: to };
}

function actStart_(req) {
  if (!geminiKey_()) return { ok: false, error: "The Gemini key is not set in the Apps Script (Script Properties: GEMINI_API_KEY)." };
  const kind = req.kind === "review" ? "review" : "team";
  if (counter_("runs_" + kind) >= DAILY_RUN_LIMIT) return { ok: false, error: "The daily limit of " + DAILY_RUN_LIMIT + " live runs is reached. Please try again tomorrow." };
  bump_("runs_" + kind);
  const runId = Utilities.getUuid();
  CacheService.getScriptCache().put("run_" + runId, kind, RUN_TTL);
  const left = Math.max(0, DAILY_RUN_LIMIT - counter_("runs_" + kind));
  return { ok: true, runId: runId, left: left, runsLeft: left };
}

function actGemini_(req) {
  if (!req.runId || !CacheService.getScriptCache().get("run_" + req.runId)) return { ok: false, error: "This live run expired. Please start a new run." };
  const r = gemini_(String(req.prompt || ""), !!req.json);
  return { ok: true, text: r.text, model: r.model };
}

// ---------------------------------------------------------------- auth
function actLogin_(req) {
  const p = PropertiesService.getScriptProperties();
  const u = String(req.user || "").trim().toLowerCase(), pw = String(req.password || "");
  Utilities.sleep(400); // slow down guessing
  if (!u || u !== String(p.getProperty("BOSS_USER") || "boss").toLowerCase() || pw !== String(p.getProperty("BOSS_PASSWORD") || "")) {
    return { ok: false, error: "Wrong login or password." };
  }
  const token = Utilities.getUuid() + Utilities.getUuid();
  CacheService.getScriptCache().put("tok_" + token, "boss", TOKEN_TTL);
  return { ok: true, token: token, name: "Boss", ttl: TOKEN_TTL };
}

function auth_(req) {
  if (!req.token || !CacheService.getScriptCache().get("tok_" + req.token)) throw new Error("AUTH: Please log in again.");
}

// ---------------------------------------------------------------- data
function actData_() {
  return { ok: true, now: new Date().toISOString(), tz: TZ, employees: EMPLOYEES.map(({ id, name, title, kpi }) => ({ id, name, title, kpi })), tasks: readTasks_(), leads: readRows_("leads"), posts: readRows_("posts"), aiReady: !!geminiKey_() };
}

function readTasks_() {
  const sh = sheet_("tasks"), n = sh.getLastRow();
  if (n < 2) return [];
  const outs = {};
  const so = sheet_("outputs"), m = so.getLastRow();
  if (m >= 2) so.getRange(2, 1, m - 1, 3).getValues().forEach((r) => { outs[r[0]] = String(r[2]); });
  return sh.getRange(2, 1, n - 1, TABS.tasks.length).getValues().filter((r) => r[0]).map((r) => ({
    id: String(r[0]), created: iso_(r[1]), by: r[2], agent: idByName_(r[3]), agentName: r[3], description: r[4], priority: r[5], status: r[6], link: r[7],
    completionMin: r[8] === "" ? null : Number(r[8]), deadline: iso_(r[9]), title: r[10], started: iso_(r[11]), completed: iso_(r[12]), reason: r[13], output: outs[String(r[0])] || ""
  }));
}

function readRows_(key) {
  const sh = sheet_(key), n = sh.getLastRow();
  if (n < 2) return [];
  const h = TABS[key];
  return sh.getRange(2, 1, n - 1, h.length).getValues().map((r) => {
    const o = {}; h.forEach((k, i) => { o[k.toLowerCase().replace(/[^a-z]+/g, "")] = r[i] instanceof Date ? r[i].toISOString() : r[i]; }); return o;
  });
}

// ---------------------------------------------------------------- tasks
function actCreateTask_(t, by) {
  const agent = EMP[t.agent] ? t.agent : agentFromText_(t.agent);
  if (!agent) throw new Error("Choose an employee for the task.");
  const title = String(t.title || "").trim();
  if (!title) throw new Error("The task needs a title.");
  const pr = PRIORITIES.indexOf(t.priority) >= 0 ? t.priority : "Medium";
  const task = appendTask_({ by: by, agent: agent, title: title.slice(0, 120), description: String(t.description || title).slice(0, 2000), priority: pr, status: "Queued", deadline: t.deadline ? new Date(t.deadline) : "" });
  return { ok: true, task: task };
}

function appendTask_(o) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_("tasks");
    const id = "T-" + String(nextId_()).padStart(4, "0");
    const now = new Date();
    const link = (PropertiesService.getScriptProperties().getProperty("DASHBOARD_URL") || DEFAULT_DASHBOARD) + "#task=" + id;
    const done = o.completedAt instanceof Date ? o.completedAt : "";
    const mins = done && o.started ? Math.max(0, Math.round((done - o.started) / 60000)) : "";
    sh.appendRow([id, now, o.by, EMP[o.agent].name, o.description, o.priority, o.status, link, mins, o.deadline || "", o.title, o.started || "", done, o.reason || ""]);
    colour_(sh, sh.getLastRow(), o.status);
    return { id: id, status: o.status };
  } finally { lock.releaseLock(); }
}

function nextId_() {
  const p = PropertiesService.getScriptProperties();
  const n = Number(p.getProperty("TASK_SEQ") || "0") + 1;
  p.setProperty("TASK_SEQ", String(n));
  return n;
}

function findRow_(id) {
  const sh = sheet_("tasks"), n = sh.getLastRow();
  if (n < 2) return 0;
  const ids = sh.getRange(2, 1, n - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return 0;
}

function setStatus_(row, status, extra) {
  const sh = sheet_("tasks");
  sh.getRange(row, 7).setValue(status);
  if (extra && extra.started) sh.getRange(row, 12).setValue(extra.started);
  if (status === "Completed") {
    const started = sh.getRange(row, 12).getValue();
    const now = new Date();
    sh.getRange(row, 13).setValue(now);
    sh.getRange(row, 9).setValue(started instanceof Date ? Math.max(0, Math.round((now - started) / 60000)) : 0);
    sh.getRange(row, 14).setValue("");
  }
  if (status === "Blocked") sh.getRange(row, 14).setValue((extra && extra.reason) || "Blocked");
  if (status === "Queued") { sh.getRange(row, 14).setValue(""); sh.getRange(row, 12).setValue(""); }
  colour_(sh, row, status);
}

function colour_(sh, row, status) {
  const c = { Queued: "#fff8e1", "In Progress": "#e3f2fd", Blocked: "#fdecea", Completed: "#e8f5e9" }[status] || "#ffffff";
  sh.getRange(row, 7).setBackground(c);
}

function actUpdateTask_(req) {
  const row = findRow_(req.id);
  if (!row) throw new Error("Task not found.");
  const st = req.status;
  if (STATUSES.indexOf(st) < 0) throw new Error("Unknown status.");
  setStatus_(row, st, { reason: req.reason || "Blocked by the Boss" });
  return { ok: true };
}

// the Boss removes a task (the dashboard offers this for Blocked tasks)
function actDeleteTask_(req) {
  const row = findRow_(req.id);
  if (!row) throw new Error("Task not found.");
  sheet_("tasks").deleteRow(row);
  const out = sheet_("outputs"), n = out.getLastRow();
  if (n >= 2) {
    const ids = out.getRange(2, 1, n - 1, 1).getValues();
    for (let i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]) === String(req.id)) out.deleteRow(i + 2);
  }
  return { ok: true, deleted: req.id };
}

function actWorkNow_(req) {
  const row = findRow_(req.id);
  if (!row) throw new Error("Task not found.");
  const st = sheet_("tasks").getRange(row, 7).getValue();
  if (st !== "Queued") return { ok: true, note: "Task is already " + st };
  workOn_(row);
  return { ok: true };
}

// employees pick up queued tasks (time trigger, every minute)
function processQueue() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const sh = sheet_("tasks"), n = sh.getLastRow();
    if (n < 2) return;
    const vals = sh.getRange(2, 1, n - 1, 7).getValues();
    let done = 0;
    for (let i = 0; i < vals.length && done < 2; i++) {
      if (vals[i][6] === "Queued") { lock.releaseLock(); workOn_(i + 2); done++; if (!lock.tryLock(5000)) return; }
    }
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

function workOn_(row) {
  const sh = sheet_("tasks");
  const r = sh.getRange(row, 1, 1, TABS.tasks.length).getValues()[0];
  if (r[6] !== "Queued") return;
  const id = r[0], agent = idByName_(r[3]), title = r[10], desc = r[4];
  setStatus_(row, "In Progress", { started: new Date() });
  SpreadsheetApp.flush();
  if (!geminiKey_()) { setStatus_(row, "Blocked", { reason: "No AI key in Script Properties (GEMINI_API_KEY)." }); return; }
  let res;
  try {
    res = JSON.parse(gemini_(agentPrompt_(agent, title, desc, r[5], r[9]), true).text);
  } catch (err) {
    setStatus_(row, "Blocked", { reason: "AI service error: " + String(err.message || err).slice(0, 160) });
    return;
  }
  const out = String(res.output || res.summary || "").slice(0, 45000);
  sheet_("outputs").appendRow([id, EMP[agent].name, out]);
  if (agent === "social-media-manager" && Array.isArray(res.posts)) {
    res.posts.slice(0, 10).forEach((p) => sheet_("posts").appendRow([new Date(), id, cleanPlatform_(p.platform), String(p.title || "").slice(0, 200), p.status === "Scheduled" ? "Scheduled" : "Published", String(p.link || "")]));
  }
  if (agent === "sales-partnerships-manager" && Array.isArray(res.leads)) {
    res.leads.slice(0, 15).forEach((l) => sheet_("leads").appendRow([new Date(), id, String(l.name || "").slice(0, 80), String(l.company || "").slice(0, 80), String(l.source || "").slice(0, 60), String(l.status || "New").slice(0, 30), String(l.notes || "").slice(0, 200)]));
  }
  if (res.status === "Blocked") setStatus_(row, "Blocked", { reason: String(res.blocked_reason || "Missing information").slice(0, 300) });
  else setStatus_(row, "Completed");
}

function agentPrompt_(agent, title, desc, priority, deadline) {
  const e = EMP[agent];
  const extra = agent === "social-media-manager"
    ? 'Also return "posts": a list of the posts you published today to the content calendar, each {"platform": one of ' + JSON.stringify(CLIENT.platforms) + ', "title": short post title, "status": "Published" or "Scheduled"}.'
    : agent === "sales-partnerships-manager"
    ? 'Also return "leads": a list of the leads you generated, each {"name": contact name, "company": company or channel, "source": where you found it (Instagram, LinkedIn, Google Maps, University site...), "status": "New" or "Contacted" or "Qualified", "notes": one short line}. Use realistic but clearly example data (for example creators like "Anna K. (@coffee.anna)").'
    : 'Return "posts": [] and "leads": [].';
  return [
    "You are the " + e.name + " (" + e.title + ") of an AI Creative & Video Marketing Agency. " + e.role,
    "Client: " + CLIENT.brand + ". Product: " + CLIENT.product + ". Audience: " + CLIENT.audience + ". Goal: " + CLIENT.goal + ". Tone: " + CLIENT.tone + ". Rules: " + CLIENT.rules.join("; ") + ".",
    "Today is " + Utilities.formatDate(new Date(), TZ, "EEEE d MMMM yyyy") + ".",
    "TASK " + title + " (priority " + priority + (deadline ? ", deadline " + Utilities.formatDate(new Date(deadline), TZ, "d MMM yyyy") : "") + "): " + desc,
    "Do the task now. Write the result in clear, simple English with Markdown (headings, short lists, tables). Max 350 words.",
    'If the task is impossible without information that only the Boss can give (for example a missing budget number or a private login), set "status" to "Blocked" and explain what is missing in "blocked_reason". Otherwise "status" is "Completed".',
    extra,
    'Answer ONLY with JSON: {"status": "Completed" or "Blocked", "summary": one sentence, "output": the full Markdown result, "blocked_reason": "", "posts": [...], "leads": [...]}'
  ].join("\n");
}

// ---------------------------------------------------------------- chat
function actChat_(req) {
  const thread = EMP[req.thread] ? req.thread : "project-manager";
  const msg = String(req.message || "").trim().slice(0, 1500);
  if (!msg) throw new Error("Empty message.");
  if (!geminiKey_()) throw new Error("The AI key is not set in the Apps Script.");
  const history = chatHistory_(thread).slice(-8);
  appendChat_(thread, "Boss", msg);
  const facts = facts_(thread);
  const e = EMP[thread];
  const prompt = [
    thread === "project-manager"
      ? "You are the Project Manager (Chief of Staff) of an AI Creative & Video Marketing Agency for the client " + CLIENT.brand + ". You talk to the Boss."
      : "You are the " + e.name + " of an AI Creative & Video Marketing Agency for the client " + CLIENT.brand + ". You talk to the Boss about YOUR work.",
    "Answer ONLY with the FACTS below (they come live from the Google Sheet ledger). Never invent numbers, names or tasks. If the facts do not contain the answer, say so. Use exact numbers, task IDs and names from the facts. Keep answers short (max 120 words), simple English, Markdown lists allowed.",
    "If the Boss asks you to assign/create a task, ALWAYS do it: fill \"create_task\" with the employee id. Employees (id = name / job title): " + EMPLOYEES.map((x) => x.id + " = " + x.name + " / " + x.title).join("; ") + ". Match job titles and similar words to the right id (for example Content Writer or writer = copywriter, Lead Researcher = market-researcher, Sales or Outbound = sales-partnerships-manager, Publishing or social media = social-media-manager). Fill a short title, a description, priority (Low/Medium/High/Urgent) and the deadline as YYYY-MM-DD (today is " + facts.today + "; tomorrow is " + facts.tomorrow + "). Otherwise create_task is null.",
    "FACTS (JSON): " + JSON.stringify(facts),
    "RECENT CHAT: " + JSON.stringify(history.map((h) => ({ from: h.from, text: h.message }))),
    "BOSS: " + msg,
    'Reply ONLY with JSON: {"reply": "your answer", "create_task": null or {"agent": "...", "title": "...", "description": "...", "priority": "...", "deadline": "YYYY-MM-DD"}}'
  ].join("\n\n");
  let out;
  try { out = JSON.parse(gemini_(prompt, true).text); } catch (err) { throw new Error("The AI could not answer: " + String(err.message || err).slice(0, 140)); }
  let reply = String(out.reply || "").trim() || "Sorry, I could not answer.";
  let created = null;
  if (out.create_task && out.create_task.title) {
    const ct = out.create_task;
    created = actCreateTask_({ agent: ct.agent, title: ct.title, description: ct.description, priority: ct.priority, deadline: ct.deadline }, "Boss (chat)").task;
    reply += "\n\n✅ Task **" + created.id + "** created for **" + EMP[agentFromText_(ct.agent) || ct.agent].name + "** (status: Queued).";
  }
  appendChat_(thread, e.name, reply);
  return { ok: true, reply: reply, created: created };
}

function facts_(thread) {
  const tasks = readTasks_(), leads = readRows_("leads"), posts = readRows_("posts");
  const now = new Date();
  const dayKey = (d) => Utilities.formatDate(new Date(d), TZ, "yyyy-MM-dd");
  const today = dayKey(now);
  const tomorrow = dayKey(new Date(now.getTime() + 86400000));
  const weekAgo = now.getTime() - 7 * 86400000;
  const count = (arr, f) => arr.filter(f).length;
  const byAgent = EMPLOYEES.map((e) => {
    const mine = tasks.filter((t) => t.agent === e.id);
    const done = mine.filter((t) => t.status === "Completed");
    const times = done.map((t) => t.completionMin).filter((x) => x !== null && !isNaN(x));
    return {
      employee: e.name, id: e.id,
      completed_total: done.length,
      completed_this_week: done.filter((t) => t.completed && new Date(t.completed).getTime() >= weekAgo).length,
      completed_today: done.filter((t) => t.completed && dayKey(t.completed) === today).length,
      in_progress: count(mine, (t) => t.status === "In Progress"), queued: count(mine, (t) => t.status === "Queued"), blocked: count(mine, (t) => t.status === "Blocked"),
      avg_completion_minutes: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
      current_task: (mine.find((t) => t.status === "In Progress") || mine.find((t) => t.status === "Queued") || {}).title || null
    };
  });
  const leadsToday = leads.filter((l) => l.timestamp && dayKey(l.timestamp) === today);
  const postsToday = posts.filter((p) => p.timestamp && dayKey(p.timestamp) === today);
  const pubToday = postsToday.filter((p) => p.status === "Published");
  const platforms = {};
  pubToday.forEach((p) => { platforms[p.platform] = (platforms[p.platform] || 0) + 1; });
  const top = byAgent.slice().sort((a, b) => b.completed_this_week - a.completed_this_week)[0];
  const f = {
    today: today, tomorrow: tomorrow,
    totals: { tasks: tasks.length, queued: count(tasks, (t) => t.status === "Queued"), in_progress: count(tasks, (t) => t.status === "In Progress"), blocked: count(tasks, (t) => t.status === "Blocked"), completed: count(tasks, (t) => t.status === "Completed") },
    running_now: tasks.filter((t) => t.status === "In Progress" || t.status === "Queued").map((t) => ({ id: t.id, title: t.title, employee: t.agentName, status: t.status, priority: t.priority })).slice(0, 25),
    blocked_tasks: tasks.filter((t) => t.status === "Blocked").map((t) => ({ id: t.id, title: t.title, employee: t.agentName, reason: t.reason })).slice(0, 20),
    sales_team: { leads_today: leadsToday.length, leads_total: leads.length, leads_today_details: leadsToday.slice(0, 20).map((l) => ({ name: l.name, company: l.company, source: l.source, status: l.status })) },
    posts_today: { published: pubToday.length, scheduled: postsToday.length - pubToday.length, by_platform: platforms, details: postsToday.slice(0, 20).map((p) => ({ platform: p.platform, title: p.title, status: p.status, time: Utilities.formatDate(new Date(p.timestamp), TZ, "HH:mm") })) },
    top_employee_this_week: top && top.completed_this_week > 0 ? { employee: top.employee, completed: top.completed_this_week } : "No task completed this week yet",
    employees: byAgent
  };
  if (thread !== "project-manager") {
    f.my_tasks = tasks.filter((t) => t.agent === thread).slice(-15).map((t) => ({ id: t.id, title: t.title, status: t.status, created: t.created, reason: t.reason, output_start: String(t.output || "").slice(0, 300) }));
  }
  return f;
}

function chatHistory_(thread) {
  const sh = sheet_("chat"), n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, 4).getValues().filter((r) => r[1] === thread).slice(-60).map((r) => ({ time: iso_(r[0]), from: r[2], message: String(r[3]) }));
}

function appendChat_(thread, from, msg) { sheet_("chat").appendRow([new Date(), thread, from, msg]); }

// ---------------------------------------------------------------- daily email
function dailyReport(manual) {
  const to = reportEmail_();
  if (!to) return false;
  const f = facts_("project-manager");
  const tasks = readTasks_();
  const dayKey = (d) => Utilities.formatDate(new Date(d), TZ, "yyyy-MM-dd");
  const doneToday = tasks.filter((t) => t.status === "Completed" && t.completed && dayKey(t.completed) === f.today);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const list = (arr, fn) => arr.length ? "<ul style='margin:4px 0 0 18px;padding:0'>" + arr.map((x) => "<li>" + fn(x) + "</li>").join("") + "</ul>" : "<p style='margin:4px 0;color:#777'>None</p>";
  const card = (label, n, c) => "<td style='padding:12px 14px;background:" + c + ";border-radius:10px;text-align:center'><div style='font:800 26px Arial'>" + n + "</div><div style='font:12px Arial;color:#555'>" + label + "</div></td>";
  const url = PropertiesService.getScriptProperties().getProperty("DASHBOARD_URL") || DEFAULT_DASHBOARD;
  const rows = f.employees.map((e) => "<tr><td style='padding:6px 8px;border-bottom:1px solid #eee'>" + esc(e.employee) + "</td><td style='padding:6px 8px;border-bottom:1px solid #eee;text-align:center'>" + e.completed_today + "</td><td style='padding:6px 8px;border-bottom:1px solid #eee;text-align:center'>" + (e.in_progress + e.queued) + "</td><td style='padding:6px 8px;border-bottom:1px solid #eee;text-align:center'>" + e.blocked + "</td><td style='padding:6px 8px;border-bottom:1px solid #eee;text-align:center'>" + (e.avg_completion_minutes == null ? "–" : e.avg_completion_minutes + " min") + "</td></tr>").join("");
  const html = "<div style='font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#111'>" +
    "<div style='background:#111;color:#fff;padding:18px 20px;border-radius:12px 12px 0 0'><div style='font:12px monospace;color:#e04a22;letter-spacing:2px'>DAILY STATUS · " + f.today + "</div><div style='font:800 22px Arial;margin-top:4px'>AI Creative &amp; Video Marketing Agency</div></div>" +
    "<div style='border:1px solid #ddd;border-top:0;padding:18px 20px;border-radius:0 0 12px 12px'>" +
    "<table style='width:100%;border-spacing:8px'><tr>" + card("Completed today", doneToday.length, "#e8f5e9") + card("In progress", f.totals.in_progress + f.totals.queued, "#e3f2fd") + card("Blocked", f.totals.blocked, "#fdecea") + card("Leads today", f.sales_team.leads_today, "#fff8e1") + card("Posts today", f.posts_today.published, "#f3e5f5") + "</tr></table>" +
    "<h3 style='margin:18px 0 4px'>✅ Tasks completed today</h3>" + list(doneToday, (t) => "<b>" + esc(t.id) + "</b> " + esc(t.title) + " — " + esc(t.agentName)) +
    "<h3 style='margin:14px 0 4px'>⏳ Tasks in progress / queued</h3>" + list(f.running_now, (t) => "<b>" + esc(t.id) + "</b> " + esc(t.title) + " — " + esc(t.employee) + " (" + esc(t.status) + ")") +
    "<h3 style='margin:14px 0 4px'>⛔ Blocked tasks</h3>" + list(f.blocked_tasks, (t) => "<b>" + esc(t.id) + "</b> " + esc(t.title) + " — " + esc(t.employee) + ": <i>" + esc(t.reason) + "</i>") +
    "<h3 style='margin:14px 0 6px'>📊 KPIs per employee</h3><table style='width:100%;border-collapse:collapse;font-size:13px'><tr style='background:#f4f4f4'><th style='padding:6px 8px;text-align:left'>Employee</th><th>Done today</th><th>Open</th><th>Blocked</th><th>Avg time</th></tr>" + rows + "</table>" +
    "<p style='margin-top:18px'><a href='" + url + "' style='background:#e04a22;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none;font-weight:bold'>Open the Boss Command Center</a></p>" +
    "<p style='color:#888;font-size:11px'>Sent automatically by the Project Manager" + (manual ? " (sent from the dashboard)" : " (daily trigger)") + ".</p></div></div>";
  const text = "Daily status " + f.today + "\nCompleted today: " + doneToday.length + "\nIn progress/queued: " + (f.totals.in_progress + f.totals.queued) + "\nBlocked: " + f.totals.blocked + "\nLeads today: " + f.sales_team.leads_today + "\nPosts today: " + f.posts_today.published + "\n" + url;
  MailApp.sendEmail({ to: to, subject: "Agency daily status " + f.today + " · " + doneToday.length + " done · " + f.totals.blocked + " blocked", htmlBody: html, body: text });
  sheet_("ledger").appendRow([new Date(), "Project Manager", "Daily status email sent", "Done"]);
  return true;
}

// ---------------------------------------------------------------- Gemini
function geminiKey_() {
  const k = PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY") || "";
  return k.trim().replace(/^["']|["']$/g, "");
}

function geminiModels_(key) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("gemini_models");
  if (cached) return JSON.parse(cached);
  let names = [];
  try {
    const res = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key }, muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      names = (JSON.parse(res.getContentText()).models || []).filter((m) => (m.supportedGenerationMethods || []).indexOf("generateContent") >= 0).map((m) => String(m.name).replace(/^models\//, ""));
    }
  } catch (err) { /* default list */ }
  const ordered = MODELS.filter((n) => names.indexOf(n) >= 0);
  const list = ordered.length ? ordered : MODELS.slice();
  cache.put("gemini_models", JSON.stringify(list), 21600);
  return list;
}

function gemini_(prompt, wantJson) {
  const key = geminiKey_();
  if (!key) throw new Error("No Gemini key.");
  if (counter_("calls") >= DAILY_CALL_LIMIT) throw new Error("Daily AI limit reached. Please try again tomorrow.");
  bump_("calls");
  const models = geminiModels_(key), tried = [];
  for (let i = 0; i < Math.min(4, models.length); i++) {
    const model = models[i];
    let noThink = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const cfg = { temperature: wantJson ? 0.3 : 0.8, maxOutputTokens: 2048 };
      if (wantJson) cfg.responseMimeType = "application/json";
      if (!noThink && /^gemini-2\.5-flash/.test(model)) cfg.thinkingConfig = { thinkingBudget: 0 };
      const res = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
        method: "post", contentType: "application/json", muteHttpExceptions: true, headers: { "x-goog-api-key": key },
        payload: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: cfg })
      });
      const code = res.getResponseCode();
      let j = {};
      try { j = JSON.parse(res.getContentText()); } catch (e) {}
      if (code === 200) {
        const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
        const t = parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
        if (t) return { text: wantJson ? cleanJson_(t) : t, model: model };
        tried.push(model + ": empty reply");
        break;
      }
      const msg = String((j.error || {}).message || ("HTTP " + code));
      tried.push(model + ": " + msg.slice(0, 100));
      if (code === 400 && /thinking/i.test(msg) && !noThink) { noThink = true; continue; }
      if (code === 401 || code === 403 || /api key not valid|api_key_invalid|expired|suspended|permission denied/i.test(msg)) throw new Error("Google rejected the Gemini key. Google says: " + msg);
      if (code === 429 || code >= 500) { Utilities.sleep(3000 * (attempt + 1)); continue; }
      break;
    }
  }
  throw new Error("Gemini did not answer. " + tried.slice(-2).join(" | "));
}

function cleanJson_(t) {
  const s = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  return a >= 0 && b > a ? s.slice(a, b + 1) : s;
}

// ---------------------------------------------------------------- helpers
function sheet_(key) {
  const ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(TAB_NAMES[key]);
  if (!sh) {
    sh = ss.insertSheet(TAB_NAMES[key]);
    sh.getRange(1, 1, 1, TABS[key].length).setValues([TABS[key]]).setFontWeight("bold").setBackground("#111111").setFontColor("#ffffff");
    sh.setFrozenRows(1);
  }
  return sh;
}

function idByName_(name) {
  const e = EMPLOYEES.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  return e ? e.id : String(name);
}

function agentFromText_(t) {
  const s = String(t || "").toLowerCase();
  if (EMP[s]) return s;
  const e = EMPLOYEES.find((x) => s && (x.name.toLowerCase() === s || x.title.toLowerCase() === s || s.indexOf(x.name.toLowerCase()) >= 0 || s.indexOf(x.title.toLowerCase()) >= 0));
  if (e) return e.id;
  if (/content|writer|copy/.test(s)) return "copywriter";
  if (/sales|lead|partner|outbound/.test(s)) return "sales-partnerships-manager";
  if (/social|post|publish/.test(s)) return "social-media-manager";
  if (/research/.test(s)) return "market-researcher";
  if (/design/.test(s)) return "graphic-designer";
  if (/video|edit/.test(s)) return "video-editor";
  if (/plan|coordinat|campaign/.test(s)) return "marketing-coordinator";
  if (/manager|pm|chief/.test(s)) return "project-manager";
  return "";
}

function cleanPlatform_(p) {
  const s = String(p || "").toLowerCase();
  if (/tik/.test(s)) return "TikTok";
  if (/insta|reel|ig/.test(s)) return "Instagram Reels";
  if (/you|short|yt/.test(s)) return "YouTube Shorts";
  if (/linked/.test(s)) return "LinkedIn";
  return String(p || "Other").slice(0, 30);
}

function reportEmail_() {
  return PropertiesService.getScriptProperties().getProperty("REPORT_EMAIL") || Session.getEffectiveUser().getEmail();
}

function counter_(name) {
  const k = "cnt_" + name + "_" + Utilities.formatDate(new Date(), TZ, "yyyyMMdd");
  return Number(PropertiesService.getScriptProperties().getProperty(k) || "0");
}

function bump_(name) {
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const k = "cnt_" + name + "_" + Utilities.formatDate(new Date(), TZ, "yyyyMMdd");
    p.setProperty(k, String(Number(p.getProperty(k) || "0") + 1));
  } finally { lock.releaseLock(); }
}

function iso_(v) { return v instanceof Date ? v.toISOString() : (v ? String(v) : ""); }

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
