import React, { Component, Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { navigateTo, useLocationSnapshot, useRefreshToken } from "./next-shims/navigation.tsx";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { ChatReplaced } from "@/components/chat-replaced";
import { AppearanceProvider } from "@/components/settings/appearance";
import AsciiVideo from "@/components/ascii-video";
import GlassRefraction from "@/components/glass-refraction";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { ComposerModelDisplay } from "@/components/model-picker";
import { useGeneralSettings } from "@/components/settings/general-settings";
import type { Home as HomeType } from "@/components/home";
import type { NewSession as NewSessionType } from "@/components/new-session";
import type { ChatRouteBridge as ChatRouteBridgeType } from "@/components/chat-keep-alive";
import type { ArchivePage as ArchivePageType } from "@/components/archive-page";
import type { WorkspaceScreen as WorkspaceScreenType } from "@/components/workspace-screen";

const Home = lazy(() => import("@/components/home").then((m) => ({ default: m.Home })));
const NewSession = lazy(() => import("@/components/new-session").then((m) => ({ default: m.NewSession })));
const ChatRouteBridge = lazy(() => import("@/components/chat-keep-alive").then((m) => ({ default: m.ChatRouteBridge })));
const ActivitiesCatalog = lazy(() => import("@/components/activities-catalog").then((m) => ({ default: m.ActivitiesCatalog })));
const ArchivePage = lazy(() => import("@/components/archive-page").then((m) => ({ default: m.ArchivePage })));
const PluginViewScreen = lazy(() => import("@/components/plugin-view").then((m) => ({ default: m.PluginViewScreen })));
const WorkspaceScreen = lazy(() => import("@/components/workspace-screen").then((m) => ({ default: m.WorkspaceScreen })));

type AppearanceProps = React.ComponentProps<typeof AppearanceProvider>;
type HomeProps = React.ComponentProps<typeof HomeType>;
type ModelDisplayProps = React.ComponentProps<typeof ComposerModelDisplay>;
type NewSessionProps = React.ComponentProps<typeof NewSessionType>;
type ChatBridgeProps = React.ComponentProps<typeof ChatRouteBridgeType>;
type ArchiveProps = React.ComponentProps<typeof ArchivePageType>;
type WorkspaceProps = React.ComponentProps<typeof WorkspaceScreenType>;

type BootData =
	| { kind: "home"; props: { modelSeed: ModelDisplayProps["seed"]; initialConfigured: HomeProps["initialConfigured"]; rendering: HomeProps["rendering"] } }
	| { kind: "chat-new"; props: { modelSeed: ModelDisplayProps["seed"]; initialConfigured: NewSessionProps["initialConfigured"]; mode: NewSessionProps["mode"]; folderId: NewSessionProps["folderId"] } }
	| { kind: "chat"; props: ChatBridgeProps }
	| { kind: "archive"; props: ArchiveProps }
	| { kind: "workspace"; props: WorkspaceProps }
	| { kind: "redirect"; redirect: string }
	| { kind: "not-found"; notFound: true }
	| { kind: "client-only"; props: Record<string, never> };

declare global {
	interface Window {
		__PHANTOM_THEME__?: {
			appearance: AppearanceProps["initialAppearance"];
			theme: AppearanceProps["initialTheme"];
		};
		__PHANTOM_INITIAL_BOOT__?: {
			key: string;
			data: BootData;
		};
		__PHANTOM_DEV_RELOAD__?: boolean;
	}
}

interface ErrorBoundaryState {
	error: Error | null;
}

class RouteErrorBoundary extends Component<{ resetKey: string; children: React.ReactNode }, ErrorBoundaryState> {
	override state: ErrorBoundaryState = { error: null };

	static getDerivedStateFromError(error: Error): ErrorBoundaryState {
		return { error };
	}

	override componentDidUpdate(prevProps: { resetKey: string }) {
		if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
			this.setState({ error: null });
		}
	}

	override componentDidCatch(error: Error, info: React.ErrorInfo) {
		console.error("[phantom] render error:", error, info.componentStack);
	}

	override render() {
		if (this.state.error) {
			return (
				<div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
					<h1 className="text-base font-medium text-foreground">Something went wrong</h1>
					<p className="max-w-md text-xs text-muted-foreground">{this.state.error.message}</p>
					<div className="flex items-center gap-2">
						<button
							type="button"
							onClick={() => this.setState({ error: null })}
							className="rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground hover:bg-accent"
						>
							Try again
						</button>
						<button
							type="button"
							onClick={() => window.location.reload()}
							className="rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
						>
							Reload page
						</button>
					</div>
				</div>
			);
		}
		return this.props.children;
	}
}

function NotFoundView({ pathname }: { pathname: string }) {
	return (
		<div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
			<span className="font-mono text-xs text-muted-foreground">404</span>
			<h1 className="text-base font-medium text-foreground">Page not found</h1>
			<p className="text-xs text-muted-foreground">{pathname}</p>
			<button
				type="button"
				onClick={() => navigateTo("/", { replace: false })}
				className="mt-1 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground hover:bg-accent"
			>
				Go home
			</button>
		</div>
	);
}

