'use strict';
const { createHash } = require('node:crypto');

const FAILED_STATUSES = ['failed', 'cancelled', 'interrupted'];
const TERMINAL_CHUNK_STATUSES = ['applied', ...FAILED_STATUSES];
const TERMINAL_TASK_STATUSES = ['succeeded', ...FAILED_STATUSES];
const isLearning = p => [1, 3].includes(p.schedule.state);

const fail = (message) => { throw new Error(message); };
const fingerprint = (input) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const activeBatch = (s) => s.batches.findLast(b => ['running', 'cancelling'].includes(b.status));
const memberships = (s, id) => s.decks.filter(d => d.propositionIds.includes(id)).map(d => d.id);
const isLocal = p => p.origin === 'file' || p.origin === 'manual';
const reviewConfiguration = s => fingerprint({ retention: s.retention, learningSteps: s.learningSteps, relearningSteps: s.relearningSteps, dayStart: s.dayStart, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
function requiredText(value, label) { if (typeof value !== 'string' || !value.trim()) fail(`${label} must not be blank.`); return value; }
const prop = (s, id) => Object.hasOwn(s.propositions, id) ? s.propositions[id] : fail('Proposition not found.');
const deck = (s, id) => s.decks.find(d => d.id === id) ?? fail('Deck not found.');
const fileSource = (s, id) => Object.hasOwn(s.fileSources ?? {}, id) ? s.fileSources[id] : fail('File source not found.');

module.exports = {
  FAILED_STATUSES, TERMINAL_CHUNK_STATUSES, TERMINAL_TASK_STATUSES, isLearning,
  fail, fingerprint, activeBatch, memberships, isLocal, reviewConfiguration, requiredText, prop, deck, fileSource,
};
