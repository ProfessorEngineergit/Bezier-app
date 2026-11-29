/**
 * The converter from the right rail: a closed STL in, a STEP out that the kernel reads as one
 * solid, and the same STL added to the project as a body. A STEP in goes out as a mesh.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import {
  addBox,
  canvasRect,
  expectSaid,
  openApp,
  openItems,
  railButton,
  screenPointOf,
} from '../app.js';
import { expect, test } from '../fixtures.js';

/** A closed tetrahedron, 10 mm along each axis. */
const TETRA = `solid tetra
facet normal 0 0 -1
outer loop
vertex 0 0 0
vertex 0 10 0
vertex 10 0 0
endloop
endfacet
facet normal 0 -1 0
outer loop
vertex 0 0 0
vertex 10 0 0
vertex 0 0 10
endloop
endfacet
facet normal -1 0 0
outer loop
vertex 0 0 0
vertex 0 0 10
vertex 0 10 0
endloop
endfacet
facet normal 1 1 1
outer loop
vertex 10 0 0
vertex 0 10 0
vertex 0 0 10
endloop
endfacet
endsolid tetra
`;

const box = readFileSync(
  fileURLToPath(new URL('../fixtures-files/box-30x20x12.step', import.meta.url)),
);

/** Chooses a target the way people do, on its card. */
async function target(page: Page, name: string) {
  const card = page.locator('.convert__targets label').filter({ hasText: name });
  await card.click();
  await expect(card).toHaveAttribute('data-chosen', '');
}

async function openConverter(page: Page) {
  await openApp(page);
  await railButton(page, 'Convert files').click();
  await expect(page.locator('.convert')).toBeVisible();
}

test('a closed STL goes out as STEP and comes in as a body', async ({ page }) => {
  await openConverter(page);
  await page.getByLabel('Files to convert').setInputFiles({
    name: 'tetra.stl',
    mimeType: 'model/stl',
    buffer: Buffer.from(TETRA),
  });
  const row = page.locator('.convert__list li').first();
  await expect(row).toContainText('STL mesh, 4 triangles');

  await target(page, 'STEP');
  const download = page.waitForEvent('download');
  await row.getByTestId('convert-one').click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('tetra.step');
  expect(readFileSync(await saved.path(), 'utf8')).toContain('ISO-10303-21');
  await expect(row).toContainText('Saved as tetra.step');

  // Into the project: the triangles become a solid, not a reference mesh.
  await row.getByRole('button', { name: 'Add as a body' }).click();
  await expect(row).toContainText('Importing into the project');
  await expect
    .poll(() => page.locator('canvas.viewport').getAttribute('data-triangles'), {
      timeout: 30_000,
    })
    .toBe('4');
});

test('a STEP goes out as a mesh with the detail chosen', async ({ page }) => {
  await openConverter(page);
  await page.getByLabel('Files to convert').setInputFiles({
    name: 'box.step',
    mimeType: 'model/step',
    buffer: box,
  });
  const row = page.locator('.convert__list li').first();
  await expect(row).toContainText('STEP, exact shape');
  await target(page, 'STL');
  await expect(page.getByRole('radio', { name: 'Fine' })).toBeVisible();
  const download = page.waitForEvent('download');
  await row.getByTestId('convert-one').click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('box.stl');
  // A box is 12 triangles; binary STL is 84 bytes plus 50 per triangle.
  expect(readFileSync(await saved.path()).byteLength).toBe(84 + 12 * 50);
});

test('a file Bezier cannot read says so in its row', async ({ page }) => {
  await openConverter(page);
  await page.getByLabel('Files to convert').setInputFiles({
    name: 'broken.ply',
    mimeType: 'application/ply',
    buffer: Buffer.from('not a ply at all'),
  });
  const row = page.locator('.convert__list li').first();
  await expect(row).toHaveAttribute('data-state', 'failed');
  await expect(row).toContainText('no surface in this file');
});