function ActivitiesRoute() {
	const { activities } = useGeneralSettings();
	useEffect(() => {
		if (activities === false) navigateTo("/", { replace: true });
	}, [activities]);
	if (activities === false) return null;
	return <ActivitiesCatalog />;
}

function RouteView() {
	const { pathname, search } = useLocationSnapshot();
	const refreshToken = useRefreshToken();
	const routeKey = `${pathname}${search}`;
	const [bootState, setBootState] = useState<{ key: string; token: number; data: BootData } | null>(() => {
		if (window.__PHANTOM_INITIAL_BOOT__?.key === routeKey) {
			return { ...window.__PHANTOM_INITIAL_BOOT__, token: 0 };
		}
		return null;
	});

	useEffect(() => {
		if (pathname === "/settings") {
			navigateTo("/chat/new", { replace: true });
			return;
		}
		if (pathname === "/study-hub") {
			navigateTo("/activities", { replace: true });
			return;
		}
		if (bootState?.key === routeKey && bootState.token === refreshToken) return;
		let cancelled = false;
		fetch(`/__phantom/boot?path=${encodeURIComponent(routeKey)}`, { cache: "no-store" })
			.then((r) => r.json() as Promise<BootData>)
			.then((data) => {
				if (cancelled) return;
				if (data.kind === "redirect") {
					navigateTo(data.redirect, { replace: true });
					return;
				}
				setBootState({ key: routeKey, token: refreshToken, data });
			})
			.catch((err: unknown) => {
				console.error("[phantom] boot fetch failed:", err);
			});
		return () => {
			cancelled = true;
		};
	}, [pathname, routeKey, refreshToken, bootState?.key, bootState?.token]);

	if (pathname === "/activities") {
		return <ActivitiesRoute />;
	}
	const pluginMatch = /^\/plugins\/([^/]+)\/([^/]+)$/.exec(pathname);
	if (pluginMatch) {
		return (
			<PluginViewScreen
				pluginId={decodeURIComponent(pluginMatch[1]!)}
				viewId={decodeURIComponent(pluginMatch[2]!)}
			/>
		);
	}

	if (!bootState || bootState.key !== routeKey) {
		return null;
	}

	const { data } = bootState;
	if (data.kind === "not-found") {
		return <NotFoundView pathname={pathname} />;
	}

	switch (data.kind) {
		case "home":
			return (
				<ComposerModelDisplay seed={data.props.modelSeed}>
					<Home initialConfigured={data.props.initialConfigured} rendering={data.props.rendering} />
				</ComposerModelDisplay>
			);
		case "chat-new":
			return (
				<ComposerModelDisplay seed={data.props.modelSeed}>
					<NewSession
						initialConfigured={data.props.initialConfigured}
						mode={data.props.mode}
						folderId={data.props.folderId}
					/>
				</ComposerModelDisplay>
			);
		case "chat":
			return <ChatRouteBridge key={data.props.chatId} {...data.props} />;
		case "archive":
			return (
				<Suspense fallback={null}>
					<ArchivePage
						initialFolders={data.props?.initialFolders}
						initialItems={data.props?.initialItems}
						initialActiveFolders={data.props?.initialActiveFolders}
					/>
				</Suspense>
			);
		case "workspace":
			return (
				<WorkspaceScreen
					workspaceId={data.props.workspaceId}
					initialWorkspace={data.props.initialWorkspace}
					initialAvailability={data.props.initialAvailability}
				/>
			);
		default:
			return <NotFoundView pathname={pathname} />;
	}
}

function useDevReload() {
	useEffect(() => {
		if (!window.__PHANTOM_DEV_RELOAD__) return;
		const es = new EventSource("/__phantom/dev-events");
		es.addEventListener("css", () => {
			for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
				const u = new URL(link.href);
				u.searchParams.set("t", String(Date.now()));
				link.href = u.toString();
			}
		});
		es.addEventListener("reload", () => {
			window.location.reload();
		});
		return () => es.close();
	}, []);
}

function PhantomApp() {
	useDevReload();
	const themeBoot = window.__PHANTOM_THEME__!;
	const { pathname, search } = useLocationSnapshot();
	return (
		<>
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={themeBoot.appearance} initialTheme={themeBoot.theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>
									<RouteErrorBoundary resetKey={`${pathname}${search}`}>
										<Suspense fallback={null}>
											<RouteView />
										</Suspense>
									</RouteErrorBoundary>
								</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
				<ChatReplaced />
			</ServerEventsProvider>
			<UpdateBanner />
			<GlassRefraction />
			<AsciiVideo />
		</>
	);
}

const rootEl = document.getElementById("root")!;
createRoot(rootEl).render(<PhantomApp />);
