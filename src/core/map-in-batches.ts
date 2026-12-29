/** Process bounded batches in input order. Drain in-flight work before surfacing a failure. */
export async function mapInBatches<T, R>(
	items: readonly T[],
	size: number,
	map: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const results: R[] = [];
	for (let start = 0; start < items.length; start += size) {
		const batch = await Promise.allSettled(items.slice(start, start + size).map(async (item, index) => map(item, start + index)));
		for (const entry of batch) {
			if (entry.status === "rejected") throw entry.reason;
			results.push(entry.value);
		}
	}
	return results;
}
