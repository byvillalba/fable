import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REPORT_MODAL_PREFIX,
  handleReportModal,
  isReportModal,
  openReportModal,
  reportModalId,
} from '../src/lib/moderation/report.js';
import { setupReplyText } from '../src/lib/setup/replies.js';

const GUILD_ID = '111111111111111111';
const MEMBER_ID = '222222222222222222';
const REPORTER_ID = '333333333333333333';
const CHANNEL_ID = '444444444444444444';

function stores({ reportChannelId = CHANNEL_ID } = {}) {
  return { moderation: { stateFor: () => ({ reportChannelId }) } };
}

function modalInteraction({ channel = null, reason = 'Spam links' } = {}) {
  const replies = [];
  const sent = [];
  return {
    customId: reportModalId(GUILD_ID, MEMBER_ID),
    guildId: GUILD_ID,
    user: { id: REPORTER_ID },
    fields: { getTextInputValue: () => reason },
    client: {
      channels: {
        fetch: async () => channel,
      },
    },
    replies,
    sent,
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
    send: async (payload) => {
      sent.push(payload);
      return payload;
    },
  };
}

function fakeChannel() {
  const sent = [];
  return {
    id: CHANNEL_ID,
    isTextBased: () => true,
    sent,
    send: async (payload) => {
      sent.push(payload);
      return payload;
    },
  };
}

test('the modal id carries the server and the member', () => {
  const id = reportModalId(GUILD_ID, MEMBER_ID);
  assert.equal(id, `${REPORT_MODAL_PREFIX}${GUILD_ID}:${MEMBER_ID}`);
  assert.equal(isReportModal({ customId: id }), true);
  assert.equal(isReportModal({ customId: 'act:1:1' }), false);
});

test('the command opens a modal with one reason field', async () => {
  let modal = null;
  const interaction = {
    guildId: GUILD_ID,
    showModal: async (value) => {
      modal = value;
    },
  };

  await openReportModal(interaction, { id: MEMBER_ID, user: { username: 'member' } });

  const json = modal.toJSON();
  assert.equal(json.custom_id, reportModalId(GUILD_ID, MEMBER_ID));
  assert.equal(json.components.length, 1);
  assert.equal(json.components[0].components[0].custom_id, 'reason');
  assert.equal(json.components[0].components[0].required, true);
});

test('a report goes to the report channel and answers the member', async () => {
  const channel = fakeChannel();
  const interaction = modalInteraction({ channel });

  await handleReportModal(interaction, stores());

  assert.equal(channel.sent.length, 1);
  const message = channel.sent[0];
  assert.match(setupReplyText({ components: message.components }), /## New report/);
  assert.deepEqual(message.allowedMentions, { parse: [] });
  assert.match(setupReplyText(interaction.replies[0]), /The team has your report/);
});

test('a server without a report channel answers with a notice', async () => {
  const interaction = modalInteraction({ channel: fakeChannel() });

  await handleReportModal(interaction, stores({ reportChannelId: '' }));

  assert.equal(interaction.sent.length, 0);
  assert.match(setupReplyText(interaction.replies[0]), /no report channel/);
});

test('an unreachable report channel answers with a notice', async () => {
  const interaction = modalInteraction({ channel: null });

  await handleReportModal(interaction, stores());

  assert.match(setupReplyText(interaction.replies[0]), /not reachable/);
});
