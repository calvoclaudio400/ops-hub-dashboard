const puppeteer = require('puppeteer');

async function debug() {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.goto('https://ai.gs88.shop/login', { waitUntil: 'networkidle2', timeout: 30000 });

  // Wait for inputs
  await page.waitForFunction(() => document.querySelectorAll('input').length >= 2, { timeout: 30000 });
  await new Promise(r => setTimeout(r, 2000));

  // Fill login
  const inputs = await page.$$('input');
  await inputs[0].type('rGtpdpGha@proton.me', { delay: 50 });
  await inputs[1].type('9*ca1moxn%DgkRg1', { delay: 50 });

  // Click login
  const loginBtn = await page.$('button[type=submit]');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }),
    loginBtn.click()
  ]);

  await new Promise(r => setTimeout(r, 5000));

  // Get page content
  const text = await page.evaluate(() => document.body.innerText);

  console.log('=== BODY TEXT (first 4000 chars) ===');
  console.log(text.slice(0, 4000));
  console.log('\n=== URL ===');
  console.log(await page.url());

  // Try to find cost-related elements
  const costElements = await page.evaluate(() => {
    const results = [];
    const elements = document.querySelectorAll('*');
    for (const el of elements) {
      const text = el.innerText || '';
      if (/cost|消费|费用|余额|balance|token|今日/i.test(text)) {
        results.push({
          tag: el.tagName,
          class: el.className,
          text: text.slice(0, 200)
        });
      }
    }
    return results.slice(0, 20);
  });

  console.log('\n=== COST-RELATED ELEMENTS ===');
  console.log(JSON.stringify(costElements, null, 2));

  await browser.close();
}

debug().catch(console.error);
