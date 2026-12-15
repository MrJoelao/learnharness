import type { AgentTurnContext } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { TurnInput } from "../core/input-events.ts";
import type { LhMessage } from "../core/native-messages.ts";

export const CHECK_FAILED_MESSAGE = "The model ended the lesson without posing its check question. Use Retry, or send a new message to continue.";

const CHECK_TOOLS = new Set(["quiz", "explain"]);
const ANSWER_TOOLS = new Set(["quiz", "explain", "ask_user_question"]);

function calls(message: LhMessage): Array<{ name: string; nodeId?: unknown }> {
	if (message.role !== "assistant") return [];
	return message.content.flatMap(block => block.type === "toolCall" ? [{ name: block.name, nodeId: (block.arguments as { nodeId?: unknown } | undefined)?.nodeId }] : []);
}

type Learner = "text" | { correct?: boolean; dontKnow?: boolean; kind?: string; dismissed?: boolean } | null;

/** What the learner just did: this input, or for Retry/Continue the input already on disk. */
function learnerAction(messages: readonly LhMessage[], input: TurnInput): Learner {
	if (input.type === "text") return "text";
	if (input.type === "answer") return input.answer;
	if (input.type !== "retry" && input.type !== "continue") return null;
	const last = messages.findLast(message => message.role === "user" || (message.role === "toolResult" && ANSWER_TOOLS.has(message.toolName)));
	if (last?.role === "user") return "text";
	return last?.role === "toolResult" && last.details && typeof last.details === "object" ? last.details as Learner : null;
}

/**
 * The learner just acted in a built-in lesson style and the teacher still owes
 * them a graded question: a learner answer (a miss always owes one, otherwise
 * until the plan's last nodes have been checked), or a message or answer right
 * after the plan was presented, which starts the first lesson. Looks only at the
 * record's structure, never at the words the model wrote.
 */
export function checkOwed(messages: readonly LhMessage[], tree: { nodes: ReadonlyArray<{ id: string }>; edges: ReadonlyArray<{ from: string }> }, input: TurnInput): boolean {
	const learner = learnerAction(messages, input);
	if (!learner || (learner !== "text" && learner.dismissed)) return false;
	const checked = new Set<unknown>();
	let planned = false;
	for (const message of messages) {
		if (message.role === "toolResult" && message.toolName === "plan_init" && !message.isError) { planned = true; checked.clear(); }
		for (const call of calls(message)) if (CHECK_TOOLS.has(call.name)) checked.add(call.nodeId);
	}
	if (learner === "text" || learner.kind === "ask") return planned && checked.size === 0;
	if (learner.dontKnow || learner.correct === false) return true;
	const hasSuccessor = new Set(tree.edges.map(edge => edge.from));
	return tree.nodes.some(node => !hasSuccessor.has(node.id) && !checked.has(node.id));
}

/** The run stopped on plain text: no question tool call, and no plan presented either. */
export function endedWithoutCheck(turn: AgentTurnContext): boolean {
	return turn.message.stopReason === "stop" && turn.toolResults.length === 0 &&
		!turn.newMessages.some(m => m.role === "toolResult" && m.toolName === "plan_init");
}

/** The turn ended where its check should have been: a retryable error the
 * learner sees, keeping the prose already delivered. */
export function checkFailure(message: AssistantMessage): AssistantMessage {
	return { ...message, stopReason: "error", errorMessage: CHECK_FAILED_MESSAGE };
}
