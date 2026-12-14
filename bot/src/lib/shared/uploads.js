/**
 * Uploads from the dashboard.
 *
 * The dashboard sends a file as a data URL. An embed cannot use a data URL, so
 * the bot attaches the file and references it with `attachment://<name>`.
 */
import { HttpError } from '../../http/errors.js';

/** Discord allows 8 MB per image in a dashboard upload. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|webp|gif);base64,([\s\S]+)$/i;

/** A short, safe file name that no other attachment of the message uses yet. */
function safeName(name, mime, used) {
  const base = String(name || 'image').split(/[\\/]/).pop();
  const dot = base.lastIndexOf('.');
  const stem =
    (dot > 0 ? base.slice(0, dot) : base)
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'image';
  let ext = dot > 0 ? base.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) : '';
  if (!ext) {
    ext = String(mime ?? '')
      .split('/')[1]
      ?.replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 8);
  }
  if (!ext) ext = 'png';

  let candidate = `${stem}.${ext}`;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${stem}-${counter}.${ext}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Turns one dashboard upload into an attachment ready for Discord.
 *
 * `used` holds the names already taken in the same message, so two uploads with
 * the same file name stay apart.
 */
export function readUploadAttachment(upload, label, used = new Set()) {
  const dataUrl = String(upload?.dataUrl ?? '');
  const match = IMAGE_DATA_URL.exec(dataUrl);
  if (!match) {
    throw new HttpError(400, `${label} needs an uploaded image.`);
  }

  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) {
    throw new HttpError(400, `${label} is empty.`);
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new HttpError(400, `${label} is larger than 8 MB.`);
  }

  return { name: safeName(upload?.name, `image/${match[1]}`, used), buffer };
}
