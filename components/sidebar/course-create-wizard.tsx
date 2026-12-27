"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowRightIcon, CheckIcon, ChevronRightIcon, FileTextIcon, PencilIcon, UploadIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { CourseDetailsFields, courseDetails, saveCourse, type CourseDetails } from "@/components/sidebar/course-form";
import { CourseIcon, CourseIconPicker } from "@/components/sidebar/course-icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IMPORT_ACCEPT, IMPORT_EXTENSIONS, MAX_IMPORT_BYTES } from "@/lib/notes-import-limits";
import { DEFAULT_COURSE_ICON, type CourseIconId } from "@/src/core";

const steps = [
	{ label: "Course", heading: "Create your course" },
	{ label: "Materials", heading: "Add course materials" },
	{ label: "Review", heading: "Review your course" },
] as const;

type Step = 0 | 1 | 2;
type Material = { id: string; file: File };
const fileSize = (bytes: number) => bytes < 1024 ? `${bytes} B` :
	bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

function cycleWizardFocus(event: KeyboardEvent<HTMLDivElement>) {
	if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
	const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button, input, textarea, select, summary"))
		.filter((element) => !element.matches(":disabled, [tabindex='-1']") && !element.closest("[inert]") && element.getClientRects().length > 0);
	const index = controls.findIndex((element) => element === document.activeElement);
	const next = event.shiftKey ? (index <= 0 ? controls.length - 1 : index - 1) : (index + 1) % controls.length;
	event.preventDefault();
	event.stopPropagation();
	controls[next]?.focus();
}

