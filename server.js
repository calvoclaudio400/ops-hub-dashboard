require("dotenv").config();
const express = require("express");
const compression = require("compression");
const helmet = require("helmet");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { pathToFileURL } = require("url");

const execFileAsync = promisify(execFile);

// Huawei LLM Agent scraper
const { syncHuaweiData, getHuaweiData, setToken, addKey, removeKey, getAllKeys, setActiveKey, getNextAvailableKey, HUAWEI_CONFIG, LOW_BALANCE_THRESHOLD } = require("./huawei-llm-scraper");

// GS88 Dashboard fetcher (Puppeteer-based for session auth)
const { fetchGs88DashboardWithPuppeteer } = require("./gs88-puppeteer");

const app = express();
const PORT = process.env.PORT || 4312;
const OPENCLAW_ROOT_CANDIDATES = [
  process.env.OPENCLAW_ROOT_DIR,
  path.join(process.env.APPDATA || "", "npm", "node_modules", "openclaw"),
  "C:\\npm-global\\node_modules\\openclaw",
  path.join(process.cwd(), "node_modules", "openclaw")
].filter(Boolean);

const OPENCLAW_ROOT_DIR = OPENCLAW_ROOT_CANDIDATES.find((dir) => {
  try {
    return fs.existsSync(path.join(dir, "package.json"));
  } catch {
    return false;
  }
}) || OPENCLAW_ROOT_CANDIDATES[0];

const OPENCLAW_SKILLS_DIR = process.env.OPENCLAW_SKILLS_DIR || path.join(OPENCLAW_ROOT_DIR, "skills");
const OPENCLAW_PACKAGE_JSON = path.join(OPENCLAW_ROOT_DIR, "package.json");
const OPENCODE_TRIAL_CONFIG_PATH = path.join(__dirname, "OPENCODE_TRIAL.json");
const OPS_HUB_GIT_FILES = ["public/index.html", "server.js"];
const OPS_HUB_TRACKS_PATH = path.join(__dirname, "update-tracks.json");
let OPENCLAW_VERSION = "unknown";
try {
  const raw = fs.readFileSync(OPENCLAW_PACKAGE_JSON, "utf8");
  const json = JSON.parse(raw);
  if (json?.version) OPENCLAW_VERSION = String(json.version);
} catch {}

const OPENCLAW_GATEWAY_URL = process.env.OPENCLAW_GATEWAY_URL || "http://127.0.0.1:18789";
let openclawHealthCache = {
  ts: 0,
  data: {
    version: OPENCLAW_VERSION,
    health: "UNKNOWN",
    gatewayOk: false,
    update: "",
    updateAvailable: false,
    source: "package"
  }
};

async function readOpenclawVersionCli() {
  const attempts = [
    () => execFileAsync("openclaw", ["--version"], { timeout: 6000, windowsHide: true, maxBuffer: 128 * 1024 }),
    () => execFileAsync("cmd", ["/c", "openclaw --version"], { timeout: 6000, windowsHide: true, maxBuffer: 128 * 1024 }),
    () => execFileAsync("cmd", ["/c", "\"C:\\npm-global\\openclaw.cmd\" --version"], { timeout: 6000, windowsHide: true, maxBuffer: 128 * 1024 }),
    () => execFileAsync("cmd", ["/c", "\"C:\\npm-global\\node_modules\\openclaw\\bin\\openclaw.js\" --version"], { timeout: 6000, windowsHide: true, maxBuffer: 128 * 1024 })
  ];

  for (const run of attempts) {
    try {
      const { stdout, stderr } = await run();
      const text = String(stdout || stderr || "").trim();
      const match = text.match(/(\d+\.\d+\.\d+)/);
      if (match) return match[1];
    } catch {}
  }

  return OPENCLAW_VERSION;
}

async function readOpenclawGatewayHealth() {
  const started = Date.now();
  try {
    const res = await fetch(`${OPENCLAW_GATEWAY_URL}/health`, {
      headers: { Accept: "application/json" },
      cache: "no-store"
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const json = await res.json().catch(() => ({}));
    const status = String(json?.status || "").toLowerCase();
    return {
      ok: true,
      health: status === "live" ? "OK" : (status ? status.toUpperCase() : "OK"),
      latencyMs: Date.now() - started
    };
  } catch {
    return { ok: false, health: "ERROR", latencyMs: Date.now() - started };
  }
}

async function readOpenclawUpdateStatus() {
  try {
    const { stdout } = await execFileAsync("openclaw", ["status"], {
      timeout: 12000,
      windowsHide: true,
      maxBuffer: 512 * 1024
    });
    const text = String(stdout || "");

    const tableMatch = text.match(/\|\s*Update\s*\|\s*([^\r\n]+?)\s*\|/i);
    const tableValue = tableMatch?.[1] ? tableMatch[1].trim().replace(/\s+/g, " ") : "";

    const footerLine = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => /^Update available\b/i.test(line));

    const exact = tableValue || footerLine || "";
    const available = /\bavailable\b/i.test(exact) || /\bUpdate available\b/i.test(footerLine || "");

    return {
      exact,
      available
    };
  } catch {
    return {
      exact: "",
      available: false
    };
  }
}

async function getOpenclawRuntimeMeta(force = false) {
  const now = Date.now();
  if (!force && now - openclawHealthCache.ts < 15000) {
    return openclawHealthCache.data;
  }

  const [version, gateway, updateInfo] = await Promise.all([
    readOpenclawVersionCli(),
    readOpenclawGatewayHealth(),
    readOpenclawUpdateStatus()
  ]);

  openclawHealthCache = {
    ts: now,
    data: {
      version,
      health: gateway.health,
      gatewayOk: gateway.ok,
      gatewayLatencyMs: Number(gateway.latencyMs || 0),
      update: updateInfo.exact || "",
      updateAvailable: Boolean(updateInfo.available),
      source: "runtime"
    }
  };

  return openclawHealthCache.data;
}

app.use(compression({
  threshold: 1024,
  filter: (req, res) => {
    const type = res.getHeader("Content-Type");
    if (type && String(type).includes("text/event-stream")) return false;
    return compression.filter(req, res);
  }
}));
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: null
    }
  },
  frameguard: { action: "deny" },
  referrerPolicy: { policy: "no-referrer" },
  hsts: false
}));
app.use(express.json({ limit: "256kb" }));
app.use(express.static(path.join(__dirname, "public")));

const CLAUDE_SYNC_ENABLED = process.env.CLAUDE_SYNC_ENABLED === "1";
const CC580_BASE_URL = process.env.CC580_BASE_URL || "https://cc.580ai.net";
const CC580_TOKEN_PATH = process.env.CC580_TOKEN_PATH || "/api/token/?p=1&size=10";
const CC580_SESSION_COOKIE = process.env.CC580_SESSION_COOKIE || "";
const CC580_COOKIE_FULL = process.env.CC580_COOKIE_FULL || "";
const CC580_USER_ID = process.env.CC580_USER_ID || "";
const CC580_LOGIN_PATH = process.env.CC580_LOGIN_PATH || "/api/user/login?turnstile=";
const CC580_LOGIN_USERNAME = process.env.CC580_LOGIN_USERNAME || "";
const CC580_LOGIN_PASSWORD = process.env.CC580_LOGIN_PASSWORD || "";
const CC580_TOPUP_PATH = process.env.CC580_TOPUP_PATH || "/api/user/topup";
const CC580_TOPUP_FALLBACK_PATHS = (process.env.CC580_TOPUP_FALLBACK_PATHS || "/api/redemption")
  .split(",")
  .map((v) => String(v || "").trim())
  .filter(Boolean);
const CC580_TOPUP_CODE_FIELDS = (process.env.CC580_TOPUP_CODE_FIELDS || "key,code,redemption_code")
  .split(",")
  .map((v) => String(v || "").trim())
  .filter(Boolean);
const CC580_TOPUP_RATE_LIMIT_WINDOW_MS = Number(process.env.CC580_TOPUP_RATE_LIMIT_WINDOW_MS || 10 * 60 * 1000);
const CC580_TOPUP_RATE_LIMIT_MAX_ATTEMPTS = Number(process.env.CC580_TOPUP_RATE_LIMIT_MAX_ATTEMPTS || 5);
const CC580_TOPUP_LOCKOUT_MS = Number(process.env.CC580_TOPUP_LOCKOUT_MS || 15 * 60 * 1000);

const JNM_BASE_URL = process.env.JNM_BASE_URL || "https://www.jnm.lol";
const JNM_API_KEY = process.env.JNM_API_KEY || "";
const JNM_MODELS_PATH = process.env.JNM_MODELS_PATH || "/v1/models";
const JNM_SYNC_INTERVAL_MS = Number(process.env.JNM_SYNC_INTERVAL_MS || 10000);
const JNM_SESSION_COOKIE = process.env.JNM_SESSION_COOKIE || "";
const JNM_COOKIE_FULL = process.env.JNM_COOKIE_FULL || "";
const JNM_LOGIN_PATH = process.env.JNM_LOGIN_PATH || "/api/v1/auth/login";
const JNM_LOGIN_EMAIL = process.env.JNM_LOGIN_EMAIL || "";
const JNM_LOGIN_PASSWORD = process.env.JNM_LOGIN_PASSWORD || "";
const JNM_DASHBOARD_STATS_PATH = process.env.JNM_DASHBOARD_STATS_PATH || "/api/v1/usage/dashboard/stats";
const JNM_DASHBOARD_TREND_PATH = process.env.JNM_DASHBOARD_TREND_PATH || "/api/v1/usage/dashboard/trend";
const JNM_DASHBOARD_MODELS_PATH = process.env.JNM_DASHBOARD_MODELS_PATH || "/api/v1/usage/dashboard/models";
const JNM_USAGE_STATS_PATH = process.env.JNM_USAGE_STATS_PATH || "/api/v1/usage/stats";
const JNM_KEYS_PATH = process.env.JNM_KEYS_PATH || "/api/v1/keys";
const JNM_SUBSCRIPTIONS_PATH = process.env.JNM_SUBSCRIPTIONS_PATH || "/api/v1/subscriptions";
const JNM_REDEEM_PATH = process.env.JNM_REDEEM_PATH || "/api/v1/redeem";
const JNM_REDEEM_FALLBACK_PATHS = (process.env.JNM_REDEEM_FALLBACK_PATHS || "/api/redeem")
  .split(",")
  .map((v) => String(v || "").trim())
  .filter(Boolean);
const JNM_REDEEM_CODE_FIELDS = (process.env.JNM_REDEEM_CODE_FIELDS || "code,key,redeem_code,redemption_code")
  .split(",")
  .map((v) => String(v || "").trim())
  .filter(Boolean);
const JNM_DAILY_MAX_USD = Number(process.env.JNM_DAILY_MAX_USD || 90);
const JNM_RESET_TIMEZONE = process.env.JNM_RESET_TIMEZONE || "Asia/Shanghai";

const TAVILY_API_KEY = process.env.TAVILY_API_KEY || "";
const TAVILY_BASE_URL = process.env.TAVILY_BASE_URL || "https://api.tavily.com";
const TAVILY_SYNC_INTERVAL_MS = Number(process.env.TAVILY_SYNC_INTERVAL_MS || 60000);
const TAVILY_CREDITS_LEFT_PCT = Number(process.env.TAVILY_CREDITS_LEFT_PCT || "");
const TAVILY_CREDITS_LEFT = Number(process.env.TAVILY_CREDITS_LEFT || "");
const TAVILY_CREDITS_TOTAL = Number(process.env.TAVILY_CREDITS_TOTAL || "");

const GS88_BASE_URL = process.env.GS88_BASE_URL || "";
const GS88_API_KEY = process.env.GS88_API_KEY || "";
const GS88_MODEL = process.env.GS88_MODEL || "gs88/gpt-5.4";
const GS88_SYNC_INTERVAL_MS = Number(process.env.GS88_SYNC_INTERVAL_MS || 300000);
const GS88_LOGIN_EMAIL = process.env.GS88_LOGIN_EMAIL || "";
const GS88_LOGIN_PASSWORD = process.env.GS88_LOGIN_PASSWORD || "";

const VOYAGE_API_KEY = process.env.VOYAGE_API_KEY || "";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";

const OPENCODE_ENABLED = process.env.OPENCODE_ENABLED !== "0";
const OPENCODE_SYNC_INTERVAL_MS = Number(process.env.OPENCODE_SYNC_INTERVAL_MS || 60000);
const OPENCODE_BIN = process.env.OPENCODE_BIN || "opencode";

