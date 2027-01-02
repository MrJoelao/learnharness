"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useSafeRouter } from "@/components/use-safe-router";
import { ArrowRightIcon, ClipboardCheckIcon, XIcon } from "lucide-react";
import type { AssessmentEligibility, ColdAssessmentSummary } from "@/src/core";
import {
	formatShortCalendarDate,
	useScopeEligibility,
	type ScopeEligibilityState,
} from "@/components/assessment-shared";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn } from "@/lib/utils";

export type ColdAssessmentTarget =
	| { kind: "course"; courseId: string; label: string }
	| { kind: "cluster"; clusterId: string; label: string }
	| { kind: "nodes"; nodeIds: string[]; label: string };

function targetQueryUrl(target: ColdAssessmentTarget): string {
	const params = new URLSearchParams({ eligibility: "1" });
	if (target.kind === "course") params.set("courseId", target.courseId);
	else if (target.kind === "cluster") params.set("clusterId", target.clusterId);
	else params.set("nodeIds", target.nodeIds.join(","));
	return `/api/assessments?${params.toString()}`;
}

export function useAssessmentEligibility(
	target: ColdAssessmentTarget | null,
): ScopeEligibilityState<AssessmentEligibility, ColdAssessmentSummary> {
	const url = target ? targetQueryUrl(target) : null;
	return useScopeEligibility<AssessmentEligibility, ColdAssessmentSummary>({
		url,
		fallbackLabel: target?.label ?? "",
		errorMessage: "Could not check assessment readiness.",
		changeEvent: "assessments-changed",
	});
}

