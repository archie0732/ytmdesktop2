import { describe, expect, it, vi } from "vitest";
import { settleWithTimeout } from "./settleWithTimeout";

describe("settleWithTimeout", () => {
	it("reports ok for a task that finishes in time", async () => {
		await expect(settleWithTimeout(() => Promise.resolve("done"), 1000)).resolves.toEqual({ status: "ok" });
	});

	it("reports ok for a synchronous task", async () => {
		await expect(settleWithTimeout(() => undefined, 1000)).resolves.toEqual({ status: "ok" });
	});

	it("reports the error for a rejecting task without throwing", async () => {
		const boom = new Error("boom");
		await expect(settleWithTimeout(() => Promise.reject(boom), 1000)).resolves.toEqual({ status: "failed", error: boom });
	});

	it("reports the error for a synchronous throw", async () => {
		const outcome = await settleWithTimeout(() => {
			throw new Error("sync boom");
		}, 1000);
		expect(outcome.status).toBe("failed");
	});

	it("gives up on a task that never settles", async () => {
		await expect(settleWithTimeout(() => new Promise<void>(() => {}), 20)).resolves.toEqual({ status: "timeout" });
	});

	it("absorbs a rejection that lands after the timeout", async () => {
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);
		try {
			const outcome = await settleWithTimeout(() => new Promise((_resolve, reject) => setTimeout(() => reject(new Error("late")), 30)), 10);
			expect(outcome).toEqual({ status: "timeout" });
			// Let the late rejection land before asserting nothing escaped.
			await new Promise((resolve) => setTimeout(resolve, 60));
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off("unhandledRejection", unhandled);
		}
	});
});
