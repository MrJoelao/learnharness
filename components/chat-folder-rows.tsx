import { useState, useRef, useEffect, type ReactNode } from "react";
import { FolderIcon, FolderOpenIcon, MoreVerticalIcon, PlusIcon } from "lucide-react";
import type { ChatFolder } from "@/src/core";
import { cn } from "@/lib/utils";
import { useAppearance } from "@/components/settings/appearance";
import type { DropPosition } from "@/components/chat-organization-interactions";
import { folderPaddingLeft, isActivateKey, keyTogglesFolder } from "@/components/chat-folder-tree-model";
import type { RowDragProps } from "@/components/chat-folder-tree-dnd";

export function FolderGlyph({ isOpen }: { isOpen: boolean }) {
	return isOpen ? <FolderOpenIcon className="size-3.5 text-primary/70" /> : <FolderIcon className="size-3.5" />;
}

/** Inline folder rename row (mirrors RenameRow). */
export function RenameFolderRow({
	folder,
	depth,
	isOpen,
	onCommit,
	onCancel,
}: {
	folder: ChatFolder;
	depth: number;
	isOpen: boolean;
	onCommit: (next: string) => void;
	onCancel: () => void;
}) {
	const { appearance: { compactSessionList: compact } } = useAppearance();
	const [draft, setDraft] = useState(folder.name);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const committedRef = useRef(false);
	const cancelledRef = useRef(false);

	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);

	const handleCommit = () => {
		if (committedRef.current || cancelledRef.current) return;
		committedRef.current = true;
		const trimmed = draft.trim();
		if (!trimmed || trimmed === folder.name) {
			onCancel();
		} else {
			onCommit(trimmed);
		}
	};

	const handleCancel = () => {
		if (committedRef.current || cancelledRef.current) return;
		cancelledRef.current = true;
		onCancel();
	};

	return (
		<div
			data-testid={`folder-rename-row-${folder.id}`}
			className="relative mb-0.5 flex w-full items-center rounded-lg bg-accent/40 py-1.5 pr-2"
			style={{ paddingLeft: `${folderPaddingLeft(depth)}px` }}
		>
			<span
				data-testid={`folder-rename-icon-${folder.id}`}
				className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
				aria-hidden="true"
			>
				<FolderGlyph isOpen={isOpen} />
			</span>
			<input
				ref={inputRef}
				value={draft}
				spellCheck={false}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={handleCommit}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						handleCommit();
					}
					if (e.key === "Escape") {
						e.stopPropagation();
						handleCancel();
					}
				}}
				aria-label="Rename folder"
				data-testid={`folder-rename-input-${folder.id}`}
				className={cn("lh-input w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-sm font-medium leading-snug text-foreground outline-none ml-1.5", compact ? "font-ui" : "font-prose")}
			/>
		</div>
	);
}

const DROP_INDICATOR_CLASS: Record<DropPosition, string | undefined> = {
	inside: "ring-2 ring-primary/80 bg-accent shadow-sm text-foreground",
	before: "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary before:content-['']",
	after: "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary after:content-['']",
	root: undefined,
};

const FOLDER_ACTION_CLASS = "flex size-4 items-center justify-center rounded-(--lh-radius-md-in2) text-muted-foreground/70 transition-colors hover:bg-accent-foreground/10 hover:text-foreground cursor-pointer";

function FolderActionButton({
	testId,
	label,
	onAction,
	children,
}: {
	testId: string;
	label: string;
	onAction: (e: React.MouseEvent<HTMLButtonElement>) => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			data-testid={testId}
			aria-label={label}
			onClick={(e) => {
				e.stopPropagation();
				onAction(e);
			}}
			className={FOLDER_ACTION_CLASS}
		>
			{children}
		</button>
	);
}

