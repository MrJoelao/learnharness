'use strict';
const { randomUUID } = require('node:crypto');
const scheduler = require('../scheduler.cjs');
const { validateSettings } = require('./settings.cjs');
const { fail, fingerprint, activeBatch, memberships, isLocal, requiredText, prop, deck } = require('./helpers.cjs');

function selectionIds(input, key) {
  const values = input[key] === undefined ? [] : input[key];
  if (!Array.isArray(values) || values.some(id => typeof id !== 'string' || !id.trim())) fail(`Invalid ${key} deletion selection.`);
  return [...new Set(values)].sort();
}

function deletionScope(input) {
  const scope = { deckIds: selectionIds(input, 'deckIds'), propositionIds: selectionIds(input, 'propositionIds'), cueIds: selectionIds(input, 'cueIds'), deleteEmptyDecks: input.deleteEmptyDecks, revision: input.revision };
  if (typeof scope.deleteEmptyDecks !== 'boolean' || !Number.isSafeInteger(scope.revision)) fail('Invalid deletion options.');
  if (!scope.deckIds.length && !scope.propositionIds.length && !scope.cueIds.length) fail('Select content to delete.');
  return scope;
}

function removeProposition(s, id) {
  delete s.propositions[id];
  for (const d of s.decks) d.propositionIds = d.propositionIds.filter(pid => pid !== id);
}

function trimProposition(s, id, whole, cueIds, affectedDecks) {
  const p = prop(s, id);
  for (const deckId of memberships(s, id)) affectedDecks.add(deckId);
  p.cues = whole.has(id) ? [] : p.cues.filter(c => !cueIds.has(c.id));
  if (!p.cues.length) return removeProposition(s, id);
  if (!p.cues.some(c => c.id === p.learningCueId)) p.learningCueId = null;
  p.version++;
}

function queueSourceRemovals(s, affectedDecks, scope) {
  for (const source of Object.values(s.fileSources ?? {})) if (!s.decks.some(d => d.id === source.deckId)) {
    // Only decks removed by this action own the sources being cleaned up.
    if (!affectedDecks.has(source.deckId) || !scope.deleteEmptyDecks) continue;
    delete s.fileSources[source.id];
    s.pendingSourceRemovals ??= [];
    if (!s.pendingSourceRemovals.includes(source.id)) s.pendingSourceRemovals.push(source.id);
  }
}

function applyDeletion(s, scope, requestId, hash) {
  if (activeBatch(s)) fail('Wait for generation to finish or cancel it before deleting content.');
  if (s.revision !== scope.revision) fail('The library changed. Reload and confirm the deletion again.');
  const whole = new Set(scope.propositionIds), cueIds = new Set(scope.cueIds), affectedDecks = new Set(scope.deckIds);
  for (const id of scope.deckIds) for (const pid of deck(s, id).propositionIds) whole.add(pid);
  for (const id of whole) prop(s, id);
  const owners = new Map(Object.values(s.propositions).flatMap(p => p.cues.map(c => [c.id, p.id])));
  for (const id of cueIds) if (!owners.has(id)) fail('Selected card no longer exists.');
  const affected = new Set([...whole, ...[...cueIds].map(id => owners.get(id))]);
  for (const id of affected) trimProposition(s, id, whole, cueIds, affectedDecks);
  if (scope.deleteEmptyDecks) s.decks = s.decks.filter(d => !affectedDecks.has(d.id) || d.propositionIds.length);
  queueSourceRemovals(s, affectedDecks, scope);
  s.deletionReceipts ??= []; s.deletionReceipts.push({ requestId, hash });
}

function applyMemberships(s, p, selected) {
  for (const d of s.decks) {
    d.propositionIds = d.propositionIds.filter(id => id !== p.id || selected.has(d.id));
    if (selected.has(d.id) && !d.propositionIds.includes(p.id)) d.propositionIds.push(p.id);
  }
}

function reorderList(s, kind, { deckId, propositionId }) {
  if (kind === 'deck') return s.decks;
  if (kind === 'proposition') return deck(s, deckId).propositionIds;
  if (kind === 'cue') return prop(s, propositionId).cues;
  return fail('Invalid order kind.');
}

const orderable = (kind, live) => x => kind === 'cue' ? !x.deleted : kind === 'proposition' ? live.has(x) : true;

function swapNeighbor(list, positions, id, direction) {
  const index = positions.findIndex(i => (typeof list[i] === 'string' ? list[i] : list[i].id) === id);
  if (index < 0) fail('Item not found.');
  const other = index + direction;
  if (other >= 0 && other < positions.length) { const a = positions[index], b = positions[other]; [list[a], list[b]] = [list[b], list[a]]; }
}

function saveDeckPatch(s, patch) {
  const d = deck(s, patch.id);
  if (Object.hasOwn(patch, 'name')) d.name = requiredText(patch.name, 'Deck name').trim();
  if (Object.hasOwn(patch, 'newLimit')) { if (!Number.isSafeInteger(patch.newLimit) || patch.newLimit < 0) fail('Daily limit must be a nonnegative safe whole number.'); d.newLimit = patch.newLimit; }
  for (const source of Object.values(s.fileSources ?? {})) if (source.deckId === d.id) { source.deckName = d.name; source.newLimit = d.newLimit; }
}

