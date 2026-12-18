'use strict';
const { randomUUID } = require('node:crypto');
const scheduler = require('../scheduler.cjs');
const { fail, memberships, isLocal, isLearning, reviewConfiguration, requiredText, prop, deck } = require('./helpers.cjs');

const notStrings = v => !Array.isArray(v) || v.some(id => typeof id !== 'string');

function scopeIds(s, scope) {
  if (scope.deckIds !== undefined && (!Array.isArray(scope.deckIds) || scope.deckIds.some(id => !s.decks.some(d => d.id === id)))) fail('Selected deck no longer exists.');
  if (scope.propositionIds !== undefined && !Array.isArray(scope.propositionIds)) fail('Invalid review selection.');
  if (scope.cueIds !== undefined && notStrings(scope.cueIds)) fail('Invalid cue selection: use an array of cue IDs.');
  const ds = scope.deckIds ? s.decks.filter(d => scope.deckIds.includes(d.id)) : s.decks;
  let ids = [...new Set(ds.flatMap(d => d.propositionIds))];
  if (scope.propositionIds) ids = ids.filter(id => scope.propositionIds.includes(id));
  return { decks: ds, ids };
}

function reviewCues(p, scope) {
  const active = p.cues.filter(c => !c.deleted);
  if (scope.cueIds === undefined) return active;
  const pinned = isLearning(p) && active.find(c => c.id === p.learningCueId);
  // Do not switch away from an active learning cue just because it is unselected.
  if (pinned && !scope.cueIds.includes(pinned.id)) return [];
  return active.filter(c => scope.cueIds.includes(c.id));
}

const learningFirst = p => isLearning(p) ? 0 : 1;

function pickProposition(selection, candidates, ready, used) {
  if (ready[0]) return { p: ready[0], admittingDeckId: null };
  for (const d of selection.decks) {
    if (used[d.id] >= d.newLimit) continue;
    const p = candidates.find(p => p.schedule.state === 0 && d.propositionIds.includes(p.id));
    if (p) return { p, admittingDeckId: d.id };
  }
  return { p: undefined, admittingDeckId: null };
}

// Count introductions in the same deterministic admission order without
// consuming allowances, changing schedules, or making additional cue choices.
function countRemaining(s, selection, candidates, used, readyCount) {
  let remaining = readyCount;
  const simulated = { ...used }, introduced = new Set();
  for (const d of selection.decks) for (const candidate of candidates) {
    if (simulated[d.id] >= d.newLimit) break;
    if (candidate.schedule.state !== 0 || introduced.has(candidate.id) || !d.propositionIds.includes(candidate.id)) continue;
    introduced.add(candidate.id); remaining++;
    for (const id of memberships(s, candidate.id)) simulated[id]++;
  }
  return remaining;
}

function createReview(rt, { view, liveIds, counts }) {
  const { store, tickets, register, change } = rt;

  function checkAdmission(s, p, t, now) {
    if (p.schedule.state === 0) { const d = deck(s, t.admittingDeckId); if (counts(s, now)[d.id] >= d.newLimit) fail('The new-proposition limit has been reached for this deck.'); }
    else if (!scheduler.isDue(p.schedule, now, s.settings.dayStart)) fail('This proposition is not due.');
  }
  function validTicket(id, mustReveal = false, now = Date.now()) {
    const t = tickets.get(id) ?? fail('This review expired. Load the next card.');
    const s = store.get(), p = prop(s, t.propositionId);
    if (p.version !== t.version || reviewConfiguration(s.settings) !== t.settingsHash || scheduler.studyDay(now, s.settings.dayStart) !== t.day) fail('This review changed elsewhere. Load the next card.');
    if (!isLocal(p) && !rt.graphNow().propositions.some(n => n.id === p.id)) fail('The proposition is no longer in the graph.');
    if (!scopeIds(s, t.scope).ids.includes(p.id)) fail('The review selection changed. Load the next card.');
    const c = reviewCues(p, t.scope).find(c => c.id === t.cueId) ?? fail('This card is no longer available in the review selection.');
    if (mustReveal && !t.revealed) fail('Reveal the answer before rating.');
    checkAdmission(s, p, t, now);
    return { t, p, c, s };
  }
  function nextReview(scope) {
    const s = store.get(), live = liveIds(s), now = Date.now();
    const selection = scopeIds(s, scope), used = counts(s, now);
    const candidates = selection.ids.map(id => s.propositions[id]).filter(p => p && live.has(p.id) && reviewCues(p, scope).length);
    const ready = candidates.filter(p => p.schedule.state !== 0 && scheduler.isDue(p.schedule, now, s.settings.dayStart));
    ready.sort((a, b) => learningFirst(a) - learningFirst(b) || a.schedule.due - b.schedule.due);
    const { p, admittingDeckId } = pickProposition(selection, candidates, ready, used);
    if (!p) {
      const future = candidates.filter(p => isLearning(p) && p.schedule.due > now).map(p => p.schedule.due);
      return { ticket: null, ...(future.length ? { nextDue: Math.min(...future) } : {}), remaining: 0 };
    }
    const remaining = countRemaining(s, selection, candidates, used, ready.length);
    const active = reviewCues(p, scope);
    const chosen = (isLearning(p) && active.find(c => c.id === p.learningCueId)) || scheduler.chooseCue(active);
    const id = randomUUID();
    tickets.set(id, { id, propositionId: p.id, cueId: chosen.id, version: p.version, settingsHash: reviewConfiguration(s.settings), day: scheduler.studyDay(now, s.settings.dayStart), scope: structuredClone(scope), admittingDeckId, revealed: false });
    return { ticket: { id, propositionId: p.id, cueId: chosen.id, question: chosen.question, propositionName: p.name }, remaining };
  }
  function applyRating(s, t, requestId, rating, now) {
    const p = prop(s, t.propositionId), c = p.cues.find(c => c.id === t.cueId);
    const before = p.schedule, introduced = p.firstReviewedAt == null;
    p.schedule = scheduler.rate(before, rating, now, s.settings);
    p.learningCueId = isLearning(p) ? c.id : null;
    p.firstReviewedAt ??= now; c.latestRating = rating; c.lastReviewedAt = now; p.version++;
    s.reviews.push({ id: randomUUID(), requestId, ticketId: t.id, propositionId: p.id, cueId: c.id, rating, at: now, before, after: p.schedule, introduced, deckIds: introduced ? memberships(s, p.id) : [], settings: structuredClone(s.settings) });
  }

  register('next-review', nextReview);
  register('reveal-review', ({ ticketId }) => {
    const now = Date.now();
    const { t, p, c, s } = validTicket(ticketId, false, now); t.revealed = true;
    const previews = scheduler.preview(p.schedule, now, s.settings);
    return { answer: c.answer, intervals: Object.fromEntries([1, 2, 3, 4].map(r => [r, previews[r].state === 2 ? previews[r].scheduled_days * 86400000 : previews[r].due - now])) };
  });
  register('rate-review', ({ ticketId, rating, requestId }) => {
    requiredText(requestId, 'Request ID');
    const previous = store.get().reviews.find(r => r.requestId === requestId);
    if (previous) { if (previous.ticketId !== ticketId || previous.rating !== rating) fail('This request ID was already used for different work.'); return { ok: true }; }
    if (![1, 2, 3, 4].includes(rating)) fail('Invalid rating.');
    const now = Date.now(), { t } = validTicket(ticketId, true, now);
    change(s => applyRating(s, t, requestId, rating, now));
    tickets.delete(ticketId); return { ok: true };
  });
}

module.exports = { createReview };
