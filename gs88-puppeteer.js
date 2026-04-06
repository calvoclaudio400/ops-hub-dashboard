// GS88 Dashboard scraper using Puppeteer with login
const puppeteer = require('puppeteer');

const path = require('path');
const fs = require('fs');

// Load environment variables from .env file if present
const dotenvPath = path.join(__dirname, '.env');
if (fs.existsSync(dotenvPath)) {
  const content = fs.readFileSync(dotenvPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      let value = line.slice(eqIdx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = value;
    }
  }
}

const GS88_BASE_URL = (process.env.GS88_BASE_URL || 'https://ai.gs88.shop').replace(/\/v1$/, '');
const GS88_LOGIN_EMAIL = process.env.GS88_LOGIN_EMAIL || '';
const GS88_LOGIN_PASSWORD = process.env.GS88_LOGIN_PASSWORD || '';

async function fetchGs88DashboardWithPuppeteer() {
  if (!GS88_LOGIN_EMAIL || !GS88_LOGIN_PASSWORD) {
    return { error: 'gs88_login_credentials_missing' };
  }

  // Chrome executable path for Puppeteer
  const chromePath = 'C:\\Users\\Administrator\\.cache\\puppeteer\\chrome\\win64-146.0.7680.153\\chrome-win64\\chrome.exe';
  
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: 'new',
      executablePath: chromePath,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--disable-gpu',
        '--window-size=1280,720'
      ]
    });

    const page = await browser.newPage();
    
    // Set viewport and user agent
    await page.setViewport({ width: 1280, height: 720 });
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

    // Navigate to login page and wait for SPA to load
    await page.goto(`${GS88_BASE_URL}/login`, { 
      waitUntil: 'networkidle2',
      timeout: 30000 
    });

    // Wait for SPA to render - look for any input field with longer timeout
    await page.waitForFunction(() => {
      const inputs = document.querySelectorAll('input');
      return inputs.length >= 2;
    }, { timeout: 30000, polling: 500 });

    // Wait a bit more for any JS to settle
    await new Promise(r => setTimeout(r, 2000));

    // Find and fill username/email input
    const usernameInput = await page.$('input[type="text"], input[type="email"], input[placeholder*="用户"], input[placeholder*="user"], input[placeholder*="邮箱"], input[placeholder*="email"], input[name="username"], input[name="email"]');
    if (!usernameInput) {
      // Try to find by looking at all inputs
      const inputs = await page.$$('input');
      if (inputs.length >= 2) {
        await inputs[0].type(GS88_LOGIN_EMAIL, { delay: 50 });
        await inputs[1].type(GS88_LOGIN_PASSWORD, { delay: 50 });
      } else {
        return { error: 'login_form_not_found', inputCount: inputs.length };
      }
    } else {
      await usernameInput.type(GS88_LOGIN_EMAIL, { delay: 50 });
      const passwordInput = await page.$('input[type="password"], input[name="password"]');
      if (passwordInput) await passwordInput.type(GS88_LOGIN_PASSWORD, { delay: 50 });
    }

    // Wait a moment before clicking
    await new Promise(r => setTimeout(r, 500));

    // Find and click login button using evaluate since :has-text isn't supported
    const loginButtonInfo = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button[type="submit"], .el-button--primary, button.el-button, button'));
      for (const btn of buttons) {
        const text = (btn.innerText || btn.textContent || '').trim().toLowerCase();
        if (text.includes('login') || text.includes('登录') || text.includes('sign in') || btn.type === 'submit') {
          return { found: true, text: text };
        }
      }
      return { found: false, buttonCount: buttons.length };
    });
    
    if (!loginButtonInfo.found) {
      return { error: 'login_button_not_found', buttonCount: loginButtonInfo.buttonCount };
    }
    
    // Click the first submit button or button with login text
    const loginButton = await page.$('button[type="submit"]') || 
                       (await page.$$('button')).find(async b => {
                         const text = await b.evaluate(el => (el.innerText || '').toLowerCase());
                         return text.includes('login') || text.includes('登录');
                       });
    if (!loginButton) {
      return { error: 'login_button_not_found' };
    }

    // Click login and wait for navigation
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }),
      loginButton.click()
    ]);

    // Wait for dashboard to load
    await new Promise(r => setTimeout(r, 5000));

    // Extract data from page - try multiple strategies
    const data = await page.evaluate(() => {
      const result = { todayCost: null, todayTokens: null, balance: null, totalCost: null, totalTokens: null };
      const text = document.body.innerText;
      
      // Strategy 1: Look for specific dashboard patterns based on actual GS88 layout
      // Format: "Today Cost\n\n$X.XXXX" (4 decimal places) with "Total: $X.XX" on next line
      const todayCostMatch = text.match(/Today Cost\s*\n+\s*\$([\d.,]+)/i);
      if (todayCostMatch) {
        result.todayCost = parseFloat(todayCostMatch[1].replace(/,/g, ''));
      }
      
      // Total cost (lifetime) - "Total: $385.4957" (appears after Today Cost)
      // Must be careful to not match "Total: 657" from Today Requests
      const totalCostMatch = text.match(/Today Cost[\s\S]*?Total:\s*\$([\d.,]+)/i);
      if (totalCostMatch) {
        result.totalCost = parseFloat(totalCostMatch[1].replace(/,/g, ''));
      }
      
      // Today Tokens pattern: "Today Tokens\n\nX" or "Today Tokens\n\n0\n\nInput: 0 / Output: 0"
      const todayTokensMatch = text.match(/Today Tokens\s*\n+\s*([\d,.]+)\s*\n/i);
      if (todayTokensMatch) {
        result.todayTokens = parseInt(todayTokensMatch[1].replace(/,/g, ''), 10) || 0;
      }
      
      // Total Tokens - "Total Tokens\n\n52.4M" with decimal + suffix
      const totalTokensMatch = text.match(/Total Tokens\s*\n+\s*([\d,.]+)\s*([MK])?/i);
      if (totalTokensMatch) {
        let num = parseFloat(totalTokensMatch[1].replace(/,/g, ''));
        const suffix = totalTokensMatch[2] || '';
        if (suffix === 'M') num *= 1000000;
        if (suffix === 'K') num *= 1000;
        result.totalTokens = Math.round(num);
      }
      
      // Balance pattern: "Balance\n\n$X.XX" (2 decimal places)
      const balanceMatch = text.match(/Balance\s*\n+\s*\$([\d.,]+)/i);
      if (balanceMatch) {
        result.balance = parseFloat(balanceMatch[1].replace(/,/g, ''));
      }
      
      // Strategy 2: Generic patterns as fallback
      if (!result.todayCost) {
        const costPatterns = [
          /today[^$]*cost[:\s]*[$¥]?\s*([\d.,]+)/i,
          /今日[^$]*费用[:\s]*[$¥]?\s*([\d.,]+)/i,
          /今日消费[:\s]*[$¥]?\s*([\d.,]+)/i
        ];
        for (const pattern of costPatterns) {
          const match = text.match(pattern);
          if (match) {
            result.todayCost = parseFloat(match[1].replace(/,/g, ''));
            break;
          }
        }
      }
      
      if (!result.todayTokens) {
        const tokenPatterns = [
          /today[^\d]*token[s]?[:\s]*([\d,.]+)/i,
          /今日[^\d]*令牌[:\s]*([\d,.]+)/i
        ];
        for (const pattern of tokenPatterns) {
          const match = text.match(pattern);
          if (match) {
            result.todayTokens = parseInt(match[1].replace(/,/g, ''), 10) || 0;
            break;
          }
        }
      }
      
      if (!result.balance) {
        const balancePatterns = [
          /balance[:\s]*[$¥]?\s*([\d.,]+)/i,
          /余额[:\s]*[$¥]?\s*([\d.,]+)/i
        ];
        for (const pattern of balancePatterns) {
          const match = text.match(pattern);
          if (match) {
            result.balance = parseFloat(match[1].replace(/,/g, ''));
            break;
          }
        }
      }
      
      return result;
    });

    return data;
  } catch (err) {
    return { error: err.message };
  } finally {
    if (browser) await browser.close();
  }
}

module.exports = { fetchGs88DashboardWithPuppeteer };
