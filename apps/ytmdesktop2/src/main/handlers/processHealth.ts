import { getAppWindows } from "@main/lifecycle";
import { logger } from "@shared/utils/console";
import { app, type WebContents, type WebContentsView } from "electron";
import { isAppQuitting } from "./quitPolicy";

/**
 * Crash / hang reporting for the renderer, GPU and utility processes.
 *
 * Without this the app had no record of a dead renderer or GPU process: the window
 * simply stayed black while audio kept playing out of the (separate) audio service,
 * and `app.log` showed nothing at all. Every handler here is log-only except the
 * youtube view, which is reloaded so a dead player can recover on its own.
 */

const log = logger.child("processHealth");

/** Don't fight a renderer that dies on every load. */
const RELOAD_COOLDOWN_MS = 30_000;
const MAX_RELOADS = 3;

let attached = false;
let lastReloadAt = 0;
let reloadCount = 0;

/** Name a webContents by the view it backs, for logs. */
function describeWebContents(contents: WebContents): string {
	const views = (getAppWindows()?.views ?? {}) as Record<string, WebContentsView | undefined>;
	for (const [name, view] of Object.entries(views)) {
		if (view?.webContents && !view.webContents.isDestroyed() && view.webContents.id === contents.id) return name;
	}
	const main = getAppWindows()?.main;
	if (main && !main.isDestroyed() && main.webContents.id === contents.id) return "mainWindow";
	return `webContents#${contents.id}`;
}

function isYoutubeView(contents: WebContents): boolean {
	const view = getAppWindows()?.views?.youtubeView;
	if (!view?.webContents || view.webContents.isDestroyed()) return false;
	return view.webContents.id === contents.id;
}

function tryRecoverYoutubeView(contents: WebContents) {
	const now = Date.now();
	if (now - lastReloadAt > RELOAD_COOLDOWN_MS) reloadCount = 0;
	if (reloadCount >= MAX_RELOADS) {
		log.error(`youtube view died ${reloadCount} times within the cooldown — not reloading again`);
		return;
	}
	lastReloadAt = now;
	reloadCount++;
	try {
		if (contents.isDestroyed()) return;
		log.warn(`reloading youtube view after renderer death (attempt ${reloadCount}/${MAX_RELOADS})`);
		contents.reload();
	} catch (error) {
		log.error("could not reload youtube view", error);
	}
}

export function attachProcessHealthHandlers() {
	if (attached) return;
	attached = true;

	app.on("render-process-gone", (_ev, contents, details) => {
		const name = describeWebContents(contents);
		// `clean-exit` during shutdown is expected, not a fault.
		if (details.reason === "clean-exit" && isAppQuitting()) {
			log.debug(`${name} renderer exited cleanly during quit`);
			return;
		}
		log.error(`renderer gone: ${name}`, { reason: details.reason, exitCode: details.exitCode });
		if (isAppQuitting()) return;
		if (isYoutubeView(contents)) tryRecoverYoutubeView(contents);
	});

	app.on("child-process-gone", (_ev, details) => {
		const { type, reason, exitCode, name, serviceName } = details;
		if (reason === "clean-exit") {
			log.debug(`child process exited cleanly: ${type}`, { name, serviceName });
			return;
		}
		// A dead GPU process is the usual cause of "window went black but audio kept playing":
		// every WebContentsView shares it, so they all stop painting at once.
		log.error(`child process gone: ${type}`, { reason, exitCode, name, serviceName });
	});

	app.on("web-contents-created", (_ev, contents) => {
		contents.on("unresponsive", () => {
			log.error(`${describeWebContents(contents)} is unresponsive (main-thread hang)`);
		});
		contents.on("responsive", () => {
			log.info(`${describeWebContents(contents)} became responsive again`);
		});
	});

	log.debug("process health handlers attached");
}