function readOpenCodeTrialConfig() {
  try {
    const raw = fs.readFileSync(OPENCODE_TRIAL_CONFIG_PATH, "utf8");
    const json = JSON.parse(raw);
    return {
      enabled: json?.enabled !== false,
      mode: String(json?.mode || "trial-safe"),
      applyTo: Array.isArray(json?.applyTo) ? json.applyTo.map((x) => String(x)) : ["coding-tasks-only"],
      fallback: String(json?.fallback || "Jnm-codex"),
      maxParallelTasks: Number(json?.maxParallelTasks || 1),
      notes: String(json?.notes || "")
    };
  } catch {
    return {
      enabled: true,
      mode: "trial-safe",
      applyTo: ["coding-tasks-only"],
      fallback: "Jnm-codex",
      maxParallelTasks: 1,
      notes: "OpenCode safe trial mode"
    };
  }
}

let openCodeTrialConfig = readOpenCodeTrialConfig();

const CC580_ROTATION_ENABLED = process.env.CC580_ROTATION_ENABLED === "1";
const CC580_ROTATE_THRESHOLD_HOURS = Number(process.env.CC580_ROTATE_THRESHOLD_HOURS || 24);
const CC580_ROTATE_ON_DEPLETED = process.env.CC580_ROTATE_ON_DEPLETED !== "0";
const CC580_CREATE_TOKEN_PATH = process.env.CC580_CREATE_TOKEN_PATH || "";
const CC580_CREATE_TOKEN_METHOD = (process.env.CC580_CREATE_TOKEN_METHOD || "POST").toUpperCase();
const CC580_CREATE_TOKEN_BODY = process.env.CC580_CREATE_TOKEN_BODY || "";
const CC580_SYNC_INTERVAL_MS = Number(process.env.CC580_SYNC_INTERVAL_MS || 10000);

let runtimeCookieFull = (CC580_COOKIE_FULL || (CC580_SESSION_COOKIE ? `session=${CC580_SESSION_COOKIE}` : "")).trim();
let loginInFlight = null;

let runtimeJnmCookieFull = (JNM_COOKIE_FULL || (JNM_SESSION_COOKIE ? `session=${JNM_SESSION_COOKIE}` : "")).trim();
let runtimeJnmBearer = JNM_API_KEY ? `Bearer ${JNM_API_KEY}` : "";
let jnmLoginInFlight = null;

const cc580TopupPaths = [...new Set([CC580_TOPUP_PATH, ...CC580_TOPUP_FALLBACK_PATHS])];
const cc580TopupCodeFields = CC580_TOPUP_CODE_FIELDS.length ? CC580_TOPUP_CODE_FIELDS : ["key", "code", "redemption_code"];
const jnmRedeemPaths = [...new Set([JNM_REDEEM_PATH, ...JNM_REDEEM_FALLBACK_PATHS])];
const jnmRedeemCodeFields = JNM_REDEEM_CODE_FIELDS.length ? JNM_REDEEM_CODE_FIELDS : ["code", "key", "redeem_code", "redemption_code"];
const topupAuthState = new Map();

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded && typeof forwarded === "string") return forwarded.split(",")[0].trim();
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function getTopupGuard(ip) {
  const now = Date.now();
  const existing = topupAuthState.get(ip) || { attempts: [], lockedUntil: 0 };
  existing.attempts = existing.attempts.filter((ts) => now - ts < CC580_TOPUP_RATE_LIMIT_WINDOW_MS);
  topupAuthState.set(ip, existing);
  return existing;
}

function checkTopupRateLimit(req) {
  const ip = getClientIp(req);
  const guard = getTopupGuard(ip);
  const now = Date.now();

  if (guard.lockedUntil > now) {
    const retryAfterSec = Math.max(1, Math.ceil((guard.lockedUntil - now) / 1000));
    return { ok: false, status: 429, error: `Too many failed top-up attempts. Retry in ${retryAfterSec}s.` };
  }

  return { ok: true, ip };
}

function markTopupFailure(ip) {
  const now = Date.now();
  const guard = getTopupGuard(ip);
  guard.attempts.push(now);

  if (guard.attempts.length >= CC580_TOPUP_RATE_LIMIT_MAX_ATTEMPTS) {
    guard.lockedUntil = now + CC580_TOPUP_LOCKOUT_MS;
    guard.attempts = [];
  }

  topupAuthState.set(ip, guard);
}

function clearTopupFailures(ip) {
  const guard = getTopupGuard(ip);
  guard.attempts = [];
  guard.lockedUntil = 0;
  topupAuthState.set(ip, guard);
}

const modelCatalog = {
  "claude-opus-4-6": { expiresAt: "2026-05-31T23:59:59Z", tokenQuota: 800000, budgetUsd: 120 },
  "gpt-5.3-codex": { expiresAt: "2026-09-30T23:59:59Z", tokenQuota: 1000000, budgetUsd: 90 },
  "claude-sonnet-4-6": { expiresAt: "2026-06-30T23:59:59Z", tokenQuota: 700000, budgetUsd: 70 }
};

const liveModelMeta = {};

function toDateFromEpochSeconds(seconds) {
  if (seconds === null || seconds === undefined || seconds === "") return null;
  if (Number(seconds) < 0) return null;
  const d = new Date(Number(seconds) * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function mergeModelMeta(model) {
  return { ...(modelCatalog[model] || {}), ...(liveModelMeta[model] || {}) };
}

function getModelMeta(model) {
  const merged = mergeModelMeta(model);
  const expiresAt = merged.expiresAt || null;
  const tokenQuota = merged.tokenQuota ?? 0;
  const budgetUsd = merged.budgetUsd ?? 0;
  const tokenUsed = merged.tokenUsed ?? null;
  const tokenLeftExternal = merged.tokenLeftExternal ?? null;

  if (!expiresAt) {
    return { expiresAt: null, hoursLeft: null, daysLeft: null, tokenQuota, budgetUsd, tokenUsed, tokenLeftExternal };
  }

  const msLeft = new Date(expiresAt).getTime() - Date.now();
  const hoursLeft = Math.max(0, Math.floor(msLeft / (1000 * 60 * 60)));
  const daysLeft = Math.max(0, Math.floor(hoursLeft / 24));
  return { expiresAt, hoursLeft, daysLeft, tokenQuota, budgetUsd, tokenUsed, tokenLeftExternal };
}

const state = {
  sessions: [
    {
      id: "subagent-01",
      agent: "claude-opus",
      model: "claude-opus-4-6",
      status: "running",
      task: "ETL pipeline hardening",
      startedAt: Date.now() - 1000 * 60 * 18,
      latestPrompt: "Patch retry logic around S3 transient failures",
      currentAction: "running tests",
      tools: ["exec", "read", "edit"],
      errors: [],
      token: { input: 34210, output: 12440, total: 46650, quota: 500000, usd: 0.42 }
    },
    {
      id: "subagent-02",
      agent: "codex",
      model: "gpt-5.3-codex",
      status: "running",
      task: "UI observability panel",
      startedAt: Date.now() - 1000 * 60 * 9,
      latestPrompt: "Implement websocket updates for live metrics",
      currentAction: "editing files",
      tools: ["read", "write"],
      errors: [],
      token: { input: 18930, output: 9310, total: 28240, quota: 500000, usd: 0.28 }
    },
    {
      id: "subagent-03",
      agent: "claude-sonnet",
      model: "claude-sonnet-4-6",
      status: "idle",
      task: "Log parser tuning",
      startedAt: Date.now() - 1000 * 60 * 31,
      latestPrompt: "Detect stack traces and classify by severity",
      currentAction: "waiting",
      tools: ["read", "exec"],
      errors: [],
      token: { input: 11104, output: 4890, total: 15994, quota: 500000, usd: 0.13 }
    }
  ],
  platform: {
    totalQuota: 2000000,
    totalUsed: 0,
    totalUsd: 0,
    budgetUsd: 150,
    alerts: []
  },
  external: {
    claude: {
      enabled: CLAUDE_SYNC_ENABLED,
      connected: false,
      lastSync: null,
      lastError: null,
      activeKeyMasked: null,
      activeKeyRaw: null,
      keyExpiresAt: null,
      keyHoursLeft: null,
      rotationEnabled: CC580_ROTATION_ENABLED,
      lastRotation: null,
      rotationStatus: "idle",
      loginConfigured: Boolean(CC580_LOGIN_USERNAME && CC580_LOGIN_PASSWORD)
    },
    cc580: {
      self: null,
      status: null,
      usage: null,
      stat: null,
      uptime: null,
      lastSync: null,
      lastError: null
    },
    Jnm: {
      configured: Boolean(JNM_API_KEY || JNM_COOKIE_FULL || JNM_SESSION_COOKIE || (JNM_LOGIN_EMAIL && JNM_LOGIN_PASSWORD)),
      connected: false,
      baseUrl: JNM_BASE_URL,
      modelsCount: null,
      sampleModels: [],
      codexModels: [],
      dashboard: null,
      statsRaw: null,
      trendRaw: null,
      modelsRaw: null,
      keysRaw: null,
      lastSync: null,
      lastError: null,
      lastWarning: null,
      loginConfigured: Boolean(JNM_LOGIN_EMAIL && JNM_LOGIN_PASSWORD)
    },
    tavily: {
      configured: Boolean(TAVILY_API_KEY || Number.isFinite(TAVILY_CREDITS_LEFT_PCT) || (Number.isFinite(TAVILY_CREDITS_LEFT) && Number.isFinite(TAVILY_CREDITS_TOTAL))),
      creditsLeftPct: Number.isFinite(TAVILY_CREDITS_LEFT_PCT)
        ? Math.max(0, Math.min(100, TAVILY_CREDITS_LEFT_PCT))
        : (Number.isFinite(TAVILY_CREDITS_LEFT) && Number.isFinite(TAVILY_CREDITS_TOTAL) && TAVILY_CREDITS_TOTAL > 0
          ? Math.max(0, Math.min(100, Math.round((TAVILY_CREDITS_LEFT / TAVILY_CREDITS_TOTAL) * 100)))
          : null),
      creditsUsed: null,
      creditsLimit: null,
      lastSync: new Date().toISOString(),
      lastError: null
    },
    gs88: {
      configured: Boolean(GS88_BASE_URL && GS88_API_KEY),
      connected: false,
      baseUrl: GS88_BASE_URL,
      model: GS88_MODEL,
      lastSync: null,
      lastError: null,
      modelsCount: null,
      totalCostUsd: 0
    },
    voyage: {
      configured: Boolean(VOYAGE_API_KEY),
      connected: Boolean(VOYAGE_API_KEY),
      model: "voyage-3-lite",
      details: "Embeddings + Reranking",
      lastSync: new Date().toISOString(),
      lastError: null
    },
    gemini: {
      configured: Boolean(GEMINI_API_KEY),
      connected: Boolean(GEMINI_API_KEY),
      model: "Gemini 2.0 Flash",
      details: "Image generation only",
      lastSync: new Date().toISOString(),
      lastError: null
    },
    opencode: {
      enabled: OPENCODE_ENABLED,
      configured: false,
      connected: false,
      version: null,
      trial: openCodeTrialConfig,
      lastSync: null,
      lastError: null
    }
  },
  modelAnalytics: {
    distribution: [],
    trend: [],
    ranking: []
  },
  events: []
};

const LOCAL_SCRAPER_LOG_LIMIT = 200;

const localScraperState = {
  running: false,
  paused: false,
  stopRequested: false,
  startedAt: null,
  finishedAt: null,
  completed: 0,
  total: 0,
  lastMessage: null,
  lastSummary: null,
  lastError: null,
  logs: []
};

function addLocalScraperLog(level, message, meta = null) {
  const entry = {
    ts: new Date().toISOString(),
    level: String(level || "info").toLowerCase(),
    message: String(message || "").trim(),
    meta: meta && typeof meta === "object" ? meta : null
  };

  localScraperState.logs.push(entry);
  if (localScraperState.logs.length > LOCAL_SCRAPER_LOG_LIMIT) {
    localScraperState.logs = localScraperState.logs.slice(-LOCAL_SCRAPER_LOG_LIMIT);
  }
}

let localScraperControl = null;
let localScraperModulesPromise = null;

function localScraperLibFile(name) {
  const candidates = [
    path.join(__dirname, "..", "local-scraper", "src", "lib", name),
    path.join(__dirname, "..", "..", "github-backups", "calvoclaudio400", "openclaw-workspace", "local-scraper", "src", "lib", name),
    path.join(__dirname, "..", "..", "github-backups", "github-backups", "calvoclaudio400", "openclaw-workspace", "local-scraper", "src", "lib", name)
  ];

  const found = candidates.find((file) => {
    try {
      return fs.existsSync(file);
    } catch {
      return false;
    }
  });

  return found || candidates[0];
}

async function loadLocalScraperModules() {
  if (!localScraperModulesPromise) {
    localScraperModulesPromise = (async () => {
      const [configMod, webshareMod, scraperMod, browserMod, ioMod, reoonMod] = await Promise.all([
        import(pathToFileURL(localScraperLibFile("dashboardConfig.js")).href),
        import(pathToFileURL(localScraperLibFile("webshare.js")).href),
        import(pathToFileURL(localScraperLibFile("dashboardScraper.js")).href),
        import(pathToFileURL(localScraperLibFile("browserScraper.js")).href),
        import(pathToFileURL(localScraperLibFile("io.js")).href),
        import(pathToFileURL(localScraperLibFile("reoon.js")).href)
      ]);

      return {
        readDashboardConfig: configMod.readDashboardConfig,
        writeDashboardConfig: configMod.writeDashboardConfig,
        normalizeDashboardConfig: configMod.normalizeDashboardConfig,
        ensureDashboardConfig: configMod.ensureDashboardConfig,
        fetchWebshareProxies: webshareMod.fetchWebshareProxies,
        parseProxyList: webshareMod.parseProxyList,
        runDashboardScrape: scraperMod.runDashboardScrape,
        checkBrowserAutomationReady: browserMod.checkBrowserAutomationReady,
        readDashboardLatest: ioMod.readDashboardLatest,
        verifyEmailWithReoon: reoonMod.verifyEmailWithReoon
      };
    })().catch((err) => {
      localScraperModulesPromise = null;
      throw err;
    });
  }

  return localScraperModulesPromise;
}

function summarizeLocalScraperRun(run) {
  const meta = run?.meta || {};
  return {
    targetMode: meta.targetMode || "google-maps-full",
    executionMode: meta.executionMode || "http",
    startedAt: meta.startedAt || null,
    finishedAt: meta.finishedAt || null,
    durationMs: meta.durationMs || 0,
    plannedJobCount: meta.plannedJobCount || meta.jobCount || 0,
    jobCount: meta.jobCount || 0,
    successCount: meta.successCount || 0,
    failureCount: meta.failureCount || 0,
    proxyPoolSize: meta.proxyPoolSize || 0,
    proxySource: meta.proxySource || "none",
    proxyError: meta.proxyError || null,
    maxThreads: meta.maxThreads || 1,
    maxListings: meta.maxListings || 0,
    waitTimeSec: meta.waitTimeSec || 0,
    reoonEnabled: Boolean(meta.reoonEnabled),
    reoonMode: meta.reoonMode || "quick",
    reoonCheckedCount: meta.reoonCheckedCount || 0,
    reoonValidCount: meta.reoonValidCount || 0,
    reoonInvalidCount: meta.reoonInvalidCount || 0,
    reoonRiskyCount: meta.reoonRiskyCount || 0,
    reoonUnknownCount: meta.reoonUnknownCount || 0,
    reoonErrorCount: meta.reoonErrorCount || 0,
    stopped: Boolean(meta.stopped)
  };
}

async function getLocalScraperLatestSafe(config = null) {
  try {
    const modules = await loadLocalScraperModules();
    const saveDir = config?.output?.saveDir || "";
    return await modules.readDashboardLatest({ saveDir });
  } catch {
    return null;
  }
}

function parseKeywordLines(value) {
  return String(value || "")
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function uniqLower(values = []) {
  const seen = new Set();
  const out = [];
  for (const raw of values) {
    const v = String(raw || "").trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

function expandKeywordsLocal({ mainKeywords, locationHints = [], maxKeywords = 60 }) {
  const base = uniqLower(mainKeywords);
  if (!base.length) throw new Error("main keywords required");

  const cap = Math.max(10, Math.min(200, Number(maxKeywords) || 60));
  const locations = uniqLower(locationHints).slice(0, 20);

  const modifiers = [
    "near me",
    "reviews",
    "best",
    "top rated",
    "open now",
    "free consultation",
    "emergency",
    "same day",
    "specialist",
    "affordable",
    "with financing",
    "walk in"
  ];

  const out = [];
  for (const k of base) {
    out.push(k);
    for (const m of modifiers) out.push(`${k} ${m}`);
    out.push(`${k} service`);
    out.push(`${k} company`);
  }

  for (const loc of locations) {
    for (const k of base) {
      out.push(`${k} ${loc}`);
      out.push(`${k} in ${loc}`);
      out.push(`${k} ${loc} reviews`);
      out.push(`best ${k} ${loc}`);
    }
  }

  return uniqLower(out).slice(0, cap);
}

async function expandKeywordsWithGemini({ apiKey, mainKeywords, locationHints = [], maxKeywords = 60 }) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("missing gemini api key");

  const base = uniqLower(mainKeywords);
  if (!base.length) throw new Error("main keywords required");

  const loc = uniqLower(locationHints).slice(0, 20);
  const cap = Math.max(10, Math.min(200, Number(maxKeywords) || 60));

  const prompt = [
    "You are a local lead generation keyword strategist.",
    "Generate niche long-tail service keywords from the given base keywords.",
    "Rules:",
    "- Output JSON only.",
    "- Return object: { \"keywords\": string[] }",
    `- Maximum ${cap} keywords total.`,
    "- Commercial intent only.",
    "- No duplicates.",
    `Base keywords: ${JSON.stringify(base)}`,
    `Location hints: ${JSON.stringify(loc)}`
  ].join("\n");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        responseMimeType: "application/json"
      }
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`gemini_http_${res.status}${body ? `: ${body.slice(0, 180)}` : ""}`);
  }

  const json = await res.json().catch(() => ({}));
  const text = json?.candidates?.[0]?.content?.parts?.map((p) => p?.text || "").join("\n") || "";
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { keywords: parseKeywordLines(text) };
  }

  return uniqLower(parsed?.keywords || []).slice(0, cap);
}

