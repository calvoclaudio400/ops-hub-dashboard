// GS88 Dashboard fetcher - extracts live usage data from dashboard page
const https = require("https");

const GS88_BASE_URL = process.env.GS88_BASE_URL || "https://ai.gs88.shop";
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
        const result = { rawHtml: data.substring(0, 5000) };
        
        // Look for common patterns in the HTML
        const todayCostMatch = data.match(/today[^>]*cost[^>]*[$¥]?\s*([\d.]+)/i);
        const todayTokensMatch = data.match(/today[^>]*token[^>]*([\d,]+)/i);
        const balanceMatch = data.match(/balance[^>]*[$¥]?\s*([\d.]+)/i);
        
        if (todayCostMatch) result.todayCost = parseFloat(todayCostMatch[1]);
        if (todayTokensMatch) result.todayTokens = parseInt(todayTokensMatch[1].replace(/,/g, ""));
        if (balanceMatch) result.balance = parseFloat(balanceMatch[1]);
        
        resolve(result);
      });
    });

    req.on("error", (err) => resolve({ error: err.message }));
    req.on("timeout", () => { req.destroy(); resolve({ error: "timeout" }); });
    req.end();
  });
}

module.exports = { fetchGs88Dashboard };
