/**
 * The pictures of "What's new" (apps/studio/src/whats-new/releases.ts), from the real app: Johann
 * shares a pen holder, Lena joins with the link and comments on it, the converter with two files,
 * and a close look at a fillet. Beside the pictures it writes `points.json`: where each arrow
 * points, in percent of the window, from the element's box. Not part of the suite.
 *
 *   TOUR=1 SHOTS_DIR=whats-new-out pnpm exec playwright test --project=tour e2e/tour/whats-new.spec.ts
 *   node scripts/capture/optimise.mjs whats-new-out apps/studio/public/whats-new/1.5 --width 1600
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Locator, Page } from '@playwright/test';
import { addBox, afterFrames, canvasRect, openApp, railButton, screenPointOf } from '../app.js';
import { expect, test } from '../fixtures.js';

const OUT = process.env.SHOTS_DIR ?? 'whats-new-out';
const PORT = 18_971;
const SERVER = `http://127.0.0.1:${PORT}`;
const CODE = 'tour-enrollment-code-for-whats-new';
const EDGE = { x: 40, y: 10, z: 15 };
let server: ChildProcess | undefined;
let data = '';
const points: Record<string, { x: number; y: number }> = {};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'bezier-whats-new-'));
  server = spawn('node', ['apps/sync-server/server/main.ts', 'serve'], {
    env: {
      ...process.env,
      NODE_NO_WARNINGS: '1',
      BEZIER_SYNC_DATA: data,
      BEZIER_SYNC_PORT: String(PORT),
      BEZIER_SYNC_ENROLLMENT: CODE,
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
  server?.kill();
  if (data !== '') rmSync(data, { recursive: true, force: true });
});

async function idle(page: Page): Promise<void> {
  await expect(page.locator('html[data-busy]')).toHaveCount(0);
  await afterFrames(page);
  await afterFrames(page);
}

/** The window as it is, and where the arrow on it points: the middle of `at`. */
async function shot(page: Page, name: string, at?: Locator): Promise<void> {
  await page.mouse.move(2, 450);
  await page.waitForTimeout(400);
  if (at !== undefined) {
    const box = await at.boundingBox();
    if (box === null) throw new Error(`${name}: nothing to point at`);
    const size = page.viewportSize() ?? { width: 1440, height: 900 };
    points[name] = {
      x: Math.round(((box.x + box.width / 2) / size.width) * 1000) / 10,
      y: Math.round(((box.y + box.height / 2) / size.height) * 1000) / 10,
    };
  }
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

async function lena(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('bezier.nib', JSON.stringify({ met: true, guides: [] }));
    localStorage.setItem(
      'bezier.nib.offered',
      JSON.stringify(['design', 'visualize', 'drawings', 'simulation']),
    );
    localStorage.setItem('bezier.tip.wiki', 'dismissed');
    localStorage.setItem('bezier.whats-new.seen', '999.0.0');
  });
  return page;
}

