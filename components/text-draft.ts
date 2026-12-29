export function createTextDraft(initial = "") {
	let value = initial;
	const listeners = new Set<() => void>();
	return {
		get: () => value,
		hasText: () => Boolean(value.trim()),
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => { listeners.delete(listener); };
		},
		set(update: string | ((current: string) => string)) {
			const next = typeof update === "function" ? update(value) : update;
			if (next === value) return;
			value = next;
			for (const listener of listeners) listener();
		},
	};
}
