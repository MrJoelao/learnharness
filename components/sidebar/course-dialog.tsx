import { useId, useRef, useState, type FormEvent } from "react";
import { XIcon } from "lucide-react";
import { CourseCreateWizard } from "@/components/sidebar/course-create-wizard";
import { CourseDetailsFields, saveCourse } from "@/components/sidebar/course-form";
import dynamic from "next/dynamic";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { IMPORT_ACCEPT } from "@/lib/notes-import-limits";
import { DEFAULT_COURSE_ICON, type ChatFolder, type CourseIconId } from "@/src/core";
import { CourseIcon } from "@/components/sidebar/course-icon";
import { CourseIconPicker } from "@/components/sidebar/course-icon-picker";
import { CourseReviewBanner } from "@/components/review-today";
import { CourseAssessmentBanner } from "@/components/cold-assessment-launcher";
import { CourseTeachBackBanner, TeachBackLaunchDialog, type TeachBackTarget } from "@/components/teach-back-launcher";

const CourseOutlineChat = dynamic(() => import("@/components/sidebar/course-outline-chat").then((entry) => entry.CourseOutlineChat));

const courseTabs = [
	{ id: "outline", label: "Outline" },
	{ id: "documents", label: "Documents" },
	{ id: "settings", label: "Settings" },
] as const;

export type CourseDialogSelection =
	| { kind: "create"; requestId: string }
	| { kind: "manage"; courseId: string };

interface CourseDialogProps {
	selection: CourseDialogSelection;
	folders: readonly ChatFolder[];
	onClose: () => void;
	onChanged: (courseId: string) => Promise<void>;
	onProposeTopics: (folder: ChatFolder, files: File[]) => void;
}

export function CourseDialog(props: CourseDialogProps) {
	const { selection, onClose, onChanged } = props;
	if (selection.kind === "create") {
		return <CourseCreateWizard requestId={selection.requestId} onClose={onClose} onChanged={onChanged} />;
	}
	return <ExistingCourseDialog {...props} selection={selection} />;
}