function money(value) {
  return Number(value.toFixed(4));
}

function normalizeKeyPrefix(key) {
  if (!key) return null;
  return key.startsWith("sk-") ? key : `sk-${key}`;
}

function maskKey(key) {
  if (!key || key.length < 12) return "***";
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

function recomputeModelAnalytics() {
  const byModel = {};
  state.sessions.forEach((s) => {
    if (!byModel[s.model]) byModel[s.model] = { model: s.model, usd: 0, tokens: 0, calls: 0 };
    byModel[s.model].usd += s.token.usd;
    byModel[s.model].tokens += s.token.total;
    byModel[s.model].calls += 1;
  });

  const distribution = Object.values(byModel)
    .map((m) => {
      const meta = getModelMeta(m.model);
      const usd = money(m.usd);
      const tokenQuota = meta.tokenQuota || 0;
      const budgetUsd = meta.budgetUsd || 0;

      let tokenLeft = tokenQuota > 0 ? Math.max(0, tokenQuota - m.tokens) : null;
      if (meta.tokenLeftExternal !== null && meta.tokenLeftExternal !== undefined) tokenLeft = meta.tokenLeftExternal;

      let tokenUsed = m.tokens;
      if (meta.tokenUsed !== null && meta.tokenUsed !== undefined) tokenUsed = meta.tokenUsed;

      const budgetLeft = budgetUsd > 0 ? Math.max(0, money(budgetUsd - usd)) : null;
      const tokenUsedPct = tokenQuota > 0 ? Math.min(100, Math.round((tokenUsed / tokenQuota) * 100)) : null;
      const budgetUsedPct = budgetUsd > 0 ? Math.min(100, Math.round((usd / budgetUsd) * 100)) : null;

      return {
        ...m,
        tokens: tokenUsed,
        usd,
        ...meta,
        tokenLeft,
        budgetLeft,
        tokenUsedPct,
        budgetUsedPct
      };
    })
    .sort((a, b) => b.usd - a.usd);

  state.modelAnalytics.distribution = distribution;
  state.modelAnalytics.ranking = distribution.map((m, idx) => ({
    rank: idx + 1,
    model: m.model,
    usd: m.usd,
    tokens: m.tokens,
    calls: m.calls
  }));

  const currentPoint = {
    ts: new Date().toISOString(),
    totalUsd: money(state.platform.totalUsd),
    byModel: Object.fromEntries(distribution.map((d) => [d.model, d.usd]))
  };

  state.modelAnalytics.trend.push(currentPoint);
  state.modelAnalytics.trend = state.modelAnalytics.trend.slice(-24);
}

function refreshTotals() {
  state.platform.totalUsed = state.sessions.reduce((sum, s) => sum + s.token.total, 0);
  state.platform.totalUsd = money(state.sessions.reduce((sum, s) => sum + s.token.usd, 0));

  const alerts = [];
  state.sessions.forEach((s) => {
    const usagePct = Math.round((s.token.total / s.token.quota) * 100);
    if (usagePct > 80) alerts.push(`${s.id} token usage > 80%`);
    if (s.errors.length) alerts.push(`${s.id} has ${s.errors.length} parse/runtime errors`);
  });

  const budgetLeft = state.platform.budgetUsd - state.platform.totalUsd;
  if (budgetLeft < state.platform.budgetUsd * 0.2) {
    alerts.push(`budget left below 20% ($${budgetLeft.toFixed(2)} remaining)`);
  }

  if (state.external.claude.lastError) alerts.push(`claude sync: ${state.external.claude.lastError}`);
  if (state.external.Jnm.lastError && state.external.Jnm.configured) alerts.push(`Jnm sync: ${state.external.Jnm.lastError}`);

  state.platform.alerts = alerts;
  recomputeModelAnalytics();
}

function addEvent(type, text, sessionId = null) {
  state.events.unshift({
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    ts: new Date().toISOString(),
    type,
    text,
    sessionId
  });
  state.events = state.events.slice(0, 120);
}

function getRequestHeaders(overrides = {}) {
  const headers = {
    Accept: "application/json, text/plain, */*",
    Referer: `${CC580_BASE_URL}/console/token`,
    ...overrides
  };
  if (runtimeCookieFull) headers.Cookie = runtimeCookieFull;
  if (CC580_USER_ID) headers["new-api-user"] = CC580_USER_ID;
  return headers;
}

function getHoursLeftFromEpochSeconds(expiredTime) {
  if (!expiredTime) return null;
  return Math.max(0, Math.floor((Number(expiredTime) * 1000 - Date.now()) / (1000 * 60 * 60)));
}

function shouldRotateKey(item) {
  if (!item) return false;
  const hoursLeft = getHoursLeftFromEpochSeconds(item.expired_time);
  const depleted = item.unlimited_quota ? false : Number(item.remain_quota || 0) <= 0;
  const nearExpiry = hoursLeft !== null && hoursLeft <= CC580_ROTATE_THRESHOLD_HOURS;
  return (CC580_ROTATE_ON_DEPLETED && depleted) || nearExpiry;
}

function getDataSelfPath() {
  const end = Math.floor(Date.now() / 1000);
  const start = end - 24 * 60 * 60;
  return `/api/data/self?start_timestamp=${start}&end_timestamp=${end}&default_time=hour`;
}

function extractCookiePairsFromSetCookie(res) {
  const lines = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);

  const pairs = [];
  lines.forEach((line) => {
    if (!line) return;
    // If multiple cookies are flattened, grab all name=value pairs before semicolons.
    const maybeCombined = line.split(/,(?=[^;,]+=)/g);
    maybeCombined.forEach((part) => {
      const pair = String(part).split(";")[0].trim();
      if (pair.includes("=")) pairs.push(pair);
    });
  });

  return [...new Set(pairs)];
}

