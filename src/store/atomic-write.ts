/**
 * Crash-safe file replacement for the store adapters (#403).
 *
 * writeFileAtomicSync(file, text) writes a temp beside the target, fsyncs it,
 * and renames it over the target. On this path readers see the old bytes or
 * the complete new bytes. Callers keep building the exact bytes and keep
 * their own mkdirSync. Previously in-place writers explicitly opt into the
 * Windows compatibility fallback; previously atomic writers do not.
 *
 *   writeFileAtomicSync(file, JSON.stringify(record, null, "\t"));
 *   writeFileAtomicSync(AUTH_FILE, text, { mode: 0o600 }); // secrets
 *   removeLeftoverTemps(file); // after deleting `file`
 *
 * Limits:
 *  - The rename path protects against process interruption during writes.
 *    The folder is not fsynced: this is not a power-loss durability guarantee.
 *  - No locking: two writers of one file still race, and the last one wins.
 *  - Windows refuses to rename over files another process holds open
 *    (antivirus, the Search indexer, backup tools). The rename is retried for
 *    about 100 ms, blocking the thread. If still held, only callers with
 *    allowInPlaceFallback save in place (the pre-#403 interruption risk),
 *    and never through a symlink.
 *    The fsynced temp stays until that write lands, and is kept if it fails
 *    midway. Other callers throw, leaving the old file untouched.
 *  - Rename replaces the named path, including a symlink, not its referent.
 *  - Crashes can leave `<file>.tmp-<uuid>` beside the target. Store listings
 *    only read names ending in .json or .md, so they skip it.
 *  - New files get `mode` (default 0o666 minus umask), not the old file's.
 */

import fs from "node:fs"; // default import on purpose: tests patch fs.renameSync on this object, namespace imports would not see it
import path from "node:path";
import * as fsp from "node:fs/promises";
import { randomUUID } from "node:crypto";

const TEMP_MARKER = ".tmp-";
const RENAME_RETRY_MS = 100;

/** Replace `file` with `text` (UTF-8). Throws on failure, with the old file
 *  untouched, except when the in-place fallback fails midway: then the temp
 *  file beside it keeps the complete new bytes. */
export function writeFileAtomicSync(file: string, text: string, options?: { mode?: number; allowInPlaceFallback?: boolean }): void {
	const tmp = path.join(/* turbopackIgnore: true */ path.dirname(file), `${path.basename(file)}${TEMP_MARKER}${randomUUID()}`);
	let target: number;
	try {
		const fd = fs.openSync(/* turbopackIgnore: true */ tmp, "wx", options?.mode ?? 0o666);
		try {
			if (options?.mode !== undefined) fs.fchmodSync(fd, options.mode); // umask may have cleared bits of the create mode
			fs.writeFileSync(fd, text, "utf-8");
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		// `file` goes to renameSync exactly as given: test fault hooks match on it.
		if (renameRetryingSync(tmp, file, options?.allowInPlaceFallback ?? false)) return;
		target = fs.openSync(/* turbopackIgnore: true */ file, "w"); // held past the retry: save in place, as before #403
	} catch (error) {
		removeTemp(tmp); // the target was not touched
		throw error;
	}
	try {
		fs.writeFileSync(target, text, "utf-8"); // if this fails, the temp is kept: it is the only complete copy
	} finally {
		fs.closeSync(target);
	}
	console.warn(`[store] ${file} is held open by another program; saved it in place`);
	removeTemp(tmp);
}

/** Stage large writes off the event loop, then check the caller's write guard
 *  and publish atomically in the same turn. */
export async function writeFileAtomic(file: string, text: string, beforePublish: () => void): Promise<void> {
	const staged = await stageAtomicWrite(file, text);
	try {
		beforePublish();
		staged.publish();
	} finally {
		staged.discard();
	}
}

export async function stageAtomicWrite(file: string, text: string) {
	const tmp = `${file}${TEMP_MARKER}${randomUUID()}`;
	try {
		const fd = await fsp.open(/* turbopackIgnore: true */ tmp, "wx");
		try {
			await fd.writeFile(text, "utf-8");
			await fd.sync();
		} finally {
			await fd.close();
		}
	} catch (error) {
		removeTemp(tmp);
		throw error;
	}
	let pending = true;
	return {
		publish() {
			renameRetryingSync(tmp, file, false);
			pending = false;
		},
		discard() {
			if (pending) removeTemp(tmp);
			pending = false;
		},
	};
}

/**
 * Move `fromPath` to `toPath` atomically when possible, creating `toPath`'s
 * parent directory, retrying Windows sharing violations, and falling back to
 * copy + fsync + atomic rename + unlink across filesystems (`EXDEV`).
 */
export function moveFileRetryingSync(fromPath: string, toPath: string): void {
	fs.mkdirSync(path.dirname(toPath), { recursive: true });
	try {
		renameRetryingSync(fromPath, toPath, false);
		return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
	}
	const tmp = path.join(/* turbopackIgnore: true */ path.dirname(toPath), `.tmp-move-${randomUUID()}`);
	try {
		fs.copyFileSync(/* turbopackIgnore: true */ fromPath, tmp);
		const fd = fs.openSync(/* turbopackIgnore: true */ tmp, "r+");
		try {
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		renameRetryingSync(tmp, toPath, false);
		fs.unlinkSync(/* turbopackIgnore: true */ fromPath);
	} catch (error) {
		removeTemp(tmp);
		throw error;
	}
}

/** Delete temp files that crashes left beside `file`. Call it after deleting `file`,
 *  or leftovers would keep the deleted record's newest bytes on disk. */
export function removeLeftoverTemps(file: string): void {
	const prefix = `${path.basename(file)}${TEMP_MARKER}`;
	let names: string[];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ path.dirname(file));
	} catch (error) {
		// No folder means no leftovers. Anything else is reported, not thrown:
		// the record itself is already deleted.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not look for temp files beside ${file}:`, error);
		return;
	}
	for (const name of names) if (name.startsWith(prefix)) removeTemp(path.join(/* turbopackIgnore: true */ path.dirname(file), name));
}

