"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useActivity, useActivityRefresh } from "@/components/activity-dock";
import { fetchChatRecordCoalesced } from "@/components/chat-record-fetch";
import { fetchSettingsBody } from "@/components/settings/settings-fetch";
import { useSettingsSaved } from "@/components/settings-signal";
import { formatTokens } from "@/components/usage-format";
import { timeAgo } from "@/components/sidebar";
import { resolveSettings } from "@/src/core";

/**
 * The extraction-coverage surfaces (extraction-UX redesign, owner-locked
 * dispatch 2026-09-24): the mapped share and its detail in the chat's
 * session tools, and the coverage block in the sidebar's session context
 * menu. Coverage is the SAME derivation, scoped to one session:
 * GET /api/chats/[id] carries `coverage`. It re-derives per request and
 * vanishes entirely when the graph is off (the master kill-switch means no
 * extraction, so nothing to report).
 *
 * The manual affordance stays POST /api/graph/coverage/extract {chatId}
 * (409 = already running, BENIGN — the trigger raced us; the dock's
 * start-site nudge seam refreshes either way).
 */

/** Client-safe mirror of the server's SessionCoverage (src/server/chats.ts
 *  — the GET /api/chats/[id] `coverage` block). */
export interface SessionCoverage {
	totalMessages: number;
	coveredCount: number;
	uncoveredCount: number;
	coveredTokens: number;
	uncoveredTokens: number;
	running: boolean;
	lastFoldedAt: string | null;
	lastError?: string | null;
}

/** One session's coverage read — null on transport/404 (callers render
 *  nothing rather than a fake zero; the honest-render doctrine). */
async function fetchCoverage(chatId: string): Promise<SessionCoverage | null> {
	try {
		const res = await fetchChatRecordCoalesced(chatId);
		if (!res.ok) return null;
		const body = JSON.parse(res.text) as { coverage?: SessionCoverage | null };
		return body.coverage ?? null;
	} catch {
		return null;
	}
}

/** The chunk threshold + visibility, resolved through the SAME core
 *  resolver the server's effective settings use (fix, 2026-10-02): the
 *  meter denominates at exactly the number the extraction trigger waits
 *  for — the old hand-rolled `?? 4096` fallback drifted from the factory
 *  default (8192) and the meter read half the truth. Null on fetch
 *  failure → no reading. */
export interface GraphRead {
	enabled: boolean;
	chunkTokens: number;
}

/** Exported for the render pin: resolves the
 *  raw settings delta to the factory-true graph section. */
export async function fetchGraphRead(): Promise<GraphRead | null> {
	try {
		const body = await fetchSettingsBody();
		if (!body) return null;
		const graph = resolveSettings(body.settings ?? null).graph;
		return { enabled: graph.enabled, chunkTokens: graph.extractionChunkTokens };
	} catch {
		return null;
	}
}

export type RequestExtractResult =
	| { ok: true; started: boolean; running: boolean }
	| { ok: false; error: string };

/** The manual-extract seam, shared by surfaces and unit tests.
 *  202 started → { ok: true, started: true, running: true }
 *  200 nothing uncovered → { ok: true, started: false, running: false }
 *  409 already running (benign) → { ok: true, started: false, running: true }
 *  4xx/5xx/network → { ok: false, error } */
export async function requestExtract(chatId: string): Promise<RequestExtractResult> {
	try {
		const res = await fetch("/api/graph/coverage/extract", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ chatId }),
		});
		if (res.status === 409) {
			return { ok: true, started: false, running: true };
		}
		let body: { started?: unknown; error?: unknown } | null = null;
		try {
			body = (await res.json()) as { started?: unknown; error?: unknown };
		} catch {
			body = null;
		}
		if (res.ok) {
			const started = body?.started === true || res.status === 202;
			return { ok: true, started, running: started };
		}
		const message =
			typeof body?.error === "string" && body.error.trim().length > 0
				? body.error
				: "Could not start extraction.";
		return { ok: false, error: message };
	} catch {
		return { ok: false, error: "Could not reach the server to start extraction." };
	}
}

/** Serialize reads and coalesce any triggers that arrive during a read into
 * one trailing read. In particular, a POST reconciliation must use a read
 * started AFTER the POST, not share a pre-POST snapshot. A slow read still
 * publishes its result even when another poll or activity refresh is due. */
