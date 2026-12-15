import assert from 'node:assert/strict';
import { Collection } from 'discord.js';
import test from 'node:test';
import {
  applicationModalPayload,
  defaultTicketMessage,
  normalizeApplicationModal,
  readApplicationAnswers,
  renderTicketMessage,
} from '../src/lib/applications/modal/index.js';
import { buildComponents, resolvePartComponents } from '../src/lib/shared/components.js';

const role = { id: '222222222222222222', name: 'Moderator' };

test('the modal payload exposes every supported component inside a label', () => {
  const modal = normalizeApplicationModal({
    title: 'Join us',
    components: [
      { type: 'textDisplay', content: 'Read this first.' },
      {
        type: 'textInput',
        label: 'About you',
        description: 'A short introduction',
        style: 'paragraph',
        placeholder: 'Hello',
        minLength: 5,
        maxLength: 900,
        required: true,
      },
      {
        type: 'stringSelect',
        label: 'Source',
        placeholder: 'Where?',
        minValues: 0,
        maxValues: 2,
        required: false,
        options: [
          { label: 'Friend', value: 'friend', description: '' },
          { label: 'Search', value: 'search', description: '' },
        ],
      },
      { type: 'userSelect', label: 'Friend', placeholder: '', minValues: 0, maxValues: 3, required: true },
      { type: 'fileUpload', label: 'Proof', minValues: 0, maxValues: 2, required: false },
    ],
  });

  assert.equal(modal.components.length, 5);
  const payload = applicationModalPayload({ id: 'rule', modal }, role.name);
  assert.equal(payload.components.length, 5);
  assert.deepEqual(
    payload.components.map((component) => component.component?.type ?? component.type),
    [10, 4, 3, 5, 19],
  );
});

test('the modal payload and answers cover all field types', () => {
  const modal = normalizeApplicationModal({
    title: 'Join us',
    components: [
      { type: 'textDisplay', content: 'Read this first.' },
      {
        type: 'textInput',
        label: 'About you',
        description: '',
        style: 'paragraph',
        placeholder: '',
        minLength: 0,
        maxLength: 900,
        required: true,
      },
      {
        type: 'stringSelect',
        label: 'Source',
        placeholder: '',
        minValues: 0,
        maxValues: 2,
        required: false,
        options: [
          { label: 'Friend', value: 'friend', description: '' },
          { label: 'Search', value: 'search', description: '' },
        ],
      },
      {
        type: 'radioGroup',
        label: 'Experience',
        description: '',
        required: true,
        options: [
          { label: 'None', value: 'none', description: '' },
          { label: 'Some', value: 'some', description: '' },
        ],
      },
      { type: 'checkbox', label: 'I agree', description: '', defaultValue: true },
    ],
  });

  const payload = applicationModalPayload({ id: 'rule-1', modal }, role.name);
  assert.equal(payload.custom_id, 'apply:rule-1');
  assert.equal(payload.title, 'Join us');
  assert.equal(payload.components[0].type, 10);
  assert.equal(payload.components[1].type, 18);
  assert.equal(payload.components[1].component.type, 4);
  assert.equal(payload.components[2].component.custom_id, 'm2');
  assert.equal(payload.components[2].component.type, 3);
  assert.equal(payload.components[4].component.type, 23);

  const interaction = {
    fields: {
      getTextInputValue: (id) => (id === 'm1' ? 'Hello' : ''),
      getStringSelectValues: () => ['friend', 'search'],
      getRadioGroup: () => 'some',
      getCheckbox: () => true,
    },
  };
  const answers = readApplicationAnswers({ modal }, interaction);
  assert.deepEqual(answers, [
    { question: 'About you', answer: 'Hello' },
    { question: 'Source', answer: 'Friend, Search' },
    { question: 'Experience', answer: 'Some' },
    { question: 'I agree', answer: 'Yes' },
  ]);
});

