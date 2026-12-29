import Link from "next/link";
import { ArchiveIcon, DumbbellIcon, FileUpIcon, GraduationCapIcon, LayoutGridIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { ActivitySection } from "@/components/activity-dock";
import { MenuShell } from "@/components/menu-shell";
import { PluginSidebarActions } from "@/components/plugin-chrome";
import { Hint } from "@/components/ui/hint";
import { useSafeRouter } from "@/components/use-safe-router";
import type { useSidebarMenus } from "@/components/use-sidebar-menus";

interface SidebarFooterProps {
	newSessionMenu: ReturnType<typeof useSidebarMenus>["newSessionMenu"];
	activitiesEnabled: boolean;
	hasActiveJobs: boolean;
	pathname: string;
	isArchiveMode: boolean;
	onNewSession: () => void;
	onStartPractice: () => void;
	onOpenFile: () => void;
	onOpenArchive: () => void;
	openSettings: () => void;
}

export function SidebarFooter({
	newSessionMenu,
	activitiesEnabled,
	hasActiveJobs,
	pathname,
	isArchiveMode,
	onNewSession,
	onStartPractice,
	onOpenFile,
	onOpenArchive,
	openSettings,
}: SidebarFooterProps) {
	const { isNewMenuOpen, setIsNewMenuOpen, newMenuAnchorRef } = newSessionMenu;
	const router = useSafeRouter();
	const prefetchArchive = () => router.prefetch("/archive");

	return (
		<>
			{/* Native session entry points share the plugin placement grid. */}
			<PluginSidebarActions>
				{/* Simple borderless New session row with popover menu */}
				<div className="relative px-2 py-0.5">
					<Hint label="New session" action="new-session" side="right">
						<button
							ref={newMenuAnchorRef}
							type="button"
							data-testid="new-menu-trigger"
							aria-haspopup="true"
							aria-expanded={isNewMenuOpen}
							onClick={() => setIsNewMenuOpen((v) => !v)}
							onKeyDown={(e) => {
								if (e.key === "ArrowUp" || e.key === "ArrowDown") {
									e.preventDefault();
									setIsNewMenuOpen(true);
								}
							}}
							className={cn(
								"flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer",
								isNewMenuOpen && "bg-accent text-foreground",
							)}
						>
							<PlusIcon className="size-3 shrink-0" />
							<span>New session</span>
						</button>
					</Hint>

					{isNewMenuOpen && (
						<MenuShell
							anchorRef={newMenuAnchorRef}
							testid="new-unified-menu"
							data-testid="new-unified-menu"
							preferredSide="up"
							align="left"
							menuClass="flex w-64 flex-col rounded-xl border border-border lh-surface-raised text-xs shadow-2xl overflow-hidden"
							onClose={(reason) => {
								setIsNewMenuOpen(false);
								if (reason === "escape") newMenuAnchorRef.current?.focus();
								return "closed";
							}}
						>
							{/* Session Mode Options */}
							<div className="p-1.5 flex flex-col gap-1">
								<button
									type="button"
									data-testid="new-session"
									onClick={() => {
										setIsNewMenuOpen(false);
										void onNewSession();
									}}
									className="lh-new-session-option group flex items-start gap-2.5 rounded-lg p-2 text-left transition-[background-color,color,scale] duration-(--lh-duration) hover:bg-accent cursor-pointer active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100"
								>
									<div className="flex size-7 shrink-0 items-center justify-center">
										<GraduationCapIcon className="size-3.5 text-foreground/80" />
									</div>
									<div className="flex flex-col min-w-0">
										<span className="font-medium text-foreground text-xs leading-none">Teach</span>
										<span className="text-xs text-muted-foreground/80 mt-1 truncate">Learn with a tutor</span>
									</div>
								</button>

								<button
									type="button"
									data-testid="new-session-practice"
									onClick={() => {
										setIsNewMenuOpen(false);
										onStartPractice();
									}}
									className="lh-new-session-option group flex items-start gap-2.5 rounded-lg p-2 text-left transition-[background-color,color,scale] duration-(--lh-duration) hover:bg-accent cursor-pointer active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100"
								>
									<div className="flex size-7 shrink-0 items-center justify-center">
										<DumbbellIcon className="size-3.5 text-foreground/80" />
									</div>
									<div className="flex flex-col min-w-0">
										<span className="font-medium text-foreground text-xs leading-none">Practice</span>
										<span className="text-xs text-muted-foreground/80 mt-1 truncate">Quiz and active recall</span>
									</div>
								</button>
								<button
									type="button"
									data-testid="open-local-file"
									onClick={() => {
										setIsNewMenuOpen(false);
										newMenuAnchorRef.current?.focus();
										onOpenFile();
									}}
									className="lh-new-session-option group flex items-start gap-2.5 rounded-lg p-2 text-left transition-[background-color,color,scale] duration-(--lh-duration) hover:bg-accent cursor-pointer active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100"
								>
									<span className="flex size-7 shrink-0 items-center justify-center">
										<FileUpIcon className="size-3.5 text-foreground/80" />
									</span>
									<span className="flex flex-col min-w-0">
										<span className="font-medium text-foreground text-xs leading-none">Open file</span>
										<span className="mt-1 truncate text-xs text-muted-foreground/80">PDF, Markdown, TXT, LaTeX</span>
									</span>
								</button>
							</div>
						</MenuShell>
					)}
				</div>

				{activitiesEnabled && (
					<div className="px-2 py-0.5">
						<Hint label="Activities" action="toggle-activities" side="right">
							<Link
								href="/activities"
								data-testid="activities-nav-button"
								aria-label="Activities"
								className={cn(
									"inline-flex w-fit items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer",
									pathname?.startsWith("/activities") && "bg-accent text-foreground font-semibold",
								)}
							>
								<LayoutGridIcon className="size-3" />
								<span>Activities</span>
							</Link>
						</Hint>
					</div>
				)}
			</PluginSidebarActions>

			{/* Divider above Archive / Settings */}
			<div className="mx-2 my-1 border-t border-border" />

			{/* Archive navigation entry button */}
			<div className="px-2 py-0.5">
				<Hint label="Archive" action="toggle-archive" side="right">
					<button
						type="button"
						data-testid="archive-nav-button"
						aria-label="Browse archive"
						onClick={onOpenArchive}
						onPointerEnter={prefetchArchive}
						onFocus={prefetchArchive}
						className={cn(
							"flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer",
							(pathname === "/archive" || isArchiveMode) && "bg-accent text-foreground font-semibold",
						)}
					>
						<ArchiveIcon className="size-3" />
						<span>Archive</span>
					</button>
				</Hint>
			</div>

			{hasActiveJobs && <ActivitySection />}

			<div className="px-2 pb-2 pt-0.5">
				<Hint label="Settings" action="open-settings" side="right">
					<button
						type="button"
						onClick={() => openSettings()}
						data-testid="settings-entry"
						className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
					>
						<SettingsIcon className="size-3" />
						<span>Settings</span>
					</button>
				</Hint>
			</div>
		</>
	);
}
