// ensure-opshub-service.js
// This script ensures the OpsHub Windows service is running.
// It does NOT start a node server directly - it only manages the Windows service.
// This keeps Ops Hub independent from OpenClaw.

const { exec } = require('child_process');
const { promisify } = require('util');

const execAsync = promisify(exec);

async function ensureService() {
  try {
    // Check if service exists and is running
    const { stdout } = await execAsync('sc query opshub.exe');
    const isRunning = stdout.includes('RUNNING');
    
    if (!isRunning) {
      console.log('OpsHub service is not running. Starting it...');
      await execAsync('net start opshub.exe');
      console.log('OpsHub service started.');
    } else {
      console.log('OpsHub service is already running.');
    }
    
    // Kill any stale node processes on port 4312 that are NOT the service
    const { stdout: netstat } = await execAsync('netstat -ano | findstr :4312');
    const lines = netstat.split('\n').filter(l => l.includes(':4312') && l.includes('LISTENING'));
    
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      const pid = parts[parts.length - 1];
      if (pid && !isNaN(Number(pid))) {
        const { stdout: procInfo } = await execAsync(`wmic process where "ProcessId=${pid}" get CommandLine /value`).catch(() => ({ stdout: '' }));
        
        // If this process is NOT the service (doesn't have --max-old-space-size=512), kill it
        if (!procInfo.includes('--max-old-space-size=512') && !procInfo.includes('opshub.exe')) {
          console.log(`Killing stale process ${pid} on port 4312`);
          await execAsync(`taskkill /F /PID ${pid}`).catch(() => {});
        }
      }
    }
    
  } catch (err) {
    console.error('Error ensuring OpsHub service:', err.message);
    process.exit(1);
  }
}

ensureService();
