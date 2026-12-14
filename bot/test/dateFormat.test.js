import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DATETIME,
  datePatternProblem,
  dateTimeForGuild,
  datetimeProblem,
  formatDate,
  formatDateTime,
  formatTime,
  normalizeDateTime,
  timePatternProblem,
} from '../src/lib/shared/dateFormat.js';

// A local date, so the host time zone formats the same values.
const DATE = new Date(2026, 11, 24, 18, 5, 9);

test('the default is a Swiss date and 24-hour time', () => {
  assert.deepEqual(DEFAULT_DATETIME, {
    datePattern: 'DD.MM.YYYY',
    timePattern: 'HH:mm',
  });
  assert.equal(formatDateTime(DATE), '24.12.2026, 18:05');
});

test('12-hour time and the common date orders format correctly', () => {
  assert.equal(
    formatDateTime(DATE, { datePattern: 'MM/DD/YYYY', timePattern: 'hh:mm A' }),
    '12/24/2026, 06:05 PM',
  );
  assert.equal(
    formatDateTime(DATE, { datePattern: 'YYYY-MM-DD', timePattern: 'HH:mm:ss' }),
    '2026-12-24, 18:05:09',
  );
  assert.equal(
    formatDateTime(new Date(2026, 0, 2, 0, 7), {
      datePattern: 'DD/MM/YYYY',
      timePattern: 'hh:mm A',
    }),
    '02/01/2026, 12:07 AM',
  );
  assert.equal(
    formatDateTime(new Date(2026, 0, 2, 12, 7), {
      datePattern: 'DD.MM.YYYY',
      timePattern: 'hh:mm A',
    }),
    '02.01.2026, 12:07 PM',
  );
});

test('date-only and time-only formats keep their own part', () => {
  const format = { datePattern: 'DD.MM.YYYY', timePattern: 'HH:mm:ss' };
  assert.equal(formatDate(DATE, format), '24.12.2026');
  assert.equal(formatTime(DATE, format), '18:05:09');
  assert.equal(formatDateTime(new Date('not a date')), 'Unknown');
});

test('stored values keep valid parts and fall back for broken ones', () => {
  assert.deepEqual(
    normalizeDateTime({ datePattern: 'YYYY-MM-DD', timePattern: 'hh:mm A' }),
    { datePattern: 'YYYY-MM-DD', timePattern: 'hh:mm A' },
  );
  assert.deepEqual(normalizeDateTime({ datePattern: 'DD.MM', timePattern: 'HH:mm' }), {
    datePattern: 'DD.MM.YYYY',
    timePattern: 'HH:mm',
  });
  assert.deepEqual(normalizeDateTime(null, { datePattern: 'DD/MM/YYYY', timePattern: 'HH:mm' }), {
    datePattern: 'DD/MM/YYYY',
    timePattern: 'HH:mm',
  });
});

test('the validation accepts the presets and rejects unknown tokens', () => {
  for (const pattern of ['DD.MM.YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']) {
    assert.equal(datePatternProblem(pattern), null);
  }
  for (const pattern of ['HH:mm', 'hh:mm A', 'HH:mm:ss', 'hh:mm:ss A']) {
    assert.equal(timePatternProblem(pattern), null);
  }

  assert.match(datePatternProblem('DD.MM'), /contain DD, MM and YYYY/);
  assert.match(datePatternProblem('DD-MM-YY'), /may only use/);
  assert.match(datePatternProblem('DDMMYYYY'), /separator/);
  assert.match(timePatternProblem('HH'), /must contain mm/);
  assert.match(timePatternProblem('mm'), /HH or hh/);
  assert.match(timePatternProblem('HHmm'), /separator/);
  assert.match(timePatternProblem('HH:mm A'), /only with hh/);
  assert.match(timePatternProblem('hh:mm:ss:ss'), /ss only once/);
  assert.match(timePatternProblem('HH:mmX'), /may only use/);
  assert.match(datetimeProblem('DD.MM.YYYY'), /datetime must be an object/);
});

test('a guild setting wins over the default and a missing client is safe', () => {
  const guild = {
    id: '1',
    client: {
      settings: {
        get: () => ({ datetime: { datePattern: 'YYYY-MM-DD', timePattern: 'HH:mm' } }),
      },
    },
  };
  assert.equal(
    formatDateTime(DATE, dateTimeForGuild(guild)),
    '2026-12-24, 18:05',
  );
  assert.equal(
    formatDateTime(DATE, dateTimeForGuild({ id: '2' })),
    '24.12.2026, 18:05',
  );
});