function useCoverageLoader(chatId: string, apply: (next: SessionCoverage | null) => void) {
	type Read = Promise<void>;
	const sessionRef = useRef<{ active: Read | null; queued: Read | null } | null>(null);
	useEffect(() => {
		const session = { active: null, queued: null };
		sessionRef.current = session;
		return () => { sessionRef.current = null; };
	}, [chatId]);
	return useCallback(() => {
		const session = sessionRef.current;
		if (!session) return Promise.resolve();
		const read = async () => {
			if (sessionRef.current !== session) return;
			session.queued = null;
			const next = await fetchCoverage(chatId);
			if (sessionRef.current === session) apply(next);
		};
		if (session.queued) return session.queued;
		const start = () => {
			const active = read().finally(() => {
				if (session.active === active) session.active = null;
			});
			session.active = active;
			return active;
		};
		if (!session.active) return start();
		session.queued = session.active.then(start);
		return session.queued;
	}, [chatId, apply]);
}

// ─── The sidebar context menu's coverage block ──────────────────────────────

/**
 * The info block at the bottom of the session context menu (owner-locked
 * redesign): what the extractor hasn't covered yet, plus the manual Extract
 * affordance — visually separated from Rename/Delete below (those stay the
 * two session-management actions). Fetched on menu open and on activity
 * refresh while mounted, polled at 2s while a run is in flight. No coverage (fetch failed, 404):
 * the whole block renders nothing — no fake zeros.
 */
export function CoverageMenuBlock({ chatId }: { chatId: string }) {
	return <SessionCoverageMenu key={chatId} chatId={chatId} />;
}

function SessionCoverageMenu({ chatId }: { chatId: string }) {
	const { refresh: refreshActivity } = useActivity();
	const [coverage, setCoverage] = useState<SessionCoverage | null>(null);
	const lastCoverageRef = useRef<SessionCoverage | null>(null);
	const [extracting, setExtracting] = useState(false); // optimistic until the server responds
	const [actionError, setActionError] = useState<string | null>(null);
	const [statusReadFailed, setStatusReadFailed] = useState(false);
	const submittingRef = useRef(false);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => { mountedRef.current = false; };
	}, []);

	const applyCoverage = useCallback((next: SessionCoverage | null) => {
		if (next === null) {
			setStatusReadFailed(true);
			return;
		}
		const prev = lastCoverageRef.current;
		// Clear a previous click error only when the server reports new
		// extraction activity or a changed outcome, not on a stale error read.
		if (next.running || (prev && (prev.lastError !== next.lastError || prev.lastFoldedAt !== next.lastFoldedAt))) {
			setActionError(null);
		}
		lastCoverageRef.current = next;
		setStatusReadFailed(false);
		setCoverage(next);
	}, []);
	const load = useCoverageLoader(chatId, applyCoverage);

	// On menu open and on every completed debounced activity refresh, including
	// failures/completions too fast for a running row to appear in the feed.
	useEffect(() => {
		void load();
	}, [load]);
	useActivityRefresh(() => {
		void load();
	});

	// While a run is in flight the block polls at 2s (the old panel's
	// open-only cadence, bounded to the running state) — the numbers
	// settle live and the block ends in "fully extracted".
	// ACCEPTED BY DESIGN (owner, 2026-10-02): the numbers move per fold,
	// and the events channel is per phase — that granularity gap is why
	// this bounded, run-scoped poll stays.
	useEffect(() => {
		if (coverage?.running !== true) return;
		const timer = setInterval(() => void load(), 2000);
		return () => clearInterval(timer);
	}, [load, coverage?.running]);

	if (coverage === null) return null;

	const onExtract = async () => {
		if (submittingRef.current) return;
		submittingRef.current = true;
		setActionError(null);
		setStatusReadFailed(false);
		setExtracting(true);
		try {
			const result = await requestExtract(chatId);
			if (result.ok && result.running) refreshActivity();
			if (!mountedRef.current) return;
			// Reconcile against authoritative coverage, including fast failures.
			// Apply the POST refusal AFTER the read so an older server error
			// cannot replace the current action's more useful error.
			await load();
			if (!mountedRef.current) return;
			if (!result.ok) setActionError(result.error);
		} finally {
			submittingRef.current = false;
			if (mountedRef.current) setExtracting(false);
		}
	};
	return (
		<CoverageMenuBody
			coverage={coverage}
			extracting={extracting}
			error={actionError ?? (statusReadFailed ? "Could not refresh extraction status." : null)}
			onExtract={() => void onExtract()}
		/>
	);
}

/** The block's presentational core (exported for static-render tests):
 *  the numbers, the running pulse, and the Extract affordance with its
 *  optimistic "Running" state. */
