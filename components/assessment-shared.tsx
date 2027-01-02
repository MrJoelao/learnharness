"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { Button } from "@/components/ui/button";
import { useSafeRouter } from "@/components/use-safe-router";

export interface ScopeEligibilityState<TEligibility, TSummary> {
	loading: boolean;
	scopeLabel: string;
	eligibility: TEligibility | null;
	recent: TSummary[];
	error: string | null;
}

export function formatShortCalendarDate(iso: string): string {
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return "";
	return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(ms));
}

export function useScopeEligibility<TEligibility, TSummary>(options: {
	url: string | null;
	fallbackLabel: string;
	errorMessage: string;
	changeEvent: "assessments-changed" | "teach-backs-changed";
}): ScopeEligibilityState<TEligibility, TSummary> {
	const { url, fallbackLabel, errorMessage, changeEvent } = options;
	const [result, setResult] = useState<(ScopeEligibilityState<TEligibility, TSummary> & { url: string }) | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const debounceRef = useRef<number | null>(null);

	const refresh = useCallback((background = false) => {
		abortRef.current?.abort();
		if (!url) {
			setResult(null);
			return;
		}
		if (!background) {
			setResult((prev) => (prev && prev.url === url ? prev : null));
		}
		const controller = new AbortController();
		abortRef.current = controller;
		fetch(url, { signal: controller.signal })
			.then(async (res) => {
				if (!res.ok) throw new Error(errorMessage);
				return res.json() as Promise<{
					scopeLabel?: string;
					eligibility?: TEligibility;
					recent?: TSummary[];
				}>;
			})
			.then((data) => {
				if (controller.signal.aborted) return;
				setResult({
					url,
					loading: false,
					scopeLabel: data.scopeLabel ?? fallbackLabel,
					eligibility: data.eligibility ?? null,
					recent: data.recent ?? [],
					error: null,
				});
			})
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				setResult({
					url,
					scopeLabel: fallbackLabel,
					eligibility: null,
					recent: [],
					loading: false,
					error: err instanceof Error ? err.message : errorMessage,
				});
			});
	}, [url, fallbackLabel, errorMessage]);

	const scheduleBackgroundRefresh = useCallback(() => {
		if (!url) return;
		if (debounceRef.current !== null) {
			window.clearTimeout(debounceRef.current);
		}
		debounceRef.current = window.setTimeout(() => {
			debounceRef.current = null;
			refresh(true);
		}, 200);
	}, [url, refresh]);

	useEffect(() => {
		refresh(false);
		return () => {
			abortRef.current?.abort();
			if (debounceRef.current !== null) {
				window.clearTimeout(debounceRef.current);
				debounceRef.current = null;
			}
		};
	}, [refresh]);

	const handleResync = useCallback(() => {
		if (debounceRef.current !== null) {
			window.clearTimeout(debounceRef.current);
			debounceRef.current = null;
		}
		refresh(true);
	}, [refresh]);

	useServerEvent(changeEvent, scheduleBackgroundRefresh);
	useServerEvent("memory-changed", scheduleBackgroundRefresh);
	useServerResync(handleResync);

	return result && result.url === url ? result : {
		loading: Boolean(url),
		scopeLabel: fallbackLabel,
		eligibility: null,
		recent: [],
		error: null,
	};
}

