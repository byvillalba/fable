/**
 * Canvas templates: the stored banners that the dashboard composes.
 *
 * A template is one JSON document: size, background, overlay and the text and
 * image elements with their position. The dashboard draws it in the browser and
 * saves the result through the API, so this store is the only place the shape is
 * checked before it reaches SQLite.
 */

import { randomUUID } from 'node:crypto';
import { transaction } from '../core/database.js';
import { parseJson } from '../shared/text.js';
import {
  canvasImageMustBeAPngJpegOrWebp,
  canvasTemplateHasTooManyElements,
  canvasTemplateIsTooLarge,
  canvasTemplateNeedsAName,
  canvasTemplateNeedsAValidSize,
  canvasTemplateNotFound,
} from './messages.js';

/** How many templates one server may keep. */
export const MAX_CANVAS_TEMPLATES = 10;

/** How many elements one template may carry. */
export const MAX_CANVAS_ELEMENTS = 40;

/** The stored document stays under this, so one save cannot fill the database. */
export const MAX_CANVAS_BYTES = 12 * 1024 * 1024;

const MAX_NAME_LENGTH = 60;
const MAX_ELEMENT_NAME_LENGTH = 40;
const MAX_TEXT_LENGTH = 600;
const MAX_IMAGE_CHARS = 8 * 1024 * 1024;
const MAX_SIZE = 4000;
const MIN_SIZE = 100;

/** The families the dashboard offers; keep this list in step with the UI. */
export const CANVAS_FONTS = ['Poppins', 'Barlow', 'Bebas Neue', 'Archivo Black', 'DM Serif Display', 'Space Mono'];

const ALIGNS = ['left', 'center', 'right'];
const WEIGHTS = [400, 700];
const FITS = ['cover', 'contain'];
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;

function text(value, max) {
  return String(value ?? '').slice(0, max);
}

function integer(value, min, max, fallback) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function color(value, fallback) {
  const raw = text(value, 7);
  return /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : fallback;
}

function image(value) {
  const raw = String(value ?? '');
  if (!raw || raw.length > MAX_IMAGE_CHARS) return '';
  return IMAGE_DATA_URL.test(raw) ? raw : '';
}

function cleanElement(input, width, height) {
  if (!input || typeof input !== 'object') return null;
  const id = text(input.id, 64) || randomUUID();
  const name = text(input.name, MAX_ELEMENT_NAME_LENGTH).trim();
  // The dashboard groups elements by this shared id; the bot only stores it.
  const groupId = text(input.groupId, 64).trim();
  const grouping = groupId ? { groupId } : {};

  if (input.kind === 'image') {
    const source = image(input.image);
    if (!source) return null;
    return {
      id,
      kind: 'image',
      name: name || 'Image',
      ...grouping,
      // True asks for another picture in the create dialog; missing means fixed.
      variable: input.variable === true,
      image: source,
      x: integer(input.x, 0, width, 0),
      y: integer(input.y, 0, height, 0),
      width: integer(input.width, 8, width, Math.round(width / 4)),
      height: integer(input.height, 8, height, Math.round(height / 4)),
    };
  }

  return {
    id,
    kind: 'text',
    name: name || 'Text',
    ...grouping,
    // False keeps the text on every image; the dashboard only stores the flag.
    variable: input.variable !== false,
    text: text(input.text, MAX_TEXT_LENGTH),
    x: integer(input.x, 0, width, 0),
    y: integer(input.y, 0, height, 0),
    width: integer(input.width, 40, width, Math.round(width * 0.7)),
    font: CANVAS_FONTS.includes(input.font) ? input.font : CANVAS_FONTS[0],
    size: integer(input.size, 8, 400, 64),
    weight: WEIGHTS.includes(Number(input.weight)) ? Number(input.weight) : 400,
    color: color(input.color, '#ffffff'),
    align: ALIGNS.includes(input.align) ? input.align : 'left',
    lineHeight: Math.min(3, Math.max(0.8, Number(input.lineHeight) || 0.8)),
    uppercase: Boolean(input.uppercase),
  };
}

/** Reads one saved template row into the shape the dashboard uses. */
function fromRow(row) {
  const data = parseJson(row.data_json, null);
  if (!data || typeof data !== 'object') return null;
  return {
    ...data,
    id: String(row.id),
    guildId: String(row.guild_id ?? ''),
    name: String(row.name),
    sizeId: String(row.size_id ?? ''),
    width: Number(row.width) || 0,
    height: Number(row.height) || 0,
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
  };
}

/** Turns the request body into the stored template document, or explains why not. */
export function normalizeCanvasTemplate(input, { guildId = '', id = '' } = {}) {
  const name = text(input?.name, MAX_NAME_LENGTH).trim();
  if (!name) throw new Error(canvasTemplateNeedsAName);

  const width = Math.round(Number(input?.width));
  const height = Math.round(Number(input?.height));
  const validSize = (value) =>
    Number.isInteger(value) && value >= MIN_SIZE && value <= MAX_SIZE;
  if (!validSize(width) || !validSize(height)) {
    throw new Error(canvasTemplateNeedsAValidSize);
  }

  const backgroundInput = input?.background && typeof input.background === 'object' ? input.background : {};
  const backgroundImage = image(backgroundInput.image);
  const background = {
    type: backgroundImage ? 'image' : 'color',
    color: color(backgroundInput.color, '#0b1220'),
    image: backgroundImage,
    fit: FITS.includes(backgroundInput.fit) ? backgroundInput.fit : 'cover',
    // Rounded corners of the picture; the dashboard caps it at half the short side.
    radius: integer(backgroundInput.radius, 0, 500, 0),
  };

  const overlayInput = input?.overlay && typeof input.overlay === 'object' ? input.overlay : {};
  const overlay = {
    color: color(overlayInput.color, '#000000'),
    opacity: Math.min(1, Math.max(0, Number(overlayInput.opacity) || 0)),
  };

  const rawElements = Array.isArray(input?.elements) ? input.elements : [];
  if (rawElements.length > MAX_CANVAS_ELEMENTS) {
    throw new Error(canvasTemplateHasTooManyElements);
  }
  const elements = rawElements
    .map((element) => cleanElement(element, width, height))
    .filter(Boolean);

  const document = {
    sizeId: text(input?.sizeId, 40) || 'custom',
    width,
    height,
    background,
    overlay,
    elements,
  };

  if (background.image && !IMAGE_DATA_URL.test(background.image.slice(0, 64))) {
    throw new Error(canvasImageMustBeAPngJpegOrWebp);
  }
  if (JSON.stringify(document).length > MAX_CANVAS_BYTES) {
    throw new Error(canvasTemplateIsTooLarge);
  }

  return { id, guildId, name, ...document };
}

