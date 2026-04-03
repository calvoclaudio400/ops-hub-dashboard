// huawei-llm-scraper.js - Scraper for huawei.llm-agent.cc dashboard
const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");

const execFileAsync = promisify(execFile);

const CONFIG_FILE = path.join(__dirname, ".huawei-config.json");

function loadPersistedToken() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
      return cfg.apiToken || "";
    }
  } catch (err) {
    console.error("Failed to load persisted token:", err.message);
  }
  return "";
}

function savePersistedToken(token) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ apiToken: token }, null, 2));
  } catch (err) {
    console.error("Failed to save persisted token:", err.message);
  }
}

const HUAWEI_CONFIG = {
  baseUrl: process.env.HUAWEI_LLM_URL || "https://huawei.llm-agent.cc",
  apiToken: process.env.HUAWEI_LLM_TOKEN || loadPersistedToken(),
  refreshIntervalMs: Number(process.env.HUAWEI_SYNC_INTERVAL_MS || 60000 * 5) // 5 min default
};

let cachedData = {
  balance: null,
  quota: null,
  used: null,
  remaining: null,
  models: [],
  raw: {},
  lastSync: null,
  lastError: null,
  connected: false
};

// API endpoints discovered from JS
const API_ENDPOINTS = [
  "/api/log/token",
  "/api/usage/token/"
];

// Fetch API endpoint with Authorization token
async function fetchApi(endpoint, token = "") {
  const headers = [
    "-H", "Accept: application/json, text/plain, */*",
    "-H", "Accept-Language: en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7",
    "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
    "-H", "Referer: https://huawei.llm-agent.cc/",
    "-H", "X-Requested-With: XMLHttpRequest"
  ];

  if (token) {
    headers.push("-H", `Authorization: Bearer ${token}`);
  }

  try {
    const { stdout } = await execFileAsync("curl.exe", [
      "-s", "-L", "--max-time", "15",
      ...headers,
      `${HUAWEI_CONFIG.baseUrl}${endpoint}`
    ], { timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024 });
    
    // Try to parse as JSON
    try {
      return JSON.parse(stdout);
    } catch {
      return { raw: stdout };
    }
  } catch (err) {
    return { error: String(err.message || err) };
  }
}

// Extract data from API responses
function extractDataFromApi(apiData) {
  const data = {
    balance: null,
    quota: null,
    used: null,
    remaining: null,
    models: [],
    raw: apiData
  };

  // Handle different API response structures
  const source = apiData.data || apiData;
  
  // Look for token/quota data
  if (Array.isArray(source)) {
    // Array of tokens/models
    data.models = source.map(item => ({
      name: item.name || item.model || item.key || "Unknown",
      quota: item.quota ?? item.total ?? item.limit ?? item.totalQuota ?? null,
      used: item.used ?? item.usage ?? item.consumed ?? null,
      remaining: item.remaining ?? item.left ?? item.rest ?? 
                 (item.quota && item.used ? item.quota - item.used : null),
      createdAt: item.created_at || item.createdAt || null,
      expiresAt: item.expired_time || item.expiresAt || item.expires_at || null
    }));
    
    // Calculate totals
    if (data.models.length > 0) {
      data.quota = data.models.reduce((sum, m) => sum + (m.quota || 0), 0);
      data.used = data.models.reduce((sum, m) => sum + (m.used || 0), 0);
      data.remaining = data.quota - data.used;
    }
  } else {
    // Single object response
    data.quota = source.quota ?? source.total ?? source.totalQuota ?? source.limit ?? null;
    data.used = source.used ?? source.usage ?? source.consumed ?? source.usedQuota ?? null;
    data.remaining = source.remaining ?? source.left ?? source.rest ?? 
                     (data.quota && data.used ? data.quota - data.used : null);
    data.balance = source.balance ?? source.money ?? source.credit ?? source.amount ?? null;
  }
  
  return data;
}

// Main sync function
async function syncHuaweiData() {
  try {
    const token = HUAWEI_CONFIG.apiToken;
    
    if (!token) {
      cachedData = {
        ...cachedData,
        connected: false,
        lastError: "No API token set - check browser localStorage for token",
        lastSync: new Date().toISOString()
      };
      return cachedData;
    }

    // Try each API endpoint
    let successfulData = null;
    let lastError = null;
    
    for (const endpoint of API_ENDPOINTS) {
      const result = await fetchApi(endpoint, token);
      
      if (result.error) {
        lastError = result.error;
        continue;
      }
      
      if (result.message && result.success === false) {
        // Auth error
        lastError = result.message;
        continue;
      }
      
      // Got data
      successfulData = extractDataFromApi(result);
      console.log(`Huawei LLM: Data found at ${endpoint}`);
      break;
    }
    
    if (successfulData) {
      cachedData = {
        ...successfulData,
        connected: true,
        lastSync: new Date().toISOString(),
        lastError: null
      };
    } else {
      cachedData = {
        ...cachedData,
        connected: false,
        lastError: lastError || "No data found in API endpoints",
        lastSync: new Date().toISOString()
      };
    }

    return cachedData;
  } catch (err) {
    cachedData = {
      ...cachedData,
      connected: false,
      lastError: String(err.message || err),
      lastSync: new Date().toISOString()
    };
    return cachedData;
  }
}

const SCRAPED_FILE = path.join(__dirname, ".huawei-scraped.json");

function loadScrapedSummary() {
  try {
    if (fs.existsSync(SCRAPED_FILE)) {
      return JSON.parse(fs.readFileSync(SCRAPED_FILE, "utf8"));
    }
  } catch (err) {
    console.error("Failed to load scraped summary:", err.message);
  }
  return null;
}

// Get current cached data (merged with scraped summary)
function getHuaweiData() {
  const summary = loadScrapedSummary();
  if (summary) {
    return {
      ...cachedData,
      quota: summary.quota ?? cachedData.quota,
      used: summary.used ?? cachedData.used,
      remaining: summary.remaining ?? cachedData.remaining,
      quotaUsd: summary.quotaUsd ?? cachedData.quotaUsd,
      usedUsd: summary.usedUsd ?? cachedData.usedUsd,
      remainingUsd: summary.remainingUsd ?? cachedData.remainingUsd,
      usagePct: summary.usagePct ?? cachedData.usagePct,
      totalLogs: summary.totalLogs ?? cachedData.totalLogs,
      models: summary.models?.length ? summary.models : cachedData.models,
      scrapedAt: summary.scrapedAt || cachedData.scrapedAt
    };
  }
  return cachedData;
}

// Set API token
function setToken(token) {
  HUAWEI_CONFIG.apiToken = token;
  savePersistedToken(token);
  // Trigger immediate sync
  syncHuaweiData().catch(err => console.error("Sync after token set failed:", err.message));
  return { saved: true };
}

module.exports = {
  syncHuaweiData,
  getHuaweiData,
  setToken,
  HUAWEI_CONFIG,
  API_ENDPOINTS
};
