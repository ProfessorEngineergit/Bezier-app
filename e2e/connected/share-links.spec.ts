/**
 * Sharing with the Share button and opening what it makes, as people do it: Johann shares from
 * the title bar with nothing set up, Lena joins with the link and is in the project, Carol opens a
 * link to look and comment and can change nothing, a stopped link says so. (Links running out
 * are checked on the server: apps/sync-server/client/share-links.test.ts.)
 * The link leads to the website's page; here the page's hand-over is the app's address with the
 * same fragment, which is what the page does.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { addBox, doubleClickAt, expectSaid, onBeta, openApp } from '../app.js';
import { expect, test } from '../fixtures.js';

/** One server per running worker: Chromium and WebKit run at once and must not share one. */
const BASE_PORT = 18_952;
let SERVER = '';
const CODE = 'e2e-enrollment-code-for-share-links';
let server: ChildProcess;
let data = '';

test.describe.configure({ mode: 'serial' });
test.beforeEach(async ({ page }) => onBeta(page));

test.beforeAll(async () => {
  const port = BASE_PORT + test.info().parallelIndex * 10;
  SERVER = `http://127.0.0.1:${port}`;
  data = mkdtempSync(join(tmpdir(), 'bezier-e2e-share-'));
  server = spawn('node', ['apps/sync-server/server/main.ts', 'serve'], {
    env: {
      ...process.env,
      NODE_NO_WARNINGS: '1',
      BEZIER_SYNC_DATA: data,
      BEZIER_SYNC_PORT: String(port),
      BEZIER_SYNC_ENROLLMENT: CODE,
      // Every test browser comes from this one address.
      BEZIER_SYNC_PUBLIC_RATE: '1000',
    },
    stdio: 'ignore',
  });
  await expect
    .poll(() =>
      fetch(`${SERVER}/v1/health`)
        .then((r) => r.status)
        .catch(() => 0),
    )
    .toBe(200);
});

test.afterAll(() => {
  server.kill();
  rmSync(data, { recursive: true, force: true });
});

async function device(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await onBeta(page);
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('bezier.nib', JSON.stringify({ met: true, guides: [] }));
    localStorage.setItem(
      'bezier.nib.offered',
      JSON.stringify(['design', 'visualize', 'drawings', 'simulation']),
    );
    localStorage.setItem('bezier.tip.wiki', 'dismissed');
  });
  return page;
}

/** What the page on bezier-cad.xyz does with a link to look: the viewer's address, the same fragment. */
const handOver = (link: string) => `/${link.slice(link.indexOf('#'))}`;

/** What the desktop app does with a `bezier://` link: hands it to the window (`link.rs`). */
async function inApp(page: Page, link: string): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.library[data-loaded]')).toBeVisible();
  await page.evaluate((text) => {
    (window as unknown as { __bezierReceiveLink: (link: string) => void }).__bezierReceiveLink(
      text,
    );
  }, link);
}

/** Johann's first share: the button, a name, his own server, then a link of the kind asked. */
async function shareFirstTime(page: Page): Promise<void> {
  await page.getByTestId('share-button').click();
  const dialog = page.getByRole('dialog', { name: 'Share project' });
  await dialog.getByLabel('Your name').fill('Johann');
  await dialog.getByText('Use a server you run').click();
  await dialog.getByLabel('Server address').fill(SERVER);
  await dialog.getByLabel('Enrollment code').fill(CODE);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByTestId('make-share-link')).toBeVisible();
}