/** Stores canvas templates in SQLite, one row per template. */
export class CanvasStore {
  constructor(db) {
    this.db = db;
    this.templates = [];
  }

  async load() {
    try {
      const rows = this.db
        .prepare('SELECT * FROM canvas_templates ORDER BY position, rowid')
        .all();
      this.templates = rows.map(fromRow).filter(Boolean);
    } catch (error) {
      console.warn('[canvas] Could not load the canvas templates:', error.message);
    }
    return this.templates;
  }

  /** Every template of one server, newest last. */
  list(guildId) {
    const id = String(guildId ?? '');
    return this.templates
      .filter((template) => template.guildId === id)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  get(id) {
    return this.templates.find((template) => template.id === id) || null;
  }

  belongsTo(templateId, guildId) {
    const template = this.get(String(templateId ?? ''));
    return Boolean(template) && template.guildId === String(guildId ?? '');
  }

  countForGuild(guildId) {
    return this.templates.filter((template) => template.guildId === String(guildId ?? '')).length;
  }

  /** Creates a template or replaces the one with the same id. */
  async save(guildId, input) {
    const guild = String(guildId ?? '');
    const existing = input?.id ? this.get(String(input.id)) : null;
    if (existing && existing.guildId !== guild) {
      throw new Error(canvasTemplateNotFound);
    }
    if (!existing && this.countForGuild(guild) >= MAX_CANVAS_TEMPLATES) {
      const error = new Error(
        `You can keep at most ${MAX_CANVAS_TEMPLATES} canvas templates. Delete one first.`,
      );
      error.tooMany = true;
      throw error;
    }

    const now = new Date().toISOString();
    const normalized = normalizeCanvasTemplate(input, {
      guildId: guild,
      id: existing?.id ?? randomUUID(),
    });
    const template = {
      ...normalized,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.templates = [...this.templates.filter((entry) => entry.id !== template.id), template];
    this.write(template);
    return template;
  }

  /** Copies one template under a new name, so an edit never touches the original. */
  async duplicate(templateId, guildId) {
    const source = this.get(String(templateId ?? ''));
    if (!source || source.guildId !== String(guildId ?? '')) {
      throw new Error(canvasTemplateNotFound);
    }
    if (this.countForGuild(guildId) >= MAX_CANVAS_TEMPLATES) {
      const error = new Error(
        `You can keep at most ${MAX_CANVAS_TEMPLATES} canvas templates. Delete one first.`,
      );
      error.tooMany = true;
      throw error;
    }

    const now = new Date().toISOString();
    const copy = {
      ...source,
      id: randomUUID(),
      name: `${source.name} (copy)`.slice(0, MAX_NAME_LENGTH),
      createdAt: now,
      updatedAt: now,
    };
    this.templates = [...this.templates, copy];
    this.write(copy);
    return copy;
  }

  async remove(id) {
    const wanted = String(id ?? '');
    const before = this.templates.length;
    this.templates = this.templates.filter((template) => template.id !== wanted);
    if (this.templates.length === before) return false;
    this.db.prepare('DELETE FROM canvas_templates WHERE id = ?').run(wanted);
    return true;
  }

  /** Removes every template of a server whose retention period expired. */
  async removeForGuild(guildId) {
    const guild = String(guildId ?? '');
    const before = this.templates.length;
    this.templates = this.templates.filter((template) => template.guildId !== guild);
    if (this.templates.length === before) return false;
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM canvas_templates WHERE guild_id = ?').run(guild);
    });
    return true;
  }

  /** Writes one template row; the in-memory list is already the source. */
  write(template) {
    try {
      this.db
        .prepare(
          `INSERT INTO canvas_templates (
            id, guild_id, name, size_id, width, height, data_json, created_at, updated_at, position
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET
            guild_id = excluded.guild_id,
            name = excluded.name,
            size_id = excluded.size_id,
            width = excluded.width,
            height = excluded.height,
            data_json = excluded.data_json,
            updated_at = excluded.updated_at`,
        )
        .run(
          template.id,
          template.guildId,
          template.name,
          template.sizeId,
          template.width,
          template.height,
          JSON.stringify({
            sizeId: template.sizeId,
            width: template.width,
            height: template.height,
            background: template.background,
            overlay: template.overlay,
            elements: template.elements,
          }),
          template.createdAt,
          template.updatedAt,
          this.templates.findIndex((entry) => entry.id === template.id),
        );
    } catch (error) {
      console.warn('[canvas] Could not save the canvas template:', error.message);
    }
  }
}
