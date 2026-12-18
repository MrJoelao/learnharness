'use strict';
const { randomUUID } = require('node:crypto');
const scheduler = require('../scheduler.cjs');
const { FAILED_STATUSES, TERMINAL_CHUNK_STATUSES, TERMINAL_TASK_STATUSES, deck, fileSource } = require('./helpers.cjs');

function finishBatch(s, b) {
  if (b.chunks.some(c => !TERMINAL_CHUNK_STATUSES.includes(c.status))) return;
  b.status = b.cancelRequested ? 'cancelled' : b.chunks.every(c => c.status === 'applied') ? 'completed' : b.chunks.every(c => c.status === 'interrupted') ? 'interrupted' : 'partial';
}

const newCue = card => ({ id: randomUUID(), question: card.question, answer: card.answer, latestRating: null });
const newProposition = fields => ({ ...fields, cues: [], schedule: scheduler.createSchedule(), firstReviewedAt: null, learningCueId: null, version: 0 });
const questionSet = cues => new Set(cues.map(c => c.question.trim()));

function addCues(p, cards) {
  const seen = questionSet(p.cues);
  let added = 0;
  for (const card of cards) if (!seen.has(card.question.trim())) {
    seen.add(card.question.trim()); p.cues.push(newCue(card)); p.version++; added++;
  }
  return added;
}

function applyFileFacts(s, b, task) {
  const source = fileSource(s, b.sourceId), destination = deck(s, source.deckId);
  let added = 0;
  for (const row of task.result.facts) {
    let p = Object.values(s.propositions).find(p => p.origin === 'file' && p.sourceId === source.id && p.statement.trim() === row.statement.trim());
    if (!p) {
      p = newProposition({ id: `file:${randomUUID()}`, origin: 'file', sourceId: source.id, name: row.name, statement: row.statement });
      s.propositions[p.id] = p; destination.propositionIds.push(p.id);
    }
    added += addCues(p, row.cards);
  }
  return added;
}

function deckForSource(s, source) {
  let destination = s.decks.find(d => d.sourceId === source.sourceId);
  if (!destination) { destination = { id: randomUUID(), name: source.label, sourceId: source.sourceId, newLimit: 20, propositionIds: [] }; s.decks.push(destination); }
  return destination;
}

function applyGraphRow(s, task, row) {
  const source = task.input.sources.find(x => x.propositionId === row.propositionId);
  let p = s.propositions[row.propositionId];
  const seen = questionSet(p?.cues ?? []);
  const additions = row.cards.filter(card => { const q = card.question.trim(); if (seen.has(q)) return false; seen.add(q); return true; });
  if (!p && additions.length) {
    const destination = deckForSource(s, source);
    p = newProposition({ id: row.propositionId, origin: 'graph', name: source.node.name, statement: source.node.statement, snapshot: source.node });
    s.propositions[p.id] = p; destination.propositionIds.push(p.id);
  }
  if (!p) return 0;
  for (const card of additions) { p.cues.push(newCue(card)); p.version++; }
  return additions.length;
}

const applyGraphCues = (s, task) => task.result.propositions.reduce((n, row) => n + applyGraphRow(s, task, row), 0);

function failedStatus(task) {
  return task.status === 'cancelled' ? 'cancelled' : task.status === 'interrupted' ? 'interrupted' : 'failed';
}

function settleChunk(s, batchId, chunkId, task) {
  const b = s.batches.find(b => b.id === batchId), c = b?.chunks.find(c => c.id === chunkId);
  if (!c || c.status === 'applied' || FAILED_STATUSES.includes(c.status)) return;
  if (b.cancelRequested) { c.status = 'cancelled'; finishBatch(s, b); return; }
  if (task.status !== 'succeeded') {
    c.status = failedStatus(task); c.error = `Worker did not return a result (${task.error?.code || task.status}). Check Background agents for details.`; finishBatch(s, b); return;
  }
  c.added = b.kind === 'file' ? applyFileFacts(s, b, task) : applyGraphCues(s, task);
  c.status = 'applied'; finishBatch(s, b);
}

function createBatches(rt) {
  const { ctx, store, observers, applicationErrors } = rt;

  function applyOutcome(batchId, chunkId, task) {
    if (rt.isStopped()) return;
    try {
      rt.change(s => settleChunk(s, batchId, chunkId, task), 'batch-changed');
      applicationErrors.delete(chunkId);
    } catch (error) { applicationErrors.set(chunkId, `Result could not be saved: ${error.message}`); rt.notify('batch-changed'); }
  }
  function watch(batchId, chunkId, taskId) {
    if (observers.has(taskId)) return;
    let last = '';
    const unsubscribe = ctx.workers.subscribe(taskId, task => {
      const current = `${task.status}:${task.turns}:${task.activity}`;
      if (current !== last) { last = current; rt.notify('batch-changed'); }
    });
    observers.set(taskId, unsubscribe);
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (rt.isStopped()) return;
      applyOutcome(batchId, chunkId, ctx.workers.get(taskId));
      observers.get(taskId)?.(); observers.delete(taskId);
    }).catch(error => { if (!rt.isStopped()) { applicationErrors.set(chunkId, error.message); rt.notify('batch-changed'); } });
  }
  function interruptMissing(b, c) {
    if (c.taskId && !b.cancelRequested) { applicationErrors.set(c.id, 'The worker record could not be read. No result has been assumed.'); return; }
    rt.change(s => { const batch = s.batches.find(x => x.id === b.id), chunk = batch.chunks.find(x => x.id === c.id); chunk.status = batch.cancelRequested ? 'cancelled' : 'interrupted'; finishBatch(s, batch); }, 'batch-changed');
  }
  function followTask(b, c, t) {
    if (!c.taskId) rt.change(s => { const chunk = s.batches.find(x => x.id === b.id).chunks.find(x => x.id === c.id); chunk.taskId = t.id; chunk.status = t.status; }, 'batch-changed');
    watch(b.id, c.id, t.id);
  }
  function reconcile() {
    rt.alive(); const tasks = ctx.workers.list();
    for (const b of store.get().batches) for (const c of b.chunks) {
      if (TERMINAL_CHUNK_STATUSES.includes(c.status)) continue;
      const t = tasks.find(t => t.requestId === c.requestId);
      if (!t) interruptMissing(b, c);
      else if (TERMINAL_TASK_STATUSES.includes(t.status)) applyOutcome(b.id, c.id, t);
      else followTask(b, c, t);
    }
  }
  return { finishBatch, watch, reconcile };
}

module.exports = { createBatches, finishBatch };
