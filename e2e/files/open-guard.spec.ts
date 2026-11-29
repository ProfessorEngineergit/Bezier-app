/**
 * A project that took the app down while it opened still opens: the next time it opens rolled back
 * before its last step, nothing deleted, and Nib says so. A crash is simulated by the note an open
 * leaves until the model is shown (`apps/studio/src/open-guard.ts`).
 */

import { addBox, canvasRect, expectSaid, openApp, openItems, screenPointOf } from '../app.js';
import { expect, test } from '../fixtures.js';

test('a project whose last open did not finish opens without its last step', async ({ page }) => {
  await openApp(page);
  await addBox(page);
  // A second step: a round on one edge.
  const edge = screenPointOf(await canvasRect(page), { x: 40, y: 10, z: 15 });
  await page.mouse.click(edge.x, edge.y);
  await page.locator('.edge-gizmo__value').click();
  await page.locator('.edge-gizmo__value--input').fill('3');
  await page.locator('.edge-gizmo__value--input').press('Enter');
  await expect(page.locator('html[data-busy]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  const id = await page.locator('[data-doc-id]').first().getAttribute('data-doc-id');
  if (id === null) throw new Error('no project card');
  // What an open that never finished leaves behind.
  await page.evaluate((doc) => {
    localStorage.setItem('bezier.opening', JSON.stringify({ id: doc, back: 0 }));
  }, id);

  await page.locator(`[data-doc-id="${id}"] .tile__face`).click();
  await expect(page.locator('canvas.viewport')).toBeVisible();
  await expectSaid(page, 'This project is open without its last step');
  // Left out, not deleted: the round is still in the list.
  await openItems(page);
  await expect(page.locator('.items-row')).toHaveCount(3);
  // Finished this time: the next open is a normal one.
  expect(await page.evaluate(() => localStorage.getItem('bezier.opening'))).toBeNull();
});
