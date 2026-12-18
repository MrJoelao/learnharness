import { cn } from "@/lib/utils";
import { ArrowRightIcon, BookOpenIcon, Loader2Icon } from "lucide-react";

/** Clickable, keyboard-activatable card frame; clicks and keys that land on a nested button are left to it. */
export function CardShell({
	onOpen,
	stateClassName,
	style,
	children,
	...dataAttrs
}: {
	onOpen: () => void;
	stateClassName: string;
	style?: React.CSSProperties;
	children: React.ReactNode;
	"aria-label": string;
	"data-testid": string;
	"data-plugin-id": string;
	"data-mode-key"?: string;
	"data-mode-id"?: string;
	"data-action-id"?: string;
}) {
	return (
		<div
			{...dataAttrs}
			tabIndex={0}
			role="button"
			style={style}
			onClick={(e) => {
				if ((e.target as HTMLElement | null)?.closest?.("button")) return;
				onOpen();
			}}
			onKeyDown={(e) => {
				if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
					e.preventDefault();
					onOpen();
				}
			}}
			className={cn(
				"group relative rounded-xl border flex flex-col justify-between text-left overflow-hidden h-full activities-card-enter",
				stateClassName,
			)}
		>
			{children}
		</div>
	);
}

export const CARD_IDLE_CLASS = "border-border bg-card hover:shadow-xs cursor-pointer transition-colors duration-(--lh-duration)";
export const CARD_BUSY_CLASS = "border-foreground/30 bg-card shadow-xs cursor-wait";

export function CardBusyBar() {
	return <div className="absolute top-0 inset-x-0 h-0.5 z-20 bg-foreground/30" />;
}

export function CardArtwork({ children }: { children: React.ReactNode }) {
	return (
		<div className="relative w-full h-24 overflow-hidden border-b border-border shrink-0 bg-muted/40">
			{children}
		</div>
	);
}

export function CardFooter({
	onReadme,
	onAction,
	busy,
	disabled,
	actionLabel,
	busyLabel,
	ariaLabel,
	testId,
}: {
	onReadme: () => void;
	onAction: (e: React.MouseEvent) => void;
	busy: boolean;
	disabled: boolean;
	actionLabel: string;
	busyLabel: string;
	ariaLabel: string;
	testId: string;
}) {
	return (
		<div className="h-10 px-3.5 sm:px-4 border-t border-border flex items-center justify-between gap-2 mt-auto bg-muted/10 shrink-0">
			<span
				onClick={(e) => {
					e.stopPropagation();
					onReadme();
				}}
				className="text-[11px] text-muted-foreground/70 hover:text-foreground transition-colors flex items-center gap-1.5 font-medium py-1 px-1.5 -ml-1.5 rounded-md hover:bg-muted/40 cursor-pointer"
			>
				<BookOpenIcon className="size-3 text-muted-foreground/60" />
				<span>Readme</span>
			</span>

			<button
				type="button"
				onClick={onAction}
				disabled={disabled}
				aria-label={ariaLabel}
				data-testid={testId}
				className={cn(
					"text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md transition-colors flex items-center gap-1.5 border-0 bg-transparent shadow-none hover:shadow-none outline-none focus-visible:ring-1 focus-visible:ring-ring shrink-0 ml-auto select-none",
					busy
						? "text-muted-foreground cursor-wait"
						: disabled
							? "text-muted-foreground/40 cursor-not-allowed pointer-events-none"
							: "text-muted-foreground/70 hover:text-foreground hover:bg-muted/40 cursor-pointer",
				)}
			>
				{busy ? (
					<>
						<Loader2Icon className="size-3 animate-spin text-muted-foreground" />
						<span>{busyLabel}</span>
					</>
				) : (
					<>
						<span>{actionLabel}</span>
						<ArrowRightIcon className="size-3 text-muted-foreground/60" />
					</>
				)}
			</button>
		</div>
	);
}
