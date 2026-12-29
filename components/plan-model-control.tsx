"use client";

import { memo, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDownIcon, SearchIcon } from "lucide-react";
import { resolveSlot, supportsTopicPlanner, type EffectiveModelSpec, type ModelCatalogEntry } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { MODEL_CATALOG_LOAD_ERROR, useModelCatalog } from "@/components/model-catalog";
import { fetchSettingsBody } from "@/components/settings/settings-fetch";
import { useSettingsSaved } from "@/components/settings-signal";
import { resolveCatalogThinkingLevel } from "@/components/thinking-default";

export function usePlanModelDefault() {
	const [strong, setStrong] = useState<EffectiveModelSpec>();
	const request = useRef<symbol | undefined>(undefined);
	const readRecord = useCallback((force = false) => {
		const version = Symbol();
		request.current = version;
		void fetchSettingsBody(force).then((body) => {
			if (version === request.current && body) {
				setStrong(resolveSlot(body.settings?.models?.strong) ?? undefined);
			}
		});
	}, []);
	useEffect(() => {
		readRecord();
		return () => { request.current = undefined; };
	}, [readRecord]);
	useSettingsSaved(() => readRecord(true));
	return strong;
}

// Ported from Shell Desk 1.1.2, src/core/model-search.ts and
// src/ui/assistant/index.ts. The host shell handles placement and Escape.
function normalize(value: string): string {
	return value.toLowerCase().replace(/[\s_\-:/.]+/g, "");
}

function filterModels(models: readonly ModelCatalogEntry[], query: string): ModelCatalogEntry[] {
	const terms = query.toLowerCase().split(/\s+/).map(normalize).filter(Boolean);
	if (terms.length === 0) return [...models];
	return models.filter((model) => {
		const haystack = normalize(`${model.name ?? ""} ${model.id} ${model.provider}`);
		return terms.every((term) => haystack.includes(term));
	});
}

const chipClass = "inline-flex h-7 min-w-0 items-center gap-1 rounded-md border border-transparent bg-transparent px-2 font-ui text-[13px] text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground disabled:opacity-50";

function modelKey(model: Pick<ModelCatalogEntry, "provider" | "id">): string {
	return `${model.provider}:${model.id}`;
}