test("what's new in 1.5", async ({ page, browser }) => {
  test.setTimeout(600_000);
  mkdirSync(OUT, { recursive: true });

  // Johann's pen holder: a box with a round edge.
  await openApp(page);
  await addBox(page);
  const edge = screenPointOf(await canvasRect(page), EDGE);
  await page.mouse.click(edge.x, edge.y);
  await page.locator('.edge-gizmo__value').click();
  await page.locator('.edge-gizmo__value--input').fill('4');
  await page.locator('.edge-gizmo__value--input').press('Enter');
  await idle(page);
  await page.keyboard.press('Escape');
  await page.locator('.titlebar__name').click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Pen holder');
  await page.getByRole('textbox', { name: 'Project name' }).press('Enter');

  // Share, the first time: a name, the server, a link to edit.
  await page.getByTestId('share-button').click();
  const dialog = page.getByRole('dialog', { name: 'Share project' });
  await dialog.getByLabel('Your name').fill('Johann');
  await dialog.getByText('Use a server you run').click();
  await dialog.getByLabel('Server address').fill(SERVER);
  await dialog.getByLabel('Enrollment code').fill(CODE);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByLabel('Can edit').check();
  await dialog.getByTestId('make-share-link').click();
  const field = dialog.getByTestId('share-link');
  await expect(field).toHaveValue(/#join=/, { timeout: 30_000 });
  const link = await field.inputValue();
  await shot(page, 'share', page.getByTestId('share-button'));

  // A link to look and comment, without exporting.
  await dialog.getByLabel('Can view and comment').check();
  await dialog.getByLabel('Anyone with the link').check();
  await dialog.getByLabel('May export the model').setChecked(false);
  await dialog.getByTestId('make-share-link').click();
  await expect(field).toHaveValue(/#view=/, { timeout: 30_000 });
  await shot(page, 'look', dialog.getByLabel('Can view and comment'));
  await dialog.getByRole('button', { name: 'Done' }).click();

  // Lena joins with the link, the way the page on bezier-cad.xyz hands it over, and comments.
  const other = await lena(browser);
  // As the desktop app hands a `bezier://` link to its window (`link.rs`).
  await other.goto('/');
  await expect(other.locator('.library[data-loaded]')).toBeVisible();
  await other.evaluate((text) => {
    (window as unknown as { __bezierReceiveLink: (link: string) => void }).__bezierReceiveLink(
      text,
    );
  }, link);
  const invite = other.getByRole('dialog', { name: 'A shared project' });
  await invite.getByLabel('Your name').fill('Lena');
  await invite.getByTestId('open-shared-link').click();
  await expect(other.locator('canvas.viewport')).toBeVisible({ timeout: 60_000 });
  await idle(other);
  await other.getByTestId('comments-button').click();
  await other.getByTestId('comment-on-model').click();
  const view = await other.locator('canvas.viewport').boundingBox();
  if (view === null) throw new Error('no view');
  await other
    .getByTestId('comment-pick')
    .click({ position: { x: view.width * 0.47, y: view.height * 0.5 } });
  await other
    .getByLabel('Comment on this spot')
    .fill('Could this wall be 1 mm thicker? The pens wobble.');
  await other.getByTestId('send-comment').click();

  // Johann sees it and answers.
  await expect(page.getByTestId('comments-button')).toContainText('1', { timeout: 30_000 });
  await page.getByTestId('comments-button').click();
  const thread = page.locator('.comment-thread').first();
  await thread.getByRole('button', { name: 'Answer' }).click();
  await thread.getByLabel('Answer').fill('Made it 3 mm. Try it now.');
  await thread.getByTestId('send-comment').click();
  await expect(thread).toContainText('Made it 3 mm');
  await shot(page, 'comments', page.getByTestId('comments-button'));
  await page.getByTestId('comments-button').click();
  await other.context().close();

  // The converter, with a STEP and a scan.
  await railButton(page, 'Convert files').click();
  const step = readFileSync(
    fileURLToPath(new URL('../fixtures-files/box-30x20x12.step', import.meta.url)),
  );
  const ply = `ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nelement face 4\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n10 0 0\n0 10 0\n0 0 10\n3 0 2 1\n3 0 1 3\n3 0 3 2\n3 1 2 3\n`;
  await page.getByLabel('Files to convert').setInputFiles([
    { name: 'pen-holder-insert.step', mimeType: 'model/step', buffer: step },
    { name: 'desk-scan.ply', mimeType: 'application/ply', buffer: Buffer.from(ply) },
  ]);
  await expect(page.locator('.convert__list li[data-state="ready"]')).toHaveCount(2);
  await page.locator('.convert__targets label').filter({ hasText: 'GLB' }).click();
  await shot(page, 'convert', railButton(page, 'Convert files'));
  await railButton(page, 'Convert files').click();

  // Close up on the round edge.
  const near = screenPointOf(await canvasRect(page), { x: 38.83, y: 10, z: 13.83 });
  await page.mouse.move(near.x, near.y);
  for (let i = 0; i < 36; i += 1) {
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(30);
  }
  await idle(page);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(OUT, 'zoom.png') });

  writeFileSync(join(OUT, 'points.json'), `${JSON.stringify(points, null, 1)}\n`);
  console.log(JSON.stringify(points));
});