test('a closed PLY dropped on the project comes in as a body', async ({ page }) => {
  await openApp(page);
  const ply = [
    'ply',
    'format ascii 1.0',
    'element vertex 4',
    'property float x',
    'property float y',
    'property float z',
    'element face 4',
    'property list uchar int vertex_indices',
    'end_header',
    '0 0 0',
    '10 0 0',
    '0 10 0',
    '0 0 10',
    '3 0 2 1',
    '3 0 1 3',
    '3 0 3 2',
    '3 1 2 3',
    '',
  ].join('\n');
  const chooser = page.waitForEvent('filechooser');
  await railButton(page, 'File').click();
  await (await chooser).setFiles({
    name: 'scan.ply',
    mimeType: 'application/ply',
    buffer: Buffer.from(ply),
  });
  await expectSaid(page, 'Imported scan.ply');
  await expectSaid(page, 'As a body');
  await expect(page.locator('canvas.viewport')).toHaveAttribute('data-triangles', '4');
});

test('a file dragged onto the converter is the converter’s: no import, no drop area on the stage', async ({
  page,
}) => {
  await openConverter(page);
  const dataTransfer = await page.evaluateHandle((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], 'tetra.stl', { type: 'model/stl' }));
    return transfer;
  }, TETRA);
  const drop = page.getByTestId('convert-drop');
  await drop.dispatchEvent('dragenter', { dataTransfer });
  await drop.dispatchEvent('dragover', { dataTransfer });
  await expect(page.locator('.dropzone')).toHaveCount(0);
  await drop.dispatchEvent('drop', { dataTransfer });
  await expect(page.locator('.convert__list li')).toContainText('STL mesh, 4 triangles');
  // Nothing went into the project.
  await expect(page.locator('canvas.viewport')).not.toHaveAttribute('data-triangles', '4');
  await expect(page.locator('.dropzone')).toHaveCount(0);
});

test('a picked body is the converter’s first row, saved as another format', async ({ page }) => {
  await openApp(page);
  await addBox(page);
  await page.keyboard.press('Escape');
  const at = screenPointOf(await canvasRect(page), { x: 20, y: 10, z: 15 });
  await page.mouse.dblclick(at.x, at.y);
  await railButton(page, 'Convert files').click();
  const row = page.locator('.convert__list li').first();
  await expect(row).toHaveAttribute('data-from', 'project');
  await expect(row).toContainText('From this project, exact shape', { timeout: 30_000 });
  await target(page, 'STL');
  const download = page.waitForEvent('download');
  await row.getByTestId('convert-one').click();
  expect((await download).suggestedFilename()).toBe('Body 1.stl');
  await expect(row).toContainText('Saved as Body 1.stl');
});

/** A closed sphere of many small triangles, none in one plane with another: a scan, in effect. */
function sphereStl(rings: number, segments: number): string {
  const point = (i: number, j: number) => {
    const theta = (Math.PI * i) / rings;
    const phi = (2 * Math.PI * j) / segments;
    return [
      20 * Math.sin(theta) * Math.cos(phi),
      20 * Math.sin(theta) * Math.sin(phi),
      20 + 20 * Math.cos(theta),
    ].map((n) => n.toFixed(5));
  };
  const facet = (a: string[], b: string[], c: string[]) =>
    `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet\n`;
  let body = '';
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segments; j++) {
      const [a, b, c, d] = [point(i, j), point(i + 1, j), point(i + 1, j + 1), point(i, j + 1)];
      if (i > 0) body += facet(a, b, d);
      if (i < rings - 1) body += facet(b, c, d);
    }
  return `solid ball\n${body}endsolid ball\n`;
}

test('a mesh too detailed for a body comes in as a reference, and says why', async ({ page }) => {
  test.setTimeout(120_000);
  await openApp(page);
  const chooser = page.waitForEvent('filechooser');
  await railButton(page, 'File').click();
  await (await chooser).setFiles({
    name: 'ball.stl',
    mimeType: 'model/stl',
    buffer: Buffer.from(sphereStl(40, 60)),
  });
  await expectSaid(page, 'Imported ball.stl');
  await expectSaid(page, 'faces, too many to work with');
  await openItems(page);
  await expect(page.locator('.body-row')).toHaveCount(0);
});