/** One folder row: click or Enter/Space toggles and selects, double-click renames, actions in hover. */
export function ChatFolderRow({
	folder,
	depth,
	isOpen,
	chatCount,
	selected,
	onToggle,
	onSelect,
	onRename,
	onNewSession,
	onContextMenu,
	onOpenOptions,
	draggable = true,
	dropIndicator,
	dragging = false,
	...dragProps
}: {
	folder: ChatFolder;
	depth: number;
	isOpen: boolean;
	chatCount: number;
	selected?: boolean;
	onToggle: () => void;
	onSelect?: () => void;
	onRename?: () => void;
	onNewSession?: () => void;
	onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
	onOpenOptions?: (e: React.MouseEvent<HTMLButtonElement>) => void;
	draggable?: boolean;
	dropIndicator?: DropPosition | null;
	dragging?: boolean;
} & Partial<RowDragProps>) {
	const { appearance: { compactSessionList: compact } } = useAppearance();
	// True only while the row's own click has toggled; any action-button click clears it first.
	const toggledByRowClickRef = useRef(false);
	const act = (fn: (e: React.MouseEvent<HTMLButtonElement>) => void) => (e: React.MouseEvent<HTMLButtonElement>) => {
		toggledByRowClickRef.current = false;
		fn(e);
	};
	return (
		<div
			role="button"
			tabIndex={0}
			aria-label={`Folder ${folder.name}`}
			data-testid={`folder-row-${folder.id}`}
			data-folder-id={folder.id}
			data-drop-inside={dropIndicator === "inside" ? "true" : undefined}
			data-drop-target={dropIndicator ?? undefined}
			draggable={draggable}
			{...dragProps}
			aria-expanded={isOpen}
			onContextMenu={onContextMenu}
			onClick={(e) => {
				// Only the first click of a double-click toggles and selects; the
				// second click (detail 2) is undone by onDoubleClick.
				if (e.detail > 1) return;
				onToggle();
				onSelect?.();
				toggledByRowClickRef.current = true;
			}}
			onDoubleClick={
				onRename
					? () => {
						if (toggledByRowClickRef.current) onToggle();
						toggledByRowClickRef.current = false;
						onRename();
					}
					: undefined
			}
			onKeyDown={(e) => {
				if (e.target !== e.currentTarget || !keyTogglesFolder(e.key, isOpen)) return;
				e.preventDefault();
				onToggle();
				if (isActivateKey(e.key)) onSelect?.();
			}}
			className={cn(
				"group relative mb-0.5 flex w-full items-center rounded-lg py-1.5 pr-2 transition-[color,background-color,transform,opacity] duration-(--lh-duration-180) ease-(--lh-ease) motion-reduce:transition-none cursor-pointer select-none text-muted-foreground hover:text-foreground hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
				selected && "bg-muted/20 ring-1 ring-border text-foreground",
				isOpen && !selected && "text-foreground",
				dropIndicator && DROP_INDICATOR_CLASS[dropIndicator],
				dragging && "opacity-50",
			)}
			style={{ paddingLeft: `${folderPaddingLeft(depth)}px` }}
		>
			<span
				data-testid={`folder-icon-${folder.id}`}
				className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
				aria-hidden="true"
			>
				<FolderGlyph isOpen={isOpen} />
			</span>

			<span className={cn("min-w-0 flex-1 truncate text-sm font-medium leading-snug text-foreground ml-1.5", compact ? "font-ui" : "font-prose")}>
				{folder.name}
			</span>

			<div className="flex items-center gap-1 shrink-0 ml-auto pl-1">
				<span
					data-testid={`folder-count-${folder.id}`}
					aria-label={`${chatCount} ${chatCount === 1 ? "item" : "items"}`}
					className="text-xs tabular-nums font-mono text-muted-foreground/60 shrink-0 select-none"
				>
					{chatCount}
				</span>

				{(onNewSession || onOpenOptions) && (
					<div
						className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
						onDoubleClick={(e) => e.stopPropagation()}
					>
						{onNewSession && (
							<FolderActionButton
								testId={`new-session-folder-${folder.id}`}
								label={`New session in ${folder.name}`}
								onAction={act(onNewSession)}
							>
								<PlusIcon className="size-3" />
							</FolderActionButton>
						)}
						{onOpenOptions && (
							<FolderActionButton
								testId={`folder-options-${folder.id}`}
								label={`Options for folder ${folder.name}`}
								onAction={act(onOpenOptions)}
							>
								<MoreVerticalIcon className="size-3" />
							</FolderActionButton>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/** Animated collapsible wrapper for smooth folder expansion and collapsing */
export function CollapsibleFolderContent({
	open,
	children,
}: {
	open: boolean;
	children: ReactNode;
}) {
	const [rendered, setRendered] = useState(open);
	const [animating, setAnimating] = useState(open);

	useEffect(() => {
		if (open) {
			setRendered(true);
			let raf2: number | undefined;
			const raf1 = requestAnimationFrame(() => {
				raf2 = requestAnimationFrame(() => {
					setAnimating(true);
				});
			});
			return () => {
				cancelAnimationFrame(raf1);
				if (raf2 !== undefined) cancelAnimationFrame(raf2);
			};
		} else {
			setAnimating(false);
			const timer = setTimeout(() => {
				setRendered(false);
			}, 180);
			return () => clearTimeout(timer);
		}
	}, [open]);

	if (!rendered && !open) return null;

	return (
		<div
			className={cn(
				"overflow-hidden transition-[grid-template-rows,opacity] duration-(--lh-duration-180)",
				animating && open ? "lh-folder-expand" : "lh-folder-collapse",
			)}
		>
			<div className="lh-folder-inner relative">
				{children}
			</div>
		</div>
	);
}
