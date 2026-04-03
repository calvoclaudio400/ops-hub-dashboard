// huawei-llm-scraper.js - Scraper for huawei.llm-agent.cc dashboard
const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");

const execFileAsync = promisify(execFile);

const KEYS_FILE = path.join(__dirname, ".huawei-keys.json");
const CONFIG_FILE = path.join(__dirname, ".huawei-config.json");
const SCRAPED_FILE = path.join(__dirname, ".huawei-scraped.json");
const LOW_BALANCE_THRESHOLD = 5; // USD threshold for warning

function loadKeys() {
  try {
    if (fs.existsSync(KEYS_FILE)) {
      return JSON.parse(fs.readFileSync(KEYS_FILE, "utf8"));
    }
  } catch {}
  return { keys: [], activeKey: null };
}

function saveKeys(data) {
  try {
    fs.writeFileSync(KEYS_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("Failed to save keys:", err.message);
  }
}

function addKey(token) {
  const data = loadKeys();
  // Don't add duplicates
  if (data.keys.some(k => k.token === token)) {
    return { added: false, reason: "Key already exists" };
  }
  const newKey = {
    token,
    addedAt: new Date().toISOString(),
    status: "active",
    lastUsed: null,
    quota: null,
    used: null,
    remaining: null,
    remainingUsd: null,
    usagePct: null,
    totalLogs: null,
    models: [],
    lastError: null
  };
  data.keys.push(newKey);
  if (!data.activeKey) {
    data.activeKey = token;
  }
  saveKeys(data);
  return { added: true, totalKeys: data.keys.length, activeKey: data.activeKey };
}

function removeKey(token) {
  const data = loadKeys();
  const wasActive = data.activeKey === token;
  data.keys = data.keys.filter(k => k.token !== token);
  if (wasActive && data.keys.length > 0) {
    data.activeKey = data.keys[0].token;
  } else if (data.keys.length === 0) {
    data.activeKey = null;
  }
  saveKeys(data);
  return { removed: true, activeKey: data.activeKey };
}

function getActiveKey() {
  const data = loadKeys();
  return data.activeKey || null;
}

function setActiveKey(token) {
  const data = loadKeys();
  if (!data.keys.some(k => k.token === token)) {
    return { success: false, reason: "Key not found" };
  }
  data.activeKey = token;
  saveKeys(data);
  return { success: true, activeKey: token };
}

function getAllKeys() {
  const data = loadKeys();
  return {
    keys: data.keys.map(k => ({
      ...k,
      isActive: k.token === data.activeKey,
      isLowBalance: k.remainingUsd !== null && k.remainingUsd < LOW_BALANCE_THRESHOLD,
      isDepleted: k.status === "depleted"
    })),
    activeKey: data.activeKey
  };
}

function updateKeyStatus(token, status) {
  const data = loadKeys();
  const key = data.keys.find(k => k.token === token);
  if (key) {
    key.status = status;
    key.lastUsed = new Date().toISOString();
    saveKeys(data);
  }
}

function updateKeyData(token, scrapedData) {
  const data = loadKeys();
  const key = data.keys.find(k => k.token === token);
  if (key) {
    key.quota = scrapedData.quota;
    key.used = scrapedData.used;
    key.remaining = scrapedData.remaining;
    key.remainingUsd = scrapedData.remainingUsd;
    key.usagePct = scrapedData.usagePct;
    key.totalLogs = scrapedData.totalLogs;
    key.models = scrapedData.models || [];
    key.lastError = null;
    
    // Check if depleted (remaining USD < threshold)
    if (key.remainingUsd !== null && key.remainingUsd < LOW_BALANCE_THRESHOLD) {
      key.status = "low";
    } else {
      key.status = "active";
    }
    key.lastUsed = new Date().toISOString();
    saveKeys(data);
  }
}

function getNextAvailableKey(currentToken) {
  const data = loadKeys();
  const idx = data.keys.findIndex(k => k.token === currentToken);
  for (let i = 1; i < data.keys.length; i++) {
    const nextIdx = (idx + i) % data.keys.length;
    const nextKey = data.keys[nextIdx];
    if (nextKey.status !== "depleted" && nextKey.status !== "low") {
      return nextKey.token;
    }
  }
  return null;
}

// Legacy compatibility
function loadPersistedToken() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
      return cfg.apiToken || "";
    }
  } catch {}
  return "";
}

function savePersistedToken(token) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ apiToken: token }, null, 2));
  } catch {}
}

const HUAWEI_CONFIG = {
  baseUrl: process.env.HUAWEI_LLM_URL || "https://huawei.llm-agent.cc",
  apiToken: process.env.HUAWEI_LLM_TOKEN || loadPersistedToken(),
  refreshIntervalMs: Number(process.env.HUAWEI_SYNC_INTERVAL_MS || 60000 * 5)
};

