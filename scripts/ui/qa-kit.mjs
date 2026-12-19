// Stable surface of the host's QA tooling for external consumers (the plugin harness). Contract: docs/qa-kit.md.
// Import this file by absolute path and check QA_KIT_VERSION; everything not re-exported here is internal.
// Additive only: the old module paths keep working.

/** Bumped on every breaking change of anything exported below (an export removed or renamed, a signature or a returned shape changed). */
export const QA_KIT_VERSION = 1;

export { isolatedEnv, AMBIENT_SECRET_ENV } from "../isolated-env.mjs";
export { startInstance, restartInstance, stopInstance, readLock, lockPath, releaseLock, isPidAlive, isLockOwnerAlive, sweepStaleScratches } from "./instance.mjs";
export { DEFAULT_SCENARIO, loadScenario, loadAllScenarios, scenarioNames } from "./scenario-registry.mjs";
export { resolveChrome, needsNoSandbox } from "./chrome.mjs";
export { findChrome } from "../isolated-env.mjs";
export { runAgentBrowser, closeAgentBrowserSession, checkBrowserArgs, sessionName, buildAgentEnv } from "./agent-browser.mjs";
export { assertAllowedTarget, assertLoopbackUrl, assertQaInstance } from "./target-guard.mjs";
export { collectPageIssues, findInAppErrors, describeInAppError, IN_APP_ERROR_TEXT, KNOWN_NOISE } from "./check.mjs";
export { runAxe } from "./axe.mjs";
export { writeEvidence, redact, EVIDENCE_SCHEMA_VERSION } from "./evidence.mjs";
export { captureStable, prepareStablePage, compareToBaseline, visualFailed, visualEvidence, platformKey, baselineStem } from "./visual.mjs";
export { runLayoutChecks, findHorizontalOverflow, findClippedText, findOverlappingControls, findUnreachableControls, layoutKey, LAYOUT_KINDS } from "./layout-checks.mjs";
