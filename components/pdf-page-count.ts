import { getDocument } from "./pdf-client";

export async function countPdfPages(file: File): Promise<number> {
	const url = URL.createObjectURL(file);
	try {
		const loading = getDocument({ url, disableStream: true, disableAutoFetch: true, disableFontFace: true });
		try {
			const document = await loading.promise;
			return document.numPages;
		} finally {
			await loading.destroy();
		}
	} finally {
		URL.revokeObjectURL(url);
	}
}
