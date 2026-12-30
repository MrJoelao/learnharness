"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRightIcon, BookOpenCheckIcon, XIcon } from "lucide-react";
import type { TeachBackEligibility, TeachBackSummary } from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSafeRouter } from "@/components/use-safe-router";
import { cn } from "@/lib/utils";

export interface CourseLessonOption {
	chatId: string;
	title: string;
}

export type TeachBackTarget =
	| { kind: "lesson"; chatId: string; label: string }
	| { kind: "course"; courseId: string; label: string; lessons?: CourseLessonOption[]; initialLessonChatIds?: string[] }
	| { kind: "cluster"; clusterId: string; label: string }
	| { kind: "nodes"; nodeIds: string[]; label: string };

interface TeachBackEligibilityState {
	loading: boolean;
	scopeLabel: string;
	eligibility: TeachBackEligibility | null;
	recent: TeachBackSummary[];
	error: string | null;
}

function targetQueryUrl(target: TeachBackTarget, selectedLessonChatIds: readonly string[]): string {
	const params = new URLSearchParams({ eligibility: "1" });
	if (target.kind === "lesson") {
		params.set("chatId", target.chatId);
	} else if (target.kind === "course") {
		params.set("courseId", target.courseId);
		if (selectedLessonChatIds.length > 0) {
			params.set("lessonChatIds", selectedLessonChatIds.join(","));
		}
	} else if (target.kind === "cluster") {
		params.set("clusterId", target.clusterId);
	} else {
		params.set("nodeIds", target.nodeIds.join(","));
	}
	return `/api/teach-back?${params.toString()}`;
}

export function useTeachBackEligibility(
	target: TeachBackTarget | null,
	selectedLessonChatIds: readonly string[] = [],
): TeachBackEligibilityState {
	const [state, setState] = useState<TeachBackEligibilityState>({
		loading: Boolean(target),
		scopeLabel: target?.label ?? "",
		eligibility: null,
		recent: [],
		error: null,
	});

	const kind = target?.kind ?? null;
	const chatId = target?.kind === "lesson" ? target.chatId : "";
	const courseId = target?.kind === "course" ? target.courseId : "";
	const clusterId = target?.kind === "cluster" ? target.clusterId : "";
	const nodeIdsKey = target?.kind === "nodes" ? target.nodeIds.join(",") : "";
	const lessonsKey = selectedLessonChatIds.join(",");
	const label = target?.label ?? "";

	const refresh = useCallback(() => {
		if (!kind) return;
		const resolvedTarget: TeachBackTarget =
			kind === "lesson"
				? { kind: "lesson", chatId, label }
				: kind === "course"
					? { kind: "course", courseId, label }
					: kind === "cluster"
						? { kind: "cluster", clusterId, label }
						: { kind: "nodes", nodeIds: nodeIdsKey ? nodeIdsKey.split(",") : [], label };
		const chosenLessons = lessonsKey ? lessonsKey.split(",") : [];
		setState((prev) => ({ ...prev, loading: true, error: null }));
		fetch(targetQueryUrl(resolvedTarget, chosenLessons))
			.then(async (res) => {
				if (!res.ok) throw new Error("Could not check teach-back readiness.");
				return res.json() as Promise<{
					scopeLabel?: string;
					eligibility?: TeachBackEligibility;
					recent?: TeachBackSummary[];
				}>;
			})
			.then((data) => {
				setState({
					loading: false,
					scopeLabel: data.scopeLabel ?? label,
					eligibility: data.eligibility ?? null,
					recent: data.recent ?? [],
					error: null,
				});
			})
			.catch((err: unknown) => {
				setState((prev) => ({
					...prev,
					loading: false,
					error: err instanceof Error ? err.message : "Could not check teach-back readiness.",
				}));
			});
	}, [kind, chatId, courseId, clusterId, nodeIdsKey, lessonsKey, label]);

	useEffect(() => {
		refresh();
	}, [refresh]);

	useServerEvent("teach-backs-changed", refresh);
	useServerEvent("memory-changed", refresh);
	useServerResync(refresh);

	return state;
}

function formatDateShort(iso: string): string {
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return "";
	return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(ms));
}

