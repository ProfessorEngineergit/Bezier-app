/**
 * What `serve` prints when someone starts it in a terminal: the kind of curve Bezier is named
 * after, where the server listens, who may join, where it keeps things, and what to run next.
 * Under systemd or Docker (no terminal) only the JSON start line is written, which is what a log
 * wants.
 */

export interface BannerFacts {
  version: string;
  url: string;
  accounts: 'open' | 'code' | 'invites';
  accountsPerDay: number;
  data: string;
  freeGb: number | null;
  copies: number;
  testMode: boolean;
}

/** A cubic curve as Bezier draws one: two ends on the curve, each with its handle. */
const CURVE = [
  '   ○                           ○',
  '   ┊       ╭───────────╮       ┊',
  '   ┊   ╭───╯           ╰───╮   ┊',
  '   ┊ ╭─╯                   ╰─╮ ┊',
  '   ●─╯                       ╰─●',
];

export function banner(facts: BannerFacts, colour: boolean): string {
  const dim = (text: string) => (colour ? `\x1b[2m${text}\x1b[22m` : text);
  const bold = (text: string) => (colour ? `\x1b[1m${text}\x1b[22m` : text);
  const row = (label: string, value: string) => `   ${dim(label.padEnd(10))}${value}`;
  const accounts = {
    open: `open to anyone, ${facts.accountsPerDay} a day from one address`,
    code: 'with the enrollment code, or an invite',
    invites: 'by invite only',
  }[facts.accounts];
  const free = facts.freeGb === null ? '' : dim(`  (${facts.freeGb.toFixed(1)} GB free)`);
  return [
    '',
    ...CURVE.map(dim),
    '',
    `   ${bold('Bezier Sync')} ${dim(facts.version)}${facts.testMode ? '   test mode' : ''}`,
    '',
    row('listening', facts.url),
    row('accounts', accounts),
    row('data', `${facts.data}${free}`),
    row('copies', facts.copies === 1 ? 'none besides the data' : `${facts.copies - 1} more`),
    '',
    row('next', `node server/main.ts doctor   ${dim('checks the setup')}`),
    row('', `node server/main.ts space    ${dim('who gets how much room')}`),
    '',
    `   ${dim('Everything it keeps is encrypted on the devices before it arrives.')}`,
    '',
  ].join('\n');
}
