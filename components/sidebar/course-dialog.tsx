import { useId, useRef, useState, type FormEvent } from "react";
import { XIcon } from "lucide-react";
import { CourseOutlineChat } from "@/components/sidebar/course-outline-chat";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { IMPORT_ACCEPT } from "@/lib/notes-import-limits";
import { DEFAULT_COURSE_ICON, type ChatFolder, type Course, type CourseIconId } from "@/src/core";
import { CourseIcon, CourseIconPicker } from "@/components/sidebar/course-icon";

const courseTabs = [
	{ id: "outline", label: "Outline" },
	{ id: "documents", label: "Documents" },
	{ id: "settings", label: "Settings" },
] as const;

export type CourseDialogSelection =
	| { kind: "create"; requestId: string }
	| { kind: "manage"; courseId: string; setup?: boolean }
	| { kind: "move"; chatId: string; title: string };

function CourseDetailsFields({ course }: { course?: Course }) {
	return (
		<>
			<div className="grid gap-3 sm:grid-cols-2">
				<label className="grid gap-2 text-sm font-medium">
					Academic year
					<Input name="academicYear" defaultValue={course?.academicYear} placeholder="e.g. 2026–2027" maxLength={40} />
				</label>
				<label className="grid gap-2 text-sm font-medium">
					Instructor
					<Input name="instructor" defaultValue={course?.instructor} maxLength={160} />
				</label>
			</div>
			<label className="grid gap-2 text-sm font-medium">
				Exam format
				<Input name="examFormat" defaultValue={course?.examFormat} placeholder="e.g. Written and oral" maxLength={160} />
			</label>
			<label className="grid gap-2 text-sm font-medium">
				Description
				<Textarea name="description" rows={3} defaultValue={course?.description} maxLength={2000}
					placeholder="What does this course cover?" />
			</label>
		</>
	);
}

