/**
 * Topic-split contracts: the prober's `prepare_topic` / `split_into_topics`
 * inputs and the durable shapes the chat record carries (pending start,
 * study-group link, material origin). Schemas are the single source of
 * truth for tool boundary and record-read sanitizing alike.
 */

import { Type, type Static } from "typebox";
import type { MaterialRange, PendingStart, PreparedTopic, SplitCommit, SplitDraft, SplitDraftDocument, StudyGroupLink, TopicDraft } from "../topic-split.ts";
import { probeAssessmentSchema } from "./probe.ts";

export const PREPARE_TOPIC_TOOL = "prepare_topic";
export const SPLIT_INTO_TOPICS_TOOL = "split_into_topics";

/** The fixed result text of a successful split: the turn ends on it. */
export const SPLIT_ACK_TEXT =
	"Split recorded. The topic chats are created when this turn ends and this preparation session is closed. Do not add anything.";

/** probe_done's assessment with output bounds: only prepare_topic uses it,
 *  so probe_done and its stored cards keep their unbounded shape. */
export const boundedAssessmentSchema = Type.Object(
	{
		strands: Type.Array(
			Type.Object({
				strand: Type.String({ maxLength: 200, description: "The dependency strand — a name the plan can hang a node on." }),
				assessment: Type.String({
					maxLength: 2000,
					description: "What the learner reliably reasons from (floor) and where their reasoning runs out (ceiling).",
				}),
			}),
			{ minItems: 1, maxItems: 12, description: "The strands the topic depends on." },
		),
		summary: Type.Optional(Type.String({ maxLength: 2000, description: "Optional overall synthesis for this topic." })),
	},
	{ description: "The learner assessment for this topic." },
);

export const materialRangeSchema = Type.Union([
	Type.Object({
		kind: Type.Literal("pages"),
		sourceId: Type.String({ minLength: 1 }),
		fromPage: Type.Integer({ minimum: 1 }),
		toPage: Type.Integer({ minimum: 1 }),
	}),
	Type.Object({
		kind: Type.Literal("lines"),
		sourceId: Type.String({ minLength: 1 }),
		fromLine: Type.Integer({ minimum: 1 }),
		toLine: Type.Integer({ minimum: 1 }),
	}),
	Type.Object({ kind: Type.Literal("whole"), sourceId: Type.String({ minLength: 1 }) }),
]);

const topicIdSchema = Type.String({ pattern: "^t\\d{1,2}$", description: "The option value of this topic in the topic question (t1, t2, ...)." });

export const splitDraftDocumentSchema = Type.Object({
	sourceId: Type.String({ minLength: 1 }),
	name: Type.String({ minLength: 1 }),
	pages: Type.Optional(Type.Integer({ minimum: 1 })),
	textPages: Type.Optional(Type.Integer({ minimum: 0 })),
	lines: Type.Optional(Type.Integer({ minimum: 1 })),
	nonblankLines: Type.Optional(Type.Integer({ minimum: 0 })),
});

export const topicDraftSchema = Type.Object({
	id: Type.String({ minLength: 1 }),
	title: Type.String({ minLength: 1, maxLength: 80 }),
	goal: Type.String({ minLength: 1, maxLength: 600 }),
	material: Type.Array(materialRangeSchema, { minItems: 1, maxItems: 8 }),
});

export const splitDraftSchema = Type.Object({
	draftId: Type.String({ minLength: 1 }),
	subject: Type.String({ minLength: 1, maxLength: 80 }),
	topics: Type.Array(topicDraftSchema, { minItems: 1, maxItems: 20 }),
	documents: Type.Array(splitDraftDocumentSchema),
});

export const MAX_PLAN_CHAT_TURNS = 12;
export const planChatInstructionSchema = Type.String({ minLength: 1, maxLength: 2000 });
export const planChatReplySchema = Type.String({ minLength: 1, maxLength: 4000 });
const planChatStyleIdSchema = Type.String({ minLength: 1, maxLength: 120 });
const planChatTurnSchema = Type.Object({
	instruction: planChatInstructionSchema,
	reply: planChatReplySchema,
});
export type PlanChatTurn = Static<typeof planChatTurnSchema>;

export const planChatContextSchema = Type.Object({
	history: Type.Array(planChatTurnSchema, { maxItems: MAX_PLAN_CHAT_TURNS }),
	styleId: Type.Optional(planChatStyleIdSchema),
	selectedTopicIds: Type.Array(Type.String({ minLength: 1 }), { maxItems: 20 }),
});

export const planChatModelSchema = Type.Object({
	provider: Type.String({ minLength: 1, maxLength: 120 }),
	id: Type.String({ minLength: 1, maxLength: 256 }),
	thinkingLevel: Type.Optional(Type.Union([
		Type.Literal("off"), Type.Literal("minimal"), Type.Literal("low"), Type.Literal("medium"),
		Type.Literal("high"), Type.Literal("xhigh"), Type.Literal("max"),
	])),
});

export const planChatResponseSchema = Type.Object({
	reply: planChatReplySchema,
	draft: Type.Optional(splitDraftSchema),
	styleId: Type.Optional(planChatStyleIdSchema),
});

export const prepareTopicInputSchema = Type.Object({
	topicId: topicIdSchema,
	title: Type.String({ minLength: 1, maxLength: 80 }),
	goal: Type.String({ minLength: 1, maxLength: 600 }),
	material: Type.Array(materialRangeSchema, { minItems: 1, maxItems: 8 }),
	assessment: boundedAssessmentSchema,
});

export const splitIntoTopicsInputSchema = Type.Object({
	subject: Type.String({ minLength: 1, maxLength: 80 }),
	topics: Type.Optional(
		Type.Array(prepareTopicInputSchema, {
			minItems: 1,
			description: "Optional: pass all chosen topics directly here in one call instead of calling prepare_topic first.",
		}),
	),
});

/** The frozen commit a successful split result carries. */
export const splitCommitSchema = Type.Object({
	subject: Type.String({ minLength: 1 }),
	topics: Type.Array(prepareTopicInputSchema, { minItems: 1 }),
});

export const pendingStartSchema = Type.Object({
	topicTitle: Type.String({ minLength: 1 }),
	goal: Type.String({ minLength: 1 }),
	assessment: Type.Optional(probeAssessmentSchema),
});

export const studyGroupLinkSchema = Type.Object({ groupId: Type.String({ minLength: 1 }) });

/** Schema ↔ interface locks: each only compiles while the schema's static
 *  shape IS the interface. */
export const materialRangeLock = (v: Static<typeof materialRangeSchema>): MaterialRange => v;
export const splitDraftDocumentSchemaLock = (v: Static<typeof splitDraftDocumentSchema>): SplitDraftDocument => v;
export const topicDraftSchemaLock = (v: Static<typeof topicDraftSchema>): TopicDraft => v;
export const splitDraftSchemaLock = (v: Static<typeof splitDraftSchema>): SplitDraft => v;
export const prepareTopicSchemaLock = (v: Static<typeof prepareTopicInputSchema>): PreparedTopic => v;
export const splitCommitSchemaLock = (v: Static<typeof splitCommitSchema>): SplitCommit => v;
export const pendingStartSchemaLock = (v: Static<typeof pendingStartSchema>): PendingStart => v;
export const studyGroupSchemaLock = (v: Static<typeof studyGroupLinkSchema>): StudyGroupLink => v;
