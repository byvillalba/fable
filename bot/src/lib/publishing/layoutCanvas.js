/**
 * The layout map of a draft as a PNG.
 *
 * The team channel has no browser, so the bot draws one card per block: the
 * order, the type, a short text, and how a container nests its children. The
 * numbers match the dropdown of the layout editor in Discord.
 */

import { createCanvas } from '@napi-rs/canvas';
import { registerCanvasFonts, wrapLines } from '../canvas/draw.js';
import { blockSnippet, blockTitle, listBlocks } from './layout.js';

const WIDTH = 880;
const PAD = 28;
const BODY_WIDTH = WIDTH - PAD * 2 - 78;
const LINE = 20;
const MAX_LINES = 3;

const COLORS = {
  background: '#0f1117',
  card: '#171a22',
  border: '#242936',
  text: '#f2f3f5',
  soft: '#c7ccd6',
  muted: '#8b93a3',
  chip: '#0f1117',
};

const BUTTON_COLORS = {
  primary: '#5865f2',
  secondary: '#4e5058',
  success: '#248046',
  danger: '#da373c',
  link: '#4e5058',
};

const TYPE_COLORS = {
  content: '#5865f2',
  container: '#faa61a',
  media: '#eb459e',
  file: '#3ba55d',
  row: '#00b0f4',
  separator: '#80848e',
  link: '#80848e',
  thumbnail: '#80848e',
};

function font(size, weight = '400') {
  return `${weight} ${size}px "Poppins", "Segoe UI", sans-serif`;
}

