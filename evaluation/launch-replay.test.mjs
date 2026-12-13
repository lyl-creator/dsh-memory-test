import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { HARNESS_VERSION } from './harness.mjs';
import { resolveReplayLaunch } from './launch-replay.mjs';

const packagePath = join('@deepseek-ai', 'dsh');
const webArgs = root => ['web', '--patch', join(root, 'evaluation', 'replay-web.patch.json')];

async function layout(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh replay launcher '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'global bin');
  const cache = join(root, 'npm cache');
  const env = {
    ...process.env, PATH: path, npm_config_cache: cache, npm_config_prefix: join(root, 'npm prefix'),
    npm_config_logs_max: '0',
  };
  return { root, path, cache, env };
}

async function installFixture(nodeModules, version) {
  const directory = join(nodeModules, packagePath);
  const bin = join(directory, 'lib', 'bin.js');
  await mkdir(join(directory, 'lib'), { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh', version, bin: { dsh: 'lib/bin.js' },
  }));
  await writeFile(bin, '');
  return bin;
}

test('portable mode discovers external launchers without npm or global Node.js', async t => {
  const { root, path } = await layout(t);
  const { installedHarness } = await import('./external.mjs');
  assert.equal(await installedHarness({ PATH: root }), null);
  await mkdir(path);
  await writeFile(join(path, 'dsh.cmd'), '');
  assert.equal(await installedHarness({ PATH: path }), join(path, 'dsh.cmd'));
  assert.equal(await installedHarness({ PATH: path, DSH_EVAL_HARNESS: 'other.cmd' }), null);
});

test('uses an existing global DSH even when the npm directory contains spaces', async t => {
  const { root, path, env } = await layout(t);
  const expected = await installFixture(join(path, 'node_modules'), HARNESS_VERSION);
  await installFixture(join(root, 'data', 'eval-harness', 'node_modules'), HARNESS_VERSION);
  const result = await resolveReplayLaunch({ root, env });
  assert.deepEqual(result, { reused: true, args: [expected, ...webArgs(root)] });
});

test('reuses a compatible DSH from a custom npx cache after skipping a different version', async t => {
  const { root, path, cache, env } = await layout(t);
  await installFixture(join(path, 'node_modules'), '0.0.1');
  await installFixture(join(cache, '_npx', 'older', 'node_modules'), '0.0.1');
  const expected = await installFixture(join(cache, '_npx', 'previous install', 'node_modules'), HARNESS_VERSION);
  const result = await resolveReplayLaunch({ root, env });
  assert.deepEqual(result, { reused: true, args: [expected, ...webArgs(root)] });
});

test('hands off to the pinned npm exec command only if no compatible DSH is available', async t => {
  const { root, cache, env } = await layout(t);
  await installFixture(join(cache, '_npx', 'older', 'node_modules'), '0.0.1');
  const result = await resolveReplayLaunch({ root, env });
  const [npm, ...args] = result.args;
  assert.equal(result.reused, false);
  assert.equal(basename(npm), 'npm-cli.js');
  assert.deepEqual(args, ['exec', '--', '@deepseek-ai/dsh@' + HARNESS_VERSION, ...webArgs(root)]);
});