async function makeLink(
  page: Page,
  access: 'Can edit' | 'Can view and comment',
  who: 'Only people I let in' | 'Anyone with the link' = 'Anyone with the link',
  mayExport = true,
) {
  const dialog = page.getByRole('dialog', { name: 'Share project' });
  await dialog.getByLabel(access).check();
  if (access === 'Can view and comment') {
    await dialog.getByLabel(who).check();
    await dialog.getByLabel('May export the model').setChecked(mayExport);
  }
  await dialog.getByTestId('make-share-link').click();
  const field = dialog.getByTestId('share-link');
  await expect(field).toHaveValue(/^https:\/\/bezier-cad\.xyz\/open\/#/, { timeout: 30_000 });
  return field.inputValue();
}

test('one button shares, and the link brings Lena into the project', async ({ page, browser }) => {
  await openApp(page);
  await addBox(page);
  await shareFirstTime(page);
  const link = await makeLink(page, 'Can edit');
  expect(link).toMatch(/#join=[0-9a-f]{32}\.[\w-]{43}&s=/);
  // The account lives on this device only until it is backed up; the dialog says so once.
  await expect(page.getByText('Save a backup of your account')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  const lena = await device(browser);
  await inApp(lena, link);
  const invite = lena.getByRole('dialog', { name: 'A shared project' });
  await expect(invite).toContainText('Johann invites you to “Untitled”');
  await invite.getByLabel('Your name').fill('Lena');
  await invite.getByTestId('open-shared-link').click();
  await expect(lena.locator('canvas.viewport')).toBeVisible({ timeout: 60_000 });
  await expect(lena.getByTestId('project-people')).toContainText('Live', { timeout: 30_000 });
  await expect(page.getByTestId('project-people')).toContainText('Lena', { timeout: 30_000 });
  await lena.context().close();
});

test('a link to look opens without an account, changes nothing, and ends when stopped', async ({
  page,
  browser,
}) => {
  await openApp(page);
  await addBox(page);
  await shareFirstTime(page);
  const link = await makeLink(page, 'Can view and comment', 'Anyone with the link', false);
  expect(link).toMatch(/#view=/);

  const carol = await device(browser);
  await carol.goto(handOver(link));
  const shared = carol.getByRole('dialog', { name: 'A shared project' });
  await expect(shared).toContainText('Johann shares “Untitled” with you');
  await expect(shared).toContainText('look at it and comment');
  await shared.getByTestId('open-shared-link').click();
  await expect(carol.locator('canvas.viewport')).toBeVisible({ timeout: 60_000 });
  // In the browser it is the viewer, a page of its own: the model, who shared it, the comments
  // beside it, and none of the editor.
  await expect(carol.locator('html')).toHaveAttribute('data-viewer', '');
  await expect(carol.locator('.viewer-title__from')).toContainText('Johann');
  await expect(carol.getByRole('complementary', { name: 'Comments' })).toBeVisible();
  await expect(carol.locator('.rail, .titlebar, .items-panel')).toHaveCount(0);
  await expect(carol.getByTestId('share-button')).toHaveCount(0);
  await expect(carol.getByTestId('get-bezier')).toBeVisible();
  // Johann did not allow exports: the menu says so instead.
  await carol.getByRole('button', { name: 'Export' }).click();
  await expect(carol.getByText('has not allowed exporting it')).toBeVisible();
  await carol.getByRole('button', { name: 'Close' }).click();

  // Johann stops it: the next one to open it is told, and gets nothing.
  const dialog = page.getByRole('dialog', { name: 'Share project' });
  await dialog.getByTestId('stop-view-link').first().click();
  await expect(dialog.getByTestId('stop-view-link')).toHaveCount(0);
  const late = await device(browser);
  await late.goto(handOver(link));
  await expect(late.getByRole('dialog', { name: 'A shared project' })).toContainText(
    'This link has ended',
  );
  await carol.context().close();
  await late.context().close();
});

test('a comment on the model reaches the owner, who answers and resolves it', async ({
  page,
  browser,
}) => {
  // Two browsers, a move and live sync in both: past the default minute when WebKit runs beside.
  test.setTimeout(120_000);
  await openApp(page);
  await addBox(page);
  await shareFirstTime(page);
  const link = await makeLink(page, 'Can view and comment');
  await page.getByRole('button', { name: 'Done' }).click();

  const carol = await device(browser);
  await carol.goto(handOver(link));
  await carol
    .getByRole('dialog', { name: 'A shared project' })
    .getByTestId('open-shared-link')
    .click();
  await expect(carol.locator('canvas.viewport')).toBeVisible({ timeout: 60_000 });
  // Carol has no account: her name, once, for her comments.
  await carol.getByLabel('Your name, shown with your comments').fill('Carol');
  await carol.getByRole('button', { name: 'Go on' }).click();
  await carol.getByTestId('comment-on-model').click();
  const box = await carol.locator('canvas.viewport').boundingBox();
  if (box === null) throw new Error('no view');
  await carol
    .getByTestId('comment-pick')
    .click({ position: { x: box.width / 2, y: box.height / 2 } });
  await carol.getByLabel('Comment on this spot').fill('Could this wall be 1 mm thicker?');
  await carol.getByTestId('send-comment').click();
  await expect(carol.locator('.comment-pin').first()).toBeVisible();

  // Johann sees it arrive, with the count on the button, and answers.
  await expect(page.getByTestId('comments-button')).toContainText('1', { timeout: 30_000 });
  await page.getByTestId('comments-button').click();
  const thread = page.locator('.comment-thread').first();
  await expect(thread).toContainText('Carol');
  await expect(thread).toContainText('Could this wall be 1 mm thicker?');
  // The pin goes with the body when Johann moves it, here and on Carol's screen.
  const pin = page.locator('.comment-pin').first();
  await expect(pin).toBeVisible();
  const before = await pin.boundingBox();
  const hersBefore = await carol.locator('.comment-pin').first().boundingBox();
  await doubleClickAt(page, { x: 20, y: 10, z: 12 });
  await page.getByRole('button', { name: 'Move X', exact: true }).click();
  const distance = page.getByRole('spinbutton', { name: 'Move distance' });
  await distance.fill('30');
  await distance.press('Enter');
  await expect(page.locator('html[data-busy]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => ((await pin.boundingBox())?.x ?? 0) - (before?.x ?? 0))
    .toBeGreaterThan(40);
  await expect
    .poll(
      async () =>
        ((await carol.locator('.comment-pin').first().boundingBox())?.x ?? 0) -
        (hersBefore?.x ?? 0),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(40);
  await expect(thread.locator('.comment__place')).toHaveCount(0);
  await thread.getByRole('button', { name: 'Answer' }).click();
  await thread.getByLabel('Answer').fill('Done, it is 3 mm now.');
  await thread.getByTestId('send-comment').click();
  await thread.getByTestId('resolve-comment').click();
  await expect(page.getByTestId('comments-button')).not.toContainText('1');

  // Carol sees the answer and the thread resolved.
  const hers = carol.locator('.comment-thread').first();
  await expect(hers).toContainText('Done, it is 3 mm now.', { timeout: 30_000 });
  await expect(hers).toHaveAttribute('data-resolved', '');
  await carol.context().close();
});

test('people let in by name are listed and one can be removed alone', async ({ page, browser }) => {
  await openApp(page);
  await addBox(page);
  await shareFirstTime(page);
  const link = await makeLink(page, 'Can view and comment', 'Only people I let in');
  expect(link).toMatch(/#join=/);

  const dave = await device(browser);
  await inApp(dave, link);
  const invite = dave.getByRole('dialog', { name: 'A shared project' });
  await expect(invite).toContainText('look at it and comment, with your name');
  await invite.getByLabel('Your name').fill('Dave');
  await invite.getByTestId('open-shared-link').click();
  await expect(dave.locator('canvas.viewport')).toBeVisible({ timeout: 60_000 });
  await expectSaid(dave, 'View only');

  // In Johann's dialog Dave is a person of his own, and goes alone.
  const dialog = page.getByRole('dialog', { name: 'Share project' });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.getByTestId('share-button').click();
  const people = page.getByRole('dialog', { name: 'Share project' });
  await expect(people.getByRole('heading', { name: 'People' }).locator('..')).toContainText(
    'Dave',
    {
      timeout: 30_000,
    },
  );
  await people.getByTestId('remove-member').click();
  await expect(people.getByTestId('remove-member')).toHaveCount(0, { timeout: 30_000 });
  await expect(people.getByRole('heading', { name: 'People' }).locator('..')).not.toContainText(
    'Dave',
  );
  await dave.context().close();
});

test('in the browser, a link to work on a project leads to the app', async ({ page, browser }) => {
  await openApp(page);
  await addBox(page);
  await shareFirstTime(page);
  const link = await makeLink(page, 'Can edit');

  const someone = await device(browser);
  await someone.goto(handOver(link));
  // The secret leaves the address bar at once.
  await expect.poll(() => someone.evaluate(() => window.location.hash)).toBe('');
  const invite = someone.getByRole('dialog', { name: 'A shared project' });
  await expect(invite).toContainText('happens in the Bezier app');
  await expect(invite.getByRole('link', { name: 'Open in Bezier' })).toHaveAttribute(
    'href',
    /^bezier:\/\/open#join=/,
  );
  await expect(invite.getByRole('link', { name: 'Get Bezier' })).toBeVisible();
  // It can still be looked at and commented on here, read-only.
  await invite.getByLabel('Your name').fill('Someone');
  await invite.getByRole('button', { name: 'Look at it here' }).click();
  await expect(someone.locator('canvas.viewport')).toBeVisible({ timeout: 60_000 });
  await expect(someone.locator('html')).toHaveAttribute('data-viewer', '');
  await expect(someone.locator('.move-gizmo, .rail')).toHaveCount(0);
  await someone.context().close();
});

test('in the browser, an invite to look by name opens in the viewer', async ({ page, browser }) => {
  await openApp(page);
  await addBox(page);
  await shareFirstTime(page);
  // What the Share dialog makes when nothing is changed: to look and comment, people let in.
  const link = await makeLink(page, 'Can view and comment', 'Only people I let in');
  expect(link).toMatch(/#join=/);

  const erin = await device(browser);
  await erin.goto(handOver(link));
  const invite = erin.getByRole('dialog', { name: 'A shared project' });
  await expect(invite).toContainText('look at it and comment, with your name');
  await expect(invite).not.toContainText('happens in the Bezier app');
  await expect(invite.getByTestId('open-shared-link')).toBeDisabled();
  await invite.getByLabel('Your name').fill('Erin');
  await invite.getByTestId('open-shared-link').click();
  await expect(erin.locator('canvas.viewport')).toBeVisible({ timeout: 60_000 });
  await expect(erin.locator('html')).toHaveAttribute('data-viewer', '');
  await expect(erin.getByRole('complementary', { name: 'Comments' })).toBeVisible();
  await erin.context().close();
});
