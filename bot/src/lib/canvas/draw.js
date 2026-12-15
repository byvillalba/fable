/**
 * Server-side drawing of one canvas template.
 *
 * The dashboard draws the editor preview in the browser. The bot uses this file
 * for everything it sends, so a published canvas keeps the template size and
 * never depends on a browser being open. The draw calls mirror
 * `apps/fable/src/pages/canvas/canvasRender.ts`; keep the two in step.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';

const FONT_DIR = fileURLToPath(new URL('../../../assets/fonts/', import.meta.url));

/** The font files ship with the bot; keep this list in step with `CANVAS_FONTS`. */
const FONT_FILES = [
  ['Poppins', 'Poppins-Regular.ttf'],
  ['Poppins', 'Poppins-Bold.ttf'],
  ['Barlow', 'Barlow-Regular.ttf'],
  ['Barlow', 'Barlow-Bold.ttf'],
  ['Bebas Neue', 'BebasNeue-Regular.ttf'],
  ['Archivo Black', 'ArchivoBlack-Regular.ttf'],
  ['DM Serif Display', 'DMSerifDisplay-Regular.ttf'],
  ['Space Mono', 'SpaceMono-Regular.ttf'],
  ['Space Mono', 'SpaceMono-Bold.ttf'],
];

let fontsRegistered = false;

/** Registers the banner fonts once per process. */
export function registerCanvasFonts() {
  if (fontsRegistered) return;
  fontsRegistered = true;
  for (const [family, file] of FONT_FILES) {
    try {
      GlobalFonts.registerFromPath(path.join(FONT_DIR, file), family);
    } catch (error) {
      console.warn(`[canvas] Could not load the font ${file}:`, error.message);
    }
  }
}

function fontShorthand(font, size, weight) {
  return `${weight} ${size}px "${font}"`;
}

/** Splits text into lines that fit the width. Explicit line breaks always stay. */
export function wrapLines(text, maxWidth, measure) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    if (!paragraph.trim()) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && measure(candidate) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function textLines(ctx, element) {
  ctx.font = fontShorthand(element.font, element.size, element.weight);
  const content = element.uppercase ? element.text.toUpperCase() : element.text;
  const lines = wrapLines(content, element.width, (line) => ctx.measureText(line).width);
  const lineHeight = element.size * element.lineHeight;
  return { lines, lineHeight };
}

function drawText(ctx, element) {
  const { lines, lineHeight } = textLines(ctx, element);
  ctx.font = fontShorthand(element.font, element.size, element.weight);
  ctx.fillStyle = element.color;
  ctx.textBaseline = 'top';
  ctx.textAlign =
    element.align === 'center' ? 'center' : element.align === 'right' ? 'right' : 'left';
  const x =
    element.align === 'center'
      ? element.x + element.width / 2
      : element.align === 'right'
        ? element.x + element.width
        : element.x;
  lines.forEach((line, index) => {
    ctx.fillText(line, x, element.y + index * lineHeight);
  });
  ctx.textAlign = 'left';
}

function drawCover(ctx, source, width, height, fit) {
  const sourceWidth = Number(source.width) || width;
  const sourceHeight = Number(source.height) || height;
  const scale =
    fit === 'contain'
      ? Math.min(width / sourceWidth, height / sourceHeight)
      : Math.max(width / sourceWidth, height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  ctx.drawImage(source, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}

function cornerRadius(template) {
  const wanted = Number(template.background?.radius) || 0;
  return Math.max(0, Math.min(wanted, Math.min(template.width, template.height) / 2));
}

function roundedPath(ctx, width, height, radius) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(0, 0, width, height, radius);
    return;
  }
  ctx.moveTo(radius, 0);
  ctx.lineTo(width - radius, 0);
  ctx.arcTo(width, 0, width, radius, radius);
  ctx.lineTo(width, height - radius);
  ctx.arcTo(width, height, width - radius, height, radius);
  ctx.lineTo(radius, height);
  ctx.arcTo(0, height, 0, height - radius, radius);
  ctx.lineTo(0, radius);
  ctx.arcTo(0, 0, radius, 0, radius);
  ctx.closePath();
}

/** Decodes one data URL into an image the canvas can draw. */
async function loadDataImage(source) {
  const match = /^data:[^;,]+;base64,([\s\S]+)$/.exec(String(source ?? ''));
  if (!match) return null;
  return loadImage(Buffer.from(match[1].replace(/\s+/g, ''), 'base64'));
}

/** Draws one template at its natural size into the given context. */
export function drawTemplate(ctx, template, images) {
  ctx.clearRect(0, 0, template.width, template.height);

  const radius = cornerRadius(template);
  ctx.save();
  if (radius > 0) {
    roundedPath(ctx, template.width, template.height, radius);
    ctx.clip();
  }

  ctx.fillStyle = template.background?.color || '#0b1220';
  ctx.fillRect(0, 0, template.width, template.height);

  const background = template.background?.image ? images.get(template.background.image) : null;
  if (background) {
    drawCover(ctx, background, template.width, template.height, template.background.fit || 'cover');
  }

  const overlay = template.overlay || {};
  if (overlay.opacity > 0) {
    ctx.globalAlpha = overlay.opacity;
    ctx.fillStyle = overlay.color || '#000000';
    ctx.fillRect(0, 0, template.width, template.height);
  }
  ctx.restore();

  for (const element of template.elements || []) {
    if (element.kind === 'image') {
      const source = images.get(element.image);
      if (source) ctx.drawImage(source, element.x, element.y, element.width, element.height);
    } else {
      drawText(ctx, element);
    }
  }
}

/** Every stored picture of a template, decoded once. */
async function loadTemplateImages(template) {
  const images = new Map();
  const sources = new Set();
  if (template.background?.image) sources.add(template.background.image);
  for (const element of template.elements || []) {
    if (element.kind === 'image' && element.image) sources.add(element.image);
  }
  await Promise.all(
    [...sources].map(async (source) => {
      try {
        const image = await loadDataImage(source);
        if (image) images.set(source, image);
      } catch {
        // A broken upload must not stop the rest of the banner from drawing.
      }
    }),
  );
  return images;
}

/** The template with the filled-in text values applied, keyed by element id. */
export function applyCanvasValues(template, values) {
  const filled = values && typeof values === 'object' ? values : {};
  return {
    ...template,
    elements: (template.elements || []).map((element) =>
      element.kind === 'text' && typeof filled[element.id] === 'string'
        ? { ...element, text: filled[element.id] }
        : element,
    ),
  };
}

/** Draws one template and returns the PNG. */
export async function renderCanvasPng(template, values = {}) {
  registerCanvasFonts();
  const filled = applyCanvasValues(template, values);
  const canvas = createCanvas(filled.width, filled.height);
  const ctx = canvas.getContext('2d');
  drawTemplate(ctx, filled, await loadTemplateImages(filled));
  return canvas.toBuffer('image/png');
}
