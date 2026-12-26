"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ModelCatalogEntry, ModelsSettings, UserSettings } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useModelCatalog } from "@/components/model-catalog";
import { composerModelLabel } from "@/components/model-picker";
import { composeSlotModel } from "@/components/settings/agent-section";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { fetchSettingsBody } from "@/components/settings/settings-fetch";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { defaultOrderLevel, populateLevel, THINKING_LABEL } from "@/components/thinking-default";

/** Shell Desk-style flat borderless model & thinking selector bound to the strong slot. */
export function PlanModelControl({ disabled = false }: { disabled?: boolean }) {
	const { catalog, refresh } = useModelCatalog();
	const [models, setModels] = useState<ModelsSettings | null>();
	const [open, setOpen] = useState<"model" | "thinking" | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);

	const readRecord = useCallback((force = false) => {
		fetchSettingsBody(force)
			.then((body) => setModels(((body as UserSettings).models ?? {}) as ModelsSettings))
			.catch(() => setModels(null));
	}, []);

	useEffect(() => { readRecord(); }, [readRecord]);
	useSettingsSaved(() => readRecord(true));

	const selected = models?.strong?.model;
	const entry: ModelCatalogEntry | undefined = selected && catalog
		? catalog.models.find((m) => m.provider === selected.provider && m.id === selected.id)
		: undefined;
	const levels: ThinkingLevel[] = entry?.supportedLevels ? [...entry.supportedLevels] : [];
	const level: ThinkingLevel | undefined = models?.strong?.thinkingLevel;
	const shownLevel = level ?? (levels.length > 0 ? defaultOrderLevel(levels) : undefined);

	const save = useCallback(async (nextModel: { provider: string; id: string }, nextLevel?: ThinkingLevel) => {
		if (!models) return;
		const body = composeSlotModel(models, "strong", nextModel.provider, nextModel.id, nextLevel ?? "");
		const res = await fetch("/api/settings/models", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		if (res.ok) {
			setModels(body);
			notifySettingsSaved("models");
		}
	}, [models]);

	const modelText = selected ? composerModelLabel(selected.id) : "Select model";
	const thinkingText = shownLevel ? (THINKING_LABEL[shownLevel] ?? shownLevel).toLowerCase() : null;

	return (
		<div ref={containerRef} className="relative -ml-1.5 flex flex-wrap items-center gap-1" data-testid="plan-model-control">
			<button
				type="button"
				disabled={disabled}
				aria-label="Select model"
				aria-haspopup="listbox"
				aria-expanded={open === "model"}
				onClick={() => {
					if (open === "model") { setOpen(null); return; }
					refresh();
					setOpen("model");
				}}
				className="inline-flex h-7 items-center gap-1 rounded-md border border-transparent bg-transparent px-2 font-ui text-[13px] text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground disabled:opacity-50"
			>
				<span className="max-w-40 truncate">{modelText}</span>
				<ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
			</button>

			<button
				type="button"
				disabled={disabled || !selected || levels.length === 0}
				aria-label={thinkingText ? `Thinking level: ${thinkingText}` : "Thinking level"}
				aria-haspopup="listbox"
				aria-expanded={open === "thinking"}
				onClick={() => setOpen((cur) => (cur === "thinking" ? null : "thinking"))}
				className="inline-flex h-7 items-center gap-1 rounded-md border border-transparent bg-transparent px-2 font-ui text-[13px] text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
			>
				<span>{thinkingText ?? "—"}</span>
				<ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
			</button>

			{open === "model" && (
				<MenuShell
					anchorRef={containerRef}
					testid="plan-model-menu"
					onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					fitViewport
					menuClass="flex w-[22rem] max-w-[calc(100vw-1rem)] flex-col rounded-xl border lh-surface-raised p-2 text-xs"
				>
					<ModelMenuList
						models={catalog?.models}
						effectiveId={selected?.id}
						effectiveProvider={selected?.provider}
						onPick={(picked) => {
							setOpen(null);
							const nextLevel = populateLevel(level, picked.supportedLevels);
							void save({ provider: picked.provider, id: picked.id }, nextLevel);
						}}
					/>
				</MenuShell>
			)}

			{open === "thinking" && selected && levels.length > 0 && (
				<MenuShell
					anchorRef={containerRef}
					testid="plan-thinking-menu"
					onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					fitViewport
					menuClass="flex w-44 flex-col rounded-xl border lh-surface-raised p-1.5 text-xs"
				>
					<ThinkingMenuList
						levels={levels}
						effectiveLevel={shownLevel}
						onPick={(nextLevel) => {
							setOpen(null);
							void save(selected, nextLevel as ThinkingLevel);
						}}
					/>
				</MenuShell>
			)}
		</div>
	);
}
