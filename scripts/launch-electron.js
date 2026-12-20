const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const electronBinary = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_NO_ATTACH_CONSOLE;

const args = [];
if (process.platform === 'linux') {
  const sandboxBin = path.join(path.dirname(electronBinary), 'chrome-sandbox');
  let needsNoSandbox = true;
  try {
    const st = fs.statSync(sandboxBin);
    if (st.uid === 0 && (st.mode & 0o4000) !== 0) {
      needsNoSandbox = false;
    }
  } catch {
    needsNoSandbox = true;
  }
  if (needsNoSandbox) {
    args.push('--no-sandbox');
  }
}
args.push('.');

const child = spawn(electronBinary, args, {
  stdio: 'inherit',
  env,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