export function CoverageMenuBody({
	coverage,
	extracting,
	error,
	onExtract,
}: {
	coverage: SessionCoverage;
	/** Click-pending (optimistic) until the server says running. */
	extracting: boolean;
	error?: string | null;
	onExtract: () => void;
}) {
	const busy = coverage.running || extracting;
	const complete = coverage.uncoveredTokens === 0 && coverage.uncoveredCount === 0;
	const visibleError = !busy ? (error ?? coverage.lastError ?? null) : null;
	return (
		<div data-testid="ctx-coverage" className="flex flex-col gap-1 px-2.5 pt-1 pb-2">
			{busy ? (
				<span className="flex items-center gap-1.5 text-muted-foreground" data-testid="ctx-coverage-running">
					<span className="size-1.5 animate-pulse rounded-full bg-foreground/70" aria-hidden />
					extracting…
				</span>
			) : complete ? (
				<span className="text-muted-foreground">fully extracted</span>
			) : (
				<span className="flex flex-col">
					<span className="tabular-nums text-foreground">
						{formatTokens(coverage.uncoveredTokens)} tok uncovered
					</span>
					<span className="tabular-nums text-muted-foreground">
						{coverage.uncoveredCount} message{coverage.uncoveredCount === 1 ? "" : "s"} unextracted
					</span>
				</span>
			)}
			{visibleError && (
				<span
					data-testid="ctx-coverage-error"
					className="text-[11px] leading-snug text-destructive break-words"
				>
					{visibleError}
				</span>
			)}
			<button
				type="button"
				data-testid="ctx-extract"
				onClick={onExtract}
				disabled={busy || complete}
				className="flex items-center justify-center rounded-lg border px-2 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
			>
				{busy ? "Running" : "Extract"}
			</button>
		</div>
	);
}

/** One session's live coverage and graph settings. State is not reset on a
 *  `chatId` change: mount the caller per session. */
export function useSessionCoverage(chatId: string, refreshKey: number) {
	const [graph, setGraph] = useState<GraphRead | null>(null);
	const [coverage, setCoverage] = useState<SessionCoverage | null>(null);
	const [nonce, setNonce] = useState(0);

	// The dock's debounced activity refresh also observes fast runs and
	// preflight failures that never appear as a running row in a feed read.
	const feed = useActivity().feed;
	const applyCoverage = useCallback((next: SessionCoverage | null) => {
		if (next !== null) setCoverage(next);
	}, []);
	const load = useCoverageLoader(chatId, applyCoverage);

	useSettingsSaved((section) => {
		if (section === "graph") setNonce((n) => n + 1);
	});

	useEffect(() => {
		let alive = true;
		void fetchGraphRead().then((g) => alive && setGraph(g));
		return () => {
			alive = false;
		};
	}, [nonce]);

	useEffect(() => {
		void load();
	}, [load, refreshKey, nonce, feed]);

	// While a run is in flight: poll at 2s so the numbers move as folds land.
	// ACCEPTED BY DESIGN (owner, 2026-10-02): coverage changes per fold,
	// and the events channel is per phase — that granularity gap is why
	// this bounded, run-scoped poll stays.
	useEffect(() => {
		if (coverage?.running !== true) return;
		const timer = setInterval(() => void load(), 2000);
		return () => clearInterval(timer);
	}, [load, coverage?.running]);

	return { graph, coverage };
}

/** The session tools' coverage detail (exported for static-render tests):
 *  covered/uncovered tokens, message coverage, the threshold, the last
 *  fold's age. */
export function CoverageRingDetail({ coverage, chunkTokens }: { coverage: SessionCoverage; chunkTokens: number }) {
	return (
		<>
			<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				Extraction coverage
			</div>
			<div className="flex flex-col gap-1 text-muted-foreground">
				<div className="flex justify-between gap-2">
					<span>Uncovered</span>
					<span className="tabular-nums text-card-foreground">
						{formatTokens(coverage.uncoveredTokens)} tokens
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Covered</span>
					<span className="tabular-nums text-card-foreground">
						{formatTokens(coverage.coveredTokens)} tokens
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Messages</span>
					<span className="tabular-nums text-card-foreground">
						{coverage.coveredCount} / {coverage.totalMessages}
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Chunk threshold</span>
					<span className="tabular-nums text-card-foreground">
						{formatTokens(chunkTokens)} tokens
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Last extraction</span>
					<span className="tabular-nums text-card-foreground">
						{coverage.lastFoldedAt ? timeAgo(coverage.lastFoldedAt) : "—"}
					</span>
				</div>
				{coverage.running && (
					<div className="flex justify-between gap-2" data-testid="coverage-ring-running">
						<span>Status</span>
						<span className="text-card-foreground">extracting…</span>
					</div>
				)}
				{!coverage.running && coverage.lastError && (
					<div
						data-testid="coverage-ring-error"
						className="mt-1 border-t pt-1.5 text-[11px] leading-snug text-destructive break-words"
					>
						{coverage.lastError}
					</div>
				)}
			</div>
		</>
	);
}