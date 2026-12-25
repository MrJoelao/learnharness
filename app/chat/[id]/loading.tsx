export default function ChatLoading() {
	return (
		<div
			data-testid="chat-loading"
			className="flex h-dvh min-h-0 flex-1 flex-col bg-background"
			aria-busy="true"
		>
			<div className="mx-auto flex w-full max-w-[46rem] flex-1 flex-col justify-between px-6 py-8 opacity-0 animate-in fade-in duration-150 delay-150 fill-mode-forwards">
				<div className="space-y-4">
					<div className="h-6 w-48 rounded-md bg-muted/40" />
					<div className="h-4 w-full max-w-md rounded bg-muted/30" />
					<div className="h-4 w-full max-w-sm rounded bg-muted/25" />
				</div>
				<div className="h-14 w-full rounded-2xl border bg-card" />
			</div>
		</div>
	);
}
