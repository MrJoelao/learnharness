import { PlanModelControl, usePlanModelDefault } from "@/components/plan-model-control";
import "../topic-split-chat/styles.css";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { PlanChatTurnView } from "@/components/topic-split-chat/turn";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Course, CourseOutlineTopic, EffectiveModelSpec } from "@/src/core";

interface OutlineDraft {
	base: string;
	topics: CourseOutlineTopic[];
}

export function CourseOutlineChat({ courseId, course, suggest, onApply, onClose }: {
	courseId: string;
	course: Course;
	suggest?: boolean;
	onApply: (body: object) => Promise<boolean>;
	onClose: () => void;
}) {
	const field = useId();
	const defaultModel = usePlanModelDefault();
	const [model, setModel] = useState<EffectiveModelSpec>();
	const request = useRef<AbortController>(null);
	const requestId = useRef<string>(null);
	const [history, setHistory] = useState<{ instruction: string; reply: string }[]>([]);
	const [draft, setDraft] = useState<OutlineDraft>();
	const [base, setBase] = useState<string>();
	const [choices, setChoices] = useState<Record<string, boolean>>({});
	const [instruction, setInstruction] = useState(suggest ? "Propose a study outline from the course materials." : "");
	const [pending, setPending] = useState(false);
	const [applying, setApplying] = useState(false);
	const [error, setError] = useState("");
	useEffect(() => () => request.current?.abort(), []);

	const removed = draft ? course.lessons.filter((lesson) => !draft.topics.some((topic) => topic.id === lesson.chatId)) : [];

	async function message(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const text = instruction.trim();
		if (!text || request.current) return;
		const controller = new AbortController();
		request.current = controller;
		setPending(true);
		setError("");
		try {
			const response = await fetch("/api/courses", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				signal: controller.signal,
				body: JSON.stringify({
					action: "revise-outline", courseId, base, topics: draft?.topics, model,
					instruction: text, conversation: { history: history.slice(-12), selectedTopicIds: [] },
				}),
			});
			const data = await response.json() as { reply?: string; topics?: CourseOutlineTopic[]; base?: string; error?: string };
			if (!response.ok || !data.reply || !data.base) throw new Error(data.error ?? "Could not discuss the outline.");
			setHistory([...history, { instruction: text, reply: data.reply }]);
			setBase(data.base);
			setInstruction("");
			if (data.topics) {
				setDraft({ base: data.base, topics: data.topics });
				setChoices({});
				requestId.current = null;
			}
		} catch (cause) {
			if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not discuss the outline.");
		} finally {
			if (request.current === controller) {
				request.current = null;
				setPending(false);
			}
		}
	}

	return (
		<section className="grid gap-3 rounded-md border p-3">
			<h4 className="text-sm font-medium">Outline chat</h4>
			{history.map((turn, index) => (
				<PlanChatTurnView key={index} {...turn} locked hasFollowing={false}
					edit={async () => null} remove={async () => null} />
			))}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			<form className="grid gap-2" onSubmit={(event) => void message(event)}>
				<label htmlFor={field} className="text-sm">Ask about the outline or request a change</label>
				<Textarea id={field} value={instruction} maxLength={2000} disabled={pending || applying}
					onChange={(event) => setInstruction(event.currentTarget.value)} />
				<PlanModelControl selected={model ?? defaultModel} onChange={setModel} disabled={pending || applying} />
				<Button type="submit" size="sm" variant="outline" disabled={pending || applying || !instruction.trim()} className="justify-self-start">
					{pending ? "Waiting for reply…" : "Send"}
				</Button>
			</form>
			{draft && (
				<div className="grid gap-2 text-sm">
					<h5 className="font-medium">Proposed outline</h5>
					<ol className="list-decimal space-y-1 pl-5">
						{draft.topics.map((topic) => (
							<li key={topic.id}><span className="font-medium">{topic.title}</span>{topic.goal && <p>{topic.goal}</p>}</li>
						))}
					</ol>
					{removed.map((lesson) => (
						<label key={lesson.chatId} className="grid gap-1">
							{lesson.title}
							<select className="lh-field rounded-md border px-2 py-1" disabled={pending || applying} value={choices[lesson.chatId] === undefined ? "" : choices[lesson.chatId] ? "keep" : "move"}
								onChange={(event) => {
									const value = event.currentTarget.value;
									setChoices((previous) => {
										const next = { ...previous };
										if (value) next[lesson.chatId] = value === "keep";
										else delete next[lesson.chatId];
										return next;
									});
								}}>
								<option value="">Choose where to keep this chat</option>
								<option value="keep">Keep in this course</option>
								<option value="move">Move to regular chats</option>
							</select>
						</label>
					))}
					<Button type="button" size="sm" disabled={pending || applying || removed.some((lesson) => choices[lesson.chatId] === undefined)} onClick={() => {
						if (applying) return;
						setApplying(true);
						requestId.current ??= crypto.randomUUID();
						void onApply({
							action: "apply-outline", courseId, requestId: requestId.current, ...draft,
							removed: removed.map((lesson) => ({ chatId: lesson.chatId, keepInCourse: choices[lesson.chatId] })),
						}).then((ok) => { if (ok) onClose(); }).finally(() => setApplying(false));
					}}>{applying ? "Applying outline…" : "Apply outline"}</Button>
				</div>
			)}
			<Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={onClose}>Close outline chat</Button>
		</section>
	);
}
