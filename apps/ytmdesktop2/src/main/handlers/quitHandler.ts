import { platform } from "@electron-toolkit/utils";
import { ServiceCollection } from "@main/core/providerCollection";
import { isDevelopment } from "@main/infra/devUtils";
import { serverMain } from "@main/ipc/serverEvents";
import { getYoutubeView, runLifecycle } from "@main/lifecycle";
import { BrowserWindowViews } from "@main/windows/mappedWindow";
import { logger } from "@shared/utils/console";
import { waitMs } from "@shared/utils/promises";
import { app } from "electron";
import { autoUpdater } from "electron-updater";
import { isAppQuitting, markAppQuitting, shouldCancelWindowClose } from "./quitPolicy";
import { setTrayState } from "./trayState";

/** Budget for one provider's `OnDestroy`. */
const PROVIDER_DESTROY_TIMEOUT_MS = 1_500;
/** Total budget for teardown before the quit proceeds regardless. */
const CLEANUP_TIMEOUT_MS = 3_000;
/** Last resort if `app.quit()` cannot tear the process down. */
const FORCE_EXIT_TIMEOUT_MS = 6_000;

const log = logger.child("quit");

let cleanupPromise: Promise<void> | null = null;
let services: ServiceCollection | null = null;
let forceExitTimer: NodeJS.Timeout | null = null;

export { isAppQuitting } from "./quitPolicy";

async function ensureCleanup() {
	if (!cleanupPromise) {
		cleanupPromise = (async () => {
			services?.getTypedProvider("settings")?.saveToDrive();
			if (services) {
				await services.execSettled("OnDestroy", PROVIDER_DESTROY_TIMEOUT_MS);
				await runLifecycle("destroy");
			}
		})().catch((error) => {
			log.error("Error while running app cleanup during quit", error);
		});
	}
	return cleanupPromise;
}

/**
 * Silence the youtube view before teardown. Audio lives in that view's renderer, so a
 * slow or failed quit used to leave music playing with no window to stop it. Muting is
 * synchronous and cannot hang — unlike a `pause` round-trip into the page.
 */
function silencePlayback() {
	try {
		const view = getYoutubeView();
		if (view) view.webContents.setAudioMuted(true);
	} catch (error) {
		log.warn("could not mute playback while quitting", error);
	}
}

/**
 * If `app.quit()` is swallowed (a prevented close, a stuck native handle), exit hard
 * rather than linger as a headless process that still holds the single-instance lock.
 */
function armForceExit() {
	if (forceExitTimer) return;
	forceExitTimer = setTimeout(() => {
		log.warn(`app still alive ${FORCE_EXIT_TIMEOUT_MS}ms after quit was requested, forcing exit`);
		app.exit(0);
	}, FORCE_EXIT_TIMEOUT_MS);
	// Never let the watchdog itself be the reason the loop stays alive.
	forceExitTimer.unref?.();
}

/**
 * Mute, then run `then` once teardown finishes *or* the budget expires — whichever is
 * first. Deliberately re-entrant: a second close press must still reach `then`, because
 * the earlier attempt may have stalled.
 */
async function finishQuit(then: () => void) {
	const wasQuitting = isAppQuitting();
	markAppQuitting();
	silencePlayback();
	armForceExit();
	if (wasQuitting) log.warn("quit requested again while one was already in progress");
	await Promise.race([ensureCleanup(), waitMs(CLEANUP_TIMEOUT_MS)]);
	log.info("teardown settled, proceeding with quit");
	then();
}

function hideToTray(mainWindow: BrowserWindowViews<any, any>) {
	setTrayState("hidden");
	if (!mainWindow.main.isDestroyed() && mainWindow.main.isVisible()) {
		mainWindow.main.hide();
		mainWindow.main.setSkipTaskbar(true);
	}
}

/** Persist settings, destroy providers, then relaunch. Skips tray minimize. */
export async function requestAppRelaunch() {
	await finishQuit(() => {
		app.relaunch();
		app.exit(0);
	});
}

/** Cleanup once (`ensureCleanup` is memoized), then electron-updater install. */
export async function requestQuitAndInstall() {
	await finishQuit(() => {
		autoUpdater.quitAndInstall(true, true);
	});
}

export function attachQuitHandler(mainWindow: BrowserWindowViews<any, any>, serviceCollection: ServiceCollection) {
	services = serviceCollection;
	const getSettingsProvider = () => serviceCollection.getTypedProvider("settings");
	const isMinimizeToTrayEnabled = () => !!getSettingsProvider()?.get("app.minimizeTrayOverride");
	const shouldHideToTray = (forceQuit: boolean) => isMinimizeToTrayEnabled() && !forceQuit && !isAppQuitting();

	const requestQuit = async (forceQuit: boolean = false) => {
		if (shouldHideToTray(forceQuit)) {
			log.debug("close hidden to tray (app.minimizeTrayOverride)");
			hideToTray(mainWindow);
			return;
		}
		log.info("quit requested", { forceQuit });
		await finishQuit(() => app.quit());
	};

	// Use serverMain (not raw ipcMain) so main-side emit + renderer IPC share one path
	serverMain.on("app.quit", (_ev, forceQuit: boolean = false) => {
		void requestQuit(!!forceQuit);
	});

	mainWindow.main.on("close", (ev) => {
		if (!shouldCancelWindowClose({ quitting: isAppQuitting(), hideToTray: shouldHideToTray(false) })) return;
		if (shouldHideToTray(false)) {
			ev.preventDefault();
			hideToTray(mainWindow);
			return;
		}
		ev.preventDefault();
		void requestQuit(true);
	});

	app.on("before-quit", (ev) => {
		if (!shouldCancelWindowClose({ quitting: isAppQuitting(), hideToTray: shouldHideToTray(false) })) return;
		if (shouldHideToTray(false)) {
			ev.preventDefault();
			hideToTray(mainWindow);
			return;
		}
		ev.preventDefault();
		void requestQuit(true);
	});

	app.on("window-all-closed", () => {
		if (!platform.isMacOS || isAppQuitting()) {
			void requestQuit(true);
		}
	});

	// Exit cleanly on request from parent process in development mode.
	if (isDevelopment) {
		if (platform.isWindows) {
			process.on("message", (data) => {
				if (data === "graceful-exit") {
					void requestQuit(true);
				}
			});
		} else {
			process.on("SIGTERM", () => {
				void requestQuit(true);
			});
		}
	}
}