export function CourseDialog({ selection, folders, onClose, onChanged, onSetup, onProposeTopics }: {
	selection: CourseDialogSelection;
	folders: readonly ChatFolder[];
	onClose: () => void;
	onChanged: (courseId: string) => Promise<void>;
	onSetup: (courseId: string) => void;
	onProposeTopics: (folder: ChatFolder, files: File[]) => void;
}) {
	const heading = useId();
	const focus = useRef<HTMLHeadingElement>(null);
	const nameFocus = useRef<HTMLInputElement>(null);
	const lessonRequest = useRef<string>(null);
	const nameId = useId();
	const topicId = useId();
	const goalId = useId();
	const instructionId = useId();
	const fileId = useId();
	const sectionId = useId();
	const setup = selection.kind === "manage" && selection.setup;
	const [tab, setTab] = useState<typeof courseTabs[number]["id"]>(setup ? "documents" : "outline");
	const [name, setName] = useState("");
	const [iconDraft, setIconDraft] = useState<CourseIconId>();
	const [documentsStep, setDocumentsStep] = useState<"list" | "pick" | "use">(setup ? "pick" : "list");
	const [addingTopic, setAddingTopic] = useState(false);
	const [outlineOpen, setOutlineOpen] = useState(false);
	const [syllabusIndex, setSyllabusIndex] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [pendingSourceId, setPendingSourceId] = useState<string>();
	const [files, setFiles] = useState<File[]>([]);
	const folder = selection.kind === "manage" ? folders.find((entry) => entry.id === selection.courseId) : undefined;
	const course = folder?.course;
	const icon = iconDraft ?? course?.icon ?? DEFAULT_COURSE_ICON;
	const affected = pendingSourceId ? course?.lessons.filter((lesson) => lesson.material?.some((range) => range.sourceId === pendingSourceId)) ?? [] : [];
	const active = folders.filter((entry) => entry.course && !entry.archivedAt);

	async function save(body: object | FormData) {
		setBusy(true);
		setError("");
		try {
			const response = await fetch("/api/courses", {
				method: "POST",
				...(body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
			});
			const result = await response.json() as { id?: string; error?: string };
			if (!response.ok || !result.id) throw new Error(result.error ?? "Could not save the course.");
			await onChanged(result.id);
			return result.id;
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not save the course.");
			return undefined;
		} finally {
			setBusy(false);
		}
	}

	async function submit(body: object | FormData) {
		return !!await save(body);
	}

	function shareDocuments(courseId: string) {
		const form = new FormData();
		form.append("courseId", courseId);
		for (const file of files) form.append("files", file);
		if (syllabusIndex) form.append("syllabusIndex", syllabusIndex);
		void submit(form).then((ok) => {
			if (!ok) return;
			setFiles([]);
			setSyllabusIndex("");
			setDocumentsStep("list");
		});
	}

	function addLesson(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!folder) return;
		const form = event.currentTarget;
		const values = new FormData(form);
		lessonRequest.current ??= crypto.randomUUID();
		void submit({
			action: "add-lesson", courseId: folder.id, requestId: lessonRequest.current,
			title: values.get("title"), goal: values.get("goal"),
		}).then((ok) => {
			if (ok) {
				lessonRequest.current = null;
				form.reset();
				setAddingTopic(false);
			}
		});
	}

	return (
		<HostDialog open aria-labelledby={heading} initialFocusRef={selection.kind === "create" ? nameFocus : focus}
			onClose={() => {
				if (busy) return "blocked";
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center lh-scrim p-4" }}
			frame={<div className={setup
				? "relative w-full max-w-2xl max-h-[92dvh] flex flex-col overflow-hidden rounded-xl border lh-surface-raised p-5 shadow-lg sm:p-8"
				: "relative w-full max-w-lg max-h-[85dvh] overflow-y-auto overscroll-contain rounded-xl border lh-surface-raised p-5 shadow-lg"} />}
		>
			<Button type="button" variant="ghost" size="icon" aria-label="Close" disabled={busy} onClick={onClose} className="absolute right-2 top-2 size-8">
				<XIcon className="size-4" />
			</Button>
			<h2 id={heading} ref={focus} tabIndex={-1} className="mb-4 flex items-center gap-2 pr-8 font-title text-xl font-semibold">
				{course && <CourseIcon icon={course.icon} className="size-4 shrink-0" />}
				{selection.kind === "create" ? "New course" : selection.kind === "move" ? "Move to course" : folder?.name ?? "Manage course"}
			</h2>
			{error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
			{selection.kind === "create" && (
				<form className="grid gap-5" onSubmit={(event) => {
					event.preventDefault();
					if (!name.trim()) return;
					const fields = Object.fromEntries(new FormData(event.currentTarget));
					const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
				void save({ ...fields, action: "create", requestId: selection.requestId, name: name.trim(), icon }).then((id) => {
					if (!id) return;
					if (submitter?.getAttribute("value") === "materials") onSetup(id);
					else onClose();
				});
				}}>
					<fieldset disabled={busy} className="grid gap-5">
						<div className="grid gap-2">
							<label htmlFor={nameId} className="text-sm font-medium">Course name</label>
							<div className="flex items-center gap-2">
								<CourseIconPicker value={icon} onChange={setIconDraft} disabled={busy} />
								<Input id={nameId} ref={nameFocus} value={name} onChange={(event) => setName(event.currentTarget.value)}
									required maxLength={200} className="h-10" />
							</div>
						</div>
						<details className="rounded-md border px-3 py-2">
							<summary className="cursor-pointer text-sm font-medium">Course details <span className="font-normal text-muted-foreground">(optional)</span></summary>
							<div className="mt-3 grid gap-3"><CourseDetailsFields /></div>
						</details>
					</fieldset>
					<div className="flex flex-wrap justify-end gap-2">
						<Button type="submit" disabled={!name.trim() || busy}>Create course</Button>
						<Button type="submit" value="materials" variant="outline" disabled={!name.trim() || busy}>Add materials</Button>
					</div>
				</form>
			)}
			{selection.kind === "move" && (
				<div className="grid gap-2">
					<p className="text-sm text-muted-foreground">{selection.title} will keep its history and use the course’s instructions and sources.</p>
					{active.length === 0 && <p className="text-sm">Create a course first.</p>}
					{active.map((entry) => (
						<Button key={entry.id} type="button" variant="outline" disabled={busy || entry.course?.lessons.some((lesson) => lesson.chatId === selection.chatId)}
							onClick={() => void submit({ action: "move-chat", courseId: entry.id, chatId: selection.chatId }).then((ok) => { if (ok) onClose(); })}>
							{entry.name}
						</Button>
					))}
				</div>
			)}
			{course && folder && (
				<div className={setup ? "grid min-h-0 gap-4 overflow-y-auto overscroll-contain" : "grid gap-4"}>
					<div role="tablist" aria-label="Course management" className="grid grid-cols-3 gap-1 rounded-lg border p-1"
						onKeyDown={(event) => {
							const index = courseTabs.findIndex((entry) => entry.id === tab);
							const last = courseTabs.length - 1;
							const next = event.key === "Home" ? 0 : event.key === "End" ? last
								: event.key === "ArrowRight" ? (index + 1) % courseTabs.length
								: event.key === "ArrowLeft" ? (index + last) % courseTabs.length : undefined;
							if (next === undefined) return;
							event.preventDefault();
							const target = courseTabs[next]!;
							setTab(target.id);
							document.getElementById(`${sectionId}-tab-${target.id}`)?.focus();
						}}>
						{courseTabs.map(({ id, label }) => (
							<Button key={id} id={`${sectionId}-tab-${id}`} type="button" role="tab"
								variant={tab === id ? "secondary" : "ghost"} size="sm"
								aria-selected={tab === id} aria-controls={`${sectionId}-panel-${id}`}
								tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{label}</Button>
						))}
					</div>
					<section role="tabpanel" id={`${sectionId}-panel-settings`} aria-labelledby={`${sectionId}-tab-settings`} hidden={tab !== "settings"}>
						<form className="grid gap-3" onSubmit={(event) => {
							event.preventDefault();
							const fields = Object.fromEntries(new FormData(event.currentTarget));
							void submit({ ...fields, action: "instructions", courseId: folder.id, icon });
						}}>
							<div className="flex items-center gap-2">
								<CourseIconPicker value={icon} onChange={setIconDraft} disabled={busy} />
								<span className="text-sm font-medium">Course icon</span>
							</div>
							<CourseDetailsFields course={course} />
							<label htmlFor={instructionId} className="text-sm font-medium">Tutor instructions (optional)</label>
							<p id={`${instructionId}-hint`} className="text-sm text-muted-foreground">These instructions apply across the course. In each chat, the tutor stays on that chat’s topic.</p>
							<Textarea id={instructionId} aria-describedby={`${instructionId}-hint`} placeholder="e.g. During review, ask me one question at a time." name="instructions" defaultValue={course.instructions} maxLength={12000} disabled={busy} />
							<Button type="submit" size="sm" disabled={busy} className="justify-self-end">Save settings</Button>
						</form>
					</section>
					<section role="tabpanel" id={`${sectionId}-panel-outline`} aria-labelledby={`${sectionId}-tab-outline`} hidden={tab !== "outline"}>
						<div className="grid gap-3">
							{course.lessons.length > 0 && (
								<ol className="grid gap-1">
									{course.lessons.map((lesson) => (
										<li key={lesson.chatId} className="flex items-center justify-between gap-2 text-sm">
											<span className="min-w-0 break-words">{lesson.title}</span>
											<Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Remove ${lesson.title} from course`}
												onClick={() => void submit({ action: "remove-chat", courseId: folder.id, chatId: lesson.chatId })}>
												Remove from course
											</Button>
										</li>
									))}
								</ol>
							)}
							{addingTopic && <form className="grid gap-2 rounded-md border p-3" onSubmit={addLesson}>
								<label htmlFor={topicId} className="text-sm">Topic title</label>
								<Input id={topicId} name="title" required maxLength={200} disabled={busy} />
								<label htmlFor={goalId} className="text-sm">Learning goal (optional)</label>
								<Input id={goalId} name="goal" maxLength={4000} disabled={busy} />
								<div className="flex flex-wrap gap-2">
									<Button type="submit" size="sm" disabled={busy}>Add topic</Button>
									<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setAddingTopic(false)}>Cancel</Button>
								</div>
							</form>}
							{!addingTopic && <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={busy}
								onClick={() => setAddingTopic(true)}>Add topic</Button>}
							{outlineOpen ? (
								<CourseOutlineChat courseId={folder.id} course={course} suggest={course.sources.length > 0 && course.lessons.length === 0} onApply={submit} onClose={() => setOutlineOpen(false)} />
							) : (
								<Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={busy}
									onClick={() => setOutlineOpen(true)}>{setup && course.sources.length > 0 ? "Generate outline" : "Open outline chat"}</Button>
							)}
						</div>
					</section>
					<section role="tabpanel" id={`${sectionId}-panel-documents`} aria-labelledby={`${sectionId}-tab-documents`} hidden={tab !== "documents"}>
						<div className="grid gap-3">
							{documentsStep === "list" && <>
								{course.sources.length === 0 && <p className="text-sm text-muted-foreground">No shared documents yet.</p>}
								{course.sources.map((source) => (
									<div key={source.sourceId} className="flex items-center justify-between gap-2 text-sm">
										<span className="min-w-0 break-words">{source.name}{course.syllabusSourceId === source.sourceId && <span className="ml-2 text-xs text-muted-foreground">Syllabus</span>}</span>
										<Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Remove ${source.name}`} onClick={() => setPendingSourceId(source.sourceId)}>Remove</Button>
									</div>
								))}
								{pendingSourceId && (
									<div className="grid gap-2 rounded-md border p-3 text-sm">
										<p>Remove {course.sources.find((source) => source.sourceId === pendingSourceId)?.name} from future lessons?</p>
										{affected.length > 0 && <p>Affected topics include {affected.map((lesson) => lesson.title).join(", ")}.</p>}
										<div className="flex flex-wrap gap-2">
											<Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => {
												void submit({ action: "remove-source", courseId: folder.id, sourceId: pendingSourceId, affectedChatIds: affected.map((lesson) => lesson.chatId) })
													.then((ok) => { if (ok) setPendingSourceId(undefined); });
											}}>Remove document</Button>
											<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setPendingSourceId(undefined)}>Cancel</Button>
										</div>
									</div>
								)}
								<Button type="button" size="sm" className="justify-self-start" disabled={busy}
									onClick={() => setDocumentsStep("pick")}>Add documents</Button>
								{setup && course.sources.length > 0 && <Button type="button" variant="outline" size="sm"
									className="justify-self-start" disabled={busy} onClick={() => {
										setTab("outline");
										document.getElementById(`${sectionId}-tab-outline`)?.focus();
									}}>Set up topics</Button>}
							</>}
							{documentsStep !== "list" && (
								<div className="grid gap-3">
									<div hidden={documentsStep !== "pick"}>
										<label htmlFor={fileId} className="mb-2 block text-sm font-medium">Choose course documents</label>
										<Input id={fileId} type="file" accept={IMPORT_ACCEPT} multiple disabled={busy}
											onChange={(event) => { setFiles(Array.from(event.currentTarget.files ?? [])); setSyllabusIndex(""); }} />
									</div>
									{documentsStep === "use" && (
										<>
											<h3 className="text-sm font-medium">{setup ? "Review selected documents" : "How should the course use these documents?"}</h3>
											<ul className="grid gap-1 text-sm text-muted-foreground">
												{files.map((file, index) => <li key={index} className="break-all">{file.name}</li>)}
											</ul>
											<label className="grid gap-1 text-sm font-medium">
												Official syllabus (optional)
												<select className="lh-field rounded-md border px-2 py-2" value={syllabusIndex}
													onChange={(event) => setSyllabusIndex(event.currentTarget.value)}>
													<option value="">{course.syllabusSourceId ? "Keep current syllabus" : "None selected"}</option>
													{files.map((file, index) => <option key={index} value={index}>{file.name}</option>)}
												</select>
											</label>
											<div className="flex flex-wrap gap-2">
												<Button type="button" size="sm" disabled={busy} onClick={() => shareDocuments(folder.id)}>
													{setup ? "Add materials" : "Share with lessons"}
												</Button>
												{!setup && !syllabusIndex && <Button type="button" variant="outline" size="sm" disabled={busy}
													onClick={() => { onClose(); onProposeTopics(folder, files); }}>Propose topics</Button>}
											</div>
										</>
									)}
									<div className="flex justify-between gap-2">
										<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => {
											if (documentsStep === "use") setDocumentsStep("pick");
											else { setFiles([]); setSyllabusIndex(""); setDocumentsStep("list"); }
										}}>Back</Button>
										{documentsStep === "pick" && <Button type="button" size="sm" disabled={busy || files.length === 0}
											onClick={() => setDocumentsStep("use")}>Continue</Button>}
									</div>
								</div>
							)}
						</div>
					</section>
				</div>
			)}
			{setup && course && <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
				<p role="status" className="text-sm text-muted-foreground">{course.sources.length} {course.sources.length === 1 ? "document" : "documents"} · {course.lessons.length} {course.lessons.length === 1 ? "topic" : "topics"}</p>
				<Button type="button" disabled={busy} onClick={onClose}>Done</Button>
			</div>}
		</HostDialog>
	);
}
