// Serves the app pointed at the local emulators, the way a real copy is pointed at Firebase.
import { startServer } from "../scripts/serve.mjs";
import { CONFIG } from "./helpers.mjs";

/** The real site's rules for the page, with only the addresses swapped. */
export async function teamServer(config = CONFIG, port = 0) {
  let home = "";
  const origins = [...new Set([config.accountsHost, config.storageHost, config.leaksHost].filter(Boolean).map((u) => new URL(u).origin))].join(" ");
  const server = await startServer(port, (path, text) => {
    if (path === "/team-config.js") return `self.PantryTeamConfig = ${JSON.stringify({ ...config, home })};`;
    if (path !== "/index.html" && path !== "csp") return text;
    const out = text.replace(/connect-src 'self' [^;]*;/, `connect-src 'self' ${origins};`);
    if (out === text) throw new Error("no connect-src to change");
    return out;
  });
  home = `http://127.0.0.1:${server.address().port}/`;
  return server;
}
