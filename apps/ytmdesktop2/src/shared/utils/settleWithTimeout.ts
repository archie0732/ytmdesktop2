export type SettleOutcome = { status: "ok" } | { status: "failed"; error: unknown } | { status: "timeout" };

/**
 * Run `run` and stop waiting after `timeoutMs`.
 *
 * The task is never cancelled — JS cannot — it is only abandoned, and a rejection that
 * arrives after the timeout is absorbed so it cannot surface as an unhandled rejection.
 * Written for teardown, where one stuck step must not hold up everything after it.
 */
export async function settleWithTimeout(run: () => unknown, timeoutMs: number): Promise<SettleOutcome> {
	// Held on an object: TypeScript does not track assignments made inside a closure.
	const state: { failure?: { error: unknown } } = {};
	const task = Promise.resolve()
		.then(run)
		.then(
			() => undefined,
			(error: unknown) => {
				state.failure = { error };
			},
		);

	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), timeoutMs);
	});

	try {
		if ((await Promise.race([task, timeout])) === "timeout") return { status: "timeout" };
		return state.failure ? { status: "failed", error: state.failure.error } : { status: "ok" };
	} finally {
		if (timer) clearTimeout(timer);
	}
}
