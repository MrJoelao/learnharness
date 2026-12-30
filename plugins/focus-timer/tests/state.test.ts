import assert from "node:assert/strict";
import test from "node:test";
import { createFocusTimerStore, formatClock } from "../src/state.ts";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

test("formatClock formats MM:SS cleanly", () => {
  assert.equal(formatClock(1500), "25:00");
  assert.equal(formatClock(65), "01:05");
  assert.equal(formatClock(0), "00:00");
});

test("shared store preserves running countdown across reload via storage", () => {
  let clockMs = 1_700_000_000_000;
  const storage = memoryStorage();
  const storeA = createFocusTimerStore({ now: () => clockMs, storage, chime: () => {} });

  assert.equal(storeA.getSnapshot().remainingSeconds, 25 * 60);
  storeA.toggle();
  assert.equal(storeA.getSnapshot().running, true);

  clockMs += 90_000;
  assert.equal(storeA.getSnapshot().remainingSeconds, 23 * 60 + 30);

  // Simulate another mount / page navigation reading the same persisted state.
  const storeB = createFocusTimerStore({ now: () => clockMs, storage, chime: () => {} });
  assert.equal(storeB.getSnapshot().running, true);
  assert.equal(storeB.getSnapshot().remainingSeconds, 23 * 60 + 30);

  storeA.dispose();
  storeB.dispose();
});

test("preset switch, extend and reset update snapshot accurately", () => {
  const clockMs = 1_700_000_000_000;
  const storage = memoryStorage();
  const store = createFocusTimerStore({ now: () => clockMs, storage, chime: () => {} });

  store.selectPreset("short");
  assert.equal(store.getSnapshot().remainingSeconds, 5 * 60);

  store.extend(5 * 60);
  assert.equal(store.getSnapshot().remainingSeconds, 10 * 60);

  store.reset();
  assert.equal(store.getSnapshot().remainingSeconds, 5 * 60);

  store.cyclePreset();
  assert.equal(store.getSnapshot().preset, "long");
  store.dispose();
});