export const PlanModelControl = memo(function PlanModelControl({ selected, onChange, disabled = false, preview = false, triggerRef }: {
	selected?: EffectiveModelSpec;
	onChange?: (selection: EffectiveModelSpec) => void;
	disabled?: boolean;
	preview?: boolean;
	triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
	const { catalog, failed, refreshing, refresh } = useModelCatalog(!preview);
	const [menu, setMenu] = useState<"model" | "thinking" | null>(null);
	const localModelAnchor = useRef<HTMLButtonElement>(null);
	const modelAnchor = triggerRef ?? localModelAnchor;
	const thinkingAnchor = useRef<HTMLButtonElement>(null);
	const [query, setQuery] = useState("");
	const [activeKey, setActiveKey] = useState<string>();
	const search = useRef<HTMLInputElement>(null);
	const modelList = useRef<HTMLDivElement>(null);
	const models = catalog?.models ?? [];
	const isSelected = (model: ModelCatalogEntry) => model.provider === selected?.provider && model.id === selected.id;
	const entry = models.find(isSelected);
	const incompatible = selected !== undefined && !supportsTopicPlanner(selected.provider);
	const levels = !incompatible && entry?.reasoning ? entry.supportedLevels : [];
	const level = entry && !incompatible
		? resolveCatalogThinkingLevel(selected?.thinkingLevel, entry.supportedLevels)
		: undefined;
	const visible = menu === "model" ? filterModels(models.filter((model) => supportsTopicPlanner(model.provider)), query) : [];
	const active = visible.find((model) => modelKey(model) === activeKey)
		?? (query.trim() ? undefined : visible.find(isSelected))
		?? visible[0];
	const open = disabled ? null : menu;
	const anchor = open === "thinking" ? thinkingAnchor : modelAnchor;

	useEffect(() => {
		const outside = (event: PointerEvent) => {
			if (!(event.target instanceof Node)) return;
			if (modelAnchor.current?.contains(event.target) || thinkingAnchor.current?.contains(event.target)) return;
			if (event.target instanceof Element && event.target.closest('[data-testid="plan-model-menu"], [data-testid="plan-thinking-menu"]')) return;
			setMenu(null);
		};
		if (!open) return;
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [modelAnchor, open]);

	const close = (restoreFocus: boolean) => {
		setMenu(null);
		if (restoreFocus) anchor.current?.focus({ preventScroll: true });
		return "closed" as const;
	};
	const chooseModel = (model: ModelCatalogEntry | undefined) => {
		if (!model) return;
		onChange?.({ provider: model.provider, id: model.id, thinkingLevel: selected?.thinkingLevel });
		close(true);
	};

	return (
		<div className="-ml-1.5 flex flex-wrap items-center gap-1" data-testid="plan-model-control">
			<button ref={modelAnchor} type="button" disabled={disabled} aria-label="Select model" aria-haspopup="listbox" aria-expanded={open === "model"}
				onClick={() => {
					if (open === "model") { close(true); return; }
					refresh();
					setQuery("");
					setActiveKey(undefined);
					setMenu("model");
				}}
				className={chipClass}
			>
				<span className="max-w-40 truncate">{entry?.name || selected?.id || "Select model"}</span>
				{incompatible && <span className="text-destructive">Unavailable</span>}
				<ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
			</button>
			<button ref={thinkingAnchor} type="button" disabled={disabled || !levels.length} aria-label={`Thinking level: ${level ?? "Unavailable"}`} aria-haspopup="menu" aria-expanded={open === "thinking"}
				onClick={() => setMenu(open === "thinking" ? null : "thinking")} className={chipClass}>
				<span>{level ?? "Unavailable"}</span>
				<ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
			</button>
			{open === "model" && (
				<MenuShell anchorRef={modelAnchor} testid="plan-model-menu" onClose={(reason) => close(reason === "escape")}
					preferredSide="up" align="left" fitViewport highlightOptions={false}
					menuClass="lh-surface-raised flex w-90 max-w-[calc(100vw-1rem)] flex-col rounded-lg border text-sm">
					<div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3 text-muted-foreground">
						<SearchIcon aria-hidden="true" className="size-4 shrink-0" />
						<input ref={search} type="text" role="combobox" aria-expanded="true" aria-controls="plan-model-options"
							aria-activedescendant={active ? `plan-model-option-${encodeURIComponent(modelKey(active))}` : undefined}
							aria-label="Search models" placeholder="Search models" autoComplete="off" spellCheck={false} value={query}
							className="h-8 min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
							onFocus={() => modelList.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" })}
							onChange={(event) => {
								setQuery(event.target.value);
								setActiveKey(undefined);
								if (modelList.current) modelList.current.scrollTop = 0;
							}}
							onKeyDown={(event) => {
								if (!visible.length || event.nativeEvent.isComposing) return;
								if (event.key === "Enter") {
									event.preventDefault();
									chooseModel(active);
								}
								if (event.key === "ArrowUp" || event.key === "ArrowDown") {
									event.preventDefault();
									const index = active ? visible.indexOf(active) : 0;
									const next = (index + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length;
									const nextModel = visible[next];
									if (!nextModel) return;
									setActiveKey(modelKey(nextModel));
									modelList.current?.children[next]?.scrollIntoView({ block: "nearest" });
								}
							}}
						/>
					</div>
					<div ref={modelList} id="plan-model-options" role="listbox" aria-label="Select model" className="flex max-h-69 flex-col gap-0.5 overflow-y-auto p-1">
						{visible.map((model) => (
							<button type="button" role="option" tabIndex={-1} aria-selected={isSelected(model)} data-active={model === active}
								id={`plan-model-option-${encodeURIComponent(modelKey(model))}`} key={modelKey(model)}
								className="flex h-8 shrink-0 items-center justify-between gap-3 rounded-md px-2 text-left text-muted-foreground transition-colors data-[active=true]:bg-accent data-[active=true]:text-foreground aria-selected:text-foreground"
								onPointerEnter={() => setActiveKey(modelKey(model))} onClick={() => chooseModel(model)}>
								<span className="min-w-0 truncate">
									{model.name || model.id}
									{isSelected(model) && <span aria-hidden="true" className="ml-2 inline-block size-1 rounded-full bg-(--lh-success) align-middle" />}
								</span>
								<span className="shrink-0 font-mono text-xs text-muted-foreground">{model.provider}</span>
							</button>
						))}
					</div>
					{failed && (
						<div className="flex items-center justify-between gap-2 px-2 py-2">
							<span role="status" className="text-muted-foreground">{MODEL_CATALOG_LOAD_ERROR}</span>
							<button type="button" className={chipClass} onClick={() => {
								search.current?.focus();
								refresh();
							}}>Retry</button>
						</div>
					)}
					{!failed && !visible.length && (
						<div role="status" className="px-2 py-3 text-center text-muted-foreground">
							{refreshing || !catalog ? "Loading models…" : "No models found"}
						</div>
					)}
				</MenuShell>
			)}
			{open === "thinking" && entry && (
				<MenuShell anchorRef={thinkingAnchor} testid="plan-thinking-menu" onClose={(reason) => close(reason === "escape")}
					preferredSide="up" menuClass="lh-surface-raised flex w-56 flex-col gap-0.5 rounded-xl border p-2 text-xs">
					<div role="menu" aria-label="Thinking level">
						{levels.map((option) => (
							<button type="button" role="menuitemradio" aria-checked={level === option} key={option}
								className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-card-foreground transition-colors hover:bg-muted"
								onClick={() => {
									onChange?.({ provider: entry.provider, id: entry.id, thinkingLevel: option });
									close(true);
								}}>
								{option}
							</button>
						))}
					</div>
				</MenuShell>
			)}
		</div>
	);
});
