// Trigger GS88 sync manually
require('dotenv').config();

const { fetchGs88DashboardWithPuppeteer } = require('./gs88-puppeteer');

async function triggerSync() {
  console.log('Triggering GS88 sync...');
  const data = await fetchGs88DashboardWithPuppeteer();
  console.log('Result:', JSON.stringify(data, null, 2));
}

triggerSync().catch(console.error);
