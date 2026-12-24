import { assistantMessage, chatStore, createWorkspace, enableFlashcards, seedGraph, seedTopics, tick, userMessage, type NodeSeed } from "./common.ts";

enableFlashcards();

const SUBJECTS = ["Photosynthesis", "Cell biology", "Linear algebra", "Thermodynamics", "Roman history", "Compilers", "Probability", "Organic chemistry", "Macroeconomics", "Music theory", "Plate tectonics", "Graph theory"];
const CHATS = 40;
const MESSAGES_PER_CHAT = 12;

const nodes: NodeSeed[] = [];
const provenance: { chatId: string; messageId: string }[] = [];
for (let c = 0; c < CHATS; c++) {
	const subject = SUBJECTS[c % SUBJECTS.length]!;
	const chat = chatStore.createChat(`${subject}: session ${Math.floor(c / SUBJECTS.length) + 1}`);
	const messages = [];
	for (let m = 0; m < MESSAGES_PER_CHAT; m++) {
		const id = `p${c}-${m}`;
		messages.push(m % 2 === 0
			? userMessage(id, `Question ${m / 2 + 1} about ${subject.toLowerCase()}: how does concept ${c}.${m} connect to the rest?`)
			: assistantMessage(id, `Concept ${c}.${m} in ${subject.toLowerCase()} builds on the earlier ideas.\n\n- Point one\n- Point two\n\n\`\`\`ts\nconst answer = ${c * 100 + m};\n\`\`\``));
	}
	chatStore.saveMessages(chat.id, messages);
	provenance.push({ chatId: chat.id, messageId: `p${c}-1` });
	tick(60_000);
}
for (let n = 0; n < 120; n++) {
	const subject = SUBJECTS[n % SUBJECTS.length]!;
	nodes.push({ id: `n_pop_${String(n).padStart(3, "0")}`, name: `${subject} concept ${n}`, statement: `${subject} statement number ${n}.` });
}
seedGraph(nodes, provenance.slice(0, 1));
seedTopics(SUBJECTS.map((label, i) => ({ id: `tp_pop${String(i).padStart(5, "0")}`, label, members: nodes.filter((_, n) => n % SUBJECTS.length === i).map((n) => n.id) })));
["Biology cards", "Math drills", "History dates", "Chemistry terms", "Music intervals"].forEach((title, i) => createWorkspace(i + 1, title));
