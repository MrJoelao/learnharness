import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";

GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;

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
