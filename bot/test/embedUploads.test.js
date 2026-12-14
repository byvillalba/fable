import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEmbed, preparePartPayload } from '../src/messages/compose.js';
import { messageV2Payload } from '../src/lib/shared/embedV2.js';

function upload(name = 'preview.png', megabytes = 0.001) {
  const png = Buffer.alloc(Math.round(megabytes * 1024 * 1024), 7);
  return {
    name,
    type: 'image/png',
    size: png.length,
    dataUrl: `data:image/png;base64,${png.toString('base64')}`,
  };
}

function part(embed) {
  return { mode: 'embed', content: '', embed, buttons: [], select: null, roleMenuIds: [] };
}

test('an uploaded embed image becomes an attachment without a URL', () => {
  const payload = preparePartPayload(part({ imageUpload: upload() }), 0, {});
  assert.equal(payload.files?.length, 1);
  assert.equal(payload.files[0].name, 'preview.png');
  const json = JSON.stringify(payload.components[0].toJSON());
  assert.match(json, /attachment:\/\/preview\.png/);
});

test('an uploaded thumbnail becomes a section thumbnail', () => {
  const payload = preparePartPayload(
    part({ description: 'News', thumbnailUpload: upload('thumb.png') }),
    0,
    {},
  );
  assert.equal(payload.files?.[0]?.name, 'thumb.png');
  const container = payload.components[0].toJSON();
  const section = container.components.find((item) => item.type === 9);
  assert.equal(section.accessory.type, 11);
  assert.equal(section.accessory.media.url, 'attachment://thumb.png');
});

test('uploaded author and footer icons become attachments', () => {
  const builder = buildEmbed(
    {
      description: 'News',
      author: { name: 'Fable' },
      footer: { text: 'Team' },
      authorIconUpload: upload('author.png'),
      footerIconUpload: upload('footer.png'),
    },
    {
      addUpload: (entry) => entry.name,
    },
  );
  assert.equal(builder.data.author.icon_url, 'attachment://author.png');
  assert.equal(builder.data.footer.icon_url, 'attachment://footer.png');
});

test('an upload wins over the link of the same slot', () => {
  const payload = preparePartPayload(
    part({ imageUrl: 'https://example.com/link.png', imageUpload: upload('attached.png') }),
    0,
    {},
  );
  const json = JSON.stringify(payload.components[0].toJSON());
  assert.match(json, /attachment:\/\/attached\.png/);
  assert.doesNotMatch(json, /link\.png/);
});

test('a plain image URL still works and needs no attachment', () => {
  const payload = preparePartPayload(
    part({ imageUrl: 'https://example.com/link.png', thumbnailUrl: 'https://example.com/t.png' }),
    0,
    {},
  );
  assert.equal(payload.files?.length ?? 0, 0);
  const json = JSON.stringify(payload.components[0].toJSON());
  assert.match(json, /link\.png/);
  assert.match(json, /t\.png/);
});

test('two uploads with the same file name stay apart', () => {
  const payload = preparePartPayload(
    part({ imageUpload: upload('image.png'), thumbnailUpload: upload('image.png') }),
    0,
    {},
  );
  assert.deepEqual(
    payload.files.map((file) => file.name),
    ['image.png', 'image-2.png'],
  );
});

test('an upload that is not an image is rejected', () => {
  assert.throws(
    () =>
      preparePartPayload(
        part({ imageUpload: { name: 'a.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,QQ==' } }),
        0,
        {},
      ),
    (error) => error.status === 400 && /uploaded image/.test(error.message),
  );
});

test('an upload larger than 8 MB is rejected', () => {
  assert.throws(
    () => preparePartPayload(part({ imageUpload: upload('big.png', 9) }), 0, {}),
    (error) => error.status === 400 && /8 MB/.test(error.message),
  );
});

test('an embed upload needs an attachment builder', () => {
  assert.throws(
    () => buildEmbed({ imageUpload: upload() }),
    (error) => error.status === 400 && /public URL/.test(error.message),
  );
});

test('messageV2Payload passes files through', () => {
  const file = { name: 'a.png' };
  const payload = messageV2Payload({ embed: { title: 'Hi' }, files: [file] });
  assert.deepEqual(payload.files, [file]);
  assert.equal(messageV2Payload({ embed: { title: 'Hi' } }).files, undefined);
});