/** True when the rename landed. False only when the caller allows the
 *  Windows compatibility fallback and sharing violations outlast the retry. */
function renameRetryingSync(tmp: string, file: string, allowInPlaceFallback: boolean): boolean {
	const deadline = Date.now() + RENAME_RETRY_MS;
	for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
		try {
			fs.renameSync(/* turbopackIgnore: true */ tmp, file);
			return true;
		} catch (error) {
			if (!isSharingViolation(error, file)) throw error;
			if (Date.now() >= deadline) {
				// Opening a symlink with "w" would truncate its referent instead of
				// replacing the named path. Retrying may succeed; fallback must not.
				if (allowInPlaceFallback && !fs.lstatSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
				throw error;
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay); // sleep without spinning
		}
	}
}

/** Windows rename errors that held handles explain (on the target, or on
 *  the fresh temp file when scanners open it). Read-only files or folders
 *  at the target fail the same way, but waiting can't fix those. */
function isSharingViolation(error: unknown, file: string): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) return false;
	let stat: fs.Stats | undefined;
	try {
		stat = fs.statSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
	} catch {
		return false; // can't tell: report the rename error itself
	}
	if (!stat) return true; // no target yet: the handle is on the temp file
	return stat.isFile() && (stat.mode & 0o200) !== 0;
}

function removeTemp(tmp: string): void {
	try {
		fs.unlinkSync(/* turbopackIgnore: true */ tmp); // not rmSync: on Node 25 for Windows it silently skips paths with non-ASCII characters
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not remove temp file ${tmp}:`, error); // harmless: listings skip it
	}
}

/** ENOENT can also mean a dangling symlink in the file or its ancestors.
 * Walk up to the nearest existing entry and confirm it is a usable
 * directory before treating `file` as absent. */
export function fileIsAbsent(file: string): boolean {
	let candidate = file;
	for (;;) {
		try { fs.lstatSync(/* turbopackIgnore: true */ candidate); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
			const parent = path.dirname(candidate);
			if (parent === candidate) return false;
			candidate = parent;
			continue;
		}
		if (candidate === file) return false;
		try {
			if (!fs.statSync(/* turbopackIgnore: true */ candidate).isDirectory()) return false;
			fs.accessSync(/* turbopackIgnore: true */ candidate, fs.constants.R_OK | fs.constants.X_OK);
			return true;
		} catch { return false; }
	}
}
