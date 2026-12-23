import { useId, useMemo, type ReactNode } from "react";
import { UserMessage } from "./user-message";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { ToolPartRenderer, transcriptToolPresentation } from "@/components/plugin-renderers";
import { AnsweredCard } from "@/components/answered-card";
import { WidgetCheckAnswered } from "@/components/widgets/widget-check";
import { MalformedQuestion } from "@/components/malformed-question";
import { describeSubagentSteer, SubagentSteerCard } from "@/components/artifacts/steer-card";
import { firstSourceTextParts, messageAnchorId, sideEntryPoints, sourceTextJumpId, stepBefore, textPartMessageId, type LhViewMessage, type LhViewPart, type PluginTranscriptEntry, numberWidgetFences } from "@/src/core";
import { PlanBlock } from "@/components/plan-block";
import { WidgetSourceContext } from "@/components/widgets/inline-widget";
import type { ImageContent } from "@earendil-works/pi-ai";
import { ArrowRightIcon, CopyIcon, GitBranchIcon } from "lucide-react";
import type { PlanBlockData } from "@/src/core";
import { PluginQuestionPart, pluginQuestionTranscript } from "./plugin-question-part";
import { PluginProblemSubmitted } from "./plugin-problem-submitted";
import { readPluginProblemSubmission, pluginProblemById } from "@/src/core";
import { ThinkingCard, ProblemCard, type PracticeThinkingData } from "@/components/practice-cards";
import { GraphContextCard, type GraphContextData } from "@/components/graph-context-card";
import type { QuestionAnswerData } from "@/src/core";
import { isSubagentSteer, newestLearnerTurnFrom } from "./transcript-rows";
import { PhaseDivider } from "@/components/phase-divider";
import { countPreparedTopics, PrepareTopicCard, SplitTopicsCard, TopicSeedCard } from "@/components/topic-cards";
import { CompactionCutDivider, CompactionMomentDivider, type CompactionDividerData } from "@/components/compaction-divider";
import { Button } from "@/components/ui/button";
import { pendingQuestionOf, malformedQuestionsOf, phaseTimeline, teachStepIndex } from "@/src/core";
import type { useChatSession } from "@/components/session";
import { rawMessageMarkdown } from "@/components/chat-draft";
import { usePlugins } from "./plugins";
import { renderTranscriptFlow, type TranscriptEntry, type TranscriptEntryKind, type TranscriptGroup } from "./transcript-flow";
import { TranscriptNote } from "./transcript-entry";
import { TranscriptEntryActions } from "./transcript-entry-actions";
import { transcriptEntryIdentity } from "./transcript-entry-identity";
import type { TranscriptEntryDescriptor, TranscriptPluginActionScope } from "./transcript-plugin-entry-actions";
import { readingThinkingEntry } from "./thinking-block";
import type { PluginSurfaceTarget } from "@/src/core";

export function imagesOfParts(parts: readonly LhViewPart[]): ImageContent[] {
	return parts.filter((part) => part.type === "image").map((part) => ({ type: "image", data: part.data as string, mimeType: part.mimeType as string }));
}

type Session = ReturnType<typeof useChatSession>;
type MalformedQuestion = ReturnType<typeof malformedQuestionsOf>[number];

/** The step-end buttons that stay below a teaching step: copy the message
 * (message end only) and branch into a new session. The side question lives
 * in the transcript's action rail instead. */