export function ColdAssessmentLaunchDialog({
	target,
	onClose,
}: {
	target: ColdAssessmentTarget;
	onClose: () => void;
}) {
	const router = useSafeRouter();
	const headingId = useId();
	const focusRef = useRef<HTMLHeadingElement>(null);
	const { loading, scopeLabel, eligibility, recent, error } = useAssessmentEligibility(target);
	const [selectedCount, setSelectedCount] = useState<number>(5);
	const [launching, setLaunching] = useState(false);
	const [launchError, setLaunchError] = useState<string | null>(null);
	const launchAbortRef = useRef<AbortController | null>(null);

	useEffect(() => {
		return () => {
			launchAbortRef.current?.abort();
		};
	}, []);

	useEffect(() => {
		if (eligibility && eligibility.suggestedCounts.length > 0) {
			setSelectedCount((cur) =>
				eligibility.suggestedCounts.includes(cur) ? cur : eligibility.defaultCount,
			);
		}
	}, [eligibility]);

	const startAssessment = async () => {
		if (launching || loading || error || !eligibility?.eligible) return;
		launchAbortRef.current?.abort();
		const controller = new AbortController();
		launchAbortRef.current = controller;
		setLaunching(true);
		setLaunchError(null);
		try {
			const payload = target.kind === "course"
				? { courseId: target.courseId, questionCount: selectedCount }
				: target.kind === "cluster"
					? { clusterId: target.clusterId, questionCount: selectedCount }
					: { nodeIds: target.nodeIds, questionCount: selectedCount, title: `Cold assessment: ${target.label}` };

			const res = await fetch("/api/assessments", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
				signal: controller.signal,
			});
			const data = await res.json().catch(() => ({})) as { assessment?: { id: string }; error?: string };
			if (controller.signal.aborted) return;
			if (!res.ok || !data.assessment?.id) {
				throw new Error(data.error || "Could not start cold assessment.");
			}
			onClose();
			router.push(`/assessments/${data.assessment.id}`);
		} catch (err) {
			if (controller.signal.aborted) return;
			setLaunchError(err instanceof Error ? err.message : "Could not start cold assessment.");
			setLaunching(false);
		}
	};

	const counts = eligibility?.suggestedCounts.length ? eligibility.suggestedCounts : [5];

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
			frame={<div className="relative w-full max-w-md max-h-[85dvh] overflow-y-auto overscroll-contain rounded-xl border lh-surface-raised p-5" />}
		>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				aria-label="Close"
				disabled={launching}
				onClick={onClose}
				className="absolute right-2 top-2 size-8"
			>
				<XIcon className="size-4" />
			</Button>

			<h2 id={headingId} ref={focusRef} tabIndex={-1} className="mb-1 flex items-center gap-2 pr-8 font-title text-xl font-semibold">
				<ClipboardCheckIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span>Cold assessment</span>
			</h2>
			<p className="mb-4 text-sm text-muted-foreground">
				{scopeLabel || target.label} — interleaved problems, no lesson labels, no hints or chat until you submit.
			</p>

			{loading && !eligibility && (
				<p className="py-4 text-sm text-muted-foreground">Checking covered concepts…</p>
			)}

			{error && (
				<p role="alert" className="mb-3 text-sm text-destructive">{error}</p>
			)}

			{eligibility && !eligibility.eligible && (
				<div data-testid="cold-assessment-ineligible" className="rounded-lg border border-border lh-surface-subtle p-3 text-sm text-muted-foreground">
					{eligibility.reason}
				</div>
			)}

			{eligibility && eligibility.eligible && (
				<div className="grid gap-4">
					<div className="rounded-lg border border-border lh-surface-subtle p-3 text-xs text-muted-foreground">
						<span className="font-mono tabular-nums text-foreground">{eligibility.propositionCount}</span> covered{" "}
						{eligibility.propositionCount === 1 ? "concept" : "concepts"} across{" "}
						<span className="font-mono tabular-nums text-foreground">{eligibility.distinctTopicCount}</span>{" "}
						{eligibility.distinctTopicCount === 1 ? "topic" : "topics"}.
					</div>

					<div className="grid gap-1.5">
						<span className="text-xs font-medium text-muted-foreground">Block size</span>
						<div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Number of questions">
							{counts.map((n) => {
								const active = selectedCount === n;
								return (
									<button
										key={n}
										type="button"
										role="radio"
										aria-checked={active}
										data-testid={`cold-assessment-size-${n}`}
										disabled={launching}
										onClick={() => setSelectedCount(n)}
										className={cn(
											"lh-pill cursor-pointer border text-xs font-medium transition-colors",
											active
												? "border-primary bg-accent text-foreground"
												: "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
										)}
									>
										<span className="font-mono tabular-nums">{n}</span> questions
									</button>
								);
							})}
						</div>
					</div>

					{launchError && (
						<p role="alert" className="text-sm text-destructive">{launchError}</p>
					)}

					<div className="flex items-center justify-end gap-2">
						<Button type="button" variant="ghost" size="sm" disabled={launching} onClick={onClose}>
							Cancel
						</Button>
						<Button
							type="button"
							size="sm"
							data-testid="cold-assessment-start-btn"
							disabled={launching || loading || !!error}
							onClick={() => void startAssessment()}
						>
							<span>{launching ? "Preparing assessment…" : "Start assessment"}</span>
							{!launching && <ArrowRightIcon className="size-3.5" aria-hidden="true" />}
						</Button>
					</div>
				</div>
			)}

			{recent.length > 0 && (
				<div className="mt-5 border-t border-border pt-4">
					<h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Past assessments
					</h3>
					<ul className="grid gap-1.5">
						{recent.map((item) => (
							<li key={item.id}>
								<button
									type="button"
									onClick={() => {
										onClose();
										router.push(`/assessments/${item.id}`);
									}}
									className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left text-xs transition-colors hover:bg-accent"
								>
									<span className="min-w-0 truncate font-medium text-foreground">
										{formatShortCalendarDate(item.createdAt)} · {item.questionCount} questions
									</span>
									<span className="flex shrink-0 items-center gap-1.5">
										{item.status === "graded" && item.correctCount !== null ? (
											<span className="font-mono tabular-nums text-muted-foreground">
												{item.correctCount}/{item.questionCount}
											</span>
										) : (
											<StatusBadge text="In progress" color="var(--lh-warning)" />
										)}
										<ArrowRightIcon className="size-3 text-muted-foreground" aria-hidden="true" />
									</span>
								</button>
							</li>
						))}
					</ul>
				</div>
			)}
		</HostDialog>
	);
}