export function usePollUntilSettled<T>(options: {
	active: boolean;
	url: string;
	extract: (data: unknown) => T | null;
	onSettled: (value: T) => void;
	intervalMs?: number;
}) {
	const { active, url, extract, onSettled, intervalMs = 2500 } = options;
	const extractRef = useRef(extract);
	extractRef.current = extract;
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;

	useEffect(() => {
		if (!active) return;
		let cancelled = false;
		let inFlight = false;
		let controller: AbortController | null = null;
		let timer: number | null = null;
		let consecutiveErrors = 0;

		const scheduleNext = () => {
			if (cancelled) return;
			const delay = consecutiveErrors > 0
				? Math.min(intervalMs * Math.pow(2, consecutiveErrors), 15_000)
				: intervalMs;
			timer = window.setTimeout(() => {
				timer = null;
				void poll();
			}, delay);
		};

		const poll = async () => {
			if (cancelled || inFlight) return;
			if (typeof document !== "undefined" && document.visibilityState === "hidden") {
				scheduleNext();
				return;
			}
			inFlight = true;
			controller = new AbortController();
			try {
				const res = await fetch(url, { cache: "no-store", signal: controller.signal });
				if (!res.ok) {
					consecutiveErrors += 1;
					return;
				}
				consecutiveErrors = 0;
				const data: unknown = await res.json();
				if (cancelled) return;
				const settled = extractRef.current(data);
				if (settled !== null) {
					cancelled = true;
					onSettledRef.current(settled);
					return;
				}
			} catch {
				if (!cancelled) consecutiveErrors += 1;
			} finally {
				inFlight = false;
				controller = null;
				if (!cancelled) scheduleNext();
			}
		};

		const onVisibilityChange = () => {
			if (document.visibilityState === "visible" && !inFlight && !cancelled) {
				if (timer !== null) {
					window.clearTimeout(timer);
					timer = null;
				}
				void poll();
			}
		};

		document.addEventListener("visibilitychange", onVisibilityChange);
		void poll();
		return () => {
			cancelled = true;
			controller?.abort();
			if (timer !== null) window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, [active, url, intervalMs]);
}

export function AssessmentConfirmDialog({
	title,
	description,
	cancelLabel,
	confirmLabel,
	confirmTestId,
	confirmVariant = "default",
	showCloseButton = false,
	focusHeading = false,
	maxWidthClass = "max-w-sm",
	onCancel,
	onConfirm,
}: {
	title: string;
	description: string;
	cancelLabel: string;
	confirmLabel: string;
	confirmTestId: string;
	confirmVariant?: "default" | "destructive";
	showCloseButton?: boolean;
	focusHeading?: boolean;
	maxWidthClass?: string;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const headingId = useId();
	const headingRef = useRef<HTMLHeadingElement>(null);
	const cancelRef = useRef<HTMLButtonElement>(null);

	return (
		<HostDialog
			open
			aria-labelledby={headingId}
			initialFocusRef={focusHeading ? headingRef : cancelRef}
			onClose={() => {
				onCancel();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center lh-scrim p-4" }}
			frame={<div className={`relative w-full ${maxWidthClass} rounded-xl border border-border lh-surface-raised p-5`} />}
		>
			{showCloseButton && (
				<Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={onCancel} className="absolute right-2 top-2 size-8">
					<XIcon className="size-4" />
				</Button>
			)}
			<h2 id={headingId} ref={headingRef} tabIndex={focusHeading ? -1 : undefined} className="mb-2 pr-8 font-title text-lg font-semibold text-foreground">
				{title}
			</h2>
			<p className="mb-5 text-sm leading-relaxed text-muted-foreground">
				{description}
			</p>
			<div className="flex items-center justify-end gap-2">
				<Button ref={cancelRef} type="button" variant="ghost" size="sm" onClick={onCancel}>
					{cancelLabel}
				</Button>
				<Button type="button" variant={confirmVariant} size="sm" data-testid={confirmTestId} onClick={onConfirm}>
					{confirmLabel}
				</Button>
			</div>
		</HostDialog>
	);
}

export function AssessmentNotFound({
	icon,
	title,
	description,
	buttonContent = "Back to home",
	embedded = false,
}: {
	icon: ReactNode;
	title: string;
	description: string;
	buttonContent?: ReactNode;
	embedded?: boolean;
}) {
	const router = useSafeRouter();
	return (
		<div className={`flex ${embedded ? "h-full flex-1" : "h-dvh"} flex-col items-center justify-center gap-3 p-6 text-center`}>
			{icon}
			<h1 className={`font-title ${embedded ? "text-lg font-medium" : "text-xl font-semibold"} text-foreground`}>{title}</h1>
			<p className={`max-w-sm ${embedded ? "text-xs" : "text-sm"} text-muted-foreground`}>{description}</p>
			<Button type="button" variant="outline" size="sm" onClick={() => router.push("/")}>
				{buttonContent}
			</Button>
		</div>
	);
}
