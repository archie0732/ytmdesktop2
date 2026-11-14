import { logger } from "@shared/utils/console";
import { settleWithTimeout } from "@shared/utils/settleWithTimeout";
import { App } from "electron";
import { BaseProvider } from "./baseProvider";

export interface CollectionItem {
	getName?(): string;
	eventName?: string;
	__registerProviders?(providers: BaseProvider[]): void;
	__registerApp?(app: App): void;
	__registerWindows?(context: any): void;
}

export type LifecycleEvent = "OnInit" | "OnDestroy" | "AfterInit" | "BeforeStart";

const GLOB_PATTERNS = {
	services: () => import.meta.glob("../trpc/routers/*/service.ts", { eager: true }),
	providers: () => import.meta.glob("../providers/*.provider.ts", { eager: true }),
	events: () => import.meta.glob("../events/*.event.ts", { eager: true }),
} as const;
export abstract class BaseCollection<T extends CollectionItem> {
	protected items: T[] = [];
	protected logger = logger.child(this.constructor.name);

	constructor(protected readonly app: App) {}

	protected async initializeItems(globPattern: keyof typeof GLOB_PATTERNS) {
		const patternImport = GLOB_PATTERNS[globPattern];
		if (!patternImport) {
			throw new Error(`Invalid glob pattern: ${globPattern}`);
		}
		const collectionEntries = patternImport();
		this.items = Object.values(collectionEntries)
			.map((m: any) => m.default)
			.filter(Boolean)
			.map((item: any) => new item(this.app));
	}

	getProviderNames(): string[] {
		return this.items.map((x) => x.getName?.() ?? x.eventName ?? "");
	}

	getProvider<K extends string>(name: K): T | undefined {
		return this.items.find((x) => x.getName?.() === name || x.eventName === name);
	}

	protected async executeMethod(methodName: string, ...args: any[]): Promise<any[]> {
		const itemsWithMethod = this.items.filter((x) => typeof (x as any)[methodName] === "function");
		if (itemsWithMethod.length === 0) return [];

		return await Promise.all(itemsWithMethod.map((x) => Promise.resolve((x as any)[methodName](...args))));
	}

	/**
	 * Per-item, time-bound lifecycle run. Unlike `executeMethod`, one provider that
	 * rejects or never settles cannot stall the whole phase — it is logged by name and
	 * the rest still complete. Used for teardown, which the quit path awaits.
	 */
	protected async executeMethodSettled(methodName: string, timeoutMs: number, ...args: any[]): Promise<void> {
		const itemsWithMethod = this.items.filter((x) => typeof (x as any)[methodName] === "function");
		if (itemsWithMethod.length === 0) return;

		await Promise.all(
			itemsWithMethod.map(async (item) => {
				const name = item.getName?.() ?? item.eventName ?? "unknown";
				const outcome = await settleWithTimeout(() => (item as any)[methodName](...args), timeoutMs);
				if (outcome.status === "failed") {
					this.logger.error(`${methodName} failed for "${name}"`, outcome.error);
				} else if (outcome.status === "timeout") {
					this.logger.error(`${methodName} for "${name}" did not finish within ${timeoutMs}ms — continuing without it`);
				}
			}),
		);
	}

	getItems(): T[] {
		return this.items;
	}

	async executeLifecycleEvent(event: LifecycleEvent, ...args: any[]): Promise<any[]> {
		try {
			return await this.executeMethod(event, ...args);
		} catch (err) {
			this.logger.error(`Error executing ${event}`, err);
			throw err;
		}
	}

	/** Fault-isolated, time-bound variant of `executeLifecycleEvent`. Never throws. */
	async executeLifecycleEventSettled(event: LifecycleEvent, timeoutMs: number, ...args: any[]): Promise<void> {
		await this.executeMethodSettled(event, timeoutMs, ...args);
	}

	registerWindows(context: any) {
		this.items.forEach((item) => {
			if (typeof item.__registerWindows === "function") {
				item.__registerWindows(context);
			}
		});
	}

	registerProviders(providers: BaseProvider[]) {
		this.items.forEach((item) => {
			if (typeof item.__registerProviders === "function") {
				item.__registerProviders(providers);
			}
		});
	}

	registerApp() {
		this.items.forEach((item) => {
			if (typeof item.__registerApp === "function") {
				item.__registerApp(this.app);
			}
		});
	}
}
