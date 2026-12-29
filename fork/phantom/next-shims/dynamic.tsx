import React, { Suspense } from "react";

type Loader<P> = () => Promise<{ default: React.ComponentType<P> } | React.ComponentType<P>>;

interface DynamicOptions {
	ssr?: boolean;
	loading?: () => React.ReactNode;
}

export default function dynamic<P extends object>(loader: Loader<P>, options?: DynamicOptions): React.ComponentType<P> {
	const LazyComp = React.lazy(async () => {
		const mod = await loader();
		if (typeof mod === "function") return { default: mod };
		return mod;
	});
	const Loading = options?.loading;
	return function DynamicWrapper(props: P) {
		return (
			<Suspense fallback={Loading ? <Loading /> : null}>
				<LazyComp {...(props as React.JSX.IntrinsicAttributes & P)} />
			</Suspense>
		);
	};
}
