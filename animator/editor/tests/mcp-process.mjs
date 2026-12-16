// Match the launcher: Node + bundled server by default, or an explicit override.
import { spawn } from "node:child_process";
import { resolvePaths } from "../../launcher/build.mjs";
import { resolveMcpCommand } from "../../launcher/server.mjs";

const { command, args } = resolveMcpCommand(resolvePaths());

export function spawnServer(options) {
  return spawn(command, args, options);
}
