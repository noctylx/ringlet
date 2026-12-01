import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import pkg from '../package.json' with { type: 'json' };

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workflowFile = 'ci.yml';
const workflow = parse(read(`.github/workflows/${workflowFile}`));
const repository = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
const workflowUrl = `${repository}/actions/workflows/${workflowFile}`;

function relativeLinks(markdown: string) {
  return [...new Set([...markdown.matchAll(/\]\(([^)]+)\)/g)]
    .map(([, target]) => target)
    .filter(target => !/^(?:[a-z]+:|#)/i.test(target) && !/^README(?:\.en)?\.md$/.test(target)))].sort();
}

describe('public CI and README entry points', () => {
  it('runs the required checks on Linux for both supported CI Node versions', () => {
    const { verify } = workflow.jobs;
    expect(verify['runs-on']).toMatch(/^ubuntu-/);
    expect(verify.strategy.matrix.node).toEqual([22, 24]);
    expect(verify.steps).toContainEqual(expect.objectContaining({
      with: expect.objectContaining({ 'node-version': '${{ matrix.node }}' }),
    }));
    const commands = verify.steps.flatMap(({ run }: { run?: string }) => run?.trim().split(/\s*&&\s*|\r?\n/) ?? []);
    expect(commands.filter((command: string) => /^pnpm (typecheck|test|docs:check|build)$/.test(command))).toEqual([
      'pnpm typecheck', 'pnpm test', 'pnpm docs:check', 'pnpm build',
    ]);
  });

  it.each([
    ['README.md', 'README.en.md'],
    ['README.en.md', 'README.md'],
  ])('%s links to its translation and the main-branch CI at the top', (filename, translation) => {
    const top = read(filename).split('\n').slice(0, 8).join('\n');
    expect(top).toContain(`](${translation})`);
    expect(top).toContain(`[![CI](${workflowUrl}/badge.svg?branch=main)](${workflowUrl})`);
  });

  it.each(['README.md', 'README.en.md'])('%s links to the public npm package and verifies the CLI install', filename => {
    const markdown = read(filename);
    expect(markdown).toContain(`](https://www.npmjs.com/package/${pkg.name})`);
    expect(markdown).toContain(`npm install -g ${pkg.name}\nringlet --help`);
  });

  it('keeps both READMEs linked to the same local guides and examples', () => {
    expect(relativeLinks(read('README.en.md'))).toEqual(relativeLinks(read('README.md')));
  });

  it('documents every Linux CI Node version with a main-branch run as evidence', () => {
    const releaseGuide = read('docs/releasing.md');
    const rows = [...releaseGuide.matchAll(/^\| Ubuntu Linux x64 \| (\d+)\.x \| \[[^\]]+\]\(([^)]+)\) \|$/gm)];
    expect(rows.map(([, major]) => Number(major))).toEqual(workflow.jobs.verify.strategy.matrix.node);
    for (const [, , evidence] of rows) {
      expect(evidence.startsWith(`${repository}/actions/runs/`)).toBe(true);
    }
  });
});
