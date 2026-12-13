import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const cli = process.env.DSH_GUI_TEST_CLI;
const powershell = 'powershell.exe';
const processTree = [
  "$ErrorActionPreference = 'Stop'",
  '$guard = Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $env:DSH_LAUNCHER_PID) | Where-Object Name -eq "powershell.exe" | Select-Object -First 1',
  '$server = if ($guard) { Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $guard.ProcessId) | Where-Object Name -eq "node.exe" | Select-Object -First 1 }',
  '$worker = if ($server) { Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $server.ProcessId) | Where-Object Name -eq "node.exe" | Select-Object -First 1 }',
  '[PSCustomObject]@{guard=$guard.ProcessId;server=$server.ProcessId;worker=$worker.ProcessId} | ConvertTo-Json -Compress',
].join('; ');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

test('Windows guardian termination stops the GUI and an active evaluation', {
  skip: process.platform !== 'win32' || !cli, timeout: 90000,
}, async t => {
  const launcher = spawn(process.execPath, ['gui/launch.mjs', '--no-browser'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(launcher, 'close');
  t.after(async () => {
    if (launcher.exitCode === null && launcher.signalCode === null) {
      spawnSync('taskkill.exe', ['/PID', String(launcher.pid), '/T', '/F'], { stdio: 'ignore' });
    }
    await closed;
  });
  let stderr = '';
  launcher.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  const lines = createInterface({ input: launcher.stdout });
  const address = await new Promise((resolve, reject) => {
    lines.on('line', line => {
      const match = /(?:^|\s)(http:\/\/127\.0\.0\.1:\d+)$/u.exec(line);
      if (match) resolve(match[1]);
    });
    closed.then(() => reject(new Error(stderr || 'launcher exited before startup')), reject);
  });
  // Hold a loopback Web handshake open while checking the launcher job tree.
  const fixture = createServer(() => {});
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const response = await fetch(address + '/api/runs', {
    method: 'POST', headers: { Origin: address, 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataset: 'builtin', mode: 'web', webGroup: 'native',
      webUrl: 'http://127.0.0.1:' + fixture.address().port + '/?token=fixture', limit: 8, repeat: 2 }),
  });
  assert.equal(response.status, 202);
  let tree;
  for (let attempt = 0; attempt < 8 && !tree?.worker; attempt++) {
    const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', processTree], {
      env: { ...process.env, DSH_LAUNCHER_PID: String(launcher.pid) },
    });
    tree = JSON.parse(stdout);
    if (!tree.worker) await setTimeout(100);
  }
  assert.ok(tree?.guard && tree.server && tree.worker, JSON.stringify(tree));
  // Kill only the guardian. The job object, rather than taskkill /T, should
  // bring down both descendants.
  process.kill(tree.guard, 'SIGTERM');
  await closed;
  await assert.rejects(fetch(address));
  for (let attempt = 0; attempt < 20 && (alive(tree.server) || alive(tree.worker)); attempt++) {
    await setTimeout(100);
  }
  assert.equal(alive(tree.server), false);
  assert.equal(alive(tree.worker), false);
});