function ExistingCourseDialog({ selection, folders, onClose, onChanged, onProposeTopics }:
	Omit<CourseDialogProps, "selection"> & { selection: Exclude<CourseDialogSelection, { kind: "create" }> }) {
	const heading = useId();
	const focus = useRef<HTMLHeadingElement>(null);
	const lessonRequest = useRef<string>(null);
	const topicId = useId();
	const goalId = useId();
	const instructionId = useId();
	const fileId = useId();
	const sectionId = useId();
	const [tab, setTab] = useState<typeof courseTabs[number]["id"]>("outline");
	const [iconDraft, setIconDraft] = useState<CourseIconId>();
	const [documentsStep, setDocumentsStep] = useState<"list" | "pick" | "use">("list");
	const [addingTopic, setAddingTopic] = useState(false);
	const [outlineOpen, setOutlineOpen] = useState(false);
	const [lessonTeachBackTarget, setLessonTeachBackTarget] = useState<TeachBackTarget | null>(null);
	const [pendingWrite, setPendingWrite] = useState<"save" | "remove-source" | null>(null);
	const busy = pendingWrite !== null;
	const [error, setError] = useState("");
	const [pendingSourceId, setPendingSourceId] = useState<string>();
	const [files, setFiles] = useState<File[]>([]);
	const folder = folders.find((entry) => entry.id === selection.courseId);
	const course = folder?.course;
	const icon = iconDraft ?? course?.icon ?? DEFAULT_COURSE_ICON;
	const affected = pendingSourceId ? course?.lessons.filter((lesson) => lesson.material?.some((range) => range.sourceId === pendingSourceId)) ?? [] : [];

	async function save(body: object | FormData) {
		setPendingWrite("action" in body && body.action === "remove-source" ? "remove-source" : "save");
		setError("");
		try {
			const courseId = await saveCourse(body);
			await onChanged(courseId);
			return courseId;
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not save the course.");
			return undefined;
		} finally {
			setPendingWrite(null);
		}
	}

	async function submit(body: object | FormData) {
		return !!await save(body);
	}

	function shareDocuments(courseId: string) {
		const form = new FormData();
		form.append("courseId", courseId);
		for (const file of files) form.append("files", file);
		void submit(form).then((ok) => {
			if (!ok) return;
			setFiles([]);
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
		<HostDialog open aria-labelledby={heading} initialFocusRef={focus}
			onClose={() => {
				if (pendingWrite === "remove-source") return "blocked";
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center lh-scrim p-4" }}
			frame={<div className="relative w-full max-w-lg max-h-[85dvh] overflow-y-auto overscroll-contain rounded-xl border lh-surface-raised p-5 shadow-lg" />}
		>
			<Button type="button" variant="ghost" size="icon" aria-label="Close" disabled={pendingWrite === "remove-source"} onClick={onClose} className="absolute right-2 top-2 size-8">
				<XIcon className="size-4" />
			</Button>
			<h2 id={heading} ref={focus} tabIndex={-1} className="mb-4 flex items-center gap-2 pr-8 font-title text-xl font-semibold">
				{course && <CourseIcon icon={course.icon} className="size-4 shrink-0" />}
				{folder?.name ?? "Manage course"}
			</h2>
			{error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
			{course && folder && (
				<div className="grid gap-4">
					<CourseReviewBanner courseId={folder.id} courseName={folder.name} onLaunched={onClose} />
					<CourseAssessmentBanner courseId={folder.id} courseName={folder.name} onLaunched={onClose} />
					<CourseTeachBackBanner
						courseId={folder.id}
						courseName={folder.name}
						lessons={course.lessons.map((l) => ({ chatId: l.chatId, title: l.title }))}
						onLaunched={onClose}
					/>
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
							<CourseDetailsFields course={course} disabled={busy} />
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
											<div className="flex shrink-0 items-center gap-1">
												<Button
													type="button"
													variant="ghost"
													size="sm"
													disabled={busy}
													aria-label={`Teach-back ${lesson.title}`}
													onClick={() => setLessonTeachBackTarget({ kind: "lesson", chatId: lesson.chatId, label: lesson.title })}
												>
													Teach-back
												</Button>
												<Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Remove ${lesson.title} from course`}
													onClick={() => void submit({ action: "remove-chat", courseId: folder.id, chatId: lesson.chatId })}>
													Remove from course
												</Button>
											</div>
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
									onClick={() => setOutlineOpen(true)}>Open outline chat</Button>
							)}
						</div>
					</section>
					<section role="tabpanel" id={`${sectionId}-panel-documents`} aria-labelledby={`${sectionId}-tab-documents`} hidden={tab !== "documents"}>
						<div className="grid gap-3">
							{documentsStep === "list" && <>
								{course.sources.length === 0 && <p className="text-sm text-muted-foreground">No shared documents yet.</p>}
								{course.sources.map((source) => (
									<div key={source.sourceId} className="flex items-center justify-between gap-2 text-sm">
										<span className="min-w-0 break-words">{source.name}</span>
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
							</>}
							{documentsStep !== "list" && (
								<div className="grid gap-3">
									<div hidden={documentsStep !== "pick"}>
										<label htmlFor={fileId} className="mb-2 block text-sm font-medium">Choose course documents</label>
										<Input id={fileId} type="file" accept={IMPORT_ACCEPT} multiple disabled={busy}
											onChange={(event) => setFiles(Array.from(event.currentTarget.files ?? []))} />
									</div>
									{documentsStep === "use" && (
										<>
											<h3 className="text-sm font-medium">How should the course use these documents?</h3>
											<ul className="grid gap-1 text-sm text-muted-foreground">
												{files.map((file, index) => <li key={index} className="break-all">{file.name}</li>)}
											</ul>
											<div className="flex flex-wrap gap-2">
												<Button type="button" size="sm" disabled={busy} onClick={() => shareDocuments(folder.id)}>
													Share with lessons
												</Button>
												<Button type="button" variant="outline" size="sm" disabled={busy}
													onClick={() => { onClose(); onProposeTopics(folder, files); }}>Propose topics</Button>
											</div>
										</>
									)}
									<div className="flex justify-between gap-2">
										<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => {
											if (documentsStep === "use") setDocumentsStep("pick");
											else { setFiles([]); setDocumentsStep("list"); }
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
			{lessonTeachBackTarget && (
				<TeachBackLaunchDialog
					target={lessonTeachBackTarget}
					onClose={() => {
						setLessonTeachBackTarget(null);
						onClose();
					}}
				/>
			)}
		</HostDialog>
	);
}
