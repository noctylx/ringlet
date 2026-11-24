import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const directory = mkdtempSync(join(tmpdir(), 'ringlet-package-'));
const destination = process.argv[2];
try {
  const packed = execFileSync('npm', ['pack', '--json', '--pack-destination', directory], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const metadata = JSON.parse(packed);
  const [archive] = Object.values(metadata);
  assert.equal(Object.keys(metadata).length, 1, 'Expected exactly one npm archive');
  const files = new Set(archive.files.map(file => file.path));
  const required = ['LICENSE', 'README.md', 'README.en.md', 'package.json', 'dist/src/cli.js', 'dist/schemas/message-v1.schema.json'];
  for (const file of required) assert.ok(files.has(file), `Missing package file: ${file}`);
  for (const file of files) {
    assert.ok(required.includes(file) || /^dist\/src\/[^/]+\.js$/.test(file), `Unexpected package file: ${file}`);
  }

  const tarball = join(directory, archive.filename);
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    private: true,
    allowScripts: { 'better-sqlite3': true },
  }));
  execFileSync('npm', [
    'install', '--omit=dev', '--no-package-lock', '--no-audit', '--no-fund', tarball,
  ], { cwd: directory, stdio: 'inherit' });
  const cli = join(directory, 'node_modules', '.bin', 'ringlet');
  execFileSync(cli, ['--help'], { cwd: directory, stdio: 'inherit' });
  execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'tests/cli.test.ts'], {
    stdio: 'inherit',
    env: { ...process.env, RINGLET_TEST_CLI: cli },
  });

  if (destination) {
    mkdirSync(destination, { recursive: true });
    const output = resolve(destination, archive.filename);
    copyFileSync(tarball, output);
    console.log(output);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
