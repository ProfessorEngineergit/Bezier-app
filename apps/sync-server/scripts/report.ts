/**
 * Merges every results/<suite>/*.json (newest run per suite) into results/report.json and
 * results/report.md, and exits non-zero when anything failed. Step 9 of the runbook.
 *
 *   node scripts/report.ts
 */

import { readdir, readFile, writeFile } from 'node:fs/promises';

interface Run {
  suite: string;
  run: string;
  cases: { case: string; status: string; durationMs: number; error?: string }[];
}

const root = new URL('../results/', import.meta.url);
const suites = (await readdir(root, { withFileTypes: true }).catch(() => []))
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const runs: Run[] = [];
for (const suite of suites) {
  const files = (await readdir(new URL(`${suite}/`, root)))
    .filter((f) => f.endsWith('.json'))
    .sort();
  const newest = files.at(-1);
  if (newest !== undefined) {
    runs.push(JSON.parse(await readFile(new URL(`${suite}/${newest}`, root), 'utf8')) as Run);
  }
}
const failed = runs.flatMap((r) =>
  r.cases.filter((c) => c.status === 'fail').map((c) => ({ suite: r.suite, ...c })),
);
const total = runs.reduce((n, r) => n + r.cases.length, 0);
const lines = [
  '# Bezier Sync test report',
  '',
  `${total} cases in ${runs.length} suites, ${failed.length} failed.`,
  '',
  '| Suite | Run | Cases | Failed |',
  '| --- | --- | --- | --- |',
  ...runs.map(
    (r) =>
      `| ${r.suite} | ${r.run} | ${r.cases.length} | ${r.cases.filter((c) => c.status === 'fail').length} |`,
  ),
  '',
  ...(failed.length === 0
    ? []
    : ['## Failed', '', ...failed.map((f) => `- **${f.suite}** ${f.case}: ${f.error ?? ''}`), '']),
];
await writeFile(new URL('report.md', root), `${lines.join('\n')}\n`);
await writeFile(
  new URL('report.json', root),
  `${JSON.stringify({ total, failed, runs: runs.map((r) => ({ suite: r.suite, run: r.run, cases: r.cases.length })) }, null, 1)}\n`,
);
console.log(JSON.stringify({ total, failed: failed.length, report: 'results/report.md' }));
process.exitCode = failed.length === 0 ? 0 : 1;
