// GS88 Dashboard fetcher - extracts live usage data from dashboard page
const https = require("https");
const path = require("path");
const fs = require("fs");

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

const GS88_BASE_URL = (process.env.GS88_BASE_URL || "https://ai.gs88.shop").replace(/\/v1$/, '');
const GS88_API_KEY = process.env.GS88_API_KEY || "";

async function fetchGs88Dashboard() {
  if (!GS88_API_KEY) {
    return { error: "gs88_api_key_missing" };
  }

  return new Promise((resolve) => {
    const options = {
      hostname: "ai.gs88.shop",
      path: "/dashboard",
      method: "GET",
      headers: {
        "Authorization": `Bearer ${GS88_API_KEY}`,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": "https://ai.gs88.shop/"
      },
      timeout: 15000
    };

    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => data += chunk);
      res.on("end", () => {
        // Try to extract data from inline scripts or HTML
        const result = {};
        
        // Remove HTML tags to get clean text for pattern matching
        const textContent = data.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        
        // Look for "Today Cost" pattern - e.g., "Today Cost $0.0000" or "Today Cost\n\n$0.0000"
        const todayCostMatch = textContent.match(/Today Cost\s*\$?([\d.,]+)/i) ||
                              textContent.match(/today[^$]*cost[:\s]*\$?([\d.,]+)/i);
        
        // Look for "Today Tokens" pattern - handle K/M suffixes
        const todayTokensMatch = textContent.match(/Today Tokens\s*([\d,.KM]+)/i) ||
                                textContent.match(/today[^\d]*token[s]?[:\s]*([\d,.KM]+)/i);
        
        // Look for "Balance" pattern
        const balanceMatch = textContent.match(/Balance\s*\$?([\d.,]+)/i) ||
                            textContent.match(/Available\s*\$?([\d.,]+)/i);
        
        // Look for total cost (all time)
        const totalCostMatch = textContent.match(/Total[:\s]*\$?([\d.,]+)/i) ||
                              textContent.match(/total[:\s]*\$?([\d.,]+)/i);
        
        // Look for total tokens
        const totalTokensMatch = textContent.match(/Total Tokens\s*([\d,.KM]+)/i);
        
        if (todayCostMatch) {
          result.todayCost = parseFloat(todayCostMatch[1].replace(/,/g, ''));
        }
        
        if (todayTokensMatch) {
          const tokenStr = todayTokensMatch[1].replace(/,/g, '').replace(/M/i, '000000').replace(/K/i, '000');
          result.todayTokens = parseInt(tokenStr, 10) || 0;
        }
        
        if (balanceMatch) {
          result.balance = parseFloat(balanceMatch[1].replace(/,/g, ''));
        }
        
        if (totalCostMatch) {
          result.totalCost = parseFloat(totalCostMatch[1].replace(/,/g, ''));
        }
        
        if (totalTokensMatch) {
          const tokenStr = totalTokensMatch[1].replace(/,/g, '').replace(/M/i, '000000').replace(/K/i, '000');
          result.totalTokens = parseInt(tokenStr, 10) || 0;
        }
        
        // If we got encrypted data or no useful data, return error
        if (data.length > 1000 && !result.todayCost && !result.todayTokens && !result.balance) {
          result.error = "encrypted_or_invalid_response";
          result._debug = { contentLength: data.length, sample: data.substring(0, 200) };
        }
        
        resolve(result);
      });
    });

    req.on("error", (err) => resolve({ error: err.message }));
    req.on("timeout", () => { req.destroy(); resolve({ error: "timeout" }); });
    req.end();
  });
}

module.exports = { fetchGs88Dashboard };
