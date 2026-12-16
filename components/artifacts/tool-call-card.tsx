"use client";

import { useEffect, type ReactNode } from "react";
import { Check, ChevronRight, Loader2, X } from "lucide-react";
import { FilePathChip } from "@/components/file-path-chip";
import type { ArtifactPartProps } from "@/src/core";
import { useAnnounceTool } from "./tool-announcer";
import { toolSummary } from "./tool-summary";

/**
 * The generic tool-call card (sources v1, 2026-09-19): a quiet, collapsed
 * one-liner per synchronous tool call — the tool name plus the headline
 * argument — expandable to the full input and output. The user's spec:
 * "at least the tool name; for read, the file name; everything collapsed
 * by default; not distracting — background stuff." Unregistered tools
 * still render nothing (chat.tsx's registry default); this card is only
 * for the learner-filesystem set (read/ls/find/grep) where the call IS
 * worth a trace in the transcript.
 */

interface ToolCallPart {
	type: string;
	state: string;
	toolCallId: string;
	input?: unknown;
	output?: unknown;
	errorText?: string;
}

/** The collapsed headline argument per tool: path for read/ls/show_image, pattern for
 *  find/grep — shown as given, never resolved (the absolute path lands in
 *  the expanded view when present in the output). */
function headlineArg(tool: string, input: unknown): string {
	const inp = (input ?? {}) as Record<string, unknown>;
	if (tool === "read" || tool === "ls" || tool === "show_image") {
		const p = typeof inp.path === "string" && inp.path.length > 0 ? inp.path : "~";
		return p;
	}
	if (typeof inp.pattern === "string") return inp.pattern;
	// list_propositions: the session id is the call's subject — the
	// collapsed line reads "list_propositions chat_…". Shown as given
	// (the id is exactly what list_sessions reported to the model).
	if (tool === "list_propositions" && typeof inp.session === "string" && inp.session.length > 0) {
		return inp.session;
	}
	return "";
}

/** Render a tool result body: plain strings verbatim, image-bearing read
 *  results show their text + an attachment note (the image itself is the
 *  model's — the learner sees only that it happened). */
function outputText(output: unknown): string | null {
	if (output == null) return null;
	if (typeof output === "string") return output;
	if (typeof output === "object" && "text" in (output as Record<string, unknown>)) {
		const o = output as { text?: unknown; images?: unknown[] };
		const text = typeof o.text === "string" ? o.text : null;
		const n = Array.isArray(o.images) ? o.images.length : 0;
		return n > 0 ? `${text ?? ""}\n[${n} image${n > 1 ? "s" : ""} attached to the model]`.trim() : text;
	}
	try {
		return JSON.stringify(output, null, 2);
	} catch {
		return String(output);
	}
}

function argValue(v: unknown): string {
	return typeof v === "string" ? v : JSON.stringify(v);
}

const PATH_TOOLS = new Set(["read", "ls", "show_image"]);

function chipPathOf(tool: string, input: unknown): string | null {
	if (!PATH_TOOLS.has(tool)) return null;
	const path = (input as { path?: unknown } | null)?.path;
	return typeof path === "string" && path.length > 0 ? path : null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<div>
			<div className="mb-1 text-xs font-medium text-muted-foreground">{title}</div>
			{children}
		</div>
	);
}

function InputSection({ input, chipPath }: { input: unknown; chipPath: string | null }) {
	const args = typeof input === "object" ? Object.entries(input as Record<string, unknown>) : [];
	return (
		<Section title="Input">
			{chipPath && <FilePathChip path={chipPath} className="mb-1" />}
			{args.length > 0 && (
				<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
					{args.map(([k, v]) => (
						<div key={k} className="contents">
							<dt className="text-muted-foreground">{k}</dt>
							<dd className="min-w-0 break-all font-mono text-[11px]">{argValue(v)}</dd>
						</div>
					))}
				</dl>
			)}
			<details className="mt-1">
				<summary className="cursor-pointer text-muted-foreground">Raw</summary>
				<pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed">
					{JSON.stringify(input, null, 2)}
				</pre>
			</details>
		</Section>
	);
}

function ResultSection({ errorText, out, settled }: { errorText: unknown; out: string | null; settled: boolean }) {
	if (typeof errorText === "string") {
		return (
			<Section title="Error">
				<pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-error">{errorText}</pre>
			</Section>
		);
	}
	if (out != null) {
		return (
			<Section title="Output">
				<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed">{out}</pre>
			</Section>
		);
	}
	return settled ? null : <div className="text-muted-foreground italic">running…</div>;
}

function CardHeader({ tool, arg, summary, state }: { tool: string; arg: string; summary: string | null; state: "failed" | "done" | "running" }) {
	const StateIcon = state === "failed" ? X : state === "done" ? Check : Loader2;
	const failedClass = state === "failed" ? "text-error" : "";
	return (
		<summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
			<StateIcon
				aria-hidden="true"
				className={`size-3 shrink-0 ${failedClass} ${state === "running" ? "animate-spin" : ""}`}
			/>
			<span className={`font-medium uppercase tracking-wide ${failedClass}`}>{tool}</span>
			{arg && <span className="truncate">{arg}</span>}
			{summary && <span className="truncate opacity-70">{summary}</span>}
			<ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open:rotate-90" />
		</summary>
	);
}

export function ToolCallCard({ part }: ArtifactPartProps) {
	const p = part as ToolCallPart;
	const tool = p.type.replace(/^tool-/, "");
	const out = outputText(p.output);
	const failed = p.state === "output-error" || typeof p.errorText === "string";
	const state = failed ? "failed" : p.state === "output-available" ? "done" : "running";
	const announce = useAnnounceTool();
	useEffect(() => announce(`${tool} ${state}`), [announce, tool, state]);
	return (
		<details data-testid="tool-call-card" data-tool={tool} className="group my-1 w-full max-w-2xl">
			<CardHeader tool={tool} arg={headlineArg(tool, p.input)} summary={failed ? null : toolSummary(tool, out)} state={state} />
			<div className="mt-2 space-y-2 rounded-xl border bg-card p-3 text-xs">
				{p.input != null && <InputSection input={p.input} chipPath={chipPathOf(tool, p.input)} />}
				<ResultSection errorText={p.errorText} out={out} settled={p.state === "output-available"} />
			</div>
		</details>
	);
}
