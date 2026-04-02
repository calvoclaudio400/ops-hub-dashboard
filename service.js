const Service = require('node-windows').Service;
const path = require('path');

const svc = new Service({
  name: 'OpsHub',
  description: 'Ops Hub Dashboard - Independent monitoring service',
  script: path.join(__dirname, 'server.js'),
  nodeOptions: [
    '--max-old-space-size=512'
  ],
  workingDirectory: __dirname,
  env: [
    {
      name: "NODE_ENV",
      value: "production"
    }
  ]
});

svc.on('install', function() {
  console.log('Ops Hub service installed successfully');
  console.log('Starting service...');
  svc.start();
});

svc.on('alreadyinstalled', function() {
  console.log('Ops Hub service is already installed');
});

svc.on('start', function() {
  console.log('Ops Hub service started');
});

svc.on('stop', function() {
  console.log('Ops Hub service stopped');
});

svc.on('uninstall', function() {
  console.log('Ops Hub service uninstalled');
});

svc.on('error', function(err) {
  console.error('Service error:', err);
});

const command = process.argv[2];

switch (command) {
  case 'install':
    console.log('Installing Ops Hub service...');
    svc.install();
    break;
  case 'uninstall':
    console.log('Uninstalling Ops Hub service...');
    svc.uninstall();
    break;
  case 'start':
    console.log('Starting Ops Hub service...');
    svc.start();
    break;
  case 'stop':
    console.log('Stopping Ops Hub service...');
    svc.stop();
    break;
  case 'restart':
    console.log('Restarting Ops Hub service...');
    svc.stop();
    setTimeout(() => svc.start(), 2000);
    break;
  default:
    console.log('Usage: node service.js [install|uninstall|start|stop|restart]');
    process.exit(1);
}