test('mention and upload answers become links and mentions', () => {
  const modal = normalizeApplicationModal({
    title: '',
    components: [
      { type: 'userSelect', label: 'Friend', placeholder: '', minValues: 0, maxValues: 1, required: true },
      { type: 'roleSelect', label: 'Role', placeholder: '', minValues: 0, maxValues: 1, required: true },
      { type: 'channelSelect', label: 'Channel', placeholder: '', minValues: 0, maxValues: 1, required: true },
      { type: 'fileUpload', label: 'Proof', minValues: 0, maxValues: 2, required: false },
      { type: 'checkboxGroup', label: 'Days', minValues: 0, maxValues: 2, required: false, options: [
        { label: 'Monday', value: 'mon', description: '' },
        { label: 'Tuesday', value: 'tue', description: '' },
      ] },
    ],
  });

  const interaction = {
    fields: {
      getSelectedUsers: () => new Collection([['111', { id: '111' }]]),
      getSelectedRoles: () => new Collection([['222', { id: '222' }]]),
      getSelectedChannels: () => new Collection([['333', { id: '333' }]]),
      getUploadedFiles: () => new Collection([['file', { name: 'proof.png', url: 'https://cdn.example/proof.png' }]]),
      getCheckboxGroup: () => ['mon', 'tue'],
    },
  };

  assert.deepEqual(readApplicationAnswers({ modal }, interaction), [
    { question: 'Friend', answer: '<@111>' },
    { question: 'Role', answer: '<@&222>' },
    { question: 'Channel', answer: '<#333>' },
    { question: 'Proof', answer: '[proof.png](https://cdn.example/proof.png)' },
    { question: 'Days', answer: 'Monday, Tuesday' },
  ]);
});

test('the default ticket message renders application placeholders', () => {
  const part = defaultTicketMessage();
  const rendered = renderTicketMessage(part, {
    guild: { name: 'Test Server' },
    role,
    user: { id: '444', username: 'applicant' },
    application: {
      id: 'app-1',
      createdAt: '2030-01-01T00:00:00.000Z',
      answers: [
        { question: 'About you', answer: 'Hello' },
        { question: 'Why join?', answer: 'I want to help.' },
      ],
    },
  });

  const items = rendered.nodes[0].items;
  assert.match(items[0].content, /## Application: Moderator/);
  assert.match(items[0].content, /<@444> applied for \*\*Moderator\*\*/);
  assert.equal(items[1].content, '**About you**\nHello');
  assert.equal(items[2].type, 'separator');
  assert.equal(items[3].content, '**Why join?**\nI want to help.');
  assert.equal(items[4].type, 'separator');
  assert.equal(items[5].content.startsWith('Submitted '), true);
  assert.match(items[5].content, /Submitted \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}/);
  assert.equal(items[6].type, 'row');
  assert.deepEqual(
    items[6].buttons.map((button) => [button.label, button.style, button.actionId]),
    [
      ['Accept', 'success', 'applyok:app-1'],
      ['Reject', 'danger', 'applyno:app-1'],
    ],
  );
});

test('ticket review buttons keep custom labels and styles', () => {
  const part = {
    mode: 'components',
    nodes: [
      {
        type: 'row',
        buttons: [
          {
            label: 'Approve',
            style: 'primary',
            emoji: '✅',
            actionId: 'application-review:accept',
            url: '',
            ephemeral: false,
          },
          {
            label: 'Decline',
            style: 'secondary',
            emoji: '',
            actionId: 'application-review:reject',
            url: '',
            ephemeral: false,
          },
        ],
      },
    ],
  };
  const rendered = renderTicketMessage(part, {
    guild: { name: 'Test Server' },
    role,
    user: { id: '444', username: 'applicant' },
    application: { id: 'app-2', createdAt: '2030-01-01T00:00:00.000Z', answers: [] },
  });

  assert.deepEqual(
    rendered.nodes[0].buttons.map((button) => [button.label, button.style, button.actionId]),
    [
      ['Approve', 'primary', 'applyok:app-2'],
      ['Decline', 'secondary', 'applyno:app-2'],
    ],
  );
});

test('embed review buttons become real application buttons', () => {
  const part = {
    mode: 'embed',
    content: '',
    embed: { title: 'Application', fields: [] },
    buttons: [
      {
        label: 'Allow',
        style: 'primary',
        emoji: '',
        actionId: 'application-review:accept',
        url: '',
        ephemeral: false,
      },
      {
        label: 'Deny',
        style: 'danger',
        emoji: '',
        actionId: 'application-review:reject',
        url: '',
        ephemeral: false,
      },
    ],
    select: null,
  };
  const rendered = renderTicketMessage(part, {
    guild: { name: 'Test Server' },
    role,
    user: { id: '444', username: 'applicant' },
    application: { id: 'app-3', createdAt: '2030-01-01T00:00:00.000Z', answers: [] },
  });

  const rows = buildComponents(resolvePartComponents(rendered, new Map()));
  assert.deepEqual(
    rows[0]
      .toJSON()
      .components.map((button) => [button.label, button.style, button.custom_id]),
    [
      ['Allow', 1, 'applyok:app-3'],
      ['Deny', 4, 'applyno:app-3'],
    ],
  );
});
