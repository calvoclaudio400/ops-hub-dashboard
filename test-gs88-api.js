const http = require('http');

const req = http.get('http://localhost:4312/api/stream-snapshot', (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    try {
      const json = JSON.parse(data);
      const gs88 = json.external?.gs88 || {};
      console.log('GS88 Data:');
      console.log('  connected:', gs88.connected);
      console.log('  totalCostUsd:', gs88.totalCostUsd, '(type:', typeof gs88.totalCostUsd + ')');
      console.log('  todayTokens:', gs88.todayTokens);
      console.log('  balance:', gs88.balance);
      console.log('  totalCost:', gs88.totalCost);
      console.log('  totalTokens:', gs88.totalTokens);
      console.log('  modelsCount:', gs88.modelsCount);
    } catch (e) {
      console.error('Parse error:', e.message);
    }
  });
});

req.on('error', (e) => console.error('Request error:', e.message));