let cachedData = {
  activeKey: null,
  quota: null,
  used: null,
  remaining: null,
  models: [],
  lastSync: null,
  lastError: null,
  connected: false,
  lowBalanceWarning: false,
  depleted: false
};

const API_ENDPOINTS = [
  "/api/log/token",
  "/api/usage/token/"
];

async function fetchApi(endpoint, token = "") {
  const headers = [
    "-H", "Accept: application/json, text/plain, */*",
    "-H", "Accept-Language: en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7",
    "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "-H", "Referer: https://huawei.llm-agent.cc/",
    "-H", "X-Requested-With: XMLHttpRequest"
  ];
  if (token) headers.push("-H", `Authorization: Bearer ${token}`);

  try {
    const { stdout } = await execFileAsync("curl.exe", [
      "-s", "-L", "--max-time", "15",
      ...headers,
      `${HUAWEI_CONFIG.baseUrl}${endpoint}`
    ], { timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024 });
    try {
      return JSON.parse(stdout);
    } catch {
      return { raw: stdout };
    }
  } catch (err) {
    return { error: String(err.message || err) };
  }
}

async function syncHuaweiData() {
  const activeToken = getActiveKey();
  if (!activeToken) {
    cachedData = { ...cachedData, connected: false, lastError: "No API key configured", lastSync: new Date().toISOString() };
    return cachedData;
  }

  let successfulData = null;
  let lastError = null;

  for (const endpoint of API_ENDPOINTS) {
    const result = await fetchApi(endpoint, activeToken);
    if (result.error || (result.message && result.success === false)) {
      lastError = result.error || result.message;
      continue;
    }
    successfulData = result;
    break;
  }

  if (!successfulData) {
    updateKeyStatus(activeToken, "error");
    cachedData = { ...cachedData, connected: false, lastError, lastSync: new Date().toISOString() };
    return cachedData;
  }

  // Update key data
  const source = successfulData.data || successfulData;
  const scrapedData = {
    quota: source.quota || null,
    used: source.used || null,
    remaining: source.remaining || null,
    remainingUsd: source.remainingUsd || null,
    usagePct: source.usagePct || null,
    totalLogs: Array.isArray(source) ? source.length : null,
    models: []
  };
  updateKeyData(activeToken, scrapedData);

  cachedData = {
    activeKey: activeToken,
    quota: scrapedData.quota,
    used: scrapedData.used,
    remaining: scrapedData.remaining,
    remainingUsd: scrapedData.remainingUsd,
    usagePct: scrapedData.usagePct,
    totalLogs: scrapedData.totalLogs,
    models: scrapedData.models,
    connected: true,
    lastSync: new Date().toISOString(),
    lastError: null,
    lowBalanceWarning: scrapedData.remainingUsd !== null && scrapedData.remainingUsd < LOW_BALANCE_THRESHOLD,
    depleted: scrapedData.remainingUsd !== null && scrapedData.remainingUsd <= 0
  };
  return cachedData;
}

function loadScrapedSummary() {
  try {
    if (fs.existsSync(SCRAPED_FILE)) {
      return JSON.parse(fs.readFileSync(SCRAPED_FILE, "utf8"));
    }
  } catch {}
  return null;
}

function getHuaweiData() {
  const summary = loadScrapedSummary();
  const keysInfo = getAllKeys();
  const result = {
    ...cachedData,
    keys: keysInfo.keys,
    activeKey: keysInfo.activeKey
  };
  if (summary) {
    result.quota = summary.quota ?? cachedData.quota;
    result.used = summary.used ?? cachedData.used;
    result.remaining = summary.remaining ?? cachedData.remaining;
    result.remainingUsd = summary.remainingUsd ?? cachedData.remainingUsd;
    result.usagePct = summary.usagePct ?? cachedData.usagePct;
    result.totalLogs = summary.totalLogs ?? cachedData.totalLogs;
    result.models = summary.models?.length ? summary.models : cachedData.models;
    result.scrapedAt = summary.scrapedAt;
    result.lowBalanceWarning = result.remainingUsd !== null && result.remainingUsd < LOW_BALANCE_THRESHOLD;
    result.depleted = result.remainingUsd !== null && result.remainingUsd <= 0;
  }
  return result;
}

function setToken(token) {
  // Legacy compatibility - add key and set as active
  const result = addKey(token);
  if (result.added || !result.added) {
    setActiveKey(token);
    savePersistedToken(token);
    syncHuaweiData().catch(() => {});
  }
  return result;
}

module.exports = {
  syncHuaweiData,
  getHuaweiData,
  setToken,
  addKey,
  removeKey,
  getAllKeys,
  setActiveKey,
  getNextAvailableKey,
  getActiveKey,
  HUAWEI_CONFIG,
  LOW_BALANCE_THRESHOLD
};