async function loginToCc580() {
  if (!CC580_LOGIN_USERNAME || !CC580_LOGIN_PASSWORD) {
    throw new Error("login_credentials_missing");
  }

  if (loginInFlight) return loginInFlight;

  loginInFlight = (async () => {
    const headers = {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/json",
      Referer: `${CC580_BASE_URL}/login`
    };

    const res = await fetch(`${CC580_BASE_URL}${CC580_LOGIN_PATH}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        username: CC580_LOGIN_USERNAME,
        password: CC580_LOGIN_PASSWORD
      })
    });

    if (!res.ok) throw new Error(`login_http_${res.status}`);

    const json = await res.json().catch(() => ({}));
    if (json?.success === false) throw new Error("login_failed");

    const cookiePairs = extractCookiePairsFromSetCookie(res);
    const sessionPair = cookiePairs.find((p) => p.startsWith("session="));

    if (sessionPair) {
      runtimeCookieFull = sessionPair;
    } else if (cookiePairs.length) {
      runtimeCookieFull = cookiePairs.join("; ");
    } else {
      throw new Error("login_missing_set_cookie");
    }

    state.external.claude.lastError = null;
    addEvent("sync", "cc580 auto-login refreshed session cookie");
    return true;
  })();

  try {
    return await loginInFlight;
  } finally {
    loginInFlight = null;
  }
}

async function fetchJsonSafe(url, opts = {}) {
  const makeRequest = () => {
    const headers = getRequestHeaders(opts.headers || {});
    return fetch(url, {
      method: opts.method || "GET",
      headers,
      body: opts.body
    });
  };

  let res = await makeRequest();

  if (res.status === 401 && CC580_LOGIN_USERNAME && CC580_LOGIN_PASSWORD) {
    await loginToCc580();
    res = await makeRequest();
  }

  if (!res.ok) throw new Error(`http_${res.status}`);
  return res.json();
}

function joinUrl(base, pathLike) {
  if (/^https?:\/\//i.test(pathLike)) return pathLike;
  return `${String(base || "").replace(/\/+$/, "")}/${String(pathLike || "").replace(/^\/+/, "")}`;
}

function pickPath(obj, paths) {
  for (const pathStr of paths) {
    const value = pathStr.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}

function toNum(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function getDateKeyInTimezone(date, timeZone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function getTimezoneOffsetMinutes(date, timeZone) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });

  const parts = Object.fromEntries(
    dtf
      .formatToParts(date)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, p.value])
  );

  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );

  return Math.round((asUtc - date.getTime()) / 60000);
}

function getRecentDateKeysInTimezone(timeZone, count = 3) {
  const now = new Date();
  const dayMs = 24 * 60 * 60 * 1000;
  const offsetMin = getTimezoneOffsetMinutes(now, timeZone);
  const shiftedNowMs = now.getTime() + offsetMin * 60000;
  const startOfTodayShiftedMs = Math.floor(shiftedNowMs / dayMs) * dayMs;

  return Array.from({ length: count }, (_, i) => {
    const shiftedTargetMs = startOfTodayShiftedMs - i * dayMs;
    const targetDate = new Date(shiftedTargetMs - offsetMin * 60000);
    return getDateKeyInTimezone(targetDate, timeZone);
  });
}

function getNextMidnightIsoInTimezone(timeZone) {
  const now = new Date();
  const dayMs = 24 * 60 * 60 * 1000;
  const offsetMin = getTimezoneOffsetMinutes(now, timeZone);
  const shiftedNowMs = now.getTime() + offsetMin * 60000;
  const nextShiftedMidnightMs = (Math.floor(shiftedNowMs / dayMs) + 1) * dayMs;
  return new Date(nextShiftedMidnightMs - offsetMin * 60000).toISOString();
}

function buildRecentDailyUsageFromTrend(trendSource, dashboard) {
  const trendContainer = trendSource?.data || trendSource || {};
  const trendRows = Array.isArray(trendContainer)
    ? trendContainer
    : Array.isArray(trendContainer?.trend)
    ? trendContainer.trend
    : [];

  const rowByDate = new Map();
  for (const row of trendRows) {
    const rawDate = pickPath(row, ["date", "day", "ds", "time", "bucket"]);
    if (!rawDate) continue;
    const dateKey = String(rawDate).slice(0, 10).replaceAll("/", "-");
    rowByDate.set(dateKey, {
      date: dateKey,
      requests: toNum(pickPath(row, ["requests", "request_count", "count"])),
      tokens: toNum(pickPath(row, ["total_tokens", "tokens", "token_used"])),
      cost: toNum(pickPath(row, ["actual_cost", "cost", "total_cost"]))
    });
  }

  const recentKeys = getRecentDateKeysInTimezone(JNM_RESET_TIMEZONE, 3);
  return recentKeys.map((dateKey, idx) => {
    const found = rowByDate.get(dateKey);
    if (found) return found;

    if (idx === 0) {
      return {
        date: dateKey,
        requests: dashboard.todayRequests,
        tokens: dashboard.todayTokens,
        cost: dashboard.todayCost
      };
    }

    return { date: dateKey, requests: null, tokens: null, cost: null };
  });
}

function getJnmHeaders(extra = {}) {
  const headers = {
    Accept: "application/json, text/plain, */*",
    Referer: `${JNM_BASE_URL}/dashboard`,
    ...extra
  };

  if (runtimeJnmCookieFull) headers.Cookie = runtimeJnmCookieFull;
  if (!runtimeJnmCookieFull && runtimeJnmBearer && !headers.Authorization) headers.Authorization = runtimeJnmBearer;

  return headers;
}

async function loginToJnm() {
  if (!JNM_LOGIN_EMAIL || !JNM_LOGIN_PASSWORD) throw new Error("JNM_login_credentials_missing");
  if (JnmLoginInFlight) return JnmLoginInFlight;

  JnmLoginInFlight = (async () => {
    const res = await fetch(joinUrl(JNM_BASE_URL, JNM_LOGIN_PATH), {
      method: "POST",
      headers: {
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        Referer: `${JNM_BASE_URL}/login`
      },
      body: JSON.stringify({
        email: JNM_LOGIN_EMAIL,
        password: JNM_LOGIN_PASSWORD
      })
    });

    if (!res.ok) throw new Error(`JNM_login_http_${res.status}`);

    const json = await res.json().catch(() => ({}));
    if (json?.success === false) throw new Error("JNM_login_failed");

    const cookiePairs = extractCookiePairsFromSetCookie(res);
    if (cookiePairs.length) {
      runtimeJnmCookieFull = cookiePairs.join("; ");
    }

    const tokenCandidate = pickPath(json, [
      "data.accessToken",
      "data.access_token",
      "data.token",
      "token",
      "accessToken",
      "access_token"
    ]);
    if (!runtimeJnmCookieFull && tokenCandidate) {
      runtimeJnmBearer = String(tokenCandidate).startsWith("Bearer ") ? String(tokenCandidate) : `Bearer ${tokenCandidate}`;
    }

    if (!runtimeJnmCookieFull && !runtimeJnmBearer) throw new Error("JNM_login_no_auth_material");

    addEvent("sync", "Jnm auto-login refreshed auth");
    return true;
  })();

  try {
    return await JnmLoginInFlight;
  } finally {
    JnmLoginInFlight = null;
  }
}

async function JnmFetchJson(pathLike, opts = {}) {
  const url = joinUrl(JNM_BASE_URL, pathLike);

  const doReq = () => fetch(url, {
    method: opts.method || "GET",
    headers: getJnmHeaders(opts.headers || {}),
    body: opts.body
  });

  let res = await doReq();

  if (res.status === 401 && JNM_LOGIN_EMAIL && JNM_LOGIN_PASSWORD) {
    await loginToJnm();
    res = await doReq();
  }

  if (!res.ok) throw new Error(`http_${res.status}`);
  return res.json();
}

async function JnmFetchFirst(paths) {
  let lastErr = null;
  for (const p of paths) {
    try {
      return await JnmFetchJson(p);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("JNM_fetch_failed");
}

async function fetchJnmRouterDetails() {
  state.external.Jnm.configured = Boolean(
    JNM_API_KEY || runtimeJnmCookieFull || (JNM_LOGIN_EMAIL && JNM_LOGIN_PASSWORD)
  );
  state.external.Jnm.baseUrl = JNM_BASE_URL;

  if (!state.external.Jnm.configured) {
    state.external.Jnm.connected = false;
    state.external.Jnm.lastSync = new Date().toISOString();
    state.external.Jnm.lastError = "JNM_auth_missing";
    state.external.Jnm.lastWarning = null;
    state.external.Jnm.modelsCount = null;
    state.external.Jnm.sampleModels = [];
    state.external.Jnm.codexModels = [];
    state.external.Jnm.dashboard = null;
    state.external.Jnm.statsRaw = null;
    state.external.Jnm.trendRaw = null;
    state.external.Jnm.modelsRaw = null;
    state.external.Jnm.keysRaw = null;
    return;
  }

  try {
    const [modelsRes, statsRes, trendRes, modelsUsageRes, usageStatsRes, keysRes, subscriptionsRes] = await Promise.allSettled([
      JnmFetchFirst([JNM_MODELS_PATH, "/api/v1/models"]),
      JnmFetchJson(JNM_DASHBOARD_STATS_PATH),
      JnmFetchJson(JNM_DASHBOARD_TREND_PATH),
      JnmFetchJson(JNM_DASHBOARD_MODELS_PATH),
      JnmFetchJson(JNM_USAGE_STATS_PATH),
      JnmFetchFirst([JNM_KEYS_PATH, "/api/v1/keys"]),
      JnmFetchFirst([JNM_SUBSCRIPTIONS_PATH, "/api/v1/subscriptions", "/subscriptions"])
    ]);

    const modelsJson = modelsRes.status === "fulfilled" ? modelsRes.value : null;
    const dashboardStatsJson = statsRes.status === "fulfilled" ? statsRes.value : null;
    const trendJson = trendRes.status === "fulfilled" ? trendRes.value : null;
    const modelsUsageJson = modelsUsageRes.status === "fulfilled" ? modelsUsageRes.value : null;
    const usageStatsJson = usageStatsRes.status === "fulfilled" ? usageStatsRes.value : null;
    const keysJson = keysRes.status === "fulfilled" ? keysRes.value : null;
    const subscriptionsJson = subscriptionsRes.status === "fulfilled" ? subscriptionsRes.value : null;

    const rawModels = Array.isArray(modelsJson?.data)
      ? modelsJson.data
      : Array.isArray(modelsJson?.models)
      ? modelsJson.models
      : [];

    const modelNames = rawModels
      .map((m) => (typeof m === "string" ? m : m?.id || m?.name || null))
      .filter(Boolean);

    const codexModels = modelNames.filter((n) => /codex|gpt-5|Jnm/i.test(String(n)));

    const dashboardData = dashboardStatsJson?.data || dashboardStatsJson || {};
    const usageStatsData = usageStatsJson?.data || usageStatsJson || {};
    const keysData = keysJson?.data || keysJson || [];

    const dashboard = {
      balance: toNum(pickPath(dashboardData, ["balance", "current_balance", "account.balance"])) || 0,
      dailyQuota: toNum(pickPath(dashboardData, ["daily_quota", "quota", "daily_limit"])) || 200000000,
      todayUsed: toNum(pickPath(dashboardData, ["today_used", "used_today", "today_consumption"])) || 0,
      inputTokens: toNum(pickPath(usageStatsData, ["input_tokens", "total_input_tokens", "tokens.input"])) || 0,
      outputTokens: toNum(pickPath(usageStatsData, ["output_tokens", "total_output_tokens", "tokens.output"])) || 0,
      requests: toNum(pickPath(dashboardData, ["requests", "total_requests", "request_count"])) || 0,
      successRequests: toNum(pickPath(dashboardData, ["success_requests", "successful_requests"])) || 0,
      failedRequests: toNum(pickPath(dashboardData, ["failed_requests", "failure_count"])) || 0
    };

    const failed = [modelsRes, statsRes, trendRes, modelsUsageRes, usageStatsRes, keysRes, subscriptionsRes].filter((r) => r.status === "rejected");
    const failureMsg = failed.length ? String(failed[0].reason?.message || failed[0].reason || "partial_fetch_failed") : null;
    const hasCoreDashboardMetrics = [dashboard.todayRequests, dashboard.todayCost, dashboard.todayTokens, dashboard.totalTokens]
      .some((v) => v !== null && v !== undefined);

    state.external.Jnm.connected = hasCoreDashboardMetrics || modelNames.length > 0 || failed.length === 0;
    state.external.Jnm.lastSync = new Date().toISOString();
    state.external.Jnm.lastError = hasCoreDashboardMetrics ? null : failureMsg;
    state.external.Jnm.lastWarning = hasCoreDashboardMetrics && failureMsg ? failureMsg : null;
    state.external.Jnm.modelsCount = modelNames.length;
    state.external.Jnm.sampleModels = modelNames.slice(0, 6);
    state.external.Jnm.codexModels = codexModels.slice(0, 6);
    state.external.Jnm.dashboard = dashboard;
    state.external.Jnm.statsRaw = dashboardStatsJson?.data || dashboardStatsJson || null;
    state.external.Jnm.trendRaw = trendJson?.data || trendJson || null;
    state.external.Jnm.modelsRaw = modelsUsageJson?.data || modelsUsageJson || null;
    state.external.Jnm.keysRaw = keysData;
  } catch (err) {
    state.external.Jnm.connected = false;
    state.external.Jnm.lastSync = new Date().toISOString();
    state.external.Jnm.lastError = String(err.message || err);
    state.external.Jnm.lastWarning = null;
  }
}

async function createNewTokenOn580() {
  if (!CC580_CREATE_TOKEN_PATH) throw new Error("rotation_missing_create_path");

  const opts = {
    method: CC580_CREATE_TOKEN_METHOD,
    headers: {},
    body: undefined
  };

  if (CC580_CREATE_TOKEN_BODY) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = CC580_CREATE_TOKEN_BODY;
  }

  const json = await fetchJsonSafe(`${CC580_BASE_URL}${CC580_CREATE_TOKEN_PATH}`, opts);
  const success = json?.success ?? true;
  if (!success) throw new Error("rotation_create_failed");

  return json;
}

async function redeemTopupCodeOn580(code) {
  let lastError = "topup_failed";

  for (const pathLike of cc580TopupPaths) {
    for (const fieldName of cc580TopupCodeFields) {
      try {
        const payload = { [fieldName]: code };
        const json = await fetchJsonSafe(joinUrl(CC580_BASE_URL, pathLike), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Referer: `${CC580_BASE_URL}/console/topup`
          },
          body: JSON.stringify(payload)
        });

        return {
          ok: json?.success !== false,
          path: pathLike,
          field: fieldName,
          response: json
        };
      } catch (err) {
        lastError = `${String(err.message || err)} (${pathLike}:${fieldName})`;
      }
    }
  }

  throw new Error(lastError);
}

async function redeemCodeOnJnm(code) {
  let lastError = "JNM_redeem_failed";

  for (const pathLike of JnmRedeemPaths) {
    for (const fieldName of JnmRedeemCodeFields) {
      try {
        const payload = { [fieldName]: code };
        const json = await JnmFetchJson(pathLike, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Referer: `${JNM_BASE_URL}/redeem`
          },
          body: JSON.stringify(payload)
        });

        const ok = json?.success !== false && json?.ok !== false;
        return {
          ok,
          path: pathLike,
          field: fieldName,
          response: json
        };
      } catch (err) {
        lastError = `${String(err.message || err)} (${pathLike}:${fieldName})`;
      }
    }
  }

  throw new Error(lastError);
}

async function syncClaudeFrom580() {
  if (!CLAUDE_SYNC_ENABLED) return;
  if (!runtimeCookieFull && !(CC580_LOGIN_USERNAME && CC580_LOGIN_PASSWORD)) return;

  try {
    const fetchList = async () => fetchJsonSafe(`${CC580_BASE_URL}${CC580_TOKEN_PATH}`);

    let json = await fetchList();
    let items = json?.data?.items || [];
    let item = items[0];
    if (!item) throw new Error("no_token_items");

    if (CC580_ROTATION_ENABLED && shouldRotateKey(item)) {
      state.external.claude.rotationStatus = "rotating";
      addEvent("sync", "claude key rotation triggered");
      try {
        await createNewTokenOn580();
        state.external.claude.lastRotation = new Date().toISOString();
        state.external.claude.rotationStatus = "rotated";

        // re-fetch latest token list after create
        json = await fetchList();
        items = json?.data?.items || [];
        item = items[0] || item;
      } catch (rotateErr) {
        state.external.claude.rotationStatus = "error";
        state.external.claude.lastError = `rotation_failed:${String(rotateErr?.message || rotateErr)}`;
        addEvent("warn", `claude rotation failed, keeping existing key: ${String(rotateErr?.message || rotateErr)}`);
      }
    } else {
      state.external.claude.rotationStatus = "idle";
    }

    const expiresAt = toDateFromEpochSeconds(item.expired_time);
    const tokenUsed = Number(item.used_quota || 0);
    const tokenLeft = item.unlimited_quota ? null : Math.max(0, Number(item.remain_quota || 0));
    const tokenQuota = item.unlimited_quota ? 0 : tokenUsed + Math.max(0, Number(item.remain_quota || 0));

    // Map external Claude token data to both Claude models (shared subscription bucket)
    ["claude-opus-4-6", "claude-sonnet-4-6"].forEach((model) => {
      liveModelMeta[model] = {
        ...(liveModelMeta[model] || {}),
        expiresAt,
        tokenQuota,
        tokenUsed,
        tokenLeftExternal: tokenLeft,
        budgetUsd: 0 // unknown from endpoint; keep as n/a in UI
      };
    });

    const normalizedKey = normalizeKeyPrefix(item.key);

    state.external.claude.connected = true;
    state.external.claude.lastSync = new Date().toISOString();
    state.external.claude.lastError = null;
    state.external.claude.activeKeyMasked = maskKey(normalizedKey);
    state.external.claude.activeKeyRaw = normalizedKey;
    state.external.claude.keyExpiresAt = expiresAt;
    state.external.claude.keyHoursLeft = expiresAt
      ? Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60 * 60)))
      : null;

    // Mirror cc.580ai console endpoints
    try {
      const [selfJson, statusJson, usageJson, statJson, uptimeJson] = await Promise.all([
        fetchJsonSafe(`${CC580_BASE_URL}/api/user/self`),
        fetchJsonSafe(`${CC580_BASE_URL}/api/status`),
        fetchJsonSafe(`${CC580_BASE_URL}${getDataSelfPath()}`),
        fetchJsonSafe(`${CC580_BASE_URL}/api/log/self/stat`),
        fetchJsonSafe(`${CC580_BASE_URL}/api/uptime/status`)
      ]);

      state.external.cc580.self = selfJson?.data || selfJson || null;
      state.external.cc580.status = statusJson?.data || statusJson || null;
      state.external.cc580.usage = usageJson?.data || usageJson || null;
      state.external.cc580.stat = statJson?.data || statJson || null;
      state.external.cc580.uptime = uptimeJson?.data || uptimeJson || null;
      state.external.cc580.lastSync = new Date().toISOString();
      state.external.cc580.lastError = null;
    } catch (consoleErr) {
      state.external.cc580.lastSync = new Date().toISOString();
      state.external.cc580.lastError = String(consoleErr.message || consoleErr);
    }

    addEvent("sync", `claude key sync ok (${state.external.claude.activeKeyMasked})`);
    refreshTotals();
  } catch (err) {
    state.external.claude.connected = false;
    state.external.claude.lastSync = new Date().toISOString();
    state.external.claude.lastError = String(err.message || err);
    state.external.claude.rotationStatus = "error";
    addEvent("error", `claude key sync failed: ${state.external.claude.lastError}`);
    refreshTotals();
  }
}

async function fetchTavilyDetails() {
  const fallbackPct = Number.isFinite(TAVILY_CREDITS_LEFT_PCT)
    ? Math.max(0, Math.min(100, TAVILY_CREDITS_LEFT_PCT))
    : (Number.isFinite(TAVILY_CREDITS_LEFT) && Number.isFinite(TAVILY_CREDITS_TOTAL) && TAVILY_CREDITS_TOTAL > 0
      ? Math.max(0, Math.min(100, Math.round((TAVILY_CREDITS_LEFT / TAVILY_CREDITS_TOTAL) * 100)))
      : null);

  if (!TAVILY_API_KEY) {
    state.external.tavily.configured = fallbackPct !== null;
    state.external.tavily.creditsLeftPct = fallbackPct;
    state.external.tavily.lastSync = new Date().toISOString();
    state.external.tavily.lastError = fallbackPct === null ? "tavily_api_key_missing" : null;
    return;
  }

  const endpoints = ["/usage", "/v1/usage", "/account/usage", "/v1/account/usage"];
  let lastErr = null;

  for (const ep of endpoints) {
    try {
      const res = await fetch(joinUrl(TAVILY_BASE_URL, ep), {
        method: "GET",
        headers: {
          "Accept": "application/json",
          "Authorization": `Bearer ${TAVILY_API_KEY}`,
          "x-api-key": TAVILY_API_KEY
        }
      });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const json = await res.json().catch(() => ({}));
      const data = json?.data || json || {};
      const used = toNum(pickPath(data, [
        "credits_used",
        "used_credits",
        "usage.credits_used",
        "usage.used",
        "account.plan_usage",
        "key.usage",
        "plan_usage"
      ]));
      const limit = toNum(pickPath(data, [
        "credits_limit",
        "total_credits",
        "plan.credits_limit",
        "usage.limit",
        "account.plan_limit",
        "key.limit",
        "plan_limit"
      ]));
      let remaining = toNum(pickPath(data, [
        "credits_remaining",
        "remaining_credits",
        "usage.remaining",
        "account.plan_remaining",
        "remaining"
      ]));

      if (remaining === null && used !== null && limit !== null && limit > 0) {
        remaining = Math.max(0, limit - used);
      }

      let pct = null;
      if (remaining !== null && limit && limit > 0) pct = Math.round((remaining / limit) * 100);
      else if (used !== null && limit && limit > 0) pct = Math.round(((limit - used) / limit) * 100);
      else if (fallbackPct !== null) pct = fallbackPct;

      state.external.tavily.configured = true;
      state.external.tavily.creditsUsed = used;
      state.external.tavily.creditsLimit = limit;
      state.external.tavily.creditsLeftPct = pct !== null ? Math.max(0, Math.min(100, pct)) : null;
      state.external.tavily.lastSync = new Date().toISOString();
      state.external.tavily.lastError = null;
      return;
    } catch (err) {
      lastErr = err;
    }
  }

  state.external.tavily.configured = true;
  state.external.tavily.creditsLeftPct = fallbackPct;
  state.external.tavily.lastSync = new Date().toISOString();
  state.external.tavily.lastError = String(lastErr?.message || "tavily_usage_fetch_failed");
}

async function fetchGs88Details() {
  try {
    state.external.gs88.configured = Boolean(GS88_BASE_URL && GS88_API_KEY);
    state.external.gs88.baseUrl = GS88_BASE_URL;
    state.external.gs88.model = GS88_MODEL;
    state.external.gs88.lastSync = new Date().toISOString();

    if (!(GS88_BASE_URL && GS88_API_KEY)) {
      state.external.gs88.connected = false;
      state.external.gs88.lastError = "gs88_auth_missing";
      state.external.gs88.modelsCount = null;
      state.external.gs88.totalCostUsd = null;
      state.external.gs88.todayTokens = null;
      state.external.gs88.balance = null;
      return;
    }

    // Try to fetch from dashboard page for live data using Puppeteer
    console.log('[GS88] Starting Puppeteer fetch...');
    const dashboardData = await fetchGs88DashboardWithPuppeteer();
    console.log('[GS88] Puppeteer result:', JSON.stringify(dashboardData).slice(0, 200));
    
    // Fetch models count from API
    let modelsCount = null;
    try {
      const res = await fetch(`${GS88_BASE_URL.replace(/\/$/, "")}/models`, {
        headers: {
          Authorization: `Bearer ${GS88_API_KEY}`,
          "Content-Type": "application/json"
        }
      });
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        const models = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
        modelsCount = models.length;
      }
    } catch {}
    
    if (dashboardData.error) {
      state.external.gs88.connected = true;
      state.external.gs88.lastError = dashboardData.error;
      state.external.gs88.modelsCount = modelsCount;
      state.external.gs88.totalCostUsd = null;
      state.external.gs88.todayTokens = null;
      state.external.gs88.balance = null;
      state.external.gs88.totalCost = null;
      state.external.gs88.totalTokens = null;
    } else {
      state.external.gs88.connected = true;
      state.external.gs88.lastError = null;
      state.external.gs88.modelsCount = modelsCount;
      // Use typeof check to preserve 0 values (0 is falsy but valid)
      state.external.gs88.totalCostUsd = typeof dashboardData.todayCost === 'number' ? dashboardData.todayCost : null;
      state.external.gs88.todayTokens = typeof dashboardData.todayTokens === 'number' ? dashboardData.todayTokens : null;
      state.external.gs88.balance = typeof dashboardData.balance === 'number' ? dashboardData.balance : null;
      state.external.gs88.totalCost = typeof dashboardData.totalCost === 'number' ? dashboardData.totalCost : null;
      state.external.gs88.totalTokens = typeof dashboardData.totalTokens === 'number' ? dashboardData.totalTokens : null;
    }
  } catch (err) {
    state.external.gs88.connected = false;
    state.external.gs88.lastSync = new Date().toISOString();
    state.external.gs88.lastError = String(err?.message || "gs88_probe_failed");
    state.external.gs88.modelsCount = null;
    state.external.gs88.totalCostUsd = null;
    state.external.gs88.todayTokens = null;
    state.external.gs88.balance = null;
  }
}

async function fetchOpenCodeDetails() {
  try {
    openCodeTrialConfig = readOpenCodeTrialConfig();
    if (!state.external.opencode) state.external.opencode = {};
    state.external.opencode.trial = openCodeTrialConfig;
    state.external.opencode.lastSync = new Date().toISOString();

    if (!OPENCODE_ENABLED) {
      state.external.opencode.enabled = false;
      state.external.opencode.configured = false;
      state.external.opencode.connected = false;
      state.external.opencode.lastError = "opencode_disabled";
      return;
    }

    const attempts = [
      ["cmd", ["/c", "\"C:\\npm-global\\opencode.cmd\" --version"]],
      ["cmd", ["/c", `\"${OPENCODE_BIN}\" --version`]],
      ["cmd", ["/c", "opencode --version"]],
      ["powershell", ["-NoProfile", "-Command", "& 'C:/npm-global/opencode.cmd' --version"]]
    ];

    for (const [cmd, args] of attempts) {
      try {
        const out = await execFileAsync(cmd, args, {
          timeout: 8000,
          windowsHide: true,
          maxBuffer: 128 * 1024
        });
        const text = String(out.stdout || out.stderr || "").trim();
        const m = text.match(/(\d+\.\d+\.\d+|v\d+\.\d+\.\d+)/i);
        state.external.opencode.enabled = true;
        state.external.opencode.configured = true;
        state.external.opencode.connected = true;
        state.external.opencode.version = m ? m[1] : (text || "detected");
        state.external.opencode.lastError = null;
        return;
      } catch {}
    }

    state.external.opencode.enabled = true;
    state.external.opencode.configured = false;
    state.external.opencode.connected = false;
    state.external.opencode.version = null;
    state.external.opencode.lastError = "opencode_not_found";
  } catch (err) {
    if (!state.external.opencode) state.external.opencode = {};
    state.external.opencode.enabled = OPENCODE_ENABLED;
    state.external.opencode.configured = false;
    state.external.opencode.connected = false;
    state.external.opencode.version = null;
    state.external.opencode.lastSync = new Date().toISOString();
    state.external.opencode.lastError = String(err?.message || "opencode_probe_failed");
  }
}

function mutateState() {
  const session = state.sessions[Math.floor(Math.random() * state.sessions.length)];
  if (!session) return;

  const outputBurst = Math.floor(Math.random() * 180) + 20;
  session.token.output += outputBurst;
  session.token.total += outputBurst;
  session.token.usd = money(session.token.usd + outputBurst * 0.00001);

  const actions = ["running tests", "editing files", "calling tools", "parsing logs", "waiting", "summarizing"];
  session.currentAction = actions[Math.floor(Math.random() * actions.length)];

  if (Math.random() > 0.76) {
    const toolBank = ["read", "write", "edit", "exec", "sessions_list", "sessions_history", "session_status"];
    session.tools = [...new Set([...session.tools, toolBank[Math.floor(Math.random() * toolBank.length)]])].slice(-5);
    addEvent("tool", `${session.id} called ${session.tools[session.tools.length - 1]}`, session.id);
  }

  // Disable synthetic parse errors now that dashboard is connected to live provider data.
  // Keep existing pipeline clean unless a real parser reports an error.

  if (Math.random() > 0.9) {
    session.latestPrompt = `Investigate ${["timeout", "token spike", "tool failure", "schema drift"][Math.floor(Math.random() * 4)]} and report`;
    addEvent("prompt", `${session.id} new prompt captured`, session.id);
  }

  refreshTotals();
}

refreshTotals();
setInterval(mutateState, 2400);
setInterval(syncClaudeFrom580, CC580_SYNC_INTERVAL_MS);
setInterval(fetchJnmRouterDetails, JNM_SYNC_INTERVAL_MS);
setInterval(fetchTavilyDetails, TAVILY_SYNC_INTERVAL_MS);
setInterval(fetchGs88Details, GS88_SYNC_INTERVAL_MS);
setInterval(fetchOpenCodeDetails, OPENCODE_SYNC_INTERVAL_MS);

// Immediate sync on startup (don't wait for first interval)
(async () => {
  await syncClaudeFrom580();
  await fetchJnmRouterDetails();
  await fetchTavilyDetails();
  await fetchGs88Details();
  await fetchOpenCodeDetails();
})();

app.post("/api/cc580/topup", async (req, res) => {
  const rateCheck = checkTopupRateLimit(req);
  if (!rateCheck.ok) {
    return res.status(rateCheck.status || 429).json({ ok: false, error: rateCheck.error || "Rate limited" });
  }

  const code = String(req.body?.code || "").trim();
  if (!code) {
    return res.status(400).json({ ok: false, error: "Please enter a top-up code." });
  }

  if (!runtimeCookieFull && !(CC580_LOGIN_USERNAME && CC580_LOGIN_PASSWORD)) {
    return res.status(400).json({ ok: false, error: "CC580 auth is not configured. Set cookie or login credentials first." });
  }

  try {
    const result = await redeemTopupCodeOn580(code);
    const message = pickPath(result.response, ["message", "msg", "data.message"]) || (result.ok ? "Top-up code redeemed." : "Top-up failed.");

    if (!result.ok) {
      markTopupFailure(rateCheck.ip);
      return res.status(400).json({ ok: false, error: message, response: result.response });
    }

    clearTopupFailures(rateCheck.ip);
    addEvent("sync", `cc580 top-up redeemed (${result.path})`);
    syncClaudeFrom580().catch(() => {});

    return res.json({ ok: true, message, response: result.response });
  } catch (err) {
    markTopupFailure(rateCheck.ip);
    return res.status(502).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/Jnm/redeem", async (req, res) => {
  const code = String(req.body?.code || "").trim();
  if (!code) {
    return res.status(400).json({ ok: false, error: "Please enter a redemption code." });
  }

  if (!(runtimeJnmCookieFull || runtimeJnmBearer || (JNM_LOGIN_EMAIL && JNM_LOGIN_PASSWORD))) {
    return res.status(400).json({ ok: false, error: "Jnm auth is not configured. Set cookie/API key or login credentials first." });
  }

  try {
    const result = await redeemCodeOnJnm(code);
    const message = pickPath(result.response, ["message", "msg", "data.message"]) || (result.ok ? "Redeem code submitted." : "Redeem failed.");

    if (!result.ok) {
      return res.status(400).json({ ok: false, error: message, response: result.response });
    }

    addEvent("sync", `Jnm redeem submitted (${result.path})`);
    fetchJnmRouterDetails().catch(() => {});

    return res.json({ ok: true, message, response: result.response });
  } catch (err) {
    return res.status(502).json({ ok: false, error: String(err.message || err) });
  }
});

app.get("/api/skills", async (_req, res) => {
  try {
    const entries = await fs.promises.readdir(OPENCLAW_SKILLS_DIR, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

    const skills = [];
    for (const dir of dirs) {
      const skillPath = path.join(OPENCLAW_SKILLS_DIR, dir, "SKILL.md");
      if (!fs.existsSync(skillPath)) continue;
      const text = await fs.promises.readFile(skillPath, "utf8");
      const nameMatch = text.match(/^name:\s*(.+)$/m);
      const descMatch = text.match(/^description:\s*(.+)$/m);
      skills.push({
        name: String((nameMatch?.[1] || dir)).trim().replace(/^['"]|['"]$/g, ""),
        description: String(descMatch?.[1] || "").trim().replace(/^['"]|['"]$/g, "")
      });
    }

    skills.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return res.json({ ok: true, skills });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.get("/api/ops-hub/history", async (_req, res) => {
  try {
    const args = [
      "log",
      "--date=short",
      "--pretty=format:%H%x1f%h%x1f%ad%x1f%s",
      "--",
      ...OPS_HUB_GIT_FILES
    ];
    const { stdout } = await execFileAsync("git", args, {
      cwd: __dirname,
      timeout: 12000,
      windowsHide: true,
      maxBuffer: 512 * 1024
    });

    const items = String(stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [commit, shortCommit, date, subject] = line.split("\x1f");
        return {
          commit: String(commit || "").trim(),
          shortCommit: String(shortCommit || "").trim(),
          date: String(date || "").trim(),
          subject: String(subject || "").trim()
        };
      });

    return res.json({ ok: true, items });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.get("/api/ops-hub/tracks", async (_req, res) => {
  try {
    const raw = await fs.promises.readFile(OPS_HUB_TRACKS_PATH, "utf8");
    const json = JSON.parse(raw);
    return res.json({ ok: true, tracks: json?.tracks || {} });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/ops-hub/rollback", async (req, res) => {
  try {
    const commit = String(req.body?.commit || "").trim();
    if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
      return res.status(400).json({ ok: false, error: "Invalid commit hash" });
    }

    await execFileAsync("git", ["checkout", commit, "--", ...OPS_HUB_GIT_FILES], {
      cwd: __dirname,
      timeout: 15000,
      windowsHide: true,
      maxBuffer: 512 * 1024
    });

    return res.json({
      ok: true,
      message: "Rollback applied to Ops Hub tracked files. If server.js changed, restart Ops Hub to fully apply backend changes.",
      commit
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.get("/api/local-scraper/config", async (_req, res) => {
  try {
    const modules = await loadLocalScraperModules();
    await modules.ensureDashboardConfig();
    const config = await modules.readDashboardConfig();
    res.json({ ok: true, config });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/local-scraper/config", async (req, res) => {
  try {
    const modules = await loadLocalScraperModules();
    await modules.ensureDashboardConfig();
    const normalized = modules.normalizeDashboardConfig(req.body || {});
    const saved = await modules.writeDashboardConfig(normalized);
    addLocalScraperLog("info", "Settings saved", {
      mode: saved?.execution?.mode || "http",
      proxySource: saved?.proxy?.source || "none",
      reoonEnabled: Boolean(saved?.reoon?.enabled),
      threads: saved?.request?.maxThreads || 1
    });
    res.json({ ok: true, config: saved });
  } catch (err) {
    res.status(400).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/local-scraper/proxies/test", async (req, res) => {
  try {
    const modules = await loadLocalScraperModules();
    const source = String(req.body?.source || "webshare").trim().toLowerCase();

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const runCurl = async (args, timeoutMs = 15000) => {
      const { stdout } = await execFileAsync("curl.exe", args, {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 512 * 1024
      });
      return String(stdout || "").trim();
    };

    const toProxyUrl = (item) => {
      const host = item?.proxy_address;
      const port = item?.port;
      if (!host || !port) return null;
      const username = String(item?.username || "");
      const password = String(item?.password || "");
      if (username && password) {
        return `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
      }
      return `http://${host}:${port}`;
    };

    const getDirectIp = async () => {
      try {
        return await runCurl(["-s", "--max-time", "8", "https://api.ipify.org?format=json"]);
      } catch {
        return "";
      }
    };

    const benchmarkProxy = async (row, proxyUrl, directIpJson) => {
      const started = Date.now();
      let anonymousTest = "Failed";
      let googleTestResult = "Failed";
      let status = "Failed";
      let speed = "-";

      try {
        const ipResp = await runCurl([
          "-s",
          "--max-time",
          "12",
          "--proxy",
          proxyUrl,
          "https://api.ipify.org?format=json"
        ], 14000);

        const directIp = (() => {
          try { return JSON.parse(directIpJson || "{}").ip || ""; } catch { return ""; }
        })();
        const proxyIp = (() => {
          try { return JSON.parse(ipResp || "{}").ip || ""; } catch { return ""; }
        })();

        anonymousTest = proxyIp && proxyIp !== directIp ? "Passed" : "Failed";

        const googleRaw = await runCurl([
          "-s",
          "-o",
          "NUL",
          "-w",
          "%{http_code} %{time_total}",
          "--max-time",
          "12",
          "--proxy",
          proxyUrl,
          "https://www.google.com/generate_204"
        ], 14000);

        const [code, total] = String(googleRaw || "").split(/\s+/);
        const ms = total ? Math.round(Number(total) * 1000) : (Date.now() - started);
        speed = Number.isFinite(ms) ? `${ms}ms` : `${Date.now() - started}ms`;

        if (code === "204" || code === "200") {
          googleTestResult = "Passed";
          status = anonymousTest === "Passed" ? "Working" : "Partially Working";
        } else {
          googleTestResult = code ? `HTTP ${code}` : "Failed";
          status = anonymousTest === "Passed" ? "Partially Working" : "Failed";
        }
      } catch {
        speed = `${Date.now() - started}ms`;
      }

      return {
        ...row,
        anonymousTest,
        googleTestResult,
        speed,
        lastChecked: new Date().toLocaleTimeString(),
        status
      };
    };

    const asRows = (proxies = []) => {
      return (Array.isArray(proxies) ? proxies : []).slice(0, 20).map((proxyUrl, idx) => {
        try {
          const u = new URL(String(proxyUrl || ""));
          return {
            s: idx + 1,
            type: "HTTP",
            ip: u.hostname || "",
            port: u.port || "",
            username: decodeURIComponent(u.username || ""),
            password: decodeURIComponent(u.password || ""),
            anonymousTest: "Pending",
            googleTestResult: "Pending",
            speed: "-",
            lastChecked: "just now",
            status: "Loaded",
            country: "-",
            city: "-"
          };
        } catch {
          return { s: idx + 1, type: "HTTP", ip: "", port: "", username: "", password: "", anonymousTest: "Pending", googleTestResult: "Pending", speed: "-", lastChecked: "just now", status: "Loaded", country: "-", city: "-" };
        }
      });
    };

    if (source === "none") {
      addLocalScraperLog("warn", "Proxy test requested with source=none");
      return res.json({ ok: true, proxyCount: 0, sample: [], rows: [], source: "none" });
    }

    if (source === "webshare") {
      const apiKey = String(req.body?.apiKey || "").trim();
      const pageSize = Number(req.body?.pageSize || 0);
      const safeProfile = req.body?.safeProfile !== false;

      if (!apiKey) {
        return res.status(400).json({ ok: false, error: "missing webshare api key" });
      }

      const safePageSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : 1000;
      const wsUrl = `https://proxy.webshare.io/api/v2/proxy/list/?mode=direct&page=1&page_size=${safePageSize}`;
      const wsRes = await fetch(wsUrl, {
        headers: { Authorization: `Token ${apiKey}`, Accept: "application/json" }
      });
      if (!wsRes.ok) {
        throw new Error(`Webshare API failed (${wsRes.status})`);
      }
      const wsPayload = await wsRes.json();
      const wsRows = Array.isArray(wsPayload?.results) ? wsPayload.results : [];

      const proxies = wsRows.map(toProxyUrl).filter(Boolean);
      const maxBench = safeProfile ? Math.min(proxies.length, 20) : Math.min(proxies.length, 40);
      const concurrency = safeProfile ? 3 : 8;

      const baseRows = wsRows.slice(0, maxBench).map((item, idx) => ({
        s: idx + 1,
        type: "SOCKS",
        ip: item?.proxy_address || "",
        port: item?.port || "",
        username: item?.username || "",
        password: item?.password || "",
        anonymousTest: "Processing...",
        googleTestResult: "Processing...",
        speed: "...",
        lastChecked: "just now",
        status: "Processing...",
        country: item?.country_code || item?.country || "-",
        city: item?.city_name || item?.city || "-"
      }));

      const directIpJson = await getDirectIp();
      const testedRows = [...baseRows];
      let cursor = 0;

      const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
        while (cursor < testedRows.length) {
          const i = cursor;
          cursor += 1;
          testedRows[i] = await benchmarkProxy(testedRows[i], proxies[i], directIpJson);
          if (safeProfile) {
            await sleep(180 + Math.floor(Math.random() * 220));
          }
        }
      });

      await Promise.all(workers);

      addLocalScraperLog("info", `Proxy benchmark (${safeProfile ? "safe" : "fast"}) finished: tested ${testedRows.length}/${proxies.length}`);
      return res.json({ ok: true, proxyCount: proxies.length, fetchedCount: proxies.length, testedCount: testedRows.length, sample: proxies.slice(0, 3), rows: testedRows, source: "webshare", profile: safeProfile ? "safe" : "fast" });
    }

    if (source === "list") {
      const listText = String(req.body?.listText || "");
      const username = String(req.body?.username || "");
      const password = String(req.body?.password || "");
      const proxies = modules.parseProxyList(listText, username, password);
      addLocalScraperLog("info", `Proxy test (list) ok: ${proxies.length} proxy(ies)`);
      return res.json({ ok: true, proxyCount: proxies.length, sample: proxies.slice(0, 3), rows: asRows(proxies), source: "list" });
    }

    return res.status(400).json({ ok: false, error: "invalid proxy source" });
  } catch (err) {
    addLocalScraperLog("error", `Proxy test failed: ${String(err.message || err)}`);
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/local-scraper/reoon/test", async (req, res) => {
  try {
    const modules = await loadLocalScraperModules();

    const email = String(req.body?.email || "").trim().toLowerCase();
    const apiKey = String(req.body?.apiKey || "").trim();
    const mode = String(req.body?.mode || "quick").trim().toLowerCase();
    const timeoutMs = Number(req.body?.timeoutMs || 15000);

    if (!email) {
      return res.status(400).json({ ok: false, error: "email is required" });
    }

    if (!apiKey) {
      return res.status(400).json({ ok: false, error: "reoon api key is required" });
    }

    const verification = await modules.verifyEmailWithReoon(email, {
      apiKey,
      mode,
      timeoutMs
    });

    if (verification.ok) {
      addLocalScraperLog("info", `Reoon test ok for ${email}`, {
        category: verification.category,
        status: verification.status,
        safe: verification.isSafeToSend
      });
    } else {
      addLocalScraperLog("warn", `Reoon test failed for ${email}`, {
        status: verification.status,
        reason: verification.reason
      });
    }

    return res.json({ ok: true, verification });
  } catch (err) {
    addLocalScraperLog("error", `Reoon test request failed: ${String(err.message || err)}`);
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/local-scraper/keywords/expand", async (req, res) => {
  try {
    const mainKeywords = Array.isArray(req.body?.mainKeywords)
      ? req.body.mainKeywords
      : parseKeywordLines(req.body?.mainKeywords || "");

    const locationHints = Array.isArray(req.body?.locationHints)
      ? req.body.locationHints
      : parseKeywordLines(req.body?.locationHints || "");

    const maxKeywords = Number(req.body?.maxKeywords || 60);
    const apiKey = String(req.body?.apiKey || "").trim();

    let keywords = [];
    let mode = "local";

    if (apiKey) {
      keywords = await expandKeywordsWithGemini({ apiKey, mainKeywords, locationHints, maxKeywords });
      mode = "google-api";
      addLocalScraperLog("info", `Keyword expansion done via Google API: ${keywords.length} generated`);
    } else {
      keywords = expandKeywordsLocal({ mainKeywords, locationHints, maxKeywords });
      mode = "local";
      addLocalScraperLog("info", `Local keyword expansion done: ${keywords.length} generated`);
    }

    return res.json({ ok: true, keywords, mode });
  } catch (err) {
    addLocalScraperLog("error", `Keyword expansion failed: ${String(err.message || err)}`);
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/local-scraper/gemini/validate", async (req, res) => {
  try {
    const apiKey = String(req.body?.apiKey || "").trim();
    if (!apiKey) return res.status(400).json({ ok: false, error: "missing gemini api key" });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "reply with ok" }] }],
        generationConfig: { temperature: 0 }
      })
    });

    if (!r.ok) {
      const body = await r.text().catch(() => "");
      return res.status(400).json({ ok: false, error: `gemini_http_${r.status}${body ? `: ${body.slice(0, 120)}` : ""}` });
    }

    return res.json({ ok: true, message: "Gemini API key valid" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

function parseGeminiTextToRows(rawText = "") {
  const text = String(rawText || "");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const keywords = [];
  const postalRows = [];

  for (const line0 of lines) {
    const line = line0.replace(/^[-*•\d.)\s]+/, "").trim();
    if (!line) continue;

    const zipMatch = line.match(/\b\d{5}(?:-\d{4})?\b/);
    const hasPipe = line.includes("|");

    if (hasPipe || zipMatch) {
      const p = line.split("|").map((x) => x.trim());
      if (p.length >= 4) {
        postalRows.push({ keyword: p[0], city: p[1], state: p[2], zip: p[3] });
      } else {
        const zip = zipMatch ? zipMatch[0] : "";
        const cleaned = line.replace(zip, "").trim();
        const parts = cleaned.split(",").map((x) => x.trim()).filter(Boolean);
        postalRows.push({ keyword: parts[0] || "", city: parts[1] || "", state: parts[2] || "", zip });
      }
      continue;
    }

    if (line.length >= 3 && line.length <= 80) keywords.push(line);
  }

  return {
    keywords: Array.from(new Set(keywords)),
    postalRows: postalRows.filter((r) => r.keyword || r.city || r.state || r.zip)
  };
}

app.post("/api/local-scraper/gemini/research", async (req, res) => {
  try {
    const apiKey = String(req.body?.apiKey || "").trim();
    const prompt = String(req.body?.prompt || "").trim();
    if (!apiKey) return res.status(400).json({ ok: false, error: "missing gemini api key" });
    if (!prompt) return res.status(400).json({ ok: false, error: "prompt is required" });

    const schemaPrompt = [
      "You are helping with local business Google Maps lead research.",
      "Return JSON only with shape:",
      "{",
      '  "keywords": string[],',
      '  "postalRows": [{"keyword":"","city":"","state":"","zip":""}]',
      "}",
      "Rules:",
      "- keywords should be buyer-intent local business search terms.",
      "- postalRows should include concrete US city/state/zip rows when requested.",
      "- no markdown, no extra prose.",
      `User request: ${prompt}`
    ].join("\n");

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: schemaPrompt }] }],
        generationConfig: { temperature: 0.3, responseMimeType: "application/json" }
      })
    });

    if (!r.ok) {
      const body = await r.text().catch(() => "");
      return res.status(400).json({ ok: false, error: `gemini_http_${r.status}${body ? `: ${body.slice(0, 180)}` : ""}` });
    }

    const j = await r.json().catch(() => ({}));
    const text = j?.candidates?.[0]?.content?.parts?.map((p) => p?.text || "").join("\n") || "{}";
    let parsed = {};
    try { parsed = JSON.parse(text); } catch { parsed = {}; }

    const keywords = Array.isArray(parsed?.keywords) ? parsed.keywords.map((x) => String(x || "").trim()).filter(Boolean) : [];
    const postalRows = Array.isArray(parsed?.postalRows)
      ? parsed.postalRows.map((r0) => ({
          keyword: String(r0?.keyword || "").trim(),
          city: String(r0?.city || "").trim(),
          state: String(r0?.state || "").trim(),
          zip: String(r0?.zip || "").trim()
        })).filter((r0) => r0.keyword || r0.city || r0.state || r0.zip)
      : [];

    return res.json({ ok: true, keywords, postalRows, mode: "google-api" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/local-scraper/gemini/url-parse", async (req, res) => {
  try {
    const chatUrl = String(req.body?.chatUrl || "").trim();
    const pastedText = String(req.body?.pastedText || "").trim();

    let sourceText = pastedText;
    if (!sourceText && chatUrl) {
      const r = await fetch(chatUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
      if (!r.ok) return res.status(400).json({ ok: false, error: `url_fetch_${r.status}` });
      const html = await r.text();
      sourceText = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    }

    if (!sourceText) return res.status(400).json({ ok: false, error: "provide chatUrl or pastedText" });

    const parsed = parseGeminiTextToRows(sourceText);
    return res.json({ ok: true, ...parsed, mode: "gemini-url" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.get("/api/local-scraper/status", async (_req, res) => {
  try {
    const modules = await loadLocalScraperModules();
    const config = await modules.readDashboardConfig();
    const latest = await getLocalScraperLatestSafe(config);
    res.json({ ok: true, runState: localScraperState, latest, config });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.post("/api/local-scraper/start", async (_req, res) => {
  if (localScraperState.running) {
    addLocalScraperLog("warn", "Start blocked: run already in progress");
    return res.status(409).json({ ok: false, error: "run already in progress" });
  }

  let modules;
  let config;

  try {
    modules = await loadLocalScraperModules();
    config = await modules.readDashboardConfig();

    const proxyEnabled = Boolean(config?.proxy?.enabled);
    const proxySource = String(config?.proxy?.source || "").trim().toLowerCase();

    if (!proxyEnabled || proxySource === "none") {
      const error = "Proxies are required. Enable proxies and choose Webshare or Manual Proxy List.";
      addLocalScraperLog("error", `Start blocked: ${error}`);
      return res.status(400).json({ ok: false, error });
    }

    if (proxySource === "webshare" && !String(config?.proxy?.webshareApiKey || "").trim()) {
      const error = "Webshare API key is required before starting scrape.";
      addLocalScraperLog("error", `Start blocked: ${error}`);
      return res.status(400).json({ ok: false, error });
    }

    if (proxySource === "list") {
      const proxies = modules.parseProxyList(
        config?.proxy?.listText || "",
        config?.proxy?.username || "",
        config?.proxy?.password || ""
      );

      if (!proxies.length) {
        const error = "Manual proxy list is empty or invalid. Cannot scrape without proxies.";
        addLocalScraperLog("error", `Start blocked: ${error}`);
        return res.status(400).json({ ok: false, error });
      }
    }

    const reoonEnabled = Boolean(config?.reoon?.enabled);
    const reoonApiKey = String(config?.reoon?.apiKey || "").trim();
    if (reoonEnabled && !reoonApiKey) {
      const error = "Reoon Email Verifier is enabled but API key is missing.";
      addLocalScraperLog("error", `Start blocked: ${error}`);
      return res.status(400).json({ ok: false, error });
    }

    const mode = String(config?.execution?.mode || "http").trim().toLowerCase();
    if (mode === "browser") {
      try {
        await modules.checkBrowserAutomationReady(config);
      } catch (browserErr) {
        const error = `Browser automation is not ready: ${String(browserErr.message || browserErr)}`;
        addLocalScraperLog("error", `Start blocked: ${error}`);
        return res.status(400).json({ ok: false, error });
      }
    }
  } catch (err) {
    addLocalScraperLog("error", `Start precheck failed: ${String(err.message || err)}`);
    return res.status(500).json({ ok: false, error: String(err.message || err) });
  }

  localScraperControl = {
    pauseRequested: false,
    stopRequested: false
  };

  localScraperState.running = true;
  localScraperState.paused = false;
  localScraperState.stopRequested = false;
  localScraperState.startedAt = new Date().toISOString();
  localScraperState.finishedAt = null;
  localScraperState.completed = 0;
  localScraperState.total = 0;
  localScraperState.lastMessage = "starting";
  localScraperState.lastSummary = null;
  localScraperState.lastError = null;

  addLocalScraperLog("info", "Run started", {
    mode: config?.execution?.mode || "http",
    proxySource: config?.proxy?.source || "none",
    reoonEnabled: Boolean(config?.reoon?.enabled),
    reoonMode: config?.reoon?.mode || "quick",
    keywords: config?.search?.keywords?.length || 0,
    addresses: config?.search?.addresses?.length || 0,
    threads: config?.request?.maxThreads || 1
  });

  void (async () => {
    try {
      localScraperState.total =
        (config?.search?.keywords?.length || 0) * (config?.search?.addresses?.length || 0);

      const run = await modules.runDashboardScrape(
        config,
        (progress) => {
          localScraperState.completed = progress.completed;
          localScraperState.total = progress.total;
          localScraperState.lastMessage = `${progress.current.keyword} @ ${progress.current.address}`;

          const current = progress.current || {};
          if (current.ok === false) {
            addLocalScraperLog("error", `Job failed: ${current.keyword || "?"} @ ${current.address || "?"}`, {
              error: current.error || "unknown",
              attempt: current.attempts || 0,
              proxyIndex: current.proxyIndex ?? -1
            });
          } else if (
            progress.completed === 1 ||
            progress.completed === progress.total ||
            progress.completed % 10 === 0
          ) {
            addLocalScraperLog("info", `Progress ${progress.completed}/${progress.total}: ${current.keyword || "?"} @ ${current.address || "?"}`);
          }
        },
        localScraperControl
      );

      localScraperState.lastSummary = summarizeLocalScraperRun(run);
      addLocalScraperLog(
        "info",
        `Run finished: ${run.meta?.successCount || 0}/${run.meta?.jobCount || 0} ok, ${run.meta?.failureCount || 0} failed`,
        {
          durationMs: run.meta?.durationMs || 0,
          mode: run.meta?.executionMode || "http",
          reoonChecked: run.meta?.reoonCheckedCount || 0,
          reoonValid: run.meta?.reoonValidCount || 0,
          reoonInvalid: run.meta?.reoonInvalidCount || 0
        }
      );
      addEvent(
        "sync",
        `local scraper run finished (${run.meta?.successCount || 0}/${run.meta?.jobCount || 0} ok)`
      );
    } catch (err) {
      localScraperState.lastError = String(err.message || err);
      addLocalScraperLog("error", `Run crashed: ${localScraperState.lastError}`);
      addEvent("error", `local scraper failed: ${localScraperState.lastError}`);
    } finally {
      localScraperState.running = false;
      localScraperState.paused = false;
      localScraperState.stopRequested = false;
      localScraperControl = null;
      localScraperState.finishedAt = new Date().toISOString();
      if (!localScraperState.lastMessage) localScraperState.lastMessage = "finished";
      addLocalScraperLog("info", "Run state reset to idle");
    }
  })();

  return res.json({ ok: true, started: true });
});

app.post("/api/local-scraper/pause", (_req, res) => {
  if (!localScraperState.running || !localScraperControl) {
    addLocalScraperLog("warn", "Pause ignored: no active run");
    return res.status(409).json({ ok: false, error: "no active run" });
  }

  localScraperControl.pauseRequested = true;
  localScraperState.paused = true;
  localScraperState.lastMessage = "paused";
  addLocalScraperLog("warn", "Run paused by user");
  return res.json({ ok: true, paused: true });
});

app.post("/api/local-scraper/resume", (_req, res) => {
  if (!localScraperState.running || !localScraperControl) {
    addLocalScraperLog("warn", "Resume ignored: no active run");
    return res.status(409).json({ ok: false, error: "no active run" });
  }

  localScraperControl.pauseRequested = false;
  localScraperState.paused = false;
  localScraperState.lastMessage = "resumed";
  addLocalScraperLog("info", "Run resumed by user");
  return res.json({ ok: true, resumed: true });
});

app.post("/api/local-scraper/stop", (_req, res) => {
  if (!localScraperState.running || !localScraperControl) {
    addLocalScraperLog("warn", "Stop ignored: no active run");
    return res.status(409).json({ ok: false, error: "no active run" });
  }

  localScraperControl.stopRequested = true;
  localScraperControl.pauseRequested = false;
  localScraperState.paused = false;
  localScraperState.stopRequested = true;
  localScraperState.lastMessage = "stop requested";
  addLocalScraperLog("warn", "Stop requested by user");
  return res.json({ ok: true, stopRequested: true });
});

function getPublicSnapshotData(limitEvents = 20) {
  const data = {
    sessions: state.sessions,
    platform: state.platform,
    modelAnalytics: state.modelAnalytics,
    external: state.external,
    events: state.events.slice(0, limitEvents)
  };

  const publicData = JSON.parse(JSON.stringify(data));
  return publicData;
}

app.post("/api/openclaw/gateway/restart", async (_req, res) => {
  try {
    const out = await execFileAsync("openclaw", ["gateway", "restart"], {
      timeout: 120000,
      windowsHide: true,
      maxBuffer: 1024 * 1024
    });
    return res.json({ ok: true, stdout: String(out.stdout || ""), stderr: String(out.stderr || "") });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "restart failed",
      stdout: String(err?.stdout || ""),
      stderr: String(err?.stderr || "")
    });
  }
});

app.get("/api/health", async (_req, res) => {
  const runtime = await getOpenclawRuntimeMeta();
  res.json({
    ok: true,
    service: "ops-hub",
    ts: new Date().toISOString(),
    openclawVersion: runtime.version || OPENCLAW_VERSION,
    health: runtime.health || "UNKNOWN",
    update: runtime.update || "",
    updateAvailable: Boolean(runtime.updateAvailable),
    gatewayOk: Boolean(runtime.gatewayOk),
    gatewayLatencyMs: Number(runtime.gatewayLatencyMs || 0),
    source: runtime.source || "runtime"
  });
});

app.get("/api/sessions", (_req, res) => {
  res.json({ sessions: state.sessions });
});

app.get("/api/platform", (_req, res) => {
  const pub = getPublicSnapshotData(20);
  res.json({ platform: pub.platform, modelAnalytics: pub.modelAnalytics, external: pub.external });
});

app.get("/api/events", (_req, res) => {
  const pub = getPublicSnapshotData(40);
  res.json({ events: pub.events });
});

app.get("/api/stream-snapshot", (_req, res) => {
  res.json(getPublicSnapshotData(20));
});

app.get("/api/stream", (req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const push = () => {
    res.write(`event: snapshot\n`);
    res.write(`data: ${JSON.stringify(getPublicSnapshotData(20))}\n\n`);
  };

  push();
  const interval = setInterval(push, 2000);

  req.on("close", () => {
    clearInterval(interval);
    res.end();
  });
});

// Huawei LLM Agent API endpoints
app.get("/api/huawei-llm", (_req, res) => {
  res.json({ ok: true, data: getHuaweiData() });
});

// Tavily usage endpoint
let tavilyCache = { used: 9, remaining: 991, total: 1000, pctUsed: 0.9, lastFetch: null };
let tavilyCacheMs = 1000 * 60 * 60; // refresh once per hour
const TAVILY_USAGE_FILE = path.join(__dirname, ".tavily-usage.json");

// Load persisted Tavily usage
try {
  if (fs.existsSync(TAVILY_USAGE_FILE)) {
    tavilyCache = JSON.parse(fs.readFileSync(TAVILY_USAGE_FILE, "utf8"));
  }
} catch {}

function persistTavilyCache() {
  try { fs.writeFileSync(TAVILY_USAGE_FILE, JSON.stringify(tavilyCache, null, 2)); } catch {}
}

app.get("/api/tavily-usage", async (_req, res) => {
  const now = Date.now();
  if (tavilyCache.lastFetch && (now - tavilyCache.lastFetch) < tavilyCacheMs) {
    return res.json({ ok: true, data: tavilyCache });
  }
  let tavilyKey = process.env.TAVILY_API_KEY || "";
  if (!tavilyKey) {
    try {
      const dotenvPath = path.join(process.env.APPDATA || "", "npm", "node_modules", "openclaw", ".env");
      if (fs.existsSync(dotenvPath)) {
        const lines = fs.readFileSync(dotenvPath, "utf8").split("\n");
        for (const line of lines) {
          if (line.startsWith("TAVILY_API_KEY=")) tavilyKey = line.split("=")[1].trim().replace(/["']/g, "");
          if (tavilyKey) break;
        }
      }
    } catch {}
  }
  if (!tavilyKey) {
    return res.json({ ok: false, error: "No Tavily API key found", data: tavilyCache });
  }
  const endpoints = [
    "https://api.tavily.com/usage",
    "https://api.tavily.com/credits",
    "https://api.tavily.com/account/usage"
  ];
  let success = false;
  for (const ep of endpoints) {
    try {
      const { stdout } = await execFileAsync("curl.exe", [
        "-s", "-L", "--max-time", "10",
        "-H", "X-Api-Key: " + tavilyKey,
        ep
      ], { timeout: 15000, windowsHide: true });
      const data = JSON.parse(stdout);
      if (data && !data.error && !data.detail?.error) {
        const used = data.search_credits_used ?? data.used ?? 0;
        const total = 1000;
        const remaining = Math.max(0, data.remaining_search_credits ?? data.remaining ?? (total - used));
        const pctUsed = total > 0 ? Math.round(used / total * 1000) / 10 : 0;
        tavilyCache = { used, remaining, total, pctUsed, lastFetch: now };
        persistTavilyCache();
        success = true;
        return res.json({ ok: true, data: tavilyCache });
      }
    } catch {}
  }
  res.json({ ok: false, error: "Could not fetch Tavily usage", data: tavilyCache });
});

app.post("/api/huawei-keys", (req, res) => {
  const { token } = req.body || {};
  if (!token || typeof token !== "string") {
    return res.status(400).json({ ok: false, error: "token required" });
  }
  const result = addKey(token);
  if (result.added === false) {
    return res.json({ ok: false, ...result });
  }
  res.json({ ok: true, ...result });
});

app.delete("/api/huawei-keys/:token", (req, res) => {
  const result = removeKey(req.params.token);
  res.json({ ok: true, ...result });
});

app.post("/api/huawei-keys/switch", (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ ok: false, error: "token required" });
  const result = setActiveKey(token);
  res.json({ ok: true, ...result });
});

app.post("/api/huawei-llm/scrape", (req, res) => {
  try {
    fs.writeFileSync(path.join(__dirname, ".huawei-scraped.json"), JSON.stringify(req.body || {}, null, 2));
    res.json({ ok: true, message: "Live summary saved" });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

// Start Huawei sync interval
setInterval(async () => {
  try {
    await syncHuaweiData();
  } catch (err) {
    console.error("Huawei sync error:", err.message);
  }
}, HUAWEI_CONFIG.refreshIntervalMs);

// Run Huawei summary scraper every 15 minutes
const SCRAPER_PATH = path.join(__dirname, "scripts", "scrape-huawei-summary.js");
function runHuaweiScraper() {
  execFile("node", [SCRAPER_PATH], { timeout: 120000, windowsHide: true }, (err) => {
    if (err) {
      console.error("Huawei scraper error:", err.message);
    } else {
      console.log("Huawei scraper completed");
    }
  });
}
setInterval(runHuaweiScraper, 15 * 60 * 1000);
runHuaweiScraper();

// Initial sync
syncHuaweiData().catch(err => console.error("Initial Huawei sync error:", err.message));

app.listen(PORT, () => {
  console.log(`Ops Hub running: http://localhost:${PORT}`);
  if (CLAUDE_SYNC_ENABLED) {
    console.log(`Claude sync enabled: ${CC580_BASE_URL}${CC580_TOKEN_PATH}`);
  }
  console.log(`Huawei LLM sync enabled: ${HUAWEI_CONFIG.baseUrl}`);
});
