import type { Application } from "pixi.js";

/**
 * Tear down one editor-owned Pixi application without disturbing the others.
 *
 * `app.destroy(true, …)` passes `true` as the renderer options, which Pixi reads
 * as `releaseGlobalResources`: it clears the process-wide batch, texture and
 * canvas pools while the editor's other applications (the main stage, an open
 * transfer preview, the rehearsal monitor) are still rendering. The next stage
 * render then takes a destroyed batch out of the cleared pool, throws inside
 * `collectRenderables` and unmounts the editor. Removing the view and destroying
 * the children is everything an application owns; the shared pools stay alive.
 */
export function destroyApp(app: Application) {
  app.destroy({ removeView: true }, { children: true });
}
