#!/usr/bin/env node
/*
 * Run the public-API extension-host harness against an installed VS Code.
 * Usage: node scripts/run-integration.js [--extension-path <unpacked extension>] [--code-bin <Electron executable>]
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
let extensionPath = projectRoot;
let codeBinary = process.env.STRUCTFILL_CODE_BIN || '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--extension-path') extensionPath = path.resolve(argv[++i]);
  else if (argv[i] === '--code-bin') codeBinary = path.resolve(argv[++i]);
}
const testEntry = path.join(projectRoot, 'out-test', 'test', 'integration', 'index.js');
if (!fs.existsSync(codeBinary)) {
  console.error(`VS Code executable not found: ${codeBinary}`);
  console.error('Set STRUCTFILL_CODE_BIN or pass --code-bin to run the integration suite.');
  process.exit(2);
}
if (!fs.existsSync(testEntry)) {
  console.error(`Integration harness not compiled: ${testEntry}`);
  process.exit(2);
}

const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'structfill-e2e-'));
const workspace = path.join(runRoot, 'workspace');
const profile = path.join(runRoot, 'profile');
const extensions = path.join(runRoot, 'extensions');
const resultPath = path.join(runRoot, 'result.json');
fs.cpSync(path.join(projectRoot, 'samples', 'demo'), workspace, { recursive: true });
fs.writeFileSync(
  path.join(workspace, 'src', 'playground.c'),
  '#include "device.h"\n#include "protocol.h"\n\nvoid playground(void) {\n}\n'
);

const args = [
  '--no-sandbox',
  '--disable-gpu',
  '--disable-gpu-sandbox',
  '--disable-updates',
  '--disable-workspace-trust',
  '--skip-welcome',
  '--skip-release-notes',
  '--disable-telemetry',
  `--user-data-dir=${profile}`,
  `--extensions-dir=${extensions}`,
  `--extensionDevelopmentPath=${extensionPath}`,
  `--extensionTestsPath=${testEntry}`,
  workspace,
];
console.log(`[structfill e2e] launching ${codeBinary}`);
console.log(`[structfill e2e] extension: ${extensionPath}`);
const childEnv = { ...process.env, STRUCTFILL_E2E_RESULT: resultPath };
// This harness may itself be launched from a tool that sets these for Node
// scripting. The Electron GUI must not inherit them.
delete childEnv.ELECTRON_RUN_AS_NODE;
delete childEnv.VSCODE_NODE_OPTIONS;
delete childEnv.VSCODE_NODE_REPL_EXTERNAL_MODULE;
const child = spawn(codeBinary, args, {
  stdio: 'inherit',
  env: childEnv,
});
let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  console.error('[structfill e2e] timed out after 120s; terminating owned test process');
  child.kill('SIGTERM');
  setTimeout(() => child.kill('SIGKILL'), 3000).unref();
}, 120000);
child.on('error', (error) => {
  clearTimeout(timer);
  console.error('[structfill e2e] failed to start VS Code:', error);
  process.exitCode = 1;
});
child.on('close', (code, signal) => {
  clearTimeout(timer);
  let result;
  try {
    result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  } catch {
    result = undefined;
  }
  console.log(`[structfill e2e] VS Code exited code=${code} signal=${signal} timedOut=${timedOut}`);
  if (result) console.log('[structfill e2e] result:', JSON.stringify(result, null, 2));
  console.log(`[structfill e2e] diagnostics kept at ${runRoot}`);
  const ok = !timedOut && code === 0 && result && result.ok === true;
  if (ok) {
    // Keep only a small success summary; diagnostics are no longer needed.
    fs.rmSync(runRoot, { recursive: true, force: true });
    console.log('[structfill e2e] PASS');
    process.exit(0);
  }
  process.exit(1);
});
