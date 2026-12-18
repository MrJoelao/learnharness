'use strict';
const { openStore } = require('../store.cjs');
const { fail } = require('./helpers.cjs');

function createRuntime(ctx) {
  if (!ctx.workers?.register || !ctx.learning?.graph) fail('This app build does not provide the plugin capabilities required by Flashcards.');
  const store = openStore(ctx.dataDirectory);
  const rt = {
    ctx, store,
    preflights: new Map(), tickets: new Map(), observers: new Map(), applicationErrors: new Map(),
    status: { disposed: false, sourceCleanupError: null },
  };
  rt.isStopped = () => rt.status.disposed || ctx.signal.aborted;
  rt.alive = () => { if (rt.isStopped()) fail('Flashcards is disabled.'); };
  rt.notify = (topic = 'changed') => { if (!rt.isStopped()) ctx.events.emit(topic); };
  rt.change = (update, topic) => { rt.alive(); const result = store.change(update); rt.notify(topic); return result; };
  // Commit metadata removal first; a durable queue makes file cleanup retryable
  // after unlink/save failures without resurrecting decks or source records.
  rt.finishSourceCleanup = () => {
    const pending = store.get().pendingSourceRemovals ?? [];
    if (!pending.length) { rt.status.sourceCleanupError = null; return; }
    try {
      for (const id of pending) store.removeSource(id);
      rt.change(s => { delete s.pendingSourceRemovals; });
      rt.status.sourceCleanupError = null;
    } catch (error) {
      rt.status.sourceCleanupError = `Content was deleted, but saved-file cleanup is pending: ${error.message}. Retry deletion or reload Flashcards to finish cleanup.`;
      throw new Error(rt.status.sourceCleanupError);
    }
  };
  rt.graphNow = () => { const g = ctx.learning.graph(); if (!Array.isArray(g.propositions) || !Array.isArray(g.chains)) fail('Could not read the knowledge graph.'); return g; };
  rt.resolveModel = async (settings) => {
    const catalog = await ctx.inference.catalog(); rt.alive();
    const pin = settings.modelOverride ? { model: settings.modelOverride } : catalog.slots?.cheap;
    if (!pin?.model) fail('Configure the cheap model slot or choose a Flashcards model override.');
    const entry = catalog.models.find(m => m.provider === pin.model.provider && m.id === pin.model.id);
    if (!entry) fail('The selected model is unavailable. Choose a configured model.');
    const thinkingLevel = settings.thinkingOverride ?? pin.thinkingLevel;
    if (thinkingLevel && !entry.supportedLevels.includes(thinkingLevel)) fail('The selected thinking level is not supported by this model.');
    return { spec: { ...pin.model, ...(thinkingLevel ? { thinkingLevel } : {}) }, entry };
  };
  rt.register = (name, handler) => ctx.handle(name, (input = {}) => {
    rt.alive();
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid operation input.');
    return handler(input);
  });
  return rt;
}

module.exports = { createRuntime };
