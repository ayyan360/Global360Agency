import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const testFiles = [];
function collectTestFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) collectTestFiles(path);
    else if (entry.isFile() && entry.name.endsWith('.test.js')) testFiles.push(path);
  }
}

collectTestFiles(resolve('tests'));
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...testFiles], {
  env: { ...process.env, NODE_ENV: 'test' },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
