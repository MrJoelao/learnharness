"use client";

import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { DownloadIcon, GraduationCapIcon, ImageIcon, Link2Icon, Loader2Icon, SearchIcon, UploadIcon } from "lucide-react";
import type { DashboardCover } from "@/components/dashboard-layout";
import { cn } from "@/lib/utils";

interface CoverPhotoResult {
	id: string;
	title: string;
	url: string;
	thumbUrl: string;
	credit: string;
	source: "openverse" | "wikimedia";
}

type CoverTab = "gallery" | "upload" | "link" | "photos";

const GALLERY_GRADIENTS: readonly { id: string; label: string; value: string }[] = [
	{ id: "obsidian", label: "Obsidian mist", value: "linear-gradient(120deg, #1b1d24 0%, #2b2f3a 52%, #17181d 100%)" },
	{ id: "parchment", label: "Warm parchment", value: "linear-gradient(120deg, #3a3129 0%, #5c4b3c 55%, #2b241e 100%)" },
	{ id: "slate-dawn", label: "Slate dawn", value: "linear-gradient(120deg, #1e293b 0%, #475569 52%, #94a3b8 100%)" },
	{ id: "copper", label: "Copper dusk", value: "linear-gradient(125deg, #2c1e1c 0%, #7c3f2c 55%, #d08c60 100%)" },
	{ id: "forest", label: "Botanical", value: "linear-gradient(120deg, #14261f 0%, #284b3e 52%, #52796f 100%)" },
	{ id: "cobalt", label: "Deep cobalt", value: "linear-gradient(120deg, #131c31 0%, #1d3557 52%, #457b9d 100%)" },
	{ id: "terracotta", label: "Terracotta", value: "linear-gradient(120deg, #5f2c27 0%, #b35340 55%, #e29578 100%)" },
	{ id: "paper", label: "Soft paper", value: "linear-gradient(120deg, #d6d3cd 0%, #e7e5e0 55%, #c7c3ba 100%)" },
];

const GALLERY_TEXTURES: readonly { id: string; label: string; value: string }[] = [
	{
		id: "blueprint",
		label: "Architectural grid",
		value: "radial-gradient(circle at 20% 20%, rgba(148,163,184,0.18), transparent 55%), linear-gradient(90deg, rgba(148,163,184,0.09) 1px, transparent 1px), linear-gradient(rgba(148,163,184,0.09) 1px, transparent 1px), linear-gradient(135deg, #171c26 0%, #202736 100%)",
	},
	{
		id: "linen",
		label: "Warm linen",
		value: "repeating-linear-gradient(135deg, rgba(255,255,255,0.03) 0px, rgba(255,255,255,0.03) 2px, transparent 2px, transparent 8px), linear-gradient(120deg, #2b2622 0%, #3d352e 55%, #231f1c 100%)",
	},
	{
		id: "nordic",
		label: "Nordic fog",
		value: "radial-gradient(ellipse at 75% 30%, rgba(203,213,225,0.22), transparent 58%), linear-gradient(120deg, #1f252e 0%, #333e4d 50%, #1c2129 100%)",
	},
	{
		id: "library",
		label: "Oxford study",
		value: "radial-gradient(ellipse at 25% 75%, rgba(180,130,85,0.22), transparent 60%), linear-gradient(120deg, #1e1815 0%, #352820 55%, #1a1512 100%)",
	},
];

const QUICK_PHOTO_TOPICS = ["architecture", "library", "minimal", "desk", "mountains", "botanical"];

function compressImageToDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(new Error("Could not read image file."));
		reader.onload = () => {
			const img = new Image();
			img.onerror = () => reject(new Error("Unsupported image format."));
			img.onload = () => {
				const maxW = 1600;
				const scale = Math.min(1, maxW / img.width, 1600 / img.height);
				const width = Math.max(1, Math.round(img.width * scale));
				const height = Math.max(1, Math.round(img.height * scale));
				const canvas = document.createElement("canvas");
				canvas.width = width;
				canvas.height = height;
				const ctx = canvas.getContext("2d");
				if (!ctx) {
					reject(new Error("Canvas unavailable."));
					return;
				}
				ctx.drawImage(img, 0, 0, width, height);
				const data = canvas.toDataURL("image/jpeg", 0.82);
				if (data.length > 1024 * 1024) { reject(new Error("Image is too large. Try a smaller image.")); return; }
				resolve(data);
			};
			img.src = String(reader.result);
		};
		reader.readAsDataURL(file);
	});
}

