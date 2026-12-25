import { WorkspaceScreen } from "@/components/workspace-screen";
import { getPluginHost, initializePlugins } from "@/src/server";
import type { WorkspaceAvailability, WorkspaceRecord } from "@/src/core";

export const dynamic = "force-dynamic";

export default async function WorkspacePage({
	params,
}: {
	params: Promise<{ id: string }>;
}) {
	const { id } = await params;
	let initialWorkspace: WorkspaceRecord | null = null;
	let initialAvailability: WorkspaceAvailability | "not-found" | undefined;
	try {
		await initializePlugins();
		const host = await getPluginHost();
		if (host?.getWorkspace) {
			const result = host.getWorkspace(id);
			initialWorkspace = result.workspace;
			initialAvailability = result.availability;
		}
	} catch (err) {
		const status =
			typeof err === "object" && err !== null && "status" in err
				? (err as { status: unknown }).status
				: undefined;
		if (status === 404) {
			initialAvailability = "not-found";
		}
	}
	return (
		<WorkspaceScreen
			workspaceId={id}
			initialWorkspace={initialWorkspace}
			initialAvailability={initialAvailability}
		/>
	);
}
