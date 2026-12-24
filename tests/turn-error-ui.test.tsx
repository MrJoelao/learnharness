import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { TurnErrorNotice } from "../components/turn-error-notice.tsx";
import { PendingTurnIndicator, chatTranscriptTail } from "../components/chat-transcript-tail.tsx";
import { ChatMessages } from "../components/chat-messages.tsx";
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
	// Q4: upstream's waiting cue. "Thinking" until the first applied event,
	// "Evaluating" while optional plugin grading or processing runs.
	it("the waiting label reads Thinking, or Evaluating while a submission is graded", () => {
		const thinking = render(<PendingTurnIndicator evaluating={false} />);
		assert.match(thinking, /THINKING…/);
		assert.doesNotMatch(thinking, /EVALUATING|Preparing reply|Probing/i);
		const evaluating = render(<PendingTurnIndicator evaluating />);
		assert.match(evaluating, /EVALUATING…/);
		assert.doesNotMatch(evaluating, /THINKING|Preparing reply/i);
	});

	it("exactly one running indicator per turn: submitted, live thinking, first text", () => {
		const live = (content: unknown[], status: "submitted" | "streaming") => {
			const native = [
				{ id: "u", role: "user", content: "q", timestamp: 1 },
				{ id: "a", role: "assistant", content, timestamp: 2 },
			] as unknown as LhMessage[];
			const shown = status === "submitted" ? native.slice(0, 1) : native;
			const messages = projectView(shown, { executions: new Map(), inFlight: true, streamingIds: new Set(status === "streaming" ? ["a"] : []) });
			const last = messages.at(-1)!.parts.at(-1);
			const tail = chatTranscriptTail({ lessonAlreadyStarted: false, compacting: false, status, turnInFlight: false, evaluating: false, openingError: undefined,
				error: null, failure: {}, retryable: true, hasAlternativeModel: false, onRetry: () => {} });
			return render(<ChatMessages chatId="c" messages={messages} canonicalMessages={native} nativeMessages={native} phases={[]} newestTurnFrom={0} sideEntries={new Map()} sourceTextParts={new Map()}
				activeMarkdownPartId={status === "streaming" ? last?.id : undefined} status={status} pendingPluginQuestionId={undefined} pending={null as never} malformedQuestions={[]}
				busy compacting={false} cutLocked={false} userActions={() => undefined} renderSideAction={() => null} openSideThread={() => {}} renderStepActions={() => null}
				onRetryQuestion={() => {}} onOpenPlan={() => {}} tail={tail} />);
		};
		const running = (html: string) => (html.match(/THINKING…|Thinking\.\.\./g) ?? []).length;
		assert.equal(running(live([{ type: "thinking", thinking: "" }], "submitted")), 1, "submitted: placeholder only");
		assert.equal(running(live([{ type: "thinking", thinking: "pondering" }], "submitted")), 1, "thinking-only before the first event: placeholder only");
		assert.equal(running(live([{ type: "thinking", thinking: "pondering" }], "streaming")), 1, "streaming thinking: the live Thinking block replaces the placeholder");
		assert.equal(running(live([{ type: "text", text: "Hello" }], "streaming")), 0, "first text: no running label");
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
