'use strict';
const { randomUUID } = require('node:crypto');
const fileGeneration = require('../file-generation.cjs');
const { promptFor, estimate, pack } = require('./packing.cjs');
const { FAILED_STATUSES, TERMINAL_TASK_STATUSES, fail, fingerprint, activeBatch, requiredText, deck, fileSource } = require('./helpers.cjs');
const { finishBatch } = require('./batches.cjs');

const PLAN_TTL_MS = 600000;
const sameWorkError = () => fail('This request ID was already used for different work.');
const sumTokens = plans => plans.reduce((n, p) => n + p.tokens, 0);
const existingFile = (state, source) => ({ existingSourceId: source.id, ...(state.decks.some(d => d.id === source.deckId) ? { deckId: source.deckId } : {}), name: source.name });
const findBySource = (state, file) => Object.values(state.fileSources ?? {}).find(source => source.fingerprint === file.fingerprint);

// Old batch IDs cannot replay portions already accepted by a later retry.
function subtractRange(r, c) {
  if (c.end <= r.start || c.start >= r.end) return [r];
  return [r.start < c.start ? { start: r.start, end: c.start } : null, c.end < r.end ? { start: c.end, end: r.end } : null].filter(Boolean);
}
function retryRanges(state, batch) {
  let ranges = batch.chunks.filter(c => FAILED_STATUSES.includes(c.status)).map(({ start, end }) => ({ start, end }));
  for (const b of state.batches.filter(b => b.sourceId === batch.sourceId)) for (const c of b.chunks.filter(c => c.status === 'applied')) {
    ranges = ranges.flatMap(r => subtractRange(r, c));
  }
  if (!ranges.length) fail('No failed file chunks remain to retry.');
  return ranges;
}

function newBatch(plan, batchId, requestId, preflightId) {
  const isFile = plan.kind === 'file';
  return {
    id: batchId, kind: plan.kind ?? 'graph', requestId, preflightId, status: 'running', cancelRequested: false, createdAt: Date.now(),
    ...(isFile ? { sourceId: plan.sourceId, deckId: plan.deckId, name: plan.file.name } : {}),
    chunks: plan.plans.map(p => ({ id: randomUUID(), requestId: randomUUID(), ...(isFile ? { start: p.start, end: p.end } : { targetIds: p.input.targets }), status: 'pending', taskId: null, added: 0 })),
  };
}

function registerFileSource(s, plan, newSource) {
  s.fileSources ??= {};
  s.fileSources[plan.sourceId] ??= { id: plan.sourceId, name: plan.file.name, fingerprint: plan.file.fingerprint, deckId: plan.deckId, deckName: plan.file.name, newLimit: 20 };
  const source = fileSource(s, plan.sourceId);
  if (newSource) s.decks.push({ id: source.deckId, name: source.deckName, newLimit: source.newLimit, propositionIds: [] });
  else deck(s, source.deckId);
}