export function TeachBackLaunchDialog({
	target,
	onClose,
}: {
	target: TeachBackTarget;
	onClose: () => void;
}) {
	const router = useSafeRouter();
	const headingId = useId();
	const focusRef = useRef<HTMLHeadingElement>(null);
	const courseLessons = useMemo(
		() => (target.kind === "course" ? (target.lessons ?? []) : []),
		[target],
	);
	const [selectedLessonIds, setSelectedLessonIds] = useState<string[]>(() =>
		target.kind === "course" && target.initialLessonChatIds ? target.initialLessonChatIds : [],
	);
	const { loading, scopeLabel, eligibility, recent, error } = useTeachBackEligibility(target, selectedLessonIds);
	const [launching, setLaunching] = useState(false);
	const [launchError, setLaunchError] = useState<string | null>(null);

	const toggleLesson = (chatId: string) => {
		setSelectedLessonIds((prev) =>
			prev.includes(chatId) ? prev.filter((id) => id !== chatId) : [...prev, chatId],
		);
	};

	const startTeachBack = async () => {
		if (launching || !eligibility?.eligible) return;
		setLaunching(true);
		setLaunchError(null);
		try {
			const payload =
				target.kind === "lesson"
					? { chatId: target.chatId }
					: target.kind === "course"
						? {
							courseId: target.courseId,
							...(selectedLessonIds.length > 0 ? { lessonChatIds: selectedLessonIds } : {}),
						}
						: target.kind === "cluster"
							? { clusterId: target.clusterId }
							: { nodeIds: target.nodeIds, title: `Teach-back: ${target.label}` };

			const res = await fetch("/api/teach-back", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			const data = await res.json().catch(() => ({})) as { teachBack?: { id: string }; error?: string };
			if (!res.ok || !data.teachBack?.id) {
				throw new Error(data.error || "Could not start teach-back session.");
			}
			onClose();
			router.push(`/teach-back/${data.teachBack.id}`);
		} catch (err) {
			setLaunchError(err instanceof Error ? err.message : "Could not start teach-back session.");
			setLaunching(false);
		}
	};

	return (
		<HostDialog
			open
			aria-labelledby={headingId}
			initialFocusRef={focusRef}
			onClose={() => {
				if (launching) return "blocked";
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center lh-scrim p-4" }}
			frame={<div className="flex max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-[var(--lh-radius-lg)] border border-border lh-surface-raised" />}
		>
			<div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
				<div className="min-w-0">
					<h2
						id={headingId}
						ref={focusRef}
						tabIndex={-1}
						className="font-title text-lg font-medium text-foreground outline-none"
					>
						Closed-book teach-back
					</h2>
					<p className="mt-0.5 truncate text-xs text-muted-foreground">{scopeLabel || target.label}</p>
				</div>
				<button
					type="button"
					onClick={onClose}
					disabled={launching}
					aria-label="Close"
					className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
				>
					<XIcon className="size-4" aria-hidden="true" />
				</button>
			</div>

			<div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
				<div className="lh-surface-subtle rounded-[var(--lh-radius-md)] border border-border p-3.5 text-xs leading-relaxed text-muted-foreground space-y-1.5">
					<p className="font-medium text-foreground">How closed-book teach-back works</p>
					<ul className="list-disc pl-4 space-y-1">
						<li>Notes, previous chat transcript, and the knowledge graph stay hidden until evaluation.</li>
						<li>Explain the topic from scratch by voice or keyboard without prompts or outlines.</li>
						<li>A skeptical peer asks 2–4 targeted follow-ups on skipped links without giving away answers.</li>
						<li>You get a proposition-by-proposition and causal-chain diagnosis, plus 1-click practice on gaps.</li>
					</ul>
				</div>

				{target.kind === "course" && courseLessons.length > 0 && (
					<div className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs font-medium text-foreground">Topic scope</span>
							{selectedLessonIds.length > 0 && (
								<button
									type="button"
									onClick={() => setSelectedLessonIds([])}
									className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline cursor-pointer"
								>
									Use entire course
								</button>
							)}
						</div>
						<p className="text-xs text-muted-foreground">
							Leave unselected for the whole course, or pick a single lesson or small block.
						</p>
						<div className="flex flex-wrap gap-1.5">
							{courseLessons.map((lesson) => {
								const active = selectedLessonIds.includes(lesson.chatId);
								return (
									<button
										key={lesson.chatId}
										type="button"
										onClick={() => toggleLesson(lesson.chatId)}
										className={cn(
											"lh-pill border text-xs transition-colors cursor-pointer",
											active
												? "border-foreground bg-foreground text-background"
												: "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
										)}
									>
										<span className="max-w-[200px] truncate">{lesson.title}</span>
									</button>
								);
							})}
						</div>
					</div>
				)}

				{loading ? (
					<p className="text-xs text-muted-foreground">Checking scope readiness…</p>
				) : error ? (
					<p role="alert" className="text-xs text-destructive">{error}</p>
				) : eligibility && !eligibility.eligible ? (
					<div
						data-testid="teach-back-ineligible"
						className="rounded-[var(--lh-radius-md)] border border-border bg-card p-3.5 text-xs text-muted-foreground"
					>
						<p className="font-medium text-foreground">Not ready yet</p>
						<p className="mt-1 leading-relaxed">{eligibility.reason}</p>
					</div>
				) : eligibility ? (
					<div className="flex items-center justify-between gap-2 rounded-[var(--lh-radius-md)] border border-border bg-card px-3.5 py-2.5 text-xs">
						<span className="text-muted-foreground">Closed-book scope is ready (target 3–5 min)</span>
						<StatusBadge text="Ready" color="var(--lh-success)" />
					</div>
				) : null}

				{launchError && (
					<p role="alert" className="text-xs text-destructive">{launchError}</p>
				)}

				{recent.length > 0 && (
					<div className="space-y-2 border-t border-border pt-3">
						<p className="text-xs font-medium text-muted-foreground">Recent teach-backs</p>
						<div className="space-y-1.5">
							{recent.map((item) => (
								<button
									key={item.id}
									type="button"
									onClick={() => {
										onClose();
										router.push(`/teach-back/${item.id}`);
									}}
									className="flex w-full items-center justify-between gap-2 rounded-[var(--lh-radius-md)] border border-border px-3 py-2 text-left text-xs transition-colors hover:bg-accent cursor-pointer"
								>
									<div className="min-w-0">
										<p className="truncate font-medium text-foreground">{item.scopeLabel}</p>
										<p className="text-[11px] text-muted-foreground">
											{formatDateShort(item.createdAt)}
											{item.status === "evaluated" && item.scorePct !== null
												? ` · ${item.scorePct}% (${item.autonomousCount ?? 0} autonomous, ${item.gapCount ?? 0} gaps)`
												: " · In progress"}
										</p>
									</div>
									<ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
								</button>
							))}
						</div>
					</div>
				)}
			</div>

			<div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
				<Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={launching}>
					Cancel
				</Button>
				<Button
					type="button"
					size="sm"
					data-testid="launch-teach-back-btn"
					disabled={loading || launching || !eligibility?.eligible}
					onClick={() => void startTeachBack()}
				>
					<BookOpenCheckIcon className="size-3.5" aria-hidden="true" />
					<span>{launching ? "Opening closed book…" : "Close notes & explain"}</span>
				</Button>
			</div>
		</HostDialog>
	);
}

export function CourseTeachBackBanner({
	courseId,
	courseName,
	lessons,
	onLaunched,
}: {
	courseId: string;
	courseName: string;
	lessons?: CourseLessonOption[];
	onLaunched?: () => void;
}) {
	const [dialogOpen, setDialogOpen] = useState(false);
	const target = useMemo<TeachBackTarget>(
		() => ({ kind: "course", courseId, label: courseName, lessons }),
		[courseId, courseName, lessons],
	);
	const { loading, eligibility, recent } = useTeachBackEligibility(target);

	return (
		<>
			<div
				data-testid="course-teach-back-banner"
				className="lh-surface-subtle flex flex-wrap items-center justify-between gap-3 rounded-[var(--lh-radius-md)] border border-border px-3.5 py-2.5"
			>
				<div className="min-w-0 flex-1">
					<p className="text-xs font-medium text-foreground">Closed-book teach-back</p>
					<p className="mt-0.5 text-xs text-muted-foreground">
						{loading
							? "Checking graph readiness…"
							: eligibility?.eligible
								? recent.length > 0
									? `Explain a lesson or block from memory · ${recent.length} past ${recent.length === 1 ? "session" : "sessions"}`
									: "Explain a lesson or topic block from scratch with notes closed."
								: (eligibility?.reason ?? "Complete at least one lesson first.")}
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					data-testid="course-teach-back-open-btn"
					disabled={loading || !eligibility?.eligible}
					onClick={() => setDialogOpen(true)}
				>
					<BookOpenCheckIcon className="size-3.5" aria-hidden="true" />
					<span>Teach-back</span>
				</Button>
			</div>

			{dialogOpen && (
				<TeachBackLaunchDialog
					target={target}
					onClose={() => {
						setDialogOpen(false);
						onLaunched?.();
					}}
				/>
			)}
		</>
	);
}
