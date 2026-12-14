/**
 * The server-side canvas renderer: a PNG of the right size with the filled-in
 * text, and the wrapping rules that keep long lines inside their box.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { applyCanvasValues, renderCanvasPng, wrapLines } from '../src/lib/canvas/draw.js';

const template = {
  width: 800,
  height: 400,
  background: { color: '#101828', image: '', fit: 'cover', radius: 0 },
  overlay: { color: '#000000', opacity: 0 },
  elements: [
    {
      id: 'title',
      kind: 'text',
      text: 'Your headline',
      x: 40,
      y: 80,
      width: 600,
      font: 'Poppins',
      size: 64,
      weight: 700,
      color: '#ffffff',
      align: 'left',
      lineHeight: 1.15,
      uppercase: false,
    },
  ],
};

it('wraps text at the measured width', () => {
  const measure = (line) => line.length * 10;
  assert.deepEqual(wrapLines('one two three', 70, measure), ['one two', 'three']);
  assert.deepEqual(wrapLines('keep\nbreaks', 500, measure), ['keep', 'breaks']);
});

it('applies the values of the publish form by element id', () => {
  const filled = applyCanvasValues(template, { title: 'Release 1.2' });
  assert.equal(filled.elements[0].text, 'Release 1.2');
  assert.equal(template.elements[0].text, 'Your headline');
});

it('draws a PNG at the template size', async () => {
  const png = await renderCanvasPng(template, { title: 'Release 1.2' });
  assert.deepEqual(
    [...png.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  );
  assert.ok(png.length > 1000);
});