function rounded(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, width, height, radius);
    return;
  }
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.arcTo(x + width, y, x + width, y + radius, radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.arcTo(x + width, y + height, x + width - radius, y + height, radius);
  ctx.lineTo(x + radius, y + height);
  ctx.arcTo(x, y + height, x, y + height - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function plain(value) {
  return String(value ?? '')
    .replace(/^-#\s*/gm, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function host(url) {
  try {
    return new URL(String(url)).host;
  } catch {
    return String(url ?? '').slice(0, 40);
  }
}

function fit(lines, max = MAX_LINES) {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = `${kept[max - 1].replace(/…$/, '').slice(0, 60)}…`;
  return kept;
}

/** The body lines of one card, already wrapped to the card width. */
function bodyLines(ctx, node, width = BODY_WIDTH) {
  const type = String(node?.type ?? '');
  const lines = [];
  ctx.font = font(14);
  const wrap = (value) =>
    fit(wrapLines(plain(value), width, (line) => ctx.measureText(line).width).filter(Boolean));

  if (type === 'content') {
    for (const line of wrap(node.content || 'Empty text')) lines.push({ text: line });
  } else if (type === 'container') {
    const count = Array.isArray(node.items) ? node.items.length : 0;
    lines.push({ text: `Accent ${node.accentColor || 'default'} · ${count} blocks`, muted: true });
  } else if (type === 'media') {
    if (node.canvas?.templateId) {
      lines.push({ text: `Canvas "${node.canvas.name || node.canvas.templateId}"`, muted: true });
    }
    const items = Array.isArray(node.items) ? node.items : [];
    if (items.length) {
      for (const line of wrap(items.map((item) => host(item?.url ?? item?.upload?.name)).join(' · '))) {
        lines.push({ text: line, muted: true });
      }
    } else if (!node.canvas?.templateId) {
      lines.push({ text: 'No image yet', muted: true });
    }
  } else if (type === 'file') {
    const size = Number(node.upload?.size ?? 0);
    lines.push({
      text: `${node.upload?.name || 'No file'}${size ? ` · ${Math.max(1, Math.round(size / 1024))} KB` : ''}`,
      muted: true,
    });
  } else if (type === 'row') {
    if (node.roleMenuId) lines.push({ text: 'Role menu dropdown', muted: true });
    const labels = (node.buttons || []).map((button) => button?.label).filter(Boolean);
    for (const line of wrap(labels.length ? labels.map((label) => `[ ${label} ]`).join(' ') : 'No buttons')) {
      lines.push({ text: line, muted: true });
    }
  } else if (type === 'link') {
    lines.push({ text: `${node.label || 'Link'} → ${host(node.url)}`, muted: true });
  } else if (type === 'thumbnail') {
    for (const line of wrap(node.content || 'Thumbnail')) lines.push({ text: line, muted: true });
  } else if (type === 'separator') {
    lines.push({ text: node.divider === false ? 'Space only' : 'Divider line', muted: true });
  } else {
    lines.push({ text: blockSnippet(node) || 'Empty block', muted: true });
  }

  return lines;
}

function drawCard(ctx, entry, x, y, width) {
  const indent = entry.depth * 24;
  const left = x + indent;
  const cardWidth = width - indent;
  const accent = TYPE_COLORS[String(entry.node.type ?? '')] ?? COLORS.muted;

  // A button beside the text shows on the right of the card, like Discord does.
  const pillLabel = String(entry.node.button?.label ?? '').slice(0, 24);
  let pillWidth = 0;
  if (pillLabel) {
    ctx.font = font(13, '600');
    pillWidth = Math.min(cardWidth * 0.4, ctx.measureText(pillLabel).width + 28);
  }

  ctx.font = font(14);
  const lines = bodyLines(ctx, entry.node, cardWidth - 78 - (pillWidth ? pillWidth + 12 : 0));
  const height = Math.max(46 + lines.length * LINE + 14, pillLabel ? 66 : 0);

  rounded(ctx, left, y, cardWidth, height, 12);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  rounded(ctx, left, y + 10, 4, height - 20, 2);
  ctx.fillStyle = accent;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(left + 34, y + 30, 15, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.fillStyle = COLORS.chip;
  ctx.font = font(12, '700');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(entry.number.slice(0, 4), left + 34, y + 30);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.text;
  ctx.font = font(15, '600');
  ctx.fillText(blockTitle(entry.node), left + 58, y + 20);

  ctx.font = font(14);
  let lineY = y + 46;
  for (const line of lines) {
    ctx.fillStyle = line.muted ? COLORS.muted : COLORS.soft;
    ctx.fillText(line.text, left + 58, lineY);
    lineY += LINE;
  }

  if (pillLabel) {
    const pillX = left + cardWidth - 14 - pillWidth;
    const pillY = y + 16;
    rounded(ctx, pillX, pillY, pillWidth, 28, 14);
    ctx.fillStyle = BUTTON_COLORS[String(entry.node.button?.style ?? 'secondary')] ?? '#4e5058';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = font(13, '600');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pillLabel, pillX + pillWidth / 2, pillY + 14);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
  }

  return y + height + 10;
}

function drawLayout(ctx, data) {
  const { templateName, channelName, ping, entries } = data;
  let y = PAD;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = font(12, '600');
  ctx.fillStyle = COLORS.muted;
  ctx.fillText('MESSAGE LAYOUT', PAD, y);
  y += 22;

  ctx.font = font(26, '700');
  ctx.fillStyle = COLORS.text;
  const title = fit(
    wrapLines(plain(templateName), WIDTH - PAD * 2, (line) => ctx.measureText(line).width),
    2,
  );
  for (const line of title) {
    ctx.fillText(line, PAD, y);
    y += 34;
  }

  const count = entries.length;
  const parts = [
    `${count} ${count === 1 ? 'block' : 'blocks'}`,
    channelName ? `Sends to #${channelName}` : 'No target channel',
    ping ? 'Ping role is on' : '',
  ].filter(Boolean);
  ctx.font = font(13);
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(parts.join('  ·  '), PAD, y);
  y += 30;

  if (!count) {
    ctx.font = font(14);
    ctx.fillStyle = COLORS.muted;
    ctx.fillText('No blocks yet. Use the buttons below to add one.', PAD, y);
    return y + 24 + PAD;
  }

  for (const entry of entries) y = drawCard(ctx, entry, PAD, y, WIDTH - PAD * 2);
  return y + PAD - 10;
}

/** Draws the layout map of one draft and returns the PNG. */
export async function renderLayoutPng({ template, channelName, nodes, ping }) {
  registerCanvasFonts();
  const data = {
    templateName: template?.name || 'Untitled template',
    channelName: channelName || '',
    ping: Boolean(ping),
    entries: listBlocks(nodes),
  };

  const probe = createCanvas(10, 10).getContext('2d');
  const height = Math.max(320, Math.min(2400, Math.ceil(drawLayout(probe, data))));

  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, WIDTH, height);
  drawLayout(ctx, data);
  return canvas.toBuffer('image/png');
}
