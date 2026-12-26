/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice.
 *
 * Fast-boot path: check for a pending sync restore journal with a single
 * dependency-free stat. When no restore is pending, defer heavy module imports
 * (sync/chokidar/googleapis, pi-ai catalog, plugins, topic-split recovery) off
 * the blocking /healthz path so the HTTP server binds immediately. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		const [{ setDefaultAutoSelectFamilyAttemptTimeout }, fs, path, { PATHS }] = await Promise.all([
			import("node:net"),
			import("node:fs"),
			import("node:path"),
			import("./config.ts"),
		]);
		setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const journalPath = path.join(/* turbopackIgnore: true */ PATHS.data, "sync", "restore-journal.json");

		if (fs.existsSync(/* turbopackIgnore: true */ journalPath)) {
			const { recoverPendingSyncRestore } = await import("./src/server/sync/engine.ts");
			const { setRestoreBlocked, setRestoreSwapping } = await import("./src/core/restore-gate.ts");
			try {
				await recoverPendingSyncRestore();
			} catch (error) {
				setRestoreBlocked(true);
				setRestoreSwapping(true);
				console.error("[sync] Pending restore recovery failed; keeping restore gates closed and skipping plugin/sync startup:", error);
				throw error;
			}
		}

		// Defer non-blocking initialization until after Next.js finishes binding the
		// HTTP server so /healthz and first paint are not stalled by eager imports.
		const runBackgroundInit = async () => {
			const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
			try { initializeModelCatalog(); }
			catch (error) { console.error("[models] Catalog initialization failed:", error); }

			const { migrateTeacherOverridesToStyle } = await import("./src/server/teaching-styles.ts");
			try { migrateTeacherOverridesToStyle(); }
			catch (error) { console.error("[styles] Teacher override migration failed:", error); }

			const { initializePlugins } = await import("./src/server/plugins.ts");
			try { await initializePlugins(); }
			catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }

			const { isRestoreBlocked } = await import("./src/core/restore-gate.ts");
			if (!isRestoreBlocked()) {
				const { recoverTopicSplitCommits } = await import("./src/server/topic-split-commit.ts");
				try { await recoverTopicSplitCommits(); }
				catch (error) { console.error("[topic-split] v3 commit recovery failed:", error); }
			}

			if (!isRestoreBlocked()) {
				const { recoverTopicSplits } = await import("./src/server/topic-split.ts");
				try { await recoverTopicSplits(); }
				catch (error) { console.error("[topic-split] Recovery failed:", error); }
			}

			// Only import the full SyncEngine (chokidar + googleapis) when sync is enabled in settings.
			const { readSettings } = await import("./src/store/settings.ts");
			if (readSettings()?.sync?.enabled) {
				try {
					const { getSyncEngine } = await import("./src/server/sync/engine.ts");
					void getSyncEngine().start();
				} catch (error) {
					console.error("[sync] SyncEngine startup failed:", error);
				}
			}
		};

		setImmediate(() => { void runBackgroundInit(); });
	}
}
