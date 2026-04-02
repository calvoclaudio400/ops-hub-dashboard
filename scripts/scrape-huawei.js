const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const BRAVE_PATH = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
const DATA_FILE = path.join(__dirname, '..', '.huawei-data.json');

async function scrapeHuaweiDashboard() {
  console.log('Launching Brave...');
  
  const browser = await puppeteer.launch({
    executablePath: BRAVE_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  
  try {
    const page = await browser.newPage();
    
    // Set viewport and user agent
    await page.setViewport({ width: 1920, height: 1080 });
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
    
    console.log('Navigating to huawei.llm-agent.cc...');
    await page.goto('https://huawei.llm-agent.cc/', { 
      waitUntil: 'networkidle2',
      timeout: 30000 
    });
    
    // Wait for content to load
    await new Promise(r => setTimeout(r, 3000));
    
    console.log('Extracting dashboard data...');
    
    // Extract all visible text data from the page
    const data = await page.evaluate(() => {
      const result = {
        balance: null,
        quota: null,
        used: null,
        remaining: null,
        models: [],
        rawText: [],
        timestamp: new Date().toISOString()
      };
      
      // Get all text content
      const allText = document.body.innerText;
      result.rawText = allText.split('\n').map(t => t.trim()).filter(t => t.length > 0);
      
      // Look for patterns like "余额", "额度", "已用", "剩余"
      const text = allText;
      
      // Balance (余额)
      const balanceMatch = text.match(/余额[：:]?\s*([\d.,]+)\s*元?/i) ||
                          text.match(/balance[：:]?\s*([\d.,]+)/i) ||
                          text.match(/([\d.,]+)\s*元/);
      if (balanceMatch) result.balance = parseFloat(balanceMatch[1].replace(/,/g, ''));
      
      // Total quota (总额度)
      const quotaMatch = text.match(/总额度[：:]?\s*([\d.,]+)/i) ||
                         text.match(/总[额配]额[：:]?\s*([\d.,]+)/i) ||
                         text.match(/quota[：:]?\s*([\d.,]+)/i) ||
                         text.match(/total[：:]?\s*([\d.,]+)/i);
      if (quotaMatch) result.quota = parseFloat(quotaMatch[1].replace(/,/g, ''));
      
      // Used (已用)
      const usedMatch = text.match(/已用[：:]?\s*([\d.,]+)/i) ||
                        text.match(/used[：:]?\s*([\d.,]+)/i) ||
                        text.match(/consumption[：:]?\s*([\d.,]+)/i);
      if (usedMatch) result.used = parseFloat(usedMatch[1].replace(/,/g, ''));
      
      // Remaining (剩余)
      const remainingMatch = text.match(/剩余[：:]?\s*([\d.,]+)/i) ||
                             text.match(/remaining[：:]?\s*([\d.,]+)/i) ||
                             text.match(/left[：:]?\s*([\d.,]+)/i);
      if (remainingMatch) result.remaining = parseFloat(remainingMatch[1].replace(/,/g, ''));
      
      // Look for table data (model-specific quotas)
      const tables = document.querySelectorAll('table');
      tables.forEach(table => {
        const rows = table.querySelectorAll('tr');
        rows.forEach(row => {
          const cells = row.querySelectorAll('td, th');
          if (cells.length >= 2) {
            const cellTexts = Array.from(cells).map(c => c.innerText.trim());
            // Check if this looks like a model row
            if (cellTexts[0] && /[a-zA-Z0-9-_]+/.test(cellTexts[0])) {
              result.models.push({
                name: cellTexts[0],
                data: cellTexts.slice(1)
              });
            }
          }
        });
      });
      
      // Look for card/grid elements that might contain stats
      const cards = document.querySelectorAll('[class*="card"], [class*="stat"], [class*="info"], div[class*="item"]');
      cards.forEach(card => {
        const cardText = card.innerText;
        if (/\d+/.test(cardText)) {
          const label = cardText.match(/^[^\d]*/)?.[0]?.trim();
          const value = cardText.match(/[\d.,]+/)?.[0];
          if (label && value) {
            result.models.push({
              element: label,
              value: parseFloat(value.replace(/,/g, ''))
            });
          }
        }
      });
      
      return result;
    });
    
    // Save to file
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
    
    console.log('\n=== Extracted Data ===');
    console.log('Balance:', data.balance, '元');
    console.log('Quota:', data.quota);
    console.log('Used:', data.used);
    console.log('Remaining:', data.remaining);
    console.log('Models/Items:', data.models.length);
    console.log('\nRaw text sample (first 20 lines):');
    data.rawText.slice(0, 20).forEach((line, i) => console.log(`${i+1}. ${line}`));
    console.log('\nData saved to:', DATA_FILE);
    
    return data;
    
  } catch (err) {
    console.error('Error:', err.message);
    throw err;
  } finally {
    await browser.close();
  }
}

scrapeHuaweiDashboard().catch(err => {
  console.error('Failed:', err);
  process.exit(1);
});