function createLibrary(rt, { view, liveIds }) {
  const { store, change, register } = rt;

  function manualDestination(input, newTarget) {
    return newTarget
      ? { deckId: requiredText(input.deckId, 'Deck ID'), name: requiredText(input.name, 'Name').trim() }
      : { propositionId: requiredText(input.propositionId, 'Target ID') };
  }
  function manualTarget(s, destination, newTarget) {
    if (newTarget) {
      const d = deck(s, destination.deckId);
      const p = { id: `manual:${randomUUID()}`, origin: 'manual', name: destination.name, statement: '', cues: [], schedule: scheduler.createSchedule(), firstReviewedAt: null, learningCueId: null, version: 0 };
      s.propositions[p.id] = p; d.propositionIds.push(p.id);
      return p;
    }
    const p = prop(s, destination.propositionId);
    if (!isLocal(p) && !rt.graphNow().propositions.some(node => node.id === p.id)) fail('The target is no longer in the graph.');
    return p;
  }
  function createManualCard(input, newTarget) {
    const requestId = requiredText(input.requestId, 'Request ID');
    const question = requiredText(input.question, 'Question'), answer = requiredText(input.answer, 'Answer');
    const destination = manualDestination(input, newTarget);
    const hash = fingerprint({ kind: newTarget ? 'create-card' : 'create-cue', ...destination, question, answer });
    const prior = store.get().creationReceipts?.find(r => r.requestId === requestId);
    if (prior) {
      if (prior.hash !== hash) fail('This request ID was already used for different work.');
      return { state: view(), propositionId: prior.propositionId, cueId: prior.cueId };
    }
    const created = change(s => {
      const p = manualTarget(s, destination, newTarget);
      const cue = { id: randomUUID(), question, answer, latestRating: null };
      p.cues.push(cue); p.version++;
      s.creationReceipts ??= [];
      s.creationReceipts.push({ requestId, hash, propositionId: p.id, cueId: cue.id });
      return { propositionId: p.id, cueId: cue.id };
    });
    return { state: view(), ...created };
  }
  function deleteContent(input) {
    const requestId = requiredText(input.requestId, 'Request ID');
    const scope = deletionScope(input);
    const hash = fingerprint(scope), prior = store.get().deletionReceipts?.find(r => r.requestId === requestId);
    if (prior) {
      if (prior.hash !== hash) fail('This request ID was already used for different work.');
      rt.finishSourceCleanup(); return view();
    }
    change(s => applyDeletion(s, scope, requestId, hash));
    rt.finishSourceCleanup(); return view();
  }

  register('get-state', view);
  register('get-catalog', () => rt.ctx.inference.catalog());
  register('save-settings', patch => { change(s => { s.settings = validateSettings(patch, s.settings); }); return view(); });
  register('create-deck', ({ name }) => { change(s => s.decks.push({ id: randomUUID(), name: requiredText(name, 'Deck name').trim(), newLimit: 20, propositionIds: [] })); return view(); });
  register('create-card', input => createManualCard(input, true));
  register('create-cue', input => createManualCard(input, false));
  register('save-deck', patch => { change(s => saveDeckPatch(s, patch)); return view(); });
  register('delete-content', deleteContent);
  register('delete-deck', ({ id, replacementDeckId }) => {
    if (replacementDeckId !== undefined) fail('Replacement decks are no longer used. Reload Flashcards.');
    return deleteContent({ deckIds: [id], deleteEmptyDecks: true, revision: store.get().revision, requestId: randomUUID() });
  });
  register('set-memberships', ({ propositionId, deckIds }) => {
    change(s => {
      if (!Array.isArray(deckIds) || !deckIds.length || deckIds.some(id => typeof id !== 'string')) fail('Keep at least one deck membership.');
      const selected = new Set(deckIds); for (const id of selected) deck(s, id);
      const p = prop(s, propositionId);
      applyMemberships(s, p, selected);
      p.version++;
    }); return view();
  });
  register('save-cue', ({ propositionId, cueId, question, answer, version }) => {
    requiredText(question, 'Question'); requiredText(answer, 'Answer');
    change(s => { const p = prop(s, propositionId); if (p.version !== version) fail('This card changed elsewhere. Reload before saving.'); const c = p.cues.find(c => c.id === cueId && !c.deleted) ?? fail('Card not found.'); c.question = question; c.answer = answer; p.version++; }); return view();
  });
  register('delete-cue', ({ propositionId, cueId, version }) => {
    const p = prop(store.get(), propositionId);
    if (p.version !== version) fail('This card changed elsewhere. Reload before deleting.');
    if (!p.cues.some(c => c.id === cueId)) fail('Card not found.');
    return deleteContent({ cueIds: [cueId], deleteEmptyDecks: true, revision: store.get().revision, requestId: randomUUID() });
  });
  register('reorder', ({ kind, id, deckId, propositionId, direction }) => {
    if (![-1, 1].includes(direction)) fail('Invalid order direction.');
    const live = kind === 'proposition' ? liveIds(store.get()) : null;
    change(s => {
      const list = reorderList(s, kind, { deckId, propositionId });
      const positions = list.flatMap((x, i) => orderable(kind, live)(x) ? [i] : []);
      swapNeighbor(list, positions, id, direction);
    }); return view();
  });
}

module.exports = { createLibrary };
