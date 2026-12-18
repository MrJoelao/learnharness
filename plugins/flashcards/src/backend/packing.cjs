'use strict';
const path = require('node:path');
const { graphInstructions: instructions, graphPromptFor: promptFor } = require('../generation-prompts.cjs');
const { fail, requiredText } = require('./helpers.cjs');

const resultSchema = {
  type: 'object', additionalProperties: false, required: ['propositions'], properties: {
    propositions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['propositionId', 'cards'], properties: {
      propositionId: { type: 'string', minLength: 1 }, cards: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['question', 'answer'], properties: { question: { type: 'string', minLength: 1 }, answer: { type: 'string', minLength: 1 } } } },
    } } },
  },
};
const estimate = (input) => Math.ceil(Buffer.byteLength(instructions + JSON.stringify(resultSchema) + promptFor(input), 'utf8') / 3) + 256;

function checkCards(row, known) {
  const questions = new Set((known?.active ?? []).map(c => c.question.trim()));
  for (const card of row.cards) {
    requiredText(card.question, 'Question'); requiredText(card.answer, 'Answer');
    if (questions.has(card.question.trim())) fail(`Duplicate question for ${row.propositionId}; propose a distinct missing cue.`);
    questions.add(card.question.trim());
  }
}

function validateResult(result, context) {
  const input = context.input;
  if (!result || !Array.isArray(result.propositions)) fail('Return a propositions array.');
  const remaining = new Set(input.targets);
  for (const row of result.propositions) {
    if (!remaining.delete(row.propositionId)) fail(`Unknown or repeated target: ${row.propositionId}`);
    if (!Array.isArray(row.cards)) fail('Each target needs a cards array.');
    checkCards(row, input.cards.find(c => c.propositionId === row.propositionId));
  }
  if (remaining.size) fail(`Missing targets: ${[...remaining].join(', ')}`);
}

function sourceFor(graph, node) {
  const sourceId = node.provenance[0]?.chatId;
  if (!sourceId) fail(`No birth source is recorded for ${node.name}.`);
  const label = graph.sessions[sourceId] ?? (graph.fileSources[sourceId] ? path.basename(graph.fileSources[sourceId]) : sourceId);
  return { propositionId: node.id, sourceId, label, node };
}

function assemble(graph, nodes, state, selected) {
  const selectedSet = new Set(selected);
  const chains = graph.chains.filter(c => selectedSet.has(c.conclusion) || c.premises.some(id => selectedSet.has(id)));
  const needed = new Set([...selected, ...chains.flatMap(c => [...c.premises, c.conclusion])]);
  const propositions = [...needed].map(id => {
    const n = nodes.get(id); if (!n) fail(`Incomplete reasoning chain: ${id}`);
    return { id, name: n.name, statement: n.statement };
  });
  const sources = selected.map(id => sourceFor(graph, nodes.get(id)));
  const cards = selected.map(id => {
    const cues = state.propositions[id]?.cues ?? [];
    return { propositionId: id, active: cues.filter(c => !c.deleted).map(({ question, answer }) => ({ question, answer })) };
  });
  return { targets: selected, propositions, chains: chains.map(({ id, premises, conclusion }) => ({ id, premises, conclusion })), cards, sources };
}

function pack(graph, ids, state) {
  const nodes = new Map(graph.propositions.map(n => [n.id, n]));
  const targets = [...new Set(ids)];
  if (!targets.length) fail('Select at least one proposition.');
  for (const id of targets) if (!nodes.has(id)) fail(`Selected proposition is no longer in the graph: ${id}`);
  // Like core extraction, the chunk budget covers source material only.
  // Instructions, schema, chains and existing cards still count in estimate()
  // for full-request cost and model-context checks, but not for chunk grouping.
  const chunks = []; let current = [], currentTokens = 0;
  for (const id of targets) {
    const node = nodes.get(id), tokens = Math.ceil(`${node.name}\n${node.statement}`.length / 4);
    if (current.length && currentTokens + tokens > state.settings.chunkBudget) {
      chunks.push(assemble(graph, nodes, state, current)); current = []; currentTokens = 0;
    }
    // An indivisible over-budget target rides alone, as a core message does.
    current.push(id); currentTokens += tokens;
  }
  if (current.length) chunks.push(assemble(graph, nodes, state, current));
  return chunks;
}

module.exports = { instructions, promptFor, resultSchema, estimate, validateResult, pack };
