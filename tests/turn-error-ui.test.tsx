import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { TurnErrorNotice } from "../components/turn-error-notice.tsx";
import { PendingTurnIndicator } from "../components/chat-transcript-tail.tsx";
import { Composer } from "../components/composer.tsx";
import { projectView } from "../src/core/view.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const notice = (message: string, extra: Partial<React.ComponentProps<typeof TurnErrorNotice>> = {}) =>
	render(<TurnErrorNotice message={message} provider="anthropic" model="m" retryable hasAlternativeModel onRetry={() => {}} {...extra} />);

describe("failed-turn notice", () => {
	it("shows plain copy and the one recovery action, with Details collapsed", () => {
		const html = notice("429 rate_limit: Too many requests (scripted)");
		assert.match(html, /Anthropic is receiving too many requests\. Wait a moment and try again\./);
		assert.match(html, /data-testid="retry-failed-turn"/);
		assert.doesNotMatch(html, /Open Providers/);
		assert.match(html, /<details[^>]*data-testid="turn-error-details"[^>]*>/);
		assert.doesNotMatch(html, /<details[^>]* open/);
		assert.doesNotMatch(html, /Something went wrong/);
	});

	it("an auth failure offers Providers instead of Retry", () => {
		const html = notice('401 {"error":{"message":"invalid x-api-key"}}');
		assert.match(html, /Anthropic rejected your API key\./);
		assert.match(html, /Open Providers/);
		assert.doesNotMatch(html, /retry-failed-turn/);
	});
});

describe("session status", () => {
	it("the single running label", () => {
		const html = render(<PendingTurnIndicator />);
		assert.match(html, /Preparing reply…/);
		assert.doesNotMatch(html, /THINKING|EVALUATING|Probing/i);
	});

	it("an interrupted reply projects a Stopped marker; a finished one does not", () => {
		const assistant = (id: string, stopReason: "aborted" | "stop") => ({
			id, role: "assistant", content: [{ type: "text", text: "Partial" }], stopReason, timestamp: 1,
		}) as unknown as LhMessage;
		const stopped = projectView([assistant("a", "aborted")]);
		assert.ok(stopped[0]!.parts.some((part) => part.type === "data-stopped"));
		assert.ok(!projectView([assistant("b", "stop")])[0]!.parts.some((part) => part.type === "data-stopped"));
	});

	it("Start session: Starting… disabled and aria-busy while the start is in flight", () => {
		const props = { busy: true, value: "topic", onChange: () => {}, onSend: () => {}, onStop: () => {}, canSend: true };
		const starting = render(<Composer {...props} starting />);
		assert.match(starting, /<button[^>]*aria-label="Starting…"[^>]*>/);
		assert.match(starting, /aria-busy="true"/);
		assert.match(starting, /<button[^>]*disabled=""[^>]*aria-label="Starting…"|<button[^>]*aria-label="Starting…"[^>]*disabled=""/);
		assert.doesNotMatch(render(<Composer {...props} busy={false} />), /Starting…/);
	});
});
