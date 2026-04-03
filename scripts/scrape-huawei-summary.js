const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const BRAVE_PATH = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
const KEYS_FILE = path.join(__dirname, '..', '.huawei-keys.json');
const OUT_FILE = path.join(__dirname, '..', '.huawei-scraped.json');

function getActiveToken() {
  try {
    if (fs.existsSync(KEYS_FILE)) {
      const data = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
      return data.activeKey || null;
    }
  } catch {}
  return null;
}

const TOKEN = getActiveToken();
if (!TOKEN) {
  console.log('No active Huawei API key found. Skipping scrape.');
  process.exit(0);
}

function extractNumberAfter(text, keywords, minVal = 1000) {
  for (const kw of keywords) {
    const idx = text.indexOf(kw);
    if (idx !== -1) {
      const after = text.slice(idx + kw.length);
      const m = after.match(/[\d,]+/);
      if (m) {
        const val = parseInt(m[0].replace(/,/g, ''), 10);
        if (val >= minVal) return val;
      }
    }
  }
  return null;
}

function extractUsdNear(text, keywords) {
  for (const kw of keywords) {
    const idx = text.indexOf(kw);
    if (idx !== -1) {
      const snippet = text.slice(idx, idx + 250);
      const m = snippet.match(/\$([\d,.]+)/);
      if (m) return parseFloat(m[1].replace(/,/g, ''));
    }
  }
  return null;
}

async function scrape() {
  const browser = await puppeteer.launch({
    executablePath: BRAVE_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1920, height: 1080 });
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');

    await page.goto('https://huawei.llm-agent.cc/', { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise(r => setTimeout(r, 1500));

    const inputHandle = await page.$('input[type="text"], input[type="password"]');
    if (!inputHandle) {
      console.error('No input found');
      return;
    }

    await inputHandle.click();
    await inputHandle.type(TOKEN, { delay: 5 });

    const btnHandle = await page.$('button');
    if (btnHandle) await btnHandle.click();
    else await inputHandle.press('Enter');

    // Wait until results are loaded (look for result panel text)
    await page.waitForFunction(
      () => document.body.innerText.includes('结果已加载') || document.body.innerText.includes('总额度'),
      { timeout: 15000 }
    );
    await new Promise(r => setTimeout(r, 2000));

    // Try to click the refresh button if it exists (抢刷新按钮)
    try {
      const refreshBtn = await page.$('button');
      const allBtns = await page.$$('button');
      for (const btn of allBtns) {
        const txt = await page.evaluate(el => el.innerText.trim(), btn);
        if (txt.includes('刷新') || txt.includes('Refresh') || txt.includes('refresh')) {
          await btn.click();
          console.log('Clicked refresh button:', txt);
          await new Promise(r => setTimeout(r, 3000));
          break;
        }
      }
    } catch {}

    const fullText = await page.evaluate(() => document.body.innerText);

    const data = {
      quota: extractNumberAfter(fullText, ['总额度 Token', '总额度']),
      used: extractNumberAfter(fullText, ['已用 Token', '已使用']),
      remaining: extractNumberAfter(fullText, ['剩余额度 Token', '剩余额度']),
      quotaUsd: extractUsdNear(fullText, ['总额度 Token', '总额度']),
      usedUsd: extractUsdNear(fullText, ['已用 Token', '已使用']),
      remainingUsd: extractUsdNear(fullText, ['剩余额度 Token', '剩余额度']),
      usagePct: null,
      models: [],
      totalLogs: null,
      scrapedAt: new Date().toISOString()
    };

    const pctMatch = fullText.match(/(\d+(?:\.\d+)?)%\s*可用/);
    if (pctMatch) data.usagePct = parseFloat(pctMatch[1]);

    const logsMatch = fullText.match(/共\s*([\d,]+)\s*条日志/);
    if (logsMatch) data.totalLogs = parseInt(logsMatch[1].replace(/,/g, ''), 10);

    const modelMatches = fullText.matchAll(/(DeepSeek[\w\-_.]*|kimi[\w\-_.]*|gpt[\w\-_.]*|claude[\w\-_.]*|gemini[\w\-_.]*|step[\w\-_.]*)/gi);
    for (const m of modelMatches) {
      if (!data.models.includes(m[1])) data.models.push(m[1]);
    }

    // If remaining is null but quota and used are known, compute it
    if (data.remaining === null && data.quota !== null && data.used !== null) {
      data.remaining = data.quota - data.used;
    }

    console.log('Scraped:', JSON.stringify(data, null, 2));
    fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error('Scrape error:', err.message);
  } finally {
    await browser.close();
  }
}

scrape();
