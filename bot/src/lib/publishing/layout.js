/**
 * The editable block tree of one publishing draft.
 *
 * The Discord preview is a real message, so editing it needs a stable list of
 * blocks. Every node carries its own id, and this module inserts, moves, edits
 * and removes nodes without losing the place of the other blocks.
 */

const MAX_TOP_LEVEL = 10;
const MAX_CONTAINER_ITEMS = 10;
const MAX_TEXT = 4000;
const SNIPPET = 70;

const TYPE_TITLES = {
  content: 'Text',
  container: 'Container',
  media: 'Media',
  file: 'File',
  separator: 'Separator',
  row: 'Buttons',
  link: 'Link',
  thumbnail: 'Thumbnail',
};

/** The tree without the draft ids, ready for Discord. */
export function stripIds(nodes) {
  return (nodes || []).map((node) => {
    if (!node || typeof node !== 'object') return node;
    const { id, ...rest } = node;
    if (rest.type === 'container') return { ...rest, items: stripIds(rest.items) };
    return rest;
  });
}

/**
 * Gives every node without an id one, and returns the next free number.
 * The counter walks every node, so a new id never repeats an existing one.
 */
export function assignIds(nodes, start = 0) {
  let next = start;
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    next += 1;
    if (!node.id) node.id = `b${next}`;
    if (node.type === 'container') next = assignIds(node.items, next);
  }
  return next;
}

function walk(nodes, visit, parent = null) {
  (nodes || []).forEach((node, index) => {
    if (!node || typeof node !== 'object') return;
    visit(node, parent, index);
    if (node.type === 'container') walk(node.items, visit, node);
  });
}

/** One node with its parent and its list, so a change can find its place. */
export function findNode(nodes, id) {
  let found = null;
  walk(nodes, (node, parent, index) => {
    if (found || node.id !== id) return;
    found = { node, parent, index, list: parent ? parent.items || [] : nodes };
  });
  return found;
}

/** The node type as a short title for the editor. */
export function blockTitle(node) {
  return TYPE_TITLES[String(node?.type ?? '')] ?? 'Block';
}

function shorten(value, max = SNIPPET) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** One readable line about a node, used in dropdowns and in the layout map. */
export function blockSnippet(node) {
  const type = String(node?.type ?? '');
  if (type === 'content') return shorten(node.content) || 'Empty text';
  if (type === 'container') {
    const count = Array.isArray(node.items) ? node.items.length : 0;
    return `${count} ${count === 1 ? 'block' : 'blocks'}`;
  }
  if (type === 'media') {
    if (node.canvas?.name) return `Canvas "${node.canvas.name}"`;
    const count = Array.isArray(node.items) ? node.items.length : 0;
    return `${count} ${count === 1 ? 'image' : 'images'}`;
  }
  if (type === 'file') return shorten(node.upload?.name) || 'No file yet';
  if (type === 'separator') return node.divider === false ? 'Space only' : 'Divider';
  if (type === 'row') {
    const labels = (node.buttons || []).map((button) => button?.label).filter(Boolean);
    if (node.roleMenuId) return 'Role menu';
    return shorten(labels.join(' · ')) || 'No buttons';
  }
  if (type === 'link') return shorten(node.label) || 'Link';
  if (type === 'thumbnail') return shorten(node.content) || 'Thumbnail';
  return '';
}

/**
 * Every block in message order with its number ("3", "3.2") and its depth.
 * The number is what the layout map and the dropdowns show.
 */
export function listBlocks(nodes, { containerId = '', prefix = '', depth = 0 } = {}) {
  const entries = [];
  (nodes || []).forEach((node, index) => {
    if (!node || typeof node !== 'object') return;
    const number = prefix ? `${prefix}.${index + 1}` : `${index + 1}`;
    entries.push({
      id: String(node.id ?? ''),
      node,
      number,
      depth,
      containerId,
      index,
    });
    if (node.type === 'container') {
      entries.push(
        ...listBlocks(node.items, { containerId: String(node.id ?? ''), prefix: number, depth: depth + 1 }),
      );
    }
  });
  return entries;
}

/** A select option for one block, or for a button that sits beside one. */
export function blockOption(entry) {
  if (entry.kind === 'button') {
    const label = String(entry.button?.label ?? 'Button');
    return {
      value: entry.id,
      label: `${entry.number} · Button`.slice(0, 100),
      description: `"${label}" beside block ${entry.number.replace(/b$/, '')}`.slice(0, 100),
    };
  }
  return {
    value: entry.id,
    label: `${entry.number} · ${blockTitle(entry.node)}`.slice(0, 100),
    description: blockSnippet(entry.node).slice(0, 100) || 'Empty block',
  };
}

/**
 * Every block plus one entry per button beside a text block, in message order.
 * A button gets the number of its text and a `b`: block 1 has `1b`.
 */
