/**
 * prepare_topic / split_into_topics — the prober's topic-split tools.
 *
 * SERVER-SIDE, with NO side effects: they validate against the turn's
 * transcript (the saved record PLUS the live agent's unsaved messages, so
 * prepare and split work in one turn) and answer with an ack. The split's
 * commit is the saved turn: a successful split_into_topics result freezes
 * the topics in `details.commit`, and the server creates the chats from it.
 *
 * Both tools run sequentially so a result is visible to the next call of the
 * same batch.
 */

import * as fs from "node:fs";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	PREPARE_TOPIC_TOOL,
	SPLIT_ACK_TEXT,
	SPLIT_INTO_TOPICS_TOOL,
	prepareTopicInputSchema,
	splitIntoTopicsInputSchema,
} from "../../core/contracts/topic-split.ts";
import type { SourceDocumentRef } from "../../core/contracts/chat.ts";
import { hasProbeDone, hasUnresolvedQuestion, type LhMessage } from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import type { ChatStore } from "../../core/ports.ts";
import {
	committedSplit,
	preparedTopicProblems,
	preparedTopics,
	splitProblems,
	topicQuestion,
	TOPIC_OPTION_VALUE,
	type SplitCommit,
	type TopicDocument,
} from "../../core/topic-split.ts";
import { invalidInputResult, serverExecute, type AnyAgentTool } from "../tool-execute.ts";
import type { askInputSchema } from "../../core/question-core.ts";

export interface TopicSplitContext {
	chatId: string;
	chatStore: ChatStore;
	/** The session's documents, with the path the agent reads them from. */
	sourceDocuments: readonly SourceDocumentRef[];
	/** The most options the topic question may offer. */
	maxTopics: number;
	/** The running turn's messages (the live agent's transcript). */
	liveMessages: () => readonly LhMessage[];
}

/** Saved transcript plus what the running turn has not saved yet. A live
 *  "question posed" placeholder is not an answer, so it is left out. */
function turnTranscript(ctx: TopicSplitContext): LhMessage[] | null {
	const record = ctx.chatStore.getChat(ctx.chatId);
	if (!record) return null;
	const saved = new Set(record.messages.map((message) => message.id));
	const unsaved = ctx.liveMessages().filter((message) => !saved.has(message.id) && !(message.role === "toolResult"
		&& !message.isError && message.details === null && (QUESTION_TOOLS as readonly string[]).includes(message.toolName)));
	return [...record.messages, ...unsaved];
}

/** Why the transcript takes no more topic work at all (null = it does). */
function closedReason(messages: readonly LhMessage[]): string | null {
	if (committedSplit(messages)) return "A split was already recorded for this session.";
	if (hasProbeDone(messages)) return "The probe is already concluded; topics can no longer be split.";
	return null;
}

function readDocuments(documents: readonly SourceDocumentRef[]): Map<string, TopicDocument> {
	const read = new Map<string, TopicDocument>();
	for (const doc of documents) {
		try {
			read.set(doc.sourceId, { name: doc.name, markdown: fs.readFileSync(doc.path, "utf-8") });
		} catch (error) {
			console.error(`[topic split] could not read "${doc.name}":`, error);
		}
	}
	return read;
}

/** ask_user_question for a session that may split: a topic question (multiSelect,
 *  values t1, t2, ...) offers at most maxTopics options. Other questions pass. */
export function limitTopicOptions(ask: AgentTool<typeof askInputSchema>, maxTopics: number): AgentTool<typeof askInputSchema> {
	return {
		...ask,
		execute: async (toolCallId, input, ...rest) => {
			const options = input.options ?? [];
			const isTopicQuestion = input.multiSelect === true && options.every((o) => TOPIC_OPTION_VALUE.test(o.value?.trim() || o.label.trim()));
			if (isTopicQuestion && options.length > maxTopics) {
				return invalidInputResult(ask.name, [`The topic question may offer at most ${maxTopics} options (got ${options.length}): group the material into fewer topics and ask again.`]);
			}
			return ask.execute(toolCallId, input, ...rest);
		},
	};
}

