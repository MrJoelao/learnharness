import { Fragment } from "react";
import { UserMessage } from "./user-message";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { ToolPartRenderer } from "@/components/plugin-renderers";
import { Separator } from "@/components/ui/separator";
import { AnsweredCard } from "@/components/answered-card";
import { WidgetCheckAnswered } from "@/components/widgets/widget-check";
import { MalformedQuestion } from "@/components/malformed-question";
import { SubagentSteerCard } from "@/components/artifacts/steer-card";
import { firstSourceTextParts, messageAnchorId, sideEntryPoints, stepBefore, textPartMessageId, type LhViewPart, numberWidgetFences } from "@/src/core";
import { PlanBlock } from "@/components/plan-block";
import { WidgetSourceContext } from "@/components/widgets/inline-widget";
import type { ImageContent } from "@earendil-works/pi-ai";
import { ArrowRightIcon, CopyIcon, GitBranchIcon, MessageCircleQuestionIcon } from "lucide-react";
import type { PlanBlockData } from "@/src/core";
import { PluginQuestionPart } from "./plugin-question-part";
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

/** A wake-pipeline steer message: user-role delivery whose metadata marks it
 * as a sub-agent result — rendered as an artifact card, never a bubble. */
/** The quiet system line (custom-message scheme rendering): centered, muted,
 *  small — the transcript's voice for events that are not speech (wake
 *  scaffolding). */
function SystemLine({ children, testId }: { children: React.ReactNode; testId?: string }) {
	return (
		<div
			data-testid={testId}
			className="flex items-center justify-center gap-1.5 py-1 text-xs text-muted-foreground"
		>
			{children}
		</div>
	);
}

export function imagesOfParts(parts: readonly LhViewPart[]): ImageContent[] {
	return parts.filter((part) => part.type === "image").map((part) => ({ type: "image", data: part.data as string, mimeType: part.mimeType as string }));
}

type Session = ReturnType<typeof useChatSession>;
type MalformedQuestion = ReturnType<typeof malformedQuestionsOf>[number];

/** The step-end buttons: copy the message (message end only), branch into a new session, open or start the side conversation. */
export function SideEntryButtons({ sourceMessageId, stepId, copyText, hasHistory, canBranch, branchDisabled, onBranch, onOpen }: {
	sourceMessageId: string | undefined;
	copyText: string | undefined;
	stepId: string | undefined;
	hasHistory: boolean;
	canBranch: boolean;
	branchDisabled: boolean;
	onBranch: (stepId: string) => void;
	onOpen: (element: HTMLElement) => void;
}) {
	return (
		<div className="mt-1 flex justify-end gap-1">
					{copyText && <Button type="button" variant="ghost" size="icon-xs" data-testid="copy-message-button" aria-label="Copy message" title="Copy message"
						className="text-muted-foreground/40 hover:text-muted-foreground" onClick={() => { void navigator.clipboard?.writeText(copyText); }}>
						<CopyIcon aria-hidden className="size-3.5" />
					</Button>}
					{sourceMessageId && stepId && canBranch && <Button type="button" variant="ghost" size="icon-xs" data-testid="branch-session-button"
						aria-label="Branch into a new session from here" title="Branch into a new session" disabled={branchDisabled}
						className="text-muted-foreground/40 hover:text-muted-foreground" onClick={() => onBranch(stepId)}>
						<GitBranchIcon aria-hidden className="size-3.5" />
					</Button>}
					{sourceMessageId && <Button type="button" variant="ghost" size="icon-xs" data-testid="side-conversation-button" data-side-segment-id={sourceMessageId}
						data-has-history={hasHistory} aria-label={hasHistory ? "Open side conversation" : "Ask a side question"}
						title={hasHistory ? "Open side conversation" : "Ask a side question"}
						className={hasHistory ? "border border-border text-muted-foreground" : "text-muted-foreground/40 hover:text-muted-foreground"}
						onClick={(event) => onOpen(event.currentTarget)}>
						<MessageCircleQuestionIcon aria-hidden className="size-3.5" fill="currentColor" fillOpacity={hasHistory ? 0.12 : 0} />
					</Button>}
				</div>
	);
}