export function listEditableEntries(nodes) {
  const out = [];
  for (const entry of listBlocks(nodes)) {
    out.push(entry);
    if (entry.node.type === 'content' && entry.node.button) {
      out.push({
        // A tilde keeps the id inside one custom id part of Discord.
        id: `button~${entry.id}`,
        node: entry.node,
        button: entry.node.button,
        number: `${entry.number}b`,
        depth: entry.depth,
        containerId: entry.containerId,
        index: entry.index,
        kind: 'button',
      });
    }
  }
  return out;
}

/** Every text block in message order, containers included. */
function textNodes(nodes, out = []) {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'content') out.push(node);
    else if (node.type === 'container') textNodes(node.items, out);
  }
  return out;
}

/** The text block that owns the button of an entry id such as `button~b2`. */
export function readButtonTarget(nodes, id) {
  const raw = String(id ?? '');
  if (!raw.startsWith('button~')) return null;
  const found = findNode(nodes, raw.slice('button~'.length));
  if (!found || !found.node.button) return null;
  return found;
}

/**
 * Moves a button beside the previous or next text block. A text that already
 * has a button trades place, so no button is lost. Returns the new entry id.
 */
export function moveButton(nodes, id, delta) {
  const found = readButtonTarget(nodes, id);
  if (!found) return '';
  const texts = textNodes(nodes);
  const index = texts.indexOf(found.node);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= texts.length) return '';
  const button = found.node.button;
  found.node.button = texts[target].button ?? null;
  texts[target].button = button;
  return `button~${texts[target].id}`;
}

/** Removes the button of one text block. */
export function removeButton(nodes, id) {
  const found = readButtonTarget(nodes, id);
  if (!found) return false;
  found.node.button = null;
  return true;
}

/**
 * Where a new block can go: top of the message, end, or inside a container.
 * A container itself passes `containers: false`, because it cannot nest.
 */
export function positionChoices(nodes, { containers = true } = {}) {
  const options = [
    { value: 'end', label: 'End of the message', description: 'After the last block' },
    { value: 'start', label: 'Top of the message', description: 'Before the first block' },
  ];
  if (!containers) return options;
  for (const entry of listBlocks(nodes)) {
    if (entry.depth > 0 || entry.node.type !== 'container') continue;
    const count = Array.isArray(entry.node.items) ? entry.node.items.length : 0;
    options.push({
      value: `in:${entry.id}`,
      label: `Inside container ${entry.number}`.slice(0, 100),
      description: `${count} ${count === 1 ? 'block' : 'blocks'}`,
    });
  }
  return options.slice(0, 25);
}

/** Turns the value of a position dropdown into a place in the tree. */
export function parsePosition(value) {
  const raw = String(value ?? 'end');
  if (raw.startsWith('in:')) return { containerId: raw.slice(3), index: null };
  if (raw === 'start') return { containerId: '', index: 0 };
  return { containerId: '', index: null };
}

/** Adds one node at the chosen place. Returns false when the place is full. */
export function insertNode(nodes, where, node) {
  if (!Array.isArray(nodes) || !node) return false;
  if (where?.containerId) {
    const found = findNode(nodes, where.containerId);
    if (!found || found.node.type !== 'container') return false;
    found.node.items = Array.isArray(found.node.items) ? found.node.items : [];
    if (found.node.items.length >= MAX_CONTAINER_ITEMS) return false;
    const index =
      where.index === null || where.index === undefined ? found.node.items.length : where.index;
    found.node.items.splice(Math.max(0, Math.min(index, found.node.items.length)), 0, node);
    return true;
  }
  if (nodes.length >= MAX_TOP_LEVEL) return false;
  const index = where?.index === null || where?.index === undefined ? nodes.length : where.index;
  nodes.splice(Math.max(0, Math.min(index, nodes.length)), 0, node);
  return true;
}

/** Swaps a block with its neighbour. -1 is up, 1 is down. */
export function moveNode(nodes, id, delta) {
  const found = findNode(nodes, id);
  if (!found) return false;
  const target = found.index + delta;
  if (target < 0 || target >= found.list.length) return false;
  const [node] = found.list.splice(found.index, 1);
  found.list.splice(target, 0, node);
  return true;
}

/** Removes a block. A container that becomes empty goes with it. */
export function removeNode(nodes, id) {
  const found = findNode(nodes, id);
  if (!found) return false;
  found.list.splice(found.index, 1);
  if (found.parent && Array.isArray(found.parent.items) && !found.parent.items.length) {
    removeNode(nodes, found.parent.id);
  }
  return true;
}

/** Replaces the text of a text or thumbnail block. */
export function setNodeText(nodes, id, text) {
  const found = findNode(nodes, id);
  if (!found) return false;
  const type = String(found.node.type ?? '');
  const value = String(text ?? '').slice(0, MAX_TEXT);
  if (type === 'content') {
    found.node.content = value;
    return true;
  }
  if (type === 'thumbnail') {
    found.node.content = value;
    return true;
  }
  return false;
}
