// One-command demo: start the sibling mock API, then Expo.
// Expected layout:
//   simplify-money/
//     track-api-mock/server.js
//     track-app/              <- this repo
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const appDir = path.resolve(__dirname, '..');
const mockServer = path.resolve(appDir, '..', 'track-api-mock', 'server.js');

if (!fs.existsSync(mockServer)) {
  console.error(`Mock API not found at ${mockServer}`);
  console.error('Clone simplify-money/track-api-mock beside this repo, then run npm run demo again.');
  process.exit(1);
}

const api = spawn(process.execPath, [mockServer], { stdio: 'inherit' });
const expoBin = path.join(appDir, 'node_modules', '.bin', process.platform === 'win32' ? 'expo.cmd' : 'expo');
const expo = spawn(expoBin, ['start'], { cwd: appDir, stdio: 'inherit', env: process.env });

function stop(code = 0) {
  if (!api.killed) api.kill('SIGTERM');
  if (!expo.killed) expo.kill('SIGTERM');
  process.exit(code);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
api.on('exit', (code) => {
  if (code) stop(code);
});
expo.on('exit', (code) => stop(code || 0));
