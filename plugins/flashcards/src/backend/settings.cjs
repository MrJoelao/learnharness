'use strict';
const { fail } = require('./helpers.cjs');

const ALLOWED = new Set(['retention', 'learningSteps', 'relearningSteps', 'dayStart', 'chunkBudget', 'modelOverride', 'thinkingOverride']);
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const badStep = (v, i, a) => !Number.isSafeInteger(v) || v < 1 || v >= 1440 || (i > 0 && v <= a[i - 1]);
const validModelOverride = m => m === null || (m && typeof m.provider === 'string' && typeof m.id === 'string');

function validateSettings(patch, old) {
  for (const key of Object.keys(patch)) if (!ALLOWED.has(key)) fail(`Unsupported setting: ${key}`);
  const s = { ...old, ...patch };
  if (s.thinkingOverride === null) delete s.thinkingOverride;
  if (!Number.isFinite(s.retention) || s.retention < .7 || s.retention > .99) fail('Desired retention must be between 70% and 99%.');
  for (const key of ['learningSteps', 'relearningSteps']) {
    if (!Array.isArray(s[key]) || !s[key].length || s[key].some(badStep)) fail('Use nonempty, increasing whole-minute steps shorter than one day.');
  }
  if (!Number.isInteger(s.dayStart) || s.dayStart < 0 || s.dayStart > 23) fail('Study-day start must be a whole hour from 0 to 23.');
  if (!Number.isSafeInteger(s.chunkBudget) || s.chunkBudget < 1) fail('Input budget must be a positive safe whole number.');
  if (!validModelOverride(s.modelOverride)) fail('Invalid model override.');
  if (s.thinkingOverride !== undefined && !THINKING_LEVELS.includes(s.thinkingOverride)) fail('Invalid thinking level.');
  return s;
}

module.exports = { validateSettings };
