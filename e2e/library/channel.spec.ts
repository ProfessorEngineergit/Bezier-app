/**
 * Release channels: the app starts on stable with beta features hidden; the switch in Settings,
 * Updates applies a channel immediately and shows its name under the logo. Beta adds the parts that
 * reach a server (community, plugins, wiki editing, own servers); there is no third channel.
 */

import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures.js';

const library = (page: Page) => page.getByRole('navigation', { name: 'Library' });
const sections = (page: Page) => page.getByRole('navigation', { name: 'Preference sections' });

async function updates(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.library[data-loaded]')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'More' })
    .getByRole('button', { name: 'Settings' })
    .click();
  await sections(page).getByRole('button', { name: 'Updates' }).click();
}

test('the app starts on stable: a wiki and Collaboration, and no community store', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.library[data-loaded]')).toBeVisible();
  await expect(library(page).getByRole('button', { name: 'Wiki', exact: true })).toBeVisible();
  await expect(library(page).getByRole('button', { name: /^Community/ })).toHaveCount(0);
  await expect(page.locator('.library-sidebar__titles .beta-tag')).toHaveCount(0);

  await page
    .getByRole('navigation', { name: 'More' })
    .getByRole('button', { name: 'Settings' })
    .click();
  // Collaboration is in every channel since 1.5; the community store still only in development.
  await expect(sections(page).getByRole('button', { name: 'Collaboration' })).toBeVisible();
  await expect(sections(page).getByRole('button', { name: /^Community/ })).toHaveCount(0);
});

test('the wiki on stable is read and not written', async ({ page }) => {
  await page.goto('/');
  await library(page).getByRole('button', { name: 'Wiki', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Getting around' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New article' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Leaderboard' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Orbit, pan and zoom/ }).click();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
});

test('beta is a channel of its own, with Beta under the logo', async ({ page }) => {
  await updates(page);
  await expect(page.getByRole('radio', { name: 'Stable' })).toBeChecked();

  await page.getByRole('radio', { name: 'Beta' }).check();
  // No reload: still the same page.
  await expect(page.locator('.library-sidebar__titles .beta-tag')).toHaveText('Beta');
  // On beta the wiki is part of Community.
  await expect(library(page).getByRole('button', { name: /^Community/ })).toBeVisible();

  await page.getByRole('radio', { name: 'Stable' }).check();
  await expect(page.locator('.library-sidebar__titles .beta-tag')).toHaveCount(0);
  await expect(library(page).getByRole('button', { name: /^Community/ })).toHaveCount(0);
});

test('the switch offers stable and beta, and no code to ask for', async ({ page }) => {
  await updates(page);
  await expect(page.getByRole('radio', { name: 'Stable' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Beta' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /^(Dev|Alpha)$/ })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Invitation code' })).toHaveCount(0);
  await expect(page.getByText('What beta adds')).toBeVisible();
});

test('a device left on the old alpha channel is on beta, with everything it had', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('bezier.channel', 'alpha');
  });
  await page.goto('/');
  await expect(page.locator('.library[data-loaded]')).toBeVisible();
  await expect(page.locator('.library-sidebar__titles .beta-tag')).toHaveText('Beta');
  await expect(library(page).getByRole('button', { name: /^Community/ })).toBeVisible();
});

test('the channel is kept for the next time', async ({ page }) => {
  await updates(page);
  await page.getByRole('radio', { name: 'Beta' }).check();
  await page.reload();
  await expect(page.locator('.library-sidebar__titles .beta-tag')).toHaveText('Beta');
});
