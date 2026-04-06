require('dotenv').config();
const { fetchGs88DashboardWithPuppeteer } = require('./gs88-puppeteer');

async function test() {
  console.log('Testing GS88 Puppeteer scraper...');
  const result = await fetchGs88DashboardWithPuppeteer();
  console.log('Result:', JSON.stringify(result, null, 2));
  process.exit(0);
}

test().catch(err => {
  console.error('Error:', err);
  process.exit(1);
});