export function DashboardCoverBanner({
	cover,
	onChange,
	icon,
	compact = false,
}: {
	cover: DashboardCover | undefined;
	onChange: (next: DashboardCover | undefined) => void;
	icon?: ReactNode;
	compact?: boolean;
}) {
	const [pickerOpen, setPickerOpen] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [tab, setTab] = useState<CoverTab>("gallery");
	const [repositioning, setRepositioning] = useState(false);
	const [draftPositionY, setDraftPositionY] = useState(cover?.positionY ?? 50);
	const [linkInput, setLinkInput] = useState("");
	const [linkError, setLinkError] = useState("");
	const [applyingLink, setApplyingLink] = useState(false);
	const [uploadError, setUploadError] = useState("");
	const [brokenImageUrl, setBrokenImageUrl] = useState<string | null>(null);
	const [photoQuery, setPhotoQuery] = useState("architecture");
	const [photos, setPhotos] = useState<CoverPhotoResult[]>([]);
	const [loadingPhotos, setLoadingPhotos] = useState(false);
	const [photosError, setPhotosError] = useState("");

function isSafeCoverImageUrl(value: string): boolean {
	if (!value || /[\r\n]/.test(value)) return false;
	if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) return true;
	try {
		const parsed = new URL(value);
		return parsed.protocol === "https:" || parsed.protocol === "http:";
	} catch {
		return false;
	}
}