export function StepActionButtons({ stepId, copyText, branchDisabled, onBranch }: {
	/** Set when this step can be branched from. */
	stepId: string | undefined;
	copyText: string | undefined;
	branchDisabled: boolean;
	onBranch: (stepId: string) => void;
}) {
	if (!copyText && !stepId) return null;
	return (
		<div className="mt-1 flex justify-end gap-1">
			{copyText && <Button type="button" variant="ghost" size="icon-xs" data-testid="copy-message-button" aria-label="Copy message" title="Copy message"
				className="text-muted-foreground/40 hover:text-muted-foreground" onClick={() => { void navigator.clipboard?.writeText(copyText); }}>
				<CopyIcon aria-hidden className="size-3.5" />
			</Button>}
			{stepId && <Button type="button" variant="ghost" size="icon-xs" data-testid="branch-session-button"
				aria-label="Branch into a new session from here" title="Branch into a new session" disabled={branchDisabled}
				className="text-muted-foreground/40 hover:text-muted-foreground" onClick={() => onBranch(stepId)}>
				<GitBranchIcon aria-hidden className="size-3.5" />
			</Button>}
		</div>
	);
}

/** Active plugins' transcript entry actions for this session, sorted by key. */
export function useTranscriptPluginActions(chatId: string, surfaceTarget: PluginSurfaceTarget | undefined): TranscriptPluginActionScope | undefined {
	const { manager: pluginManager, snapshot: pluginSnapshot } = usePlugins();
	return useMemo((): TranscriptPluginActionScope | undefined => {
		if (!pluginManager || !surfaceTarget) return;
		const actions = pluginSnapshot.plugins.flatMap(plugin => plugin.phase === "active" && plugin.info.enabled
			? (plugin.transcriptEntryActions ?? []).map(registration => ({ registration, fallbackIcon: plugin.info.manifest?.icon })) : []);
		actions.sort((a, b) => a.registration.key < b.registration.key ? -1 : a.registration.key > b.registration.key ? 1 : 0);
		return actions.length ? { manager: pluginManager, surfaceTarget, sessionId: chatId, actions } : undefined;
	}, [pluginManager, surfaceTarget, chatId, pluginSnapshot.plugins]);
}

/** The transcript: every message becomes a group of flow entries (prose,
 * work, blocks, learner rows, cuts), followed by the session tail. The flow
 * owns all spacing and seams between entries. */
