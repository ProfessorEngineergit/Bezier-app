/**
 * Writes the test identities (alice, bob, carol, dave as members, mallory as the attacker, eve as
 * a member who gets removed) to test/fixtures/identities/. The files are committed so every run
 * and every agent uses the same keys; they are test keys and open nothing real. Making new ones
 * changes every fixture, so it needs `--write`.
 *
 *   node scripts/make-fixtures.ts --write
 */

import { writeFile } from 'node:fs/promises';
import { exportIdentity, newIdentity } from '../protocol/identity.ts';

export const NAMES = ['alice', 'bob', 'carol', 'dave', 'mallory', 'eve'] as const;

if (!process.argv.includes('--write')) {
  console.error('This replaces every test identity. Run with --write if that is what you want.');
  process.exit(2);
}

for (const name of NAMES) {
  const file = new URL(`../test/fixtures/identities/${name}.json`, import.meta.url);
  await writeFile(file, `${await exportIdentity(await newIdentity())}\n`);
  console.log(`wrote ${name}`);
}
