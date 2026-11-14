import { logger } from "@shared/utils/console";
import { App } from "electron";
import { BaseProviderNames } from "ytmd";
import { BaseCollection, LifecycleEvent } from "./baseCollection";
import { BaseProvider } from "./baseProvider";

export class ServiceCollection extends BaseCollection<BaseProvider> {
	constructor(app: App) {
		super(app);
	}

	async initialize() {
		await this.initializeItems("services");
		this.registerProviders(this.items);
		return this;
	}

	async exec(event: LifecycleEvent) {
		logger.debug(`executing provider event: "${event}" for ${this.getProviderNames().join(", ")}`);
		return await this.executeLifecycleEvent(event, this.app);
	}

	/**
	 * Teardown variant: each provider gets `timeoutMs` of its own and failures are
	 * isolated, so a single stuck provider cannot block the quit. Never throws.
	 */
	async execSettled(event: LifecycleEvent, timeoutMs: number) {
		logger.debug(`executing provider event (isolated): "${event}" for ${this.getProviderNames().join(", ")}`);
		await this.executeLifecycleEventSettled(event, timeoutMs, this.app);
	}

	getTypedProvider<T extends BaseProviderNames[K], K extends keyof BaseProviderNames & string>(name: K): T {
		return this.getProvider(name) as T;
	}
}