export function ChatMessages({
	chatId, messages, canonicalMessages, nativeMessages, phases, newestTurnFrom, sideEntries, sourceTextParts, activeMarkdownPartId, status,
	pendingPluginQuestionId, pending, malformedQuestions, busy, compacting, cutLocked, pluginActions, userActions,
	renderSideAction, openSideThread, renderStepActions, onRetryQuestion, onOpenPlan, tail = [],
}: {
	chatId: string;
	messages: Session["messages"];
	/** The canonical record: entry identities follow its native occurrences. */
	canonicalMessages: Session["canonicalMessages"];
	nativeMessages: Session["nativeMessages"];
	phases: ReturnType<typeof phaseTimeline>;
	newestTurnFrom: ReturnType<typeof newestLearnerTurnFrom>;
	sideEntries: ReturnType<typeof sideEntryPoints>;
	sourceTextParts: ReturnType<typeof firstSourceTextParts>;
	activeMarkdownPartId: Session["activeMarkdownPartId"];
	status: Session["status"];
	pendingPluginQuestionId: string | undefined;
	pending: ReturnType<typeof pendingQuestionOf>;
	malformedQuestions: ReturnType<typeof malformedQuestionsOf>;
	busy: boolean;
	compacting: boolean;
	cutLocked: boolean;
	pluginActions?: TranscriptPluginActionScope;
	userActions: (message: Session["messages"][number]) => React.ComponentProps<typeof UserMessage>["actions"];
	/** The side question control for a teaching segment, placed in the action rail. */
	renderSideAction: (sourceMessageId: string, id?: string) => ReactNode;
	openSideThread: (sourceMessageId: string, element: HTMLElement) => void;
	/** Copy and branch, kept below the step (null when neither applies). */
	renderStepActions: (sourceMessageId: string | undefined, stepId: string | undefined, copyText?: string) => ReactNode;
	onRetryQuestion: (call: MalformedQuestion) => void;
	onOpenPlan: () => void;
	tail?: readonly TranscriptEntry[];
}) {
	const dockActionPrefix = useId();
	const canonicalSourceIds = useMemo(() => new Set(canonicalMessages.map(message => message.id)), [canonicalMessages]);
	const transcriptIds = useMemo(() => transcriptEntryIdentity(canonicalMessages), [canonicalMessages]);
	const describeEntry = (source: LhViewMessage | LhViewPart, kind: PluginTranscriptEntry["kind"], facet: string,
		streaming = false, author?: PluginTranscriptEntry["author"]): TranscriptEntryDescriptor | undefined => {
		const id = pluginActions && transcriptIds.entry(source, facet);
		return id ? { id, kind, streaming, author } : undefined;
	};

	const renderAssistantPart = (part: LhViewPart, key: TranscriptEntry["key"]): TranscriptEntry[] => {
		const streaming = part.state === "input-streaming" || (part.id !== undefined && part.id === activeMarkdownPartId);
		const entry = (node: ReactNode, kind: TranscriptEntryKind, actionKind?: PluginTranscriptEntry["kind"], before?: TranscriptEntry | null): TranscriptEntry[] => {
			const item = { key, kind, node, rail: actionKind !== undefined, descriptor: actionKind
				? describeEntry(part, actionKind, "part", streaming, actionKind === "message" ? "tutor" : undefined) : undefined };
			return before ? [{ ...before, rail: true, descriptor: describeEntry(part, "thinking", "reading", false, "learner") }, item] : [item];
		};
		if (part.pluginProblem) return entry(<ProblemCard part={{ ...part, state: part.state ?? "input-available", toolCallId: part.toolCallId ?? "" }} />, "block", "problem");
		if (part.pluginQuestion) {
			const shownInDock = part.pluginQuestion.status === "posed" && part.pluginQuestion.snapshot.questionId === pendingPluginQuestionId;
			const presentation = pluginQuestionTranscript(part, shownInDock);
			if (presentation.kind === "hidden") return [];
			const kind = presentation.kind === "status" && !presentation.unavailable ? "transient" : "block";
			// Reading thinking is the learner's own row above the answered card.
			const reading = presentation.kind === "answered"
				? readingThinkingEntry(key, presentation.answer.readingThinking, presentation.answer.images?.readingThinking) : null;
			return entry(<PluginQuestionPart part={part} chatId={chatId} shownInDock={shownInDock} />, kind, kind === "transient" ? undefined : "question", reading);
		}
		// A tool call that errored BACK TO THE AGENT is invisible work the agent
		// retries: one quiet line, any tool. Aborts are terminal, so they stay silent.
		if (part.state === "output-error" && part.type.startsWith("tool-") && part.errorText !== "Operation aborted") {
			return entry(<TranscriptNote align="center" testId="tool-retry">Retrying…</TranscriptNote>, "work", "notice");
		}
		switch (part.type) {
			case "text": {
				const sourceId = textPartMessageId(part.id);
				const jumpId = sourceTextJumpId(part, sourceTextParts);
				const blank = !part.text?.trim();
				return entry(
					<div id={jumpId ? messageAnchorId(jumpId) : undefined} data-source-message-id={sourceId ?? undefined} className="lh-source-passage" data-transcript-anchor={blank ? "" : undefined}
						data-transcript-entry-text={blank ? undefined : ""}>
						{!blank && (part.widgetSource ? (
							<WidgetSourceContext.Provider value={{ ...part.widgetSource, text: part.text ?? "" }}>
								<MessageResponse streaming={streaming}>{numberWidgetFences(part.text ?? "")}</MessageResponse>
							</WidgetSourceContext.Provider>
						) : <MessageResponse streaming={streaming}>{part.text}</MessageResponse>)}
					</div>, blank ? "anchor" : "prose", blank ? undefined : "message",
				);
			}
			case "data-stopped":
				return entry(<p data-testid="stopped-marker" className="font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">Stopped</p>, "work");
			case "data-plan-block":
				// A frozen snapshot — rendered as carried, never re-derived.
				return entry(<PlanBlock data={part.data as PlanBlockData} onOpen={onOpenPlan} />, "block", "plan");
			case "tool-prepare_topic":
				return entry(<PrepareTopicCard part={part} />, "block", "tool");
			case "tool-split_into_topics":
				return entry(<SplitTopicsCard part={part} prepared={countPreparedTopics(messages)} />, "block", "tool");
			case "tool-quiz":
			case "tool-probe":
			case "tool-ask_user_question":
			case "tool-explain":
			case "tool-recall":
			case "tool-widget_check": {
				const malformed = !busy && malformedQuestions.find(call => call.messageId === part.sourceMessageId && call.contentIndex === part.sourceContentIndex && call.toolCallId === part.toolCallId);
				if (malformed) return entry(<MalformedQuestion disabled={!!pending || compacting}
					reason={pending ? "Answer or discard the remaining question first." : undefined}
					onRetry={() => onRetryQuestion(malformed)} />, "block", "question");
				// Pending/streaming questions live in the dock.
				if (part.state !== "output-available") return [];
				const answer = part.output as QuestionAnswerData;
				if (answer.kind === "widget" && !answer.dismissed) return entry(<WidgetCheckAnswered answer={answer} input={part.input} toolCallId={part.toolCallId} />, "block", "question");
				// Native records omit a blank channel; plugin records distinguish
				// a defined empty channel from an absent one.
				const reading = answer.dismissed ? null : readingThinkingEntry(key, answer.readingThinking || undefined, answer.images?.readingThinking);
				return entry(<AnsweredCard answer={answer} input={part.input} toolCallId={part.toolCallId} toolName={part.type.slice(5)} />, "block", "question", reading);
			}
			default: {
				// Built-in presentation stays authoritative; plugin renderers
				// extend only the generic native-tool fallback slot.
				const tool = part.type.startsWith("tool-") ? transcriptToolPresentation(part) : undefined;
				return tool?.visibility ? entry(<ToolPartRenderer part={part} chatId={chatId} />, tool.visibility, tool.entryKind) : [];
			}
		}
	};

	const renderAssistantEntries = (m: LhViewMessage, teach: number | null, liveTail: boolean, groupKey: string): TranscriptEntry[] => {
		const side = sideEntries.get(m.id);
		const entries: TranscriptEntry[] = [];
		const teachingCut = (source: LhViewMessage | LhViewPart): TranscriptEntry => ({ key: "teach", kind: "cut", node: <PhaseDivider phase="teach" />,
			rail: true, descriptor: describeEntry(source, "notice", "teaching") });
		if (teach === -1) entries.push(teachingCut(m));
		let thoughts: { key: TranscriptEntry["key"]; stepKey?: TranscriptEntry["key"]; text: string; streaming: boolean; part: LhViewPart }[] = [];
		let anchors: TranscriptEntry[] = [];
		let sourceId: string | undefined;
		let sourceStepKey: TranscriptEntry["key"] | undefined;
		let thoughtFromThisTurn = false;
		const flushThinking = (atTail = false) => {
			const first = thoughts[0];
			if (!first) return;
			const segments = thoughts.filter(({ text }) => text.trim());
			// Hold the working cue between adjacent live steps, not over old
			// history. Only the arriving segment uses streaming Markdown.
			const working = thoughts.some(({ streaming }) => streaming) || (atTail && liveTail && thoughtFromThisTurn);
			if (segments.length || working) entries.push({
				// The empty live cue and the first real token share a disclosure
				// for this step, even though only the real part has plugin provenance.
				key: `thought:${first.stepKey ?? first.key}`, kind: "work", provisional: !segments.length, rail: true,
				descriptor: segments[0] && describeEntry(segments[0].part, "thinking", "reasoning", working, "tutor"),
				node: <Reasoning isStreaming={working}>
					<ReasoningTrigger />
					<ReasoningContent>{segments}</ReasoningContent>
				</Reasoning>,
			});
			entries.push(...anchors);
			thoughts = [];
			anchors = [];
			thoughtFromThisTurn = false;
		};
		const add = (entry: TranscriptEntry) => {
			if (entry.kind === "anchor" && thoughts.length) anchors.push(entry);
			else {
				flushThinking();
				entries.push(entry);
			}
		};

		let segmentStart = 0;
		// Copy and branch stay below the step they belong to (Q3).
		const stepActions = (segment: string | undefined, index: number, copyText?: string) => {
			const node = renderStepActions(segment, stepBefore(m.parts, index), copyText);
			if (node) entries.push({ key: `step-actions:${index}`, kind: "attached", node });
		};
		const attachSide = (segment: string) => {
			const visible = entries.slice(segmentStart);
			const host = visible.findLast(entry => entry.kind === "prose") ?? visible.findLast(entry => entry.kind === "block");
			if (host) host.actions = renderSideAction(segment);
			// A pending question may have no prose or card in the transcript.
			// Keep its action at its own anchor, not on the previous segment.
			else {
				const id = `${dockActionPrefix}-dock-action-${encodeURIComponent(JSON.stringify([groupKey, segment]))}`;
				entries.push({ key: `side:${segment}`, kind: "attached", dockOnlyAction: {
					id, open: (element) => openSideThread(segment, element),
				}, node: <div className="relative" data-transcript-anchor="">
					<TranscriptEntryActions atAnchor>{renderSideAction(segment, id)}</TranscriptEntryActions>
				</div> });
			}
			segmentStart = entries.length;
		};

		for (const [pi, part] of m.parts.entries()) {
			if (part.type === "step-start") {
				sourceId = part.sourceMessageId;
				sourceStepKey = transcriptIds.part(part) ?? pi;
				// Structural anchors do not split a reasoning run. The side
				// control and Teaching cut keep their native segment positions.
				const segment = side?.get(pi);
				if (segment || teach === pi) flushThinking();
				if (sourceId && !sourceTextParts.has(sourceId)) add({ key: `anchor:${sourceStepKey}`, kind: "anchor", node: <span id={messageAnchorId(sourceId)} data-transcript-anchor="" /> });
				if (segment) {
					stepActions(segment, pi);
					attachSide(segment);
				}
				if (teach === pi) add(teachingCut(part));
				continue;
			}
			if (part.type === "reasoning") {
				// A jump to a later step inside a collapsed run lands at its
				// disclosure, not at an invisible target inside the content.
				entries.push(...anchors);
				anchors = [];
				thoughts.push({ key: transcriptIds.part(part) ?? part.id ?? pi, stepKey: sourceStepKey, part, text: part.text ?? "", streaming: part.id !== undefined && part.id === activeMarkdownPartId });
				thoughtFromThisTurn ||= sourceId !== undefined && !canonicalSourceIds.has(sourceId);
				continue;
			}
			for (const entry of renderAssistantPart(part, transcriptIds.part(part) ?? part.id ?? pi)) add(entry);
		}
		flushThinking(true);
		const tailSegment = side?.get(m.parts.length);
		if (m.role === "assistant") stepActions(tailSegment, m.parts.length, rawMessageMarkdown(m.parts.filter((part) => part.type === "text").map((part) => part.text)) || undefined);
		if (tailSegment) attachSide(tailSegment);
		return entries;
	};

	const renderTranscriptMessage = (m: LhViewMessage, mi: number): TranscriptGroup => {
		const key = transcriptIds.group(m, mi);
		const older = mi < newestTurnFrom ? "" : undefined;
		if (m.role !== "user") {
			// Teaching first begins at the node-tagged quiz's provider step,
			// not above the earlier PlanBlock if both are in the same group.
			const teach = m.role === "assistant" && mi > 0 && phases[mi] === "teach" && phases[mi - 1] !== "teach"
				? teachStepIndex(m.parts) : null;
			return {
				key, actionRail: m.role === "assistant", entries: renderAssistantEntries(m, teach, status === "streaming" && mi === messages.length - 1, key),
				wrap: (nodes, visible) => <Message from="assistant" className="lh-transcript-flow lh-transcript-assistant" data-transcript-row={visible ? "" : undefined}
					data-older-transcript-row={visible ? older : undefined} data-transcript-anchor={visible ? undefined : ""}>
					<MessageContent className={`lh-transcript-flow w-full${visible ? "" : " overflow-visible"}`} data-transcript-anchor={visible ? undefined : ""}>{nodes}</MessageContent>
				</Message>,
			};
		}
		const single = (kind: TranscriptEntryKind, node: ReactNode, actionKind: PluginTranscriptEntry["kind"], author?: PluginTranscriptEntry["author"]): TranscriptGroup => ({
			key, entries: [{ key, kind, node, rail: true, descriptor: describeEntry(m, actionKind, "row", false, author) }],
		});
		if (isSubagentSteer(m)) {
			const presentation = describeSubagentSteer(m);
			return single(presentation.kind, <SubagentSteerCard message={m} presentation={presentation} />, presentation.data ? "artifact" : "notice");
		}
		// The probe→teach handoff wake: the planning divider is the seam.
		if (m.parts.some(part => part.type === "data-probe-handoff")) return single("cut", <PhaseDivider phase="plan" />, "notice");
		// User-role system markers are not learner prose or empty bubbles.
		if (m.parts.length && m.parts.every(part => part.type.startsWith("data-"))) {
			return { key, entries: m.parts.flatMap((part, pi): TranscriptEntry[] => {
				let node: ReactNode;
				let flowKind: TranscriptEntryKind = "block";
				let actionKind: PluginTranscriptEntry["kind"];
				let author: PluginTranscriptEntry["author"];
				switch (part.type) {
					case "data-topic-seed": node = <TopicSeedCard data={part.data} />; actionKind = "other"; break;
					case "data-graph-context": node = <GraphContextCard data={part.data as GraphContextData} />; actionKind = "other"; break;
					case "data-compaction":
						node = <CompactionMomentDivider data={part.data as CompactionDividerData} />; flowKind = "work"; actionKind = "notice"; break;
					case "data-compaction-cut":
						node = <CompactionCutDivider data={part.data as CompactionDividerData} />; flowKind = "cut"; actionKind = "notice"; break;
					case "data-plugin-problem-submission": {
						const submitted = readPluginProblemSubmission(part.data);
						node = <PluginProblemSubmitted data={part.data} snapshot={submitted ? pluginProblemById(nativeMessages, submitted.problemId) : null} chatId={chatId} />;
						actionKind = "problem"; author = "learner"; break;
					}
					case "data-practice-thinking": node = <ThinkingCard data={part.data as PracticeThinkingData} />; actionKind = "thinking"; author = "learner"; break;
					case "data-practice-next": node = <div data-testid="practice-next-line" className="flex items-center justify-center gap-1.5 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
						<ArrowRightIcon className="size-3" /> Next problem
					</div>; actionKind = "notice"; break;
					default: return [];
				}
				return [{ key: pi, kind: flowKind, node, rail: true, descriptor: describeEntry(m, actionKind, part.id ?? part.type, false, author) }];
			}) };
		}
		// Preserve the learner's rail and literal text, not tutor Markdown.
		const learnerText = m.parts.filter(part => part.type === "text").map(part => part.text).join("\n");
		const learnerImages = imagesOfParts(m.parts);
		const learner = single("learner", <UserMessage text={learnerText} images={learnerImages} older={mi < newestTurnFrom}
			hasFollowing={mi < messages.length - 1} locked={cutLocked} actions={userActions(m)} />, "message", "learner");
		if (!learnerText.trim() && !learnerImages.length) learner.entries[0]!.descriptor = undefined;
		return learner;
	};

	return renderTranscriptFlow([...messages.map((m, mi) => renderTranscriptMessage(m, mi)), { key: "session-tail:", entries: tail }], pluginActions);
}