/** The transcript rows: user bubbles, assistant groups with their tool parts, and the phase/marker cards between them. */
export function ChatMessages({
	chatId, messages, nativeMessages, phases, newestTurnFrom, sideEntries, sourceTextParts, activeMarkdownPartId,
	pendingPluginQuestionId, pending, malformedQuestions, busy, compacting, cutLocked, userActions, renderSideEntry, onRetryQuestion, setPlanOpen,
}: {
	chatId: string;
	messages: Session["messages"];
	nativeMessages: Session["nativeMessages"];
	phases: ReturnType<typeof phaseTimeline>;
	newestTurnFrom: ReturnType<typeof newestLearnerTurnFrom>;
	sideEntries: ReturnType<typeof sideEntryPoints>;
	sourceTextParts: ReturnType<typeof firstSourceTextParts>;
	activeMarkdownPartId: Session["activeMarkdownPartId"];
	pendingPluginQuestionId: string | undefined;
	pending: ReturnType<typeof pendingQuestionOf>;
	malformedQuestions: ReturnType<typeof malformedQuestionsOf>;
	busy: boolean;
	compacting: boolean;
	cutLocked: boolean;
	userActions: (message: Session["messages"][number]) => React.ComponentProps<typeof UserMessage>["actions"];
	renderSideEntry: (sourceMessageId?: string, stepId?: string, copyText?: string) => React.ReactNode;
	onRetryQuestion: (call: MalformedQuestion) => void;
	setPlanOpen: React.Dispatch<React.SetStateAction<boolean>>;
}) {
	return (
		<>
			{messages.map((m, mi) =>
				m.role === "user" && isSubagentSteer(m) ? (
					// Sub-agent delivery (wake-pipeline steer): NO message bubble — the
					// artifact card sits in the transcript column directly, full width
					// and centered like the teacher's artifacts (contracts.ts "THE ASYNC
					// PROTOCOL" §4). Key fallback: legacy transcripts (pre id-hygiene)
					// can still hold empty ids — the index keeps keys unique for them.
					<SubagentSteerCard key={m.id || `m-${mi}`} message={m} />
				) : m.role === "user" && m.parts.some((p) => p.type === "data-probe-handoff") ? (
				// The probe→teach handoff wake (custom-message scheme): the
				// PLANNING DIVIDER IS the seam (owner ruling 2026-09-26 — it
				// replaced the "Preparing your plan…" system line; the marker
				// renders in the right spot by record construction, so the old
				// fold-based divider — which floated to the transcript top once
				// Wave D grouping merged the whole probe into one giant
				// assistant group — is gone). Never a user bubble: the wake is
				// scaffolding; the model-facing instruction lives in the adapter.
				<PhaseDivider key={m.id || `m-${mi}`} phase="plan" />
			) : m.role === "user" && m.parts.length > 0 && m.parts.every((p) => p.type.startsWith("data-")) ? (
				// Marker cards (custom messages, 2026-10-04): user-side
				// scaffolding — the graph-context pick, the practice
				// thinking trace — render as cards in the transcript
				// column directly, NO chat bubble (the subagent-steer
				// precedent). The user branch below renders text only;
				// without this hoist a data-only message read as an
				// EMPTY bubble (owner report, 2026-10-04).
				<Fragment key={m.id || `m-${mi}`}>
					{m.parts.map((part, pi) => {
						switch (part.type) {
							case "data-topic-seed":
								return <TopicSeedCard key={pi} data={part.data} />;
							case "data-graph-context":
								return <GraphContextCard key={pi} data={part.data as GraphContextData} />;
							case "data-compaction":
								return <CompactionMomentDivider key={pi} data={part.data as CompactionDividerData} />;
							case "data-compaction-cut":
								return <CompactionCutDivider key={pi} data={part.data as CompactionDividerData} />;
							case "data-plugin-problem-submission": {
								const submitted = readPluginProblemSubmission(part.data);
								return <PluginProblemSubmitted key={pi} data={part.data} snapshot={submitted ? pluginProblemById(nativeMessages, submitted.problemId) : null} chatId={chatId} />;
							}
							case "data-practice-thinking":
								return <ThinkingCard key={pi} data={part.data as PracticeThinkingData} />;
							case "data-practice-next":
								// The learner's move-on signal (owner round 16): a compact
								// centered mono-caps line — chrome, the dismissal register.
								return (
									<div
										key={pi}
										data-testid="practice-next-line"
										className="my-4 flex items-center justify-center gap-1.5 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground"
									>
										<ArrowRightIcon className="size-3" />
										Next problem
									</div>
								);
							default:
								return null;
						}
					})}
				</Fragment>
			) : (
					<Fragment key={m.id || `m-${mi}`}>
					{/* THE INFERRED TEACH SEAM (owner ruling 2026-09-26, the verdict
					death): teaching begins where the FIRST nodeId-tagged quiz is
					posed — the fold (phaseTimeline, the same derivation the phase chip
					reads) flips to teach exactly AT this assistant group. STEP-LEVEL
					since owner round 8 (2026-10-05 — the stacked-dividers bug): the
					plan presentation often lives in the SAME message, an earlier
					provider step than the quiz call, and the old message-level seam
					drew this divider before the plan too (Planning and Teaching
					stacked back-to-back, nothing between). teachStepIndex finds the
					step boundary governing the flip call: -1 = the message's first
					step → prepend before the whole block (this branch); a later
					index → the divider renders AT that part boundary in the loop
					below (replacing the plain step hairline — a labeled phase rule
					supersedes it). The boundary check (this index flips, the
					previous didn't) still guarantees exactly ONE divider per session.
					PREPENDED, never a replacement branch: the teach group is a real
					message with content — a replacement ternary swallowed the entire
					first lesson block (the Lacan session, 2026-09-27). */}
					{m.role === "assistant" &&
					mi > 0 &&
					phases[mi] === "teach" &&
					phases[mi - 1] !== "teach" &&
					teachStepIndex(m.parts) === -1 ? (
						<PhaseDivider key={`teach-${m.id || `m-${mi}`}`} phase="teach" />
					) : null}
					{m.role === "user" ? (
						<UserMessage
							text={m.parts.filter((p) => p.type === "text").map((p) => p.text).join("\n")}
							images={imagesOfParts(m.parts)}
							older={mi < newestTurnFrom}
							hasFollowing={mi < messages.length - 1}
							locked={cutLocked}
							actions={userActions(m)}
						/>
					) : (
					<Message from="assistant" className="max-w-full" data-older-transcript-row={mi < newestTurnFrom ? "" : undefined}>
					<MessageContent className="w-full">
							{m.parts.map((part, pi) => {
								if (part.pluginProblem) return <ProblemCard key={pi} part={{ ...part, state: part.state ?? "input-available", toolCallId: part.toolCallId ?? "" }} />;
								if (part.pluginQuestion) return <PluginQuestionPart key={pi} part={part} chatId={chatId} shownInDock={part.pluginQuestion.status === "posed" && part.pluginQuestion.snapshot.questionId === pendingPluginQuestionId} />;
								const streamingMarkdown = part.id !== undefined && part.id === activeMarkdownPartId;
								// The step boundary where teaching begins (round 8): when
								// the teach flip happens in a LATER step, its PhaseDivider
								// replaces this boundary's plain hairline.
								const teachBoundary =
									m.role === "assistant" &&
									mi > 0 &&
									phases[mi] === "teach" &&
									phases[mi - 1] !== "teach" &&
									teachStepIndex(m.parts) === pi;
								// A tool call that errored BACK TO THE AGENT (validation
								// failure, malformed args) is invisible work — the agent
								// reads the error and retries. Owner ruling 2026-09-26:
								// surface the retry loop as one quiet line, any tool,
								// instead of silence (question tools used to render null,
								// so a flailing quiz loop read as a stall). Aborts are
								// terminal — nothing retries — so they stay silent.
								if (
									part.state === "output-error" &&
									part.type.startsWith("tool-") &&
									part.errorText !== "Operation aborted"
								) {
									return (
										<SystemLine key={`retry-${pi}`} testId="tool-retry">
											Retrying…
										</SystemLine>
									);
								}
								switch (part.type) {
									case "text": {
										const sourceId = textPartMessageId(part.id);
										const anchor = sourceId && sourceTextParts.get(sourceId) === part.id ? messageAnchorId(sourceId) : undefined;
										return (
											<div key={part.id || pi} id={anchor} data-source-message-id={sourceId ?? undefined} className="lh-source-passage">
												{part.widgetSource ? (
													<WidgetSourceContext.Provider value={{ ...part.widgetSource, text: part.text ?? "" }}>
														<MessageResponse streaming={streamingMarkdown}>{numberWidgetFences(part.text ?? "")}</MessageResponse>
													</WidgetSourceContext.Provider>
												) : <MessageResponse streaming={streamingMarkdown}>{part.text}</MessageResponse>}
											</div>
										);
									}
									case "reasoning":
										return (
											<Reasoning key={pi} isStreaming={streamingMarkdown} className="mb-2">
												<ReasoningTrigger />
												<ReasoningContent>{part.text ?? ""}</ReasoningContent>
											</Reasoning>
										);
									case "step-start":
										return <Fragment key={`step-${pi}`}>
											{renderSideEntry(sideEntries.get(m.id)?.get(pi), stepBefore(m.parts, pi))}
											{teachBoundary ? <PhaseDivider phase="teach" /> : pi > 0 ? <Separator className="my-3" /> : null}
										</Fragment>;
									case "data-stopped":
										return <p key={pi} data-testid="stopped-marker" className="mt-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">Stopped</p>;
									case "data-plan-block":
										// The plan in the chat (wave 4): a frozen snapshot
										// block — rendered as carried, never re-derived.
										return (
											<PlanBlock
												key={pi}
												data={part.data as PlanBlockData}
												onOpen={() => setPlanOpen(true)}
											/>
										);
									case "tool-prepare_topic":
										return <PrepareTopicCard key={pi} part={part} />;
									case "tool-split_into_topics":
										return <SplitTopicsCard key={pi} part={part} prepared={countPreparedTopics(messages)} />;
									case "tool-quiz":
									case "tool-probe":
									case "tool-ask_user_question":
									case "tool-explain":
									case "tool-recall":
									case "tool-widget_check": {
										const malformed = !busy && malformedQuestions.find(call => call.messageId === part.sourceMessageId && call.contentIndex === part.sourceContentIndex && call.toolCallId === part.toolCallId);
										if (malformed) return <MalformedQuestion key={pi} disabled={!!pending || compacting}
											reason={pending ? "Answer or discard the remaining question first." : undefined}
											onRetry={() => onRetryQuestion(malformed)} />;
										// Pending/streaming questions live in the dock, not the
										// transcript; answered ones render as graded records.
										if (part.state === "output-available") {
											const answered = part.output as QuestionAnswerData;
											if (answered.kind === "widget" && !answered.dismissed) return <WidgetCheckAnswered key={pi} answer={answered} input={part.input} toolCallId={part.toolCallId} />;
											return (
												<AnsweredCard key={pi} answer={part.output as QuestionAnswerData} input={part.input} toolCallId={part.toolCallId} />
											);
										}
										return null;
									}
									default: {
										// Built-in presentation stays authoritative; plugin renderers
										// extend only the generic native-tool fallback slot.
										if (part.type.startsWith("tool-")) return <ToolPartRenderer key={pi} part={part} chatId={chatId} />;
										return null;
									}
								}
							})}
						</MessageContent>
						{m.role === "assistant" && renderSideEntry(sideEntries.get(m.id)?.get(m.parts.length), stepBefore(m.parts, m.parts.length),
							rawMessageMarkdown(m.parts.filter((part) => part.type === "text").map((part) => part.text)))}
					</Message>
					)}
				</Fragment>
			))}
		</>
	);
}
