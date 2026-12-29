import React, { Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { navigateTo, useLocationSnapshot } from "./next-shims/navigation.tsx";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { ChatReplaced } from "@/components/chat-replaced";
import { AppearanceProvider } from "@/components/settings/appearance";
import AsciiVideo from "@/components/ascii-video";
import GlassRefraction from "@/components/glass-refraction";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { Home } from "@/components/home";
import { ComposerModelDisplay } from "@/components/model-picker";
import { NewSession } from "@/components/new-session";
import { ChatRouteBridge } from "@/components/chat-keep-alive";
import { ActivitiesCatalog } from "@/components/activities-catalog";
import { useGeneralSettings } from "@/components/settings/general-settings";
import { ArchivePage } from "@/components/archive-page";
import { PluginViewScreen } from "@/components/plugin-view";
import { WorkspaceScreen } from "@/components/workspace-screen";

type AppearanceProps = React.ComponentProps<typeof AppearanceProvider>;
type HomeProps = React.ComponentProps<typeof Home>;
type ModelDisplayProps = React.ComponentProps<typeof ComposerModelDisplay>;
type NewSessionProps = React.ComponentProps<typeof NewSession>;
type ChatBridgeProps = React.ComponentProps<typeof ChatRouteBridge>;
type ArchiveProps = React.ComponentProps<typeof ArchivePage>;
type WorkspaceProps = React.ComponentProps<typeof WorkspaceScreen>;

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
	}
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
	const routeKey = `${pathname}${search}`;
	const [bootState, setBootState] = useState<{ key: string; data: BootData } | null>(() => {
		if (window.__PHANTOM_INITIAL_BOOT__?.key === routeKey) {
			return window.__PHANTOM_INITIAL_BOOT__;
		}
		return null;
	});

	useEffect(() => {
		if (pathname === "/settings") {
			navigateTo("/chat/new", { replace: true });
			return;
		}
		if (bootState?.key === routeKey) return;
		let cancelled = false;
		fetch(`/__phantom/boot?path=${encodeURIComponent(routeKey)}`, { cache: "no-store" })
			.then((r) => r.json() as Promise<BootData>)
			.then((data) => {
				if (cancelled) return;
				if (data.kind === "redirect") {
					navigateTo(data.redirect, { replace: true });
					return;
				}
				setBootState({ key: routeKey, data });
			})
			.catch((err: unknown) => {
				console.error("[phantom] boot fetch failed:", err);
			});
		return () => {
			cancelled = true;
		};
	}, [pathname, routeKey, bootState?.key]);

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
		return (
			<div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
				Page not found
			</div>
		);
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
			return (
				<div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
					Route not found: {pathname}
				</div>
			);
	}
}

function PhantomApp() {
	const themeBoot = window.__PHANTOM_THEME__!;
	return (
		<>
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={themeBoot.appearance} initialTheme={themeBoot.theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>
									<RouteView />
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
