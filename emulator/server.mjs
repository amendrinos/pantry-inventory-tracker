// Serves the app pointed at the local emulators, the way a real copy is pointed at Firebase.
import { startServer } from "../scripts/serve.mjs";
import { CONFIG } from "./helpers.mjs";

export async function teamServer(port = 0) {
  const origins = [...new Set([CONFIG.accountsHost, CONFIG.storageHost].map((u) => new URL(u).origin))].join(" ");
  return startServer(port, (path, text) => {
    if (path === "/team-config.js") return `self.PantryTeamConfig = ${JSON.stringify(CONFIG)};`;
    if (path !== "/index.html") return text;
    const out = text.replace(/(content="default-src [^"]*connect-src )[^;]*;/, `$1${origins};`);
    if (out === text) throw new Error("index.html has no connect-src to change");
    return out;
  });
}
