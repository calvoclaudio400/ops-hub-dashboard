// Manually trigger GS88 sync and update state
require('dotenv').config();

const { fetchGs88DashboardWithPuppeteer } = require('./gs88-puppeteer');

// Load server state module
const state = {
  external: {
    gs88: {
      configured: true,
      baseUrl: process.env.GS88_BASE_URL || 'https://ai.gs88.shop/v1',
      model: process.env.GS88_MODEL || 'gs88/gpt-5.4'
    }
  }
};

async function syncGs88() {
  console.log('Syncing GS88...');
  
  const dashboardData = await fetchGs88DashboardWithPuppeteer();
  
  if (dashboardData.error) {
    console.log('Error:', dashboardData.error);
    state.external.gs88.connected = true;
    state.external.gs88.lastError = dashboardData.error;
    state.external.gs88.totalCostUsd = null;
    state.external.gs88.todayTokens = null;
    state.external.gs88.balance = null;
    state.external.gs88.totalCost = null;
    state.external.gs88.totalTokens = null;
  } else {
    console.log('Success! Data:', JSON.stringify(dashboardData, null, 2));
    state.external.gs88.connected = true;
    state.external.gs88.lastError = null;
    state.external.gs88.lastSync = new Date().toISOString();
    // Use typeof check to preserve 0 values
    state.external.gs88.totalCostUsd = typeof dashboardData.todayCost === 'number' ? dashboardData.todayCost : null;
    state.external.gs88.todayTokens = typeof dashboardData.todayTokens === 'number' ? dashboardData.todayTokens : null;
    state.external.gs88.balance = typeof dashboardData.balance === 'number' ? dashboardData.balance : null;
    state.external.gs88.totalCost = typeof dashboardData.totalCost === 'number' ? dashboardData.totalCost : null;
    state.external.gs88.totalTokens = typeof dashboardData.totalTokens === 'number' ? dashboardData.totalTokens : null;
  }
  
  console.log('\nUpdated state:');
  console.log(JSON.stringify(state.external.gs88, null, 2));
}

syncGs88().catch(console.error);
