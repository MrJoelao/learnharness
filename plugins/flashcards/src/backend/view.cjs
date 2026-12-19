'use strict';
const scheduler = require('../scheduler.cjs');
const { statistics } = require('../statistics.cjs');
const { TERMINAL_CHUNK_STATUSES, FAILED_STATUSES, isLocal, memberships } = require('./helpers.cjs');

function createView(rt) {
  const { ctx, store, applicationErrors } = rt;

  function liveIds(s) { return new Set([...rt.graphNow().propositions.map(p => p.id), ...Object.values(s.propositions).filter(isLocal).map(p => p.id)]); }
  function counts(s, now) {
    const { start, end } = scheduler.dayBounds(now, s.settings.dayStart);
    const result = Object.fromEntries(s.decks.map(d => [d.id, 0]));
    for (const review of s.reviews) if (review.introduced && review.at >= start && review.at < end) for (const id of review.deckIds) if (id in result) result[id]++;
    return result;
  }
  const isDue = (p, now, dayStart) => p.cues.some(c => !c.deleted) && p.schedule.state !== 0 && scheduler.isDue(p.schedule, now, dayStart);
  function chunkView(c) {
    if (applicationErrors.has(c.id)) return { ...c, error: applicationErrors.get(c.id) };
    if (['queued', 'running'].includes(c.status) && c.taskId) {
      try { const t = ctx.workers.get(c.taskId); return { ...c, status: t.status === 'succeeded' ? 'saving' : t.status }; } catch { /* keep durable application status */ }
    }
    return c;
  }
  function batchView(b) {
    if (!b) return null;
    const failedChunks = b.chunks.filter(c => FAILED_STATUSES.includes(c.status));
    return {
      ...b, kind: b.kind ?? 'graph', chunks: b.chunks.map(chunkView),
      added: b.chunks.reduce((n, c) => n + (c.added || 0), 0), completed: b.chunks.filter(c => TERMINAL_CHUNK_STATUSES.includes(c.status)).length, total: b.chunks.length,
      failedTargetIds: failedChunks.flatMap(c => c.targetIds ?? []),
      ...(b.kind === 'file' ? { failedChunkIds: failedChunks.map(c => c.id) } : {}),
      error: b.chunks.map(c => applicationErrors.get(c.id)).find(Boolean),
    };
  }
  function view() {
    rt.alive(); const s = store.get(), live = liveIds(s), now = Date.now();
    const newCounts = counts(s, now);
    const propositions = Object.values(s.propositions).map(p => ({ ...p, memberships: memberships(s, p.id), archived: !live.has(p.id) }));
    const decks = s.decks.map(d => ({ ...d, newToday: newCounts[d.id], due: propositions.filter(p => !p.archived && d.propositionIds.includes(p.id) && isDue(p, now, s.settings.dayStart)).length }));
    const { sourceCleanupError } = rt.status;
    return { revision: s.revision, settings: s.settings, decks, propositions, batch: batchView(s.batches.at(-1)), statistics: statistics(s, live, now), ...(sourceCleanupError ? { cleanupError: sourceCleanupError } : {}) };
  }
  return { liveIds, counts, view };
}

module.exports = { createView };
