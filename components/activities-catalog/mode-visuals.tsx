import { useState } from "react";
import { cn } from "@/lib/utils";
import type { PluginModeMetadata } from "@/src/core";
import {
	BookOpenIcon,
	BrainIcon,
	CalculatorIcon,
	CodeIcon,
	FlaskConicalIcon,
	GraduationCapIcon,
	LayoutGridIcon,
	LightbulbIcon,
	NetworkIcon,
	PuzzleIcon,
	TargetIcon,
} from "lucide-react";

/** Stably identify a mode by its canonical (pluginId, modeId) pair to prevent collisions. */
export function getModeKey(pluginId: string, modeId: string): string {
	return `${pluginId}:${modeId}`;
}

const MODE_ICONS = new Map([
	["BookOpen", BookOpenIcon],
	["Brain", BrainIcon],
	["Calculator", CalculatorIcon],
	["Code", CodeIcon],
	["FlaskConical", FlaskConicalIcon],
	["GraduationCap", GraduationCapIcon],
	["Lightbulb", LightbulbIcon],
	["Network", NetworkIcon],
	["Puzzle", PuzzleIcon],
	["Target", TargetIcon],
]);

export function getModeIcon(iconName?: string) {
	return (iconName !== undefined && MODE_ICONS.get(iconName)) || LayoutGridIcon;
}

const DIFFICULTY_LEVELS: Record<string, number> = { advanced: 3, intermediate: 2 };

export function DifficultyDots({ difficulty }: { difficulty?: string }) {
	const level = (difficulty !== undefined && DIFFICULTY_LEVELS[difficulty]) || 1;
	return (
		<span className="inline-flex items-center gap-0.5" aria-hidden="true">
			{[1, 2, 3].map(dot => (
				<span key={dot} className={cn("size-1.5 rounded-full", level >= dot ? "bg-foreground/85" : "bg-muted-foreground/30")} />
			))}
		</span>
	);
}

export function DefaultModeBanner({
	mode,
	iconName,
	className,
	iconNode,
}: {
	mode: { pluginId: string; id: string; icon?: string };
	iconName?: string;
	className?: string;
	iconNode?: React.ReactNode;
}) {
	const Icon = getModeIcon(iconName ?? mode.icon);
	return (
		<div className={cn("relative w-full h-full bg-muted/40 flex items-center justify-center overflow-hidden select-none", className)}>
			<svg className="absolute inset-0 w-full h-full opacity-10 text-foreground" fill="none" aria-hidden="true">
				<defs>
					<pattern id={`quiet-grid-${mode.pluginId}-${mode.id}`} width="20" height="20" patternUnits="userSpaceOnUse">
						<path d="M 20 0 L 0 0 0 20" fill="none" stroke="currentColor" strokeWidth="0.5" />
					</pattern>
				</defs>
				<rect width="100%" height="100%" fill={`url(#quiet-grid-${mode.pluginId}-${mode.id})`} />
			</svg>

			<div className="relative z-10 flex size-11 items-center justify-center rounded-xl border border-border lh-surface-floating text-foreground/80 shadow-xs">
				{iconNode ?? <Icon className="size-5 stroke-[1.5]" />}
			</div>
		</div>
	);
}

/** Mode artwork with the generated banner as the fallback when there is no image or it fails to load. */
export function ModeImage({
	imageUrl,
	mode,
	draggable,
	className,
}: {
	imageUrl: string | null;
	mode: PluginModeMetadata;
	draggable?: boolean;
	className: string;
}) {
	const [imageFailed, setImageFailed] = useState(false);
	if (!imageUrl || imageFailed) return <DefaultModeBanner mode={mode} iconName={mode.icon} />;
	return (
		/* eslint-disable-next-line @next/next/no-img-element */
		<img
			src={imageUrl}
			alt={mode.name}
			draggable={draggable}
			className={className}
			onError={() => setImageFailed(true)}
		/>
	);
}
