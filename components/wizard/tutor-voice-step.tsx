"use client";
/**
 * The "Tutor voice" wizard step: one segmented control per dimension, values
 * from the closed TUTOR_VOICE_OPTIONS (no free text), a preview of a sample
 * tutor message in the draft voice, and Save. Nothing reaches the tutor until
 * Save.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_TUTOR_VOICE, TUTOR_VOICE_DIMENSIONS, TUTOR_VOICE_OPTIONS, parseTutorVoice, type TutorVoice, type TutorVoiceDimension } from "@/src/core";

const DIMENSION_LABELS: Readonly<Record<TutorVoiceDimension, string>> = {
	tone: "Tone",
	formality: "Address",
	length: "Length",
	examples: "Examples",
	humor: "Humor",
};

const VALUE_LABELS: { readonly [D in TutorVoiceDimension]: Readonly<Record<TutorVoice[D], string>> } = {
	tone: { neutral: "Neutral", warm: "Warm", direct: "Direct" },
	formality: { tu: "Informal (tu)", lei: "Formal (Lei)" },
	length: { concise: "Concise", balanced: "Balanced", detailed: "Detailed" },
	examples: { few: "Few", analogies: "Analogies", many: "Many examples" },
	humor: { none: "None", light: "Light" },
};

type Preview = { readonly kind: "text"; readonly text: string } | { readonly kind: "error"; readonly message: string };

const field = (body: unknown, key: string): unknown =>
	typeof body === "object" && body !== null ? Object.getOwnPropertyDescriptor(body, key)?.value : undefined;

async function errorMessage(res: Response, fallback: string): Promise<string> {
	const error = field(await res.json().catch(() => null), "error");
	return typeof error === "string" ? error : `${fallback}: ${res.status}`;
}

export function TutorVoiceStep() {
	const [draft, setDraft] = useState<TutorVoice>(DEFAULT_TUTOR_VOICE);
	const [saved, setSaved] = useState<TutorVoice | null>(null);
	const [loaded, setLoaded] = useState(false);
	const [status, setStatus] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
	const [preview, setPreview] = useState<Preview | null>(null);
	const [busy, setBusy] = useState<"preview" | "save" | null>(null);
	const inflight = useRef<AbortController | null>(null);

	useEffect(() => () => inflight.current?.abort(), []);

	useEffect(() => {
		let cancelled = false;
		fetch("/api/tutor-voice")
			.then(async (res) => {
				if (!res.ok) throw new Error(await errorMessage(res, "Load failed"));
				return res.json();
			})
			.then((body: unknown) => {
				if (cancelled) return;
				const voice = parseTutorVoice(field(body, "voice"));
				if (!voice) throw new Error("Load failed: unexpected response");
				const configured = field(body, "configured") === true;
				setDraft(voice);
				setSaved(configured ? voice : null);
				setLoaded(true);
			})
			.catch((error: unknown) => { if (!cancelled) setStatus({ ok: false, text: error instanceof Error ? error.message : "Could not load the tutor voice." }); });
		return () => { cancelled = true; };
	}, []);

	const choose = useCallback(<D extends TutorVoiceDimension>(dimension: D, value: TutorVoice[D]) => {
		setDraft((current) => ({ ...current, [dimension]: value }));
		setPreview(null);
		setStatus(null);
	}, []);

	async function run(kind: "preview" | "save") {
		if (inflight.current) return;
		const controller = new AbortController();
		const { signal } = controller;
		inflight.current = controller;
		const sent = draft;
		setBusy(kind);
		setStatus(null);
		try {
			if (kind === "preview") {
				const res = await fetch("/api/tutor-voice/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sent), signal });
				const body: unknown = await res.json().catch(() => null);
				if (signal.aborted) return;
				const text = field(body, "text");
				const error = field(body, "error");
				setPreview(res.ok && typeof text === "string" ? { kind: "text", text } : { kind: "error", message: typeof error === "string" ? error : `Preview failed: ${res.status}` });
			} else {
				const res = await fetch("/api/tutor-voice", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(sent), signal });
				if (!res.ok) throw new Error(await errorMessage(res, "Save failed"));
				if (signal.aborted) return;
				setSaved(sent);
				setStatus({ ok: true, text: "Saved" });
			}
		} catch (error: unknown) {
			if (!signal.aborted) setStatus({ ok: false, text: error instanceof Error ? error.message : "Request failed." });
		} finally {
			if (inflight.current === controller) {
				inflight.current = null;
				setBusy(null);
			}
		}
	}

	const dirty = saved === null || TUTOR_VOICE_DIMENSIONS.some((d) => saved[d] !== draft[d]);

	return (
		<div data-testid="tutor-voice-step" className="flex flex-col gap-4">
			<p className="text-xs text-muted-foreground">How the tutor speaks to you. It shapes the tone and length of replies; your Personal instructions still have the last word.</p>
			{TUTOR_VOICE_DIMENSIONS.map((dimension) => (
				<div key={dimension} role="radiogroup" aria-label={DIMENSION_LABELS[dimension]} data-testid={`voice-${dimension}`} className="flex flex-col gap-1.5">
					<span className="text-xs text-muted-foreground/70">{DIMENSION_LABELS[dimension]}</span>
					<div className="flex flex-wrap gap-1.5">
						{TUTOR_VOICE_OPTIONS[dimension].map((value) => {
							const labels: Readonly<Record<string, string>> = VALUE_LABELS[dimension];
							const selected = draft[dimension] === value;
							return (
								<button
									key={value}
									type="button"
									role="radio"
									aria-checked={selected}
									data-testid={`voice-${dimension}-${value}`}
									disabled={!loaded || busy !== null}
									onClick={() => choose(dimension, value)}
									className={`lh-pill flex cursor-pointer items-center border text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${selected ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:bg-accent"}`}
								>
									{labels[value]}
								</button>
							);
						})}
					</div>
				</div>
			))}
			<div className="flex items-center gap-3 text-xs">
				<button type="button" data-testid="voice-preview" disabled={!loaded || busy !== null} onClick={() => void run("preview")} className="lh-pill flex cursor-pointer items-center border border-border text-xs text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40">{busy === "preview" ? "Generating…" : "Preview"}</button>
				<button type="button" data-testid="voice-save" disabled={!loaded || busy !== null || !dirty} onClick={() => void run("save")} className="lh-pill flex cursor-pointer items-center border border-foreground bg-foreground text-xs text-background transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40">Save</button>
				{status && <span role="status" data-testid="voice-status" className={status.ok ? "text-muted-foreground" : "text-destructive"}>{status.text}</span>}
			</div>
			{preview && (
				preview.kind === "text"
					? <p data-testid="voice-preview-text" className="lh-surface-subtle whitespace-pre-wrap rounded-md border border-border p-3 text-sm text-foreground">{preview.text}</p>
					: <p role="alert" data-testid="voice-preview-error" className="text-xs text-destructive">{preview.message}</p>
			)}
		</div>
	);
}
