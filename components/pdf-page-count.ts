import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";

GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;

export async function countPdfPages(file: File): Promise<number> {
	const data = new Uint8Array(await file.arrayBuffer());
	const loading = getDocument({ data });
	try {
		const document = await loading.promise;
		return document.numPages;
	} finally {
		await loading.destroy();
	}
}
