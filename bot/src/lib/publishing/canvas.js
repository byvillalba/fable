/**
 * The canvas blocks of a publishing template.
 *
 * A media block may point at one canvas template of the server. The bot draws
 * that canvas when the post is sent, so the dashboard can leave the picture out
 * of the stored template and every channel gets the same PNG.
 */

import { renderCanvasPng } from '../canvas/draw.js';

/** The longest text one canvas element may keep. */
export const MAX_CANVAS_TEXT = 600;

/** Every canvas media block of a part, in message order, containers included. */
export function canvasBlocks(part) {
  const blocks = [];
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'container') walk(node.items);
      else if (node.type === 'media' && node.canvas?.templateId) blocks.push(node);
    }
  };
  walk(part?.nodes);
  return blocks;
}

function safeName(name) {
  const base = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${base || 'canvas'}.png`;
}

/** Keeps only the text values of a canvas template, cut to the stored limit. */
export function readCanvasValues(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [templateId, values] of Object.entries(raw)) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    out[String(templateId)] = Object.fromEntries(
      Object.entries(values)
        .filter(([, value]) => typeof value === 'string')
        .map(([id, value]) => [String(id), value.slice(0, MAX_CANVAS_TEXT)]),
    );
  }
  return out;
}

/**
 * Draws every canvas block into its media gallery. The values of the publish
 * form replace the stored text of the template; a missing value keeps it.
 */
export async function fillCanvasImages(part, { canvasStore, guildId, values }) {
  const blocks = canvasBlocks(part);
  if (!blocks.length) return part;

  const copy = structuredClone(part);
  const filled = readCanvasValues(values);

  for (const block of canvasBlocks(copy)) {
    const template = canvasStore?.get?.(String(block.canvas.templateId));
    if (!template || template.guildId !== String(guildId)) {
      throw new Error('A canvas template of this publishing template no longer exists.');
    }
    // The template can keep its own text; a value of the publish form wins.
    const stored = Object.fromEntries(
      Object.entries(block.canvas?.values ?? {})
        .filter(([, value]) => typeof value === 'string' && value.trim())
        .map(([id, value]) => [String(id), String(value).slice(0, MAX_CANVAS_TEXT)]),
    );
    const png = await renderCanvasPng(template, { ...stored, ...(filled[template.id] ?? {}) });
    if (png.length > 8 * 1024 * 1024) {
      throw new Error(`The canvas "${template.name}" is larger than 8 MB. Use a smaller size.`);
    }
    block.canvas.name = template.name;
    block.items = [
      {
        upload: {
          name: safeName(template.name),
          type: 'image/png',
          size: png.length,
          dataUrl: `data:image/png;base64,${png.toString('base64')}`,
        },
      },
    ];
  }

  return copy;
}
