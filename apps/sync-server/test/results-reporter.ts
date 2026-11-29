/**
 * A reporter for `node --test` that writes one JSON file per run to results/<suite>/<run>.json:
 * `{ suite, run, cases: [{ case, status, durationMs, error? }] }`, so an agent reads results
 * instead of logs. Use with `--test-reporter=./test/results-reporter.ts --test-reporter-destination=stdout`
 * next to the normal one. The suite name comes from BEZIER_TEST_SUITE (default "unit").
 */

import { mkdir, writeFile } from 'node:fs/promises';

interface Case {
  case: string;
  file: string;
  status: 'pass' | 'fail' | 'skip';
  durationMs: number;
  error?: string;
}

/** The parts of a test event this reporter reads. */
interface TestEvent {
  type: string;
  data: {
    name: string;
    file?: string;
    nesting: number;
    skip?: boolean;
    details?: { type?: string; duration_ms?: number; error?: { cause?: unknown } };
  };
}

export default async function* reporter(source: AsyncIterable<TestEvent>) {
  const cases: Case[] = [];
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const { data } = event;
    // Only leaves: a file or a describe block is reported by its tests.
    if (data.details?.type === 'suite' || data.nesting > 0) continue;
    cases.push({
      case: data.name,
      file: data.file ?? '',
      status: event.type === 'test:fail' ? 'fail' : data.skip ? 'skip' : 'pass',
      durationMs: Math.round(data.details?.duration_ms ?? 0),
      ...(event.type === 'test:fail'
        ? { error: String(data.details?.error?.cause ?? data.details?.error ?? '') }
        : {}),
    });
  }
  const suite = process.env.BEZIER_TEST_SUITE ?? 'unit';
  const run = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = new URL(`../results/${suite}/`, import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(
    new URL(`${run}.json`, dir),
    `${JSON.stringify({ suite, run, cases }, null, 1)}\n`,
  );
  const failed = cases.filter((c) => c.status === 'fail').length;
  yield `results/${suite}/${run}.json: ${cases.length} cases, ${failed} failed\n`;
}
