'use strict';
const fileGeneration = require('./file-generation.cjs');
const { instructions, resultSchema, estimate, validateResult, pack } = require('./backend/packing.cjs');
const { validateSettings } = require('./backend/settings.cjs');
const { createRuntime } = require('./backend/runtime.cjs');
const { createView } = require('./backend/view.cjs');
const { createBatches } = require('./backend/batches.cjs');
const { createLibrary } = require('./backend/library.cjs');
const { createGeneration } = require('./backend/generation.cjs');
const { createReview } = require('./backend/review.cjs');

function activate(ctx) {
  const rt = createRuntime(ctx);
  const views = createView(rt);
  try { rt.finishSourceCleanup(); } catch { /* expose pending cleanup in the view; retry on deletion or next activation */ }
  Object.assign(rt, createBatches(rt));
  ctx.cleanup(ctx.workers.register({ id: 'generate-cues-v1', instructions, resultSchema, validateResult }));
  ctx.cleanup(ctx.workers.register({ id: 'generate-file-facts-v1', instructions: fileGeneration.instructions, resultSchema: fileGeneration.resultSchema, validateResult: fileGeneration.validateResult }));
  rt.reconcile();
  createLibrary(rt, views);
  createGeneration(rt, views);
  createReview(rt, views);
  ctx.cleanup(() => { rt.status.disposed = true; for (const stop of rt.observers.values()) stop(); rt.observers.clear(); rt.preflights.clear(); rt.tickets.clear(); });
}
module.exports = { activate, pack, validateResult, estimate, instructions, resultSchema, validateSettings };