export function CourseCreateWizard({ requestId, onChanged, onClose }: {
	requestId: string;
	onChanged: (courseId: string) => Promise<void>;
	onClose: () => void;
}) {
	const id = useId();
	const nameInput = useRef<HTMLInputElement>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const stepHeading = useRef<HTMLHeadingElement>(null);
	const keepEditing = useRef<HTMLButtonElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const navigated = useRef(false);
	const saving = useRef(false);
	const [step, setStep] = useState<Step>(0);
	const [guided, setGuided] = useState(false);
	const [editing, setEditing] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const [name, setName] = useState("");
	const [icon, setIcon] = useState<CourseIconId>(DEFAULT_COURSE_ICON);
	const [details, setDetails] = useState<CourseDetails>({});
	const [detailsOpen, setDetailsOpen] = useState(false);
	const [materials, setMaterials] = useState<Material[]>([]);
	const [busy, setBusy] = useState(false);
	const [nameError, setNameError] = useState(false);
	const [fileError, setFileError] = useState("");
	const [error, setError] = useState("");
	const bytes = materials.reduce((total, { file }) => total + file.size, 0);
	const hasChanges = Boolean(name || materials.length || icon !== DEFAULT_COURSE_ICON || Object.values(details).some(Boolean));

	useLayoutEffect(() => {
		if (confirming) keepEditing.current?.focus();
		else if (navigated.current) {
			const content = body.current;
			if (content) {
				content.scrollTop = 0;
				if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
					const style = getComputedStyle(content);
					const duration = Number.parseFloat(style.transitionDuration) * (style.transitionDuration.endsWith("ms") ? 1 : 1000);
					const animation = content.animate(
						[{ opacity: 0.6, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }],
						{ duration, easing: style.transitionTimingFunction },
					);
					stepHeading.current?.focus({ preventScroll: true });
					return () => animation.cancel();
				}
			}
			stepHeading.current?.focus({ preventScroll: true });
		}
	}, [confirming, step]);

	function goTo(next: Step, edit = false) {
		navigated.current = true;
		setStep(next);
		setEditing(edit);
		setError("");
	}

	function requestClose() {
		if (saving.current) return "blocked";
		if (confirming || hasChanges) {
			navigated.current = true;
			setConfirming(!confirming);
			return "blocked";
		}
		onClose();
		return "closed";
	}

	function validateName() {
		if (!name.trim()) {
			setNameError(true);
			nameInput.current?.focus();
			return false;
		}
		return true;
	}

	function addFiles(incoming: FileList) {
		const next = [...materials];
		const issues: string[] = [];
		let total = bytes;
		for (const file of incoming) {
			if (!IMPORT_EXTENSIONS.test(file.name)) {
				issues.push(`“${file.name}” is not a supported document.`);
			} else if (next.some(({ file: existing }) =>
				existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) {
				issues.push(`“${file.name}” is already attached.`);
			} else if (total + file.size > MAX_IMPORT_BYTES) {
				issues.push(`“${file.name}” would exceed the 25 MB total limit.`);
			} else {
				next.push({ id: crypto.randomUUID(), file });
				total += file.size;
			}
		}
		setMaterials(next);
		setFileError(issues.join(" "));
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (saving.current || confirming || !validateName()) return;
		if (editing || step === 1) {
			goTo(2);
			return;
		}
		if (guided && step === 0) {
			goTo(1);
			return;
		}

		saving.current = true;
		stepHeading.current?.focus({ preventScroll: true });
		setBusy(true);
		setError("");
		const creation = { action: "create", requestId, name: name.trim(), icon, ...details };
		let request: object | FormData = creation;
		if (materials.length) {
			const upload = new FormData();
			upload.set("creation", JSON.stringify(creation));
			for (const { file } of materials) upload.append("files", file);
			request = upload;
		}
		try {
			const courseId = await saveCourse(request);
			await onChanged(courseId);
			onClose();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not save the course.");
		} finally {
			saving.current = false;
			setBusy(false);
		}
	}

	const primaryLabel = editing ? "Back to review" : step === 1 ? materials.length ? "Review course" : "Skip for now"
		: step === 0 && guided ? "Continue" : "Create course";

	return (
		<HostDialog open aria-labelledby={`${id}-title`} initialFocusRef={nameInput} headingRef={stepHeading}
			onClose={requestClose}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center lh-scrim p-3 sm:p-6" }}
			frame={<div onKeyDown={cycleWizardFocus} className={`relative flex max-h-full w-full flex-col overflow-hidden rounded-xl border lh-surface-raised font-sans shadow-lg [interpolate-size:allow-keywords] transition-[height,max-width] duration-(--lh-duration-300) ease-(--lh-ease) motion-reduce:transition-none ${guided ? "h-[min(38rem,100%)] max-w-[52rem]" : "h-auto max-w-lg"}`} />}
		>
			<Button type="button" variant="ghost" size="icon" aria-label="Close" disabled={busy} onClick={requestClose}
				className="absolute right-2 top-2 z-10 sm:right-3 sm:top-3">
				<XIcon className="size-4" />
			</Button>
			{guided && (
				<header className="shrink-0 px-11 py-4 sm:px-14">
					<ol aria-label="Course creation progress" className="flex flex-wrap items-center justify-center gap-1 text-xs sm:gap-3 sm:text-sm">
						{steps.map(({ label }, index) => (
							<li key={label} aria-current={index === step ? "step" : undefined} className="flex items-center gap-1 sm:gap-2">
								{index > 0 && <span aria-hidden="true" className={`h-px w-2 shrink-0 border-t sm:w-8 ${index <= step ? "border-foreground/75" : "border-dashed border-foreground/40"}`} />}
								<span aria-hidden="true" className={`grid size-5 shrink-0 place-items-center rounded-md border text-xs tabular-nums sm:size-6 ${index === step ? "border-primary bg-primary text-primary-foreground" : "border-foreground/45"}`}>
									{index < step ? <CheckIcon className="size-3.5" /> : index + 1}
								</span>
								<span className={index === step ? "font-semibold leading-tight" : "leading-tight text-foreground/80"}>
									{label}{index < step && <span className="sr-only"> (completed)</span>}
									{index === 1 && <span className="block text-xs font-normal text-foreground/80">Optional</span>}
								</span>
							</li>
						))}
					</ol>
				</header>
			)}

			{confirming ? (
				<div className="grid min-h-0 content-start gap-3 overflow-y-auto p-4 sm:p-7">
					<h3 id={`${id}-title`} className="pr-10 font-title text-2xl font-semibold">Discard this course draft?</h3>
					<p className="text-sm text-foreground/80">Your course details and selected documents will be lost.</p>
					<div className="flex flex-wrap justify-end gap-2">
						<Button type="button" variant="outline" ref={keepEditing} onClick={() => setConfirming(false)}>Keep editing</Button>
						<Button type="button" variant="destructive" onClick={onClose}>Discard draft</Button>
					</div>
				</div>
			) : (
				<form noValidate className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void submit(event)}>
					<div ref={body} className={`min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain duration-(--lh-duration) ease-(--lh-ease) px-4 py-4 sm:px-7 sm:py-5 ${guided ? "[container-type:size]" : ""}`}>
						<div className="space-y-1">
							<h3 id={`${id}-title`} ref={stepHeading} tabIndex={-1} className="pr-8 font-title text-2xl font-semibold outline-none sm:text-3xl">{steps[step].heading}</h3>
							<p className="text-sm text-foreground/80">
								{step === 0 ? "Start with a name. You can add details and materials at any time."
									: step === 1 ? "Optional. Add notes, readings, or other course documents."
										: "Check your details and materials before creating the course."}
							</p>
						</div>

						{step === 0 && (
							<fieldset disabled={busy} className="grid min-w-0 gap-3 [&_input:focus-visible]:ring-2 [&_textarea:focus-visible]:ring-2">
								<label htmlFor={`${id}-name`} className="text-sm font-semibold">Course name <span className="font-normal text-foreground/80">(required)</span></label>
								<div className="flex items-center gap-2">
									<CourseIconPicker value={icon} onChange={setIcon} disabled={busy} />
									<Input id={`${id}-name`} ref={nameInput} value={name} onChange={(event) => {
										setName(event.currentTarget.value);
										setNameError(false);
									}} required maxLength={200} placeholder="e.g. Introduction to Biology" className="h-10"
										aria-invalid={nameError || undefined} aria-describedby={nameError ? `${id}-name-error` : undefined} />
								</div>
								{nameError && <p id={`${id}-name-error`} role="alert" className="text-sm text-destructive">Enter a name for your course.</p>}
								<div className="rounded-lg border lh-surface-subtle p-3 sm:p-4">
									<button type="button" aria-expanded={detailsOpen} aria-controls={`${id}-details`} onClick={() => setDetailsOpen(!detailsOpen)}
										className="flex items-center gap-1 rounded-sm text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">
										<ChevronRightIcon aria-hidden="true" className={`size-4 shrink-0 transition-[rotate] duration-(--lh-duration) ease-(--lh-ease) motion-reduce:transition-none ${detailsOpen ? "rotate-90" : ""}`} />
										<span>Additional details <span className="font-normal text-foreground/80">(optional)</span></span>
									</button>
									<div id={`${id}-details`} inert={!detailsOpen}
										className={`grid transition-[grid-template-rows] duration-(--lh-duration-300) ease-(--lh-ease) motion-reduce:transition-none ${detailsOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
										<div className="min-h-0 overflow-clip">
											<div className="px-1 pt-3 pb-1">
												<CourseDetailsFields guided={guided} course={details} onChange={(field, value) => setDetails((draft) => ({ ...draft, [field]: value }))} />
											</div>
										</div>
									</div>
								</div>
							</fieldset>
						)}

						{step === 1 && (
							<fieldset disabled={busy} className="grid min-w-0 gap-3">
								<div className={`grid content-center justify-items-center gap-2 rounded-lg border border-dashed border-foreground/45 lh-surface-subtle p-4 text-center transition-[height] duration-(--lh-duration-300) ease-(--lh-ease) motion-reduce:transition-none ${materials.length ? "h-40" : "h-[max(9rem,calc(100cqh-6rem))]"}`}
									onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
									onDrop={(event) => {
										if (!event.dataTransfer.types.includes("Files")) return;
										event.preventDefault();
										if (!busy) addFiles(event.dataTransfer.files);
									}}>
									<UploadIcon aria-hidden="true" className="size-5" />
									<p className="text-sm font-semibold">Drag and drop your documents</p>
									<Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} aria-describedby={`${id}-material-hint`}>Browse files</Button>
									<input ref={fileInput} hidden type="file" accept={IMPORT_ACCEPT} multiple onChange={(event) => {
										if (event.currentTarget.files) addFiles(event.currentTarget.files);
										event.currentTarget.value = "";
									}} />
									<p id={`${id}-material-hint`} className="text-sm text-foreground/80">PDF, Markdown, TXT · 25 MB total</p>
								</div>
								{fileError && <p role="alert" className="text-sm text-destructive wrap-anywhere">{fileError}</p>}
								{materials.length > 0 && <>
									<p role="status" className="text-sm text-foreground/80">{materials.length} {materials.length === 1 ? "file" : "files"} · {fileSize(bytes)} of 25 MB</p>
									<ul aria-label="Selected documents" className="divide-y rounded-lg border px-3">
										{materials.map(({ id, file }) => (
											<li key={id} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:gap-x-3">
												<FileTextIcon aria-hidden="true" className="size-4 shrink-0" />
												<p className="min-w-0 font-mono text-xs wrap-anywhere">{file.name}</p>
												<p className="text-right text-foreground/80 tabular-nums">{fileSize(file.size)}</p>
												<Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${file.name}`}
													className="col-start-3 row-start-2 justify-self-end sm:col-start-4 sm:row-start-auto" onClick={() => {
														setMaterials((files) => files.filter((entry) => entry.id !== id));
														setFileError("");
													}}><XIcon className="size-4" /></Button>
											</li>
										))}
									</ul>
								</>}
							</fieldset>
						)}

						{step === 2 && (
							<div className="grid gap-3">
								<section className="rounded-lg border lh-surface-subtle p-3 sm:p-4">
									<div className="flex items-start justify-between gap-2">
										<div className="flex min-w-0 items-start gap-2">
											<CourseIcon icon={icon} className="mt-1 size-5 shrink-0" />
											<h4 className="min-w-0 font-title text-lg font-semibold wrap-anywhere sm:text-xl">{name.trim()}</h4>
										</div>
										<Button type="button" variant="link" size="sm" disabled={busy} onClick={() => goTo(0, true)} aria-label="Edit course details"><PencilIcon aria-hidden="true" />Edit</Button>
									</div>
									<dl className="mt-2 space-y-1 text-sm">
										{courseDetails.map(({ name: field, label }) => details[field]?.trim() && (
											<div key={field} className="grid sm:grid-cols-[8rem_minmax(0,1fr)]">
												<dt className="text-foreground/80">{label}</dt>
												<dd className="whitespace-pre-wrap wrap-anywhere">{details[field]?.trim()}</dd>
											</div>
										))}
									</dl>
								</section>
								<section className="rounded-lg border lh-surface-subtle p-3 sm:p-4">
									<div className="flex items-center justify-between gap-2">
										<h4 className="font-semibold">Materials</h4>
										<Button type="button" variant="link" size="sm" disabled={busy} onClick={() => goTo(1, true)} aria-label="Edit course materials"><PencilIcon aria-hidden="true" />Edit</Button>
									</div>
									{materials.length ? (
										<ul className="mt-2 grid gap-2 text-sm">
											{materials.map(({ id, file }) => (
												<li key={id} className="flex flex-wrap items-center gap-x-2">
													<FileTextIcon aria-hidden="true" className="size-4 shrink-0" />
													<span className="min-w-0 max-w-full font-mono text-xs wrap-anywhere">{file.name}</span>
												</li>
											))}
										</ul>
									) : <p className="mt-2 text-sm text-foreground/80">No materials added.</p>}
								</section>
							</div>
						)}
						{error && <p role="alert" className="text-sm text-destructive wrap-anywhere">{error}</p>}
					</div>

					<footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-7">
						{!editing && (step === 0
							? <Button type="button" variant="ghost" disabled={busy} onClick={requestClose}>Cancel</Button>
							: <Button type="button" variant="outline" disabled={busy} onClick={() => goTo(step === 2 ? 1 : 0)}>Back</Button>)}
						<div className="ml-auto flex flex-wrap justify-end gap-2">
							{step === 0 && !guided && <Button type="button" variant="outline" disabled={busy} onClick={() => {
								if (!validateName()) return;
								setGuided(true);
								goTo(1);
							}}>Add materials<ArrowRightIcon aria-hidden="true" /></Button>}
							<Button type="submit" disabled={busy}>{busy ? <span role="status">Creating course…</span> : primaryLabel}</Button>
						</div>
					</footer>
				</form>
			)}
		</HostDialog>
	);
}
