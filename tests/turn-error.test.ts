import assert from "node:assert/strict";
import test from "node:test";
import { classifyTurnError, isAntigravityQuotaNotice, sanitizeDiagnostic, type TurnErrorInput } from "../src/core/turn-error.ts";

const input = (message: string, extra: Partial<TurnErrorInput> = {}): TurnErrorInput => ({
	message, provider: "anthropic", model: "claude-x", retryable: true, hasAlternativeModel: true, ...extra,
});

test("auth: invalid key points to Providers, never Retry", () => {
	const view = classifyTurnError(input('401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_0123456"}'));
	assert.equal(view.kind, "auth");
	assert.equal(view.message, "Anthropic rejected your API key.");
	assert.deepEqual(view.actions, ["openProviders"]);
});

test("auth: an expired account connection uses the account wording", () => {
	const view = classifyTurnError(input("ChatGPT authorization could not be refreshed. Retry or reconnect in Providers.", { provider: "chatgpt" }));
	assert.equal(view.kind, "auth");
	assert.equal(view.message, "ChatGPT couldn't verify your account connection.");
});

test("rate limit: Retry only; without retry the message asks for a new message", () => {
	const view = classifyTurnError(input("rate_limit: Too many requests (scripted)"));
	assert.equal(view.kind, "rateLimit");
	assert.equal(view.message, "Anthropic is receiving too many requests. Wait a moment and try again.");
	assert.deepEqual(view.actions, ["retry"]);
	const after = classifyTurnError(input("429 Too many requests", { retryable: false }));
	assert.equal(after.message, "Anthropic is receiving too many requests. Wait a moment and try again. Send a new message to continue.");
	assert.deepEqual(after.actions, []);
});

test("quota: Switch model, then Retry; Providers when no alternative", () => {
	const view = classifyTurnError(input("You exceeded your current quota"));
	assert.equal(view.kind, "quota");
	assert.equal(view.message, "You've reached your usage limit with Anthropic.");
	assert.deepEqual(view.actions, ["switchModel", "retry"]);
	assert.deepEqual(classifyTurnError(input("quota exceeded", { hasAlternativeModel: false, retryable: false })).actions, ["openProviders"]);
});

test("network: connection failures retry", () => {
	const view = classifyTurnError(input("fetch failed: ECONNRESET"));
	assert.equal(view.kind, "network");
	assert.equal(view.message, "Couldn't reach the AI provider. Check your connection and try again.");
	assert.deepEqual(view.actions, ["retry"]);
});

test("other: generic copy, with and without Retry", () => {
	assert.equal(classifyTurnError(input("boom")).message, "The reply couldn't finish. Try again.");
	const after = classifyTurnError(input("boom", { retryable: false }));
	assert.equal(after.message, "The reply couldn't finish. Send a new message to continue.");
	assert.deepEqual(after.actions, []);
});

test("unknown provider falls back to Your provider", () => {
	assert.equal(classifyTurnError(input("429", { provider: undefined })).message, "Your provider is receiving too many requests. Wait a moment and try again.");
});

test("details carry provider, model, status, request id and reset, and no secrets or stacks", () => {
	const view = classifyTurnError(input("status 429 request_id: req_abc12345 Authorization: Bearer sk-live-secretsecret1234\n    at Object.fn (/app/x.js:1:1)\nResets in 3h10m"));
	const labels = Object.fromEntries(view.details.map((d) => [d.label, d.value]));
	assert.equal(labels.Provider, "anthropic");
	assert.equal(labels.Model, "claude-x");
	assert.equal(labels.Status, "429");
	assert.equal(labels["Request ID"], "req_abc12345");
	assert.equal(labels["Resets in"], "3h10m");
	assert.doesNotMatch(labels.Message ?? "", /secretsecret|Bearer sk|at Object/);
});

test("sanitizeDiagnostic drops raw bodies", () => {
	assert.equal(sanitizeDiagnostic('{"error":"x"}'), undefined);
});

test("#51: the full standalone Antigravity notice is a quota failure", () => {
	const notice = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 142h32m";
	assert.equal(isAntigravityQuotaNotice(notice), true);
	assert.equal(isAntigravityQuotaNotice(`  ${notice}\n`), true);
	assert.equal(isAntigravityQuotaNotice("⚠ Individual quota reached. Please upgrade your subscription to increase your limits."), true);
	const view = classifyTurnError(input(notice, { provider: "antigravity" }));
	assert.equal(view.kind, "quota");
	assert.equal(view.message, "You've reached your usage limit with Google Antigravity.");
	assert.equal(view.details.find((d) => d.label === "Resets in")?.value, "142h32m");
});

test("#51: the notice quoted inside a lesson is not the notice", () => {
	const notice = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 142h32m";
	assert.equal(isAntigravityQuotaNotice(`Today we read an error: "${notice}" and what it means.`), false);
	assert.equal(isAntigravityQuotaNotice(`${notice}\n\nNow, back to photosynthesis.`), false);
	assert.equal(isAntigravityQuotaNotice("Plants reach a quota of sunlight."), false);
});
