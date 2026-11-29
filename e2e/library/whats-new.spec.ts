/**
 * After an update, what the new version brings, once: its pictures, an arrow on each, and a way
 * back from the start page. A new install sees the intro film instead and nothing of this.
 */

import { expect, test } from '../fixtures.js';

const NAME = "What's new in Bezier 1.5";

test('someone coming from 1.0.2 sees what is new once, and can open it again', async ({ page }) => {
  // The version this device last saw, once: the fixture marks every test as already up to date.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('set') !== null) return;
    sessionStorage.setItem('set', '1');
    localStorage.setItem('bezier.whats-new.seen', '1.0.2');
  });
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: NAME });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Bezier 1.5 is here.' })).toBeVisible();
  await expect(dialog.getByText('1 of 5')).toBeVisible();
  // Every picture is there, and the first points at Share.
  await expect(dialog.locator('img')).toHaveJSProperty('complete', true);
  expect(
    await dialog.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth),
  ).toBeGreaterThan(0);
  await expect(dialog.locator('.whats-new__arrow')).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('heading', { name: 'Comments on the part' })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Closer than before' }).click();
  await expect(dialog.locator('.whats-new__arrow')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Start using it' }).click();
  await expect(dialog).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.library[data-loaded]')).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // From the start page, again.
  await page.getByRole('button', { name: 'Home' }).first().click();
  await page.getByRole('button', { name: 'The tour of 1.5' }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('a new install sees nothing of it', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('set') !== null) return;
    sessionStorage.setItem('set', '1');
    localStorage.removeItem('bezier.whats-new.seen');
    localStorage.removeItem('bezier.film.seen');
  });
  await page.goto('/');
  await expect(page.locator('.library[data-loaded]')).toBeVisible();
  await expect(page.getByRole('dialog', { name: NAME })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('bezier.whats-new.seen'))).toBe('1.5.0');
});