export function topicSplitTools(ctx: TopicSplitContext): Record<string, AnyAgentTool> {
	return {
		[PREPARE_TOPIC_TOOL]: {
			name: PREPARE_TOPIC_TOOL,
			label: PREPARE_TOPIC_TOOL,
			description:
				"Record one topic the learner chose in the topic question, after probing it: its title, goal, the part of the " +
				"documents it covers and your assessment for it. Call it once per chosen topic, before split_into_topics. " +
				"Calling it again for the same topicId replaces the earlier version. It creates nothing by itself.",
			parameters: prepareTopicInputSchema,
			executionMode: "sequential",
			execute: serverExecute(PREPARE_TOPIC_TOOL, prepareTopicInputSchema, (input) => {
				const messages = turnTranscript(ctx);
				if (!messages) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
				const closed = closedReason(messages);
				if (closed) return { ok: false, error: closed };
				const question = topicQuestion(messages);
				if (!question) {
					return { ok: false, error: "The learner has not answered a topic question yet (a multiSelect ask_user_question whose option values are t1, t2, ...)." };
				}
				if (!question.chosen.includes(input.topicId)) {
					return { ok: false, error: `The learner did not choose topic "${input.topicId}". Chosen: ${question.chosen.join(", ") || "none"}.` };
				}
				const problems = preparedTopicProblems(input, readDocuments(ctx.sourceDocuments));
				if (problems.length) return { ok: false, error: problems.join("; ") };
				return { text: `Topic prepared: ${input.title}.`, details: { ok: true } };
			}),
		},
		[SPLIT_INTO_TOPICS_TOOL]: {
			name: SPLIT_INTO_TOPICS_TOOL,
			label: SPLIT_INTO_TOPICS_TOOL,
			description:
				"Split this session into one chat per chosen topic. Call it ONCE with the name of the subject — either " +
				"passing `topics` directly in this single call, or after a successful prepare_topic for every topic the " +
				"learner chose. Calling it cleanly ends your turn and this session: do not add a closing message.",
			parameters: splitIntoTopicsInputSchema,
			executionMode: "sequential",
			execute: serverExecute(SPLIT_INTO_TOPICS_TOOL, splitIntoTopicsInputSchema, ({ subject, topics: inlineTopics }) => {
				const messages = turnTranscript(ctx);
				if (!messages) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
				if (hasUnresolvedQuestion(messages)) {
					return { ok: false, error: "A question is still open: let the learner answer it before splitting." };
				}
				const closed = closedReason(messages);
				if (closed) return { ok: false, error: closed };
				const question = topicQuestion(messages);
				if (!question) {
					return { ok: false, error: "The learner has not answered a topic question yet (a multiSelect ask_user_question whose option values are t1, t2, ...)." };
				}
				if (question.chosen.length === 0) {
					return { ok: false, error: "The learner chose no topics to split." };
				}
				const prepared = preparedTopics(messages);
				if (inlineTopics?.length) {
					const docs = readDocuments(ctx.sourceDocuments);
					for (const topic of inlineTopics) {
						if (!question.chosen.includes(topic.topicId)) {
							return { ok: false, error: `The learner did not choose topic "${topic.topicId}". Chosen: ${question.chosen.join(", ")}.` };
						}
						const topicErrs = preparedTopicProblems(topic, docs);
						if (topicErrs.length) return { ok: false, error: `${topic.topicId}: ${topicErrs.join("; ")}` };
						prepared.set(topic.topicId, topic);
					}
					const missing = question.chosen.filter((id) => !prepared.has(id));
					if (missing.length) {
						return { ok: false, error: `Missing prepared topics: ${missing.join(", ")}.` };
					}
				} else {
					const problems = splitProblems(messages);
					if (problems.length) return { ok: false, error: problems.join(" ") };
				}
				const commit: SplitCommit = { subject, topics: question.chosen.map((id) => prepared.get(id)!) };
				return { text: SPLIT_ACK_TEXT, details: { ok: true, commit } };
			}),
		},
	};
}