function createGeneration(rt, { view }) {
  const { ctx, store, preflights, register, change, applicationErrors } = rt;

  function rememberPlan(plan, state, resolved) {
    const id = randomUUID();
    preflights.set(id, { ...plan, revision: state.revision, settingsHash: fingerprint(state.settings), model: resolved.spec, createdAt: Date.now() });
    for (const [key, value] of preflights) if (Date.now() - value.createdAt > PLAN_TTL_MS) preflights.delete(key);
    return id;
  }
  function rememberFilePlan(file, resolved, state, source, ranges, retryOf) {
    const plans = fileGeneration.prepareFileChunks({ name: file.name, markdown: file.markdown, chunkBudget: state.settings.chunkBudget, entry: resolved.entry, ...(ranges ? { ranges } : {}) });
    const id = rememberPlan({ kind: 'file', file, sourceId: source?.id ?? randomUUID(), deckId: source?.deckId ?? randomUUID(), retryOf, plans }, state, resolved);
    return { id, kind: 'file', name: file.name, chunkCount: plans.length, estimatedTokens: sumTokens(plans), modelLabel: resolved.entry.name };
  }
  function graphPlans(chunks, entry) {
    return chunks.map(input => {
      const tokens = estimate(input);
      const maxTokens = Math.min(8192, entry.maxTokens ?? 8192, (entry.contextWindow ?? Infinity) - tokens - 256);
      if (maxTokens < 1024) fail('The selected model cannot fit this context and an output allowance. Reduce the chunk budget or choose another model.');
      return { input, prompt: promptFor(input), maxTokens, tokens };
    });
  }

  register('preflight', async ({ propositionIds }) => {
    if (!Array.isArray(propositionIds) || propositionIds.some(id => typeof id !== 'string')) fail('Select proposition IDs.');
    if (activeBatch(store.get())) fail('A generation batch is already active.');
    const resolved = await rt.resolveModel(store.get().settings);
    const state = store.get(), plans = graphPlans(pack(rt.graphNow(), propositionIds, state), resolved.entry);
    const id = rememberPlan({ kind: 'graph', plans }, state, resolved);
    return { id, chunkCount: plans.length, propositionCount: new Set(propositionIds).size, estimatedTokens: sumTokens(plans), modelLabel: resolved.entry.name };
  });
  register('preflight-file', async input => {
    const file = fileGeneration.validateFileInput(input), state = store.get();
    const previous = findBySource(state, file);
    if (previous) return existingFile(state, previous);
    if (activeBatch(state)) fail('A generation batch is already active.');
    const resolved = await rt.resolveModel(state.settings);
    const latest = store.get(), concurrent = findBySource(latest, file);
    if (concurrent) return existingFile(latest, concurrent);
    if (activeBatch(latest)) fail('A generation batch is already active.');
    return rememberFilePlan(file, resolved, latest);
  });
  register('open-file-deck', ({ sourceId }) => {
    const source = fileSource(store.get(), sourceId);
    deck(store.get(), source.deckId);
    return { state: view(), deckId: source.deckId };
  });
  register('preflight-file-retry', async ({ batchId }) => {
    const state = store.get(), batch = state.batches.find(b => b.id === batchId);
    if (!batch || batch.kind !== 'file') fail('File generation batch not found.');
    if (activeBatch(state)) fail('A generation batch is already active.');
    const ranges = retryRanges(state, batch);
    const source = fileSource(state, batch.sourceId), file = fileGeneration.validateFileInput({ name: source.name, markdown: store.readSource(source.id) });
    if (file.fingerprint !== source.fingerprint) fail('The saved file source changed. Retry was not started.');
    const resolved = await rt.resolveModel(state.settings);
    return rememberFilePlan(file, resolved, state, source, ranges, batch.id);
  });

  function checkPlanCurrent(plan, resolved) {
    const state = store.get();
    if (plan.revision !== state.revision || plan.settingsHash !== fingerprint(state.settings) || fingerprint(plan.model) !== fingerprint(resolved.spec)) fail('The library or model changed. Run preflight again.');
    if (plan.kind === 'file') {
      const checked = fileGeneration.validateFileInput(plan.file);
      if (checked.fingerprint !== plan.file.fingerprint) fail('The file changed. Run preflight again.');
      if (plan.retryOf) fileSource(state, plan.sourceId);
      return;
    }
    const live = new Set(rt.graphNow().propositions.map(n => n.id));
    if (plan.plans.some(p => p.input.targets.some(id => !live.has(id)))) fail('Selected knowledge changed. Run preflight again.');
  }
  function commitBatch(plan, batchId, requestId, preflightId) {
    const newSource = plan.kind === 'file' && !Object.hasOwn(store.get().fileSources ?? {}, plan.sourceId);
    if (newSource) store.writeSource(plan.sourceId, plan.file.markdown);
    try {
      change(s => {
        if (activeBatch(s)) fail('A generation batch is already active.');
        if (plan.kind === 'file') registerFileSource(s, plan, newSource);
        s.batches.push(newBatch(plan, batchId, requestId, preflightId));
      }, 'batch-changed');
    } catch (error) { if (newSource && !Object.hasOwn(store.get().fileSources ?? {}, plan.sourceId)) store.removeSource(plan.sourceId); throw error; }
  }
  function failChunk(batchId, chunk, error) {
    // If acceptance happened, the durable request ID is enough to recover it.
    const accepted = ctx.workers.list().find(t => t.requestId === chunk.requestId);
    if (accepted) { rt.watch(batchId, chunk.id, accepted.id); applicationErrors.set(chunk.id, error.message); return; }
    try { change(s => { const b = s.batches.find(b => b.id === batchId), c = b.chunks.find(c => c.id === chunk.id); c.status = 'failed'; c.error = error.message; finishBatch(s, b); }, 'batch-changed'); } catch (failure) { applicationErrors.set(chunk.id, failure.message); }
  }
  function dispatchChunk(plan, batchId, chunk, index) {
    if (rt.isStopped()) return;
    try {
      if (store.get().batches.find(b => b.id === batchId).cancelRequested) return;
      const p = plan.plans[index];
      const task = ctx.workers.start(plan.kind === 'file' ? 'generate-file-facts-v1' : 'generate-cues-v1', { requestId: chunk.requestId, input: plan.kind === 'file' ? { ...p.input, sourceId: plan.sourceId } : p.input, prompt: p.prompt, model: plan.model, purpose: 'user', options: { maxTokens: p.maxTokens, timeoutMs: 120000, maxRetries: 0 } });
      change(s => { const c = s.batches.find(b => b.id === batchId).chunks.find(c => c.id === chunk.id); c.taskId = task.id; c.status = 'queued'; }, 'batch-changed');
      rt.watch(batchId, chunk.id, task.id);
    } catch (error) { failChunk(batchId, chunk, error); }
  }
  function priorBatch(requestId, preflightId) {
    const batch = store.get().batches.find(b => b.requestId === requestId);
    if (batch && batch.preflightId !== preflightId) sameWorkError();
    return batch;
  }

  register('start-generation', async ({ preflightId, requestId }) => {
    requiredText(requestId, 'Request ID');
    if (priorBatch(requestId, preflightId)) return view();
    const plan = preflights.get(preflightId) ?? fail('The generation plan expired. Run preflight again.');
    const resolved = await rt.resolveModel(store.get().settings);
    if (priorBatch(requestId, preflightId)) return view();
    checkPlanCurrent(plan, resolved);
    const batchId = randomUUID();
    commitBatch(plan, batchId, requestId, preflightId);
    preflights.delete(preflightId);
    // Dispatch is backend-owned; navigation cannot stop accepted work.
    queueMicrotask(() => store.get().batches.find(b => b.id === batchId).chunks.forEach((chunk, index) => dispatchChunk(plan, batchId, chunk, index)));
    return view();
  });
  register('cancel-generation', ({ batchId }) => {
    const b = store.get().batches.find(b => b.id === batchId) ?? fail('Batch not found.');
    change(s => { const current = s.batches.find(x => x.id === b.id); current.cancelRequested = true; current.status = 'cancelling'; for (const c of current.chunks) if (c.status === 'pending') c.status = 'cancelled'; finishBatch(s, current); }, 'batch-changed');
    for (const c of b.chunks) { const t = ctx.workers.list().find(t => t.requestId === c.requestId); if (t && !TERMINAL_TASK_STATUSES.includes(t.status)) ctx.workers.cancel(t.id); }
    rt.reconcile(); return view();
  });
  register('resume-results', () => { rt.reconcile(); return view(); });
}

module.exports = { createGeneration };