function escapeCssUrl(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, "");
}

	const popoverRef = useRef<HTMLDivElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const photoRequest = useRef(0);
	const linkRequest = useRef(0);
	const photosInitialized = useRef(false);
	const draftPositionYRef = useRef(draftPositionY);
	draftPositionYRef.current = draftPositionY;
	const photoQueryRef = useRef(photoQuery);
	photoQueryRef.current = photoQuery;
	const fetchPhotosRef = useRef<(query: string) => Promise<void>>(async () => {});
	const repositionCleanupRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		return () => {
			repositionCleanupRef.current?.();
			repositionCleanupRef.current = null;
		};
	}, []);

	useEffect(() => {
		if (!repositioning) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setDraftPositionY(cover?.positionY ?? 50);
				setRepositioning(false);
			} else if (event.key === "Enter" && cover && cover.kind === "image") {
				onChange({ ...cover, positionY: draftPositionYRef.current });
				setRepositioning(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [repositioning, cover, onChange]);

	useEffect(() => {
		setDraftPositionY(cover?.positionY ?? 50);
	}, [cover?.positionY]);

	useEffect(() => {
		if (!pickerOpen) return;
		const onPointerDown = (event: PointerEvent) => {
			if (!popoverRef.current?.contains(event.target as Node)) {
				setPickerOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setPickerOpen(false);
		};
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [pickerOpen]);

	async function fetchPhotos(query: string) {
		const trimmed = query.trim();
		if (!trimmed) return;
		const request = ++photoRequest.current;
		setLoadingPhotos(true);
		setPhotos([]);
		setPhotosError("");
		try {
			const res = await fetch(`/api/cover-photos?q=${encodeURIComponent(trimmed)}`);
			if (!res.ok) throw new Error("Photo search unavailable.");
			const data = (await res.json()) as { items?: CoverPhotoResult[] };
			if (request !== photoRequest.current) return;
			const list = Array.isArray(data.items) ? data.items : [];
			setPhotos(list);
			if (list.length === 0) {
				setPhotosError("No wide photos found. Try another keyword.");
			}
		} catch {
			if (request !== photoRequest.current) return;
			setPhotosError("Could not reach photo search. You can still use Gallery, Upload, or Link.");
		} finally {
			if (request === photoRequest.current) setLoadingPhotos(false);
		}
	}

	fetchPhotosRef.current = fetchPhotos;

	useEffect(() => {
		if (!pickerOpen) {
			photosInitialized.current = false;
			return;
		}
		if (tab === "photos" && !photosInitialized.current) {
			photosInitialized.current = true;
			void fetchPhotosRef.current(photoQueryRef.current);
		}
	}, [pickerOpen, tab]);

	function handleStartReposition(event: ReactPointerEvent<HTMLDivElement>) {
		if (!repositioning || !cover || cover.kind !== "image") return;
		if (!event.isPrimary || event.button !== 0) return;
		if (popoverRef.current?.contains(event.target as Node)) return;
		if ((event.target as HTMLElement | null)?.closest("button")) return;
		event.preventDefault();
		repositionCleanupRef.current?.();
		const startY = event.clientY;
		const startPos = draftPositionYRef.current;
		let rafId: number | null = null;
		let pendingPos = startPos;
		const onMove = (moveEvent: PointerEvent) => {
			const delta = moveEvent.clientY - startY;
			pendingPos = Math.max(0, Math.min(100, Math.round(startPos - delta * 0.45)));
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(() => {
				rafId = null;
				setDraftPositionY(pendingPos);
			});
		};
		const cleanup = () => {
			if (rafId !== null) {
				window.cancelAnimationFrame(rafId);
				rafId = null;
			}
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			if (repositionCleanupRef.current === cleanup) repositionCleanupRef.current = null;
		};
		const onUp = () => {
			cleanup();
		};
		repositionCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	}

	async function handleDownloadCover() {
		if (!cover || cover.kind !== "image" || !isSafeCoverImageUrl(cover.value)) return;
		const filename = "cover-image.jpg";
		const trigger = (href: string) => {
			const link = document.createElement("a");
			link.href = href;
			link.download = filename;
			link.rel = "noopener noreferrer";
			document.body.appendChild(link);
			link.click();
			link.remove();
		};
		if (cover.value.startsWith("data:")) {
			trigger(cover.value);
			return;
		}
		try {
			const res = await fetch(cover.value);
			if (!res.ok) throw new Error("download failed");
			const blob = await res.blob();
			const objectUrl = URL.createObjectURL(blob);
			trigger(objectUrl);
			window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
		} catch {
			if (!isSafeCoverImageUrl(cover.value)) return;
			const link = document.createElement("a");
			link.href = cover.value;
			link.target = "_blank";
			link.rel = "noopener noreferrer";
			link.download = filename;
			document.body.appendChild(link);
			link.click();
			link.remove();
		}
	}

	async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		setUploadError("");
		try {
			const dataUrl = await compressImageToDataUrl(file);
			onChange({ kind: "image", value: dataUrl, positionY: 50, credit: file.name });
			setPickerOpen(false);
		} catch (err) {
			setUploadError(err instanceof Error ? err.message : "Could not load image.");
		}
	}

	function applyLink() {
		const trimmed = linkInput.trim();
		setLinkError("");
		try {
			const parsed = new URL(trimmed);
			if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
				setLinkError("Use an http:// or https:// image URL.");
				return;
			}
			const request = ++linkRequest.current;
			setApplyingLink(true);
			const image = new Image();
			image.onload = () => {
				if (request !== linkRequest.current) return;
				setApplyingLink(false);
				setBrokenImageUrl(null);
				onChange({ kind: "image", value: parsed.toString(), positionY: 50 });
				setLinkInput("");
				setPickerOpen(false);
			};
			image.onerror = () => {
				if (request !== linkRequest.current) return;
				setApplyingLink(false);
				setLinkError("Could not load an image from this URL.");
			};
			image.src = parsed.toString();
		} catch {
			setLinkError("Enter a valid image URL.");
		}
	}

	useEffect(() => {
		if (!pickerOpen) {
			linkRequest.current += 1;
			setApplyingLink(false);
		}
	}, [pickerOpen]);

	const activePositionY = repositioning ? draftPositionY : (cover?.positionY ?? 50);
	const hasImage = cover?.kind === "image" && isSafeCoverImageUrl(cover.value);
	const isBrokenImage = hasImage && brokenImageUrl === cover.value;
	const hasGradient = cover?.kind === "gradient" && Boolean(cover.value);

	const bannerStyle = hasImage
		? {
			backgroundImage: `url("${escapeCssUrl(cover.value)}")`,
			backgroundSize: "cover",
			backgroundPosition: `50% ${activePositionY}%`,
		}
		: hasGradient
			? {
				backgroundImage: cover.value,
				backgroundSize: cover.value.includes("1px") ? "auto, 24px 24px, 24px 24px, auto" : "cover",
			}
			: undefined;

	return (
		<div
			data-testid="dashboard-cover"
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onPointerDown={repositioning ? handleStartReposition : undefined}
			style={bannerStyle}
			className={cn(
				"group/cover relative border-b border-border bg-muted/25 transition-[height] duration-150",
				compact ? "h-24" : "h-36",
				repositioning && "cursor-grab select-none active:cursor-grabbing",
			)}
		>
			{hasImage && (
				<>
					<img
						src={cover.value}
						alt=""
						aria-hidden="true"
						onLoad={() => {
							if (brokenImageUrl === cover.value) setBrokenImageUrl(null);
						}}
						onError={() => setBrokenImageUrl(cover.value)}
						className="hidden"
					/>
					<div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/10 via-transparent to-black/25" />
				</>
			)}

			{isBrokenImage && (
				<div className="pointer-events-none absolute inset-0 flex items-center justify-center">
					<span className="lh-surface-floating rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground">
						Cover image failed to load
					</span>
				</div>
			)}

			{repositioning && cover && cover.kind === "image" && (
				<div
					data-testid="cover-reposition-bar"
					className="absolute top-3 z-30 flex items-center gap-2"
					style={{ right: "calc(1.5rem + var(--lh-wco-right, 0px))" }}
				>
					<span className="lh-surface-floating rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground">
						Drag vertically to reposition
					</span>
					<div className="lh-surface-floating inline-flex items-center overflow-hidden rounded-md border border-border text-xs">
						<button
							type="button"
							data-testid="cover-reposition-save"
							onClick={() => {
								onChange({ ...cover, positionY: draftPositionY });
								setRepositioning(false);
							}}
							className="cursor-pointer px-2.5 py-1 font-medium text-foreground transition-colors hover:bg-accent"
						>
							Save
						</button>
						<span className="h-3.5 w-px bg-border" aria-hidden="true" />
						<button
							type="button"
							data-testid="cover-reposition-cancel"
							onClick={() => {
								setDraftPositionY(cover.positionY ?? 50);
								setRepositioning(false);
							}}
							className="cursor-pointer px-2.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							Cancel
						</button>
					</div>
				</div>
			)}

			{/* Notion-style cover toolbar — revealed only on hover over the cover (or while picker is open / keyboard focus-visible) */}
			{!repositioning && (
				<div ref={popoverRef} className="absolute top-3 z-30 flex flex-col items-end" style={{ right: "calc(1.5rem + var(--lh-wco-right, 0px))" }}>
					<div
						data-testid="cover-toolbar"
						className={cn(
							"lh-surface-floating inline-flex items-center overflow-hidden rounded-md border border-border text-xs text-muted-foreground shadow-sm transition-opacity duration-150",
							pickerOpen || hovered
								? "pointer-events-auto opacity-100"
								: "pointer-events-none opacity-0 group-hover/cover:pointer-events-auto group-hover/cover:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100",
						)}
					>
						<button
							type="button"
							data-testid="cover-change-btn"
							onClick={(event) => {
								event.currentTarget.blur();
								setPickerOpen((open) => !open);
							}}
							className={cn(
								"cursor-pointer px-2.5 py-1 transition-colors hover:bg-accent hover:text-foreground",
								pickerOpen && "bg-accent text-foreground",
							)}
						>
							Change
						</button>
						{hasImage && (
							<>
								<span className="h-3.5 w-px bg-border" aria-hidden="true" />
								<button
									type="button"
									data-testid="cover-reposition-btn"
									onClick={(event) => {
										event.currentTarget.blur();
										setPickerOpen(false);
										setRepositioning(true);
									}}
									className="cursor-pointer px-2.5 py-1 transition-colors hover:bg-accent hover:text-foreground"
								>
									Reposition
								</button>
								<span className="h-3.5 w-px bg-border" aria-hidden="true" />
								<button
									type="button"
									data-testid="cover-download-btn"
									title="Download cover"
									aria-label="Download cover"
									onClick={(event) => {
										event.currentTarget.blur();
										void handleDownloadCover();
									}}
									className="inline-flex cursor-pointer items-center justify-center px-2 py-1 transition-colors hover:bg-accent hover:text-foreground"
								>
									<DownloadIcon className="size-3.5" aria-hidden="true" />
								</button>
							</>
						)}
					</div>

					{pickerOpen && (
						<div
							data-testid="cover-picker-popover"
							className="lh-surface-raised mt-2 w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border shadow-lg sm:w-[440px]"
						>
							{/* Notion-style tab bar */}
							<div className="flex items-center justify-between border-b border-border px-3">
								<div className="flex items-center gap-1" role="tablist" aria-label="Cover source">
									{(
										[
											{ id: "gallery", label: "Gallery" },
											{ id: "upload", label: "Upload" },
											{ id: "link", label: "Link" },
											{ id: "photos", label: "Photos" },
										] as const
									).map((item) => (
										<button
											key={item.id}
											type="button"
											role="tab"
											aria-selected={tab === item.id}
											data-testid={`cover-tab-${item.id}`}
											onClick={() => setTab(item.id)}
											className={cn(
												"relative cursor-pointer px-2.5 py-2.5 text-xs font-medium transition-colors",
												tab === item.id
													? "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-foreground"
													: "text-muted-foreground hover:text-foreground",
											)}
										>
											{item.label}
										</button>
									))}
								</div>
								<button
									type="button"
									data-testid="cover-remove-btn"
									onClick={() => {
										onChange(undefined);
										setPickerOpen(false);
									}}
									className="cursor-pointer px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
								>
									Remove
								</button>
							</div>

							{/* Tab panels */}
							<div className="max-h-[340px] overflow-y-auto p-3.5">
								{tab === "gallery" && (
									<div className="space-y-4">
										<div>
											<p className="mb-2 text-[11px] font-medium text-muted-foreground">Color & Gradient</p>
											<div className="grid grid-cols-4 gap-2">
												{GALLERY_GRADIENTS.map((swatch) => (
													<button
														key={swatch.id}
														type="button"
														title={swatch.label}
														aria-label={swatch.label}
														data-testid={`cover-swatch-${swatch.id}`}
														onClick={() => {
															onChange({ kind: "gradient", value: swatch.value, positionY: 50 });
															setPickerOpen(false);
														}}
														style={{ backgroundImage: swatch.value }}
														className={cn(
															"h-12 cursor-pointer rounded-md border border-border/70 transition-transform hover:scale-[1.03]",
															cover?.value === swatch.value && "ring-2 ring-foreground",
														)}
													/>
												))}
											</div>
										</div>
										<div>
											<p className="mb-2 text-[11px] font-medium text-muted-foreground">Textures</p>
											<div className="grid grid-cols-4 gap-2">
												{GALLERY_TEXTURES.map((swatch) => (
													<button
														key={swatch.id}
														type="button"
														title={swatch.label}
														aria-label={swatch.label}
														data-testid={`cover-swatch-${swatch.id}`}
														onClick={() => {
															onChange({ kind: "gradient", value: swatch.value, positionY: 50 });
															setPickerOpen(false);
														}}
														style={{
															backgroundImage: swatch.value,
															backgroundSize: swatch.value.includes("1px") ? "auto, 16px 16px, 16px 16px, auto" : "cover",
														}}
														className={cn(
															"h-12 cursor-pointer rounded-md border border-border/70 transition-transform hover:scale-[1.03]",
															cover?.value === swatch.value && "ring-2 ring-foreground",
														)}
													/>
												))}
											</div>
										</div>
									</div>
								)}

								{tab === "upload" && (
									<div className="space-y-3 py-2">
										<input
											ref={fileInputRef}
											type="file"
											accept="image/*"
											onChange={handleFileUpload}
											className="hidden"
										/>
										<button
											type="button"
											onClick={() => fileInputRef.current?.click()}
											className="flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-background px-4 py-7 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
										>
											<UploadIcon className="size-4" aria-hidden="true" />
											<span className="font-medium text-foreground">Upload an image</span>
											<span>JPG, PNG, or WebP · resized locally for fast load</span>
										</button>
										{uploadError && <p className="text-xs text-destructive">{uploadError}</p>}
									</div>
								)}

								{tab === "link" && (
									<div className="space-y-2.5 py-1">
										<div className="flex items-center gap-2">
											<div className="relative flex-1">
												<Link2Icon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
												<input
													type="url"
													value={linkInput}
													onChange={(event) => setLinkInput(event.target.value)}
													onKeyDown={(event) => {
														if (event.key === "Enter") applyLink();
													}}
													placeholder="Paste an image URL (e.g. Unsplash)…"
													className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
												/>
											</div>
											<button
												type="button"
												disabled={applyingLink}
												onClick={applyLink}
												className="h-8 cursor-pointer rounded-md bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
											>
												{applyingLink ? "Checking…" : "Apply"}
											</button>
										</div>
										{linkError && <p className="text-xs text-destructive">{linkError}</p>}
										<p className="text-[11px] text-muted-foreground">
											Works with any direct image link, including Unsplash, Wikimedia, or your own host.
										</p>
									</div>
								)}

								{tab === "photos" && (
									<div className="space-y-3">
										<form
											onSubmit={(event) => {
												event.preventDefault();
												void fetchPhotos(photoQuery);
											}}
											className="flex items-center gap-2"
										>
											<div className="relative flex-1">
												<SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
												<input
													type="text"
													value={photoQuery}
													onChange={(event) => setPhotoQuery(event.target.value)}
													placeholder="Search free wide photos…"
													className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
												/>
											</div>
											<button
												type="submit"
												disabled={loadingPhotos}
												className="h-8 cursor-pointer rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
											>
												Search
											</button>
										</form>

										<div className="flex flex-wrap gap-1.5">
											{QUICK_PHOTO_TOPICS.map((topic) => (
												<button
													key={topic}
													type="button"
													onClick={() => {
														setPhotoQuery(topic);
														void fetchPhotos(topic);
													}}
													className={cn(
														"cursor-pointer rounded-md border border-border px-2 py-0.5 text-[11px] transition-colors hover:bg-accent hover:text-foreground",
														photoQuery === topic ? "bg-accent text-foreground" : "text-muted-foreground",
													)}
												>
													{topic}
												</button>
											))}
										</div>

										{loadingPhotos ? (
											<div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
												<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
												<span>Searching Openverse & Wikimedia…</span>
											</div>
										) : photos.length > 0 ? (
											<div className="grid grid-cols-3 gap-2">
												{photos.map((photo) => (
													<button
														key={photo.id}
														type="button"
														title={`${photo.title} · ${photo.credit}`}
														onClick={() => {
															if (!isSafeCoverImageUrl(photo.url)) return;
															onChange({
																kind: "image",
																value: photo.url,
																positionY: 50,
																credit: photo.credit,
															});
															setPickerOpen(false);
														}}
														style={{
															backgroundImage: isSafeCoverImageUrl(photo.thumbUrl)
																? `url("${escapeCssUrl(photo.thumbUrl)}")`
																: undefined,
															backgroundSize: "cover",
															backgroundPosition: "center",
														}}
														className="group relative h-16 cursor-pointer overflow-hidden rounded-md border border-border bg-muted/40 transition-transform hover:scale-[1.03]"
													>
														<span className="sr-only">{photo.title}</span>
													</button>
												))}
											</div>
										) : (
											<div className="flex flex-col items-center gap-2 py-6 text-center text-xs text-muted-foreground">
												<ImageIcon className="size-4 opacity-60" aria-hidden="true" />
												<span>{photosError || "Search Creative Commons photos with no API key required."}</span>
												{photosError && (
													<button
														type="button"
														onClick={() => void fetchPhotos(photoQuery)}
														className="cursor-pointer rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
													>
														Retry
													</button>
												)}
											</div>
										)}

										<p className="text-[11px] text-muted-foreground">
											Free Creative Commons photos via Openverse & Wikimedia Commons (no API key required).
										</p>
									</div>
								)}
							</div>
						</div>
					)}
				</div>
			)}

			<div className={cn(
				"mx-auto flex h-full items-end",
				compact ? "max-w-none px-6" : "max-w-7xl px-6 lg:px-10",
			)}>
				<div className="translate-y-5 rounded-xl border border-border bg-background p-2.5 shadow-xs">
					{icon ?? <GraduationCapIcon className="size-7 text-foreground" aria-hidden="true" />}
				</div>
			</div>
		</div>
	);
}
