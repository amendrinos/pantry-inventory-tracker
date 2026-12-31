// Says how much GitHub's code scanner found, for everyone to read, but not what or where: that is on a page
// only the owner can open. Fails if any of it is in the site itself. .github/workflows/codeql.yml runs it:
//
//   node scripts/scan-report.mjs FOLDER      where FOLDER has the scanner's .sarif files
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FILES } from "./site.mjs";

let places;
try {
  const folder = process.argv[2];
  const runs = readdirSync(folder).filter((f) => f.endsWith(".sarif")).flatMap((f) => JSON.parse(readFileSync(join(folder, f), "utf8")).runs);
  if (!runs.length) throw new Error("no runs");
  places = runs.flatMap((run) => run.results.map((r) => r.locations[0].physicalLocation.artifactLocation.uri));
} catch {
  console.error("The scanner left no complete report.");
  process.exit(1);
}
const inSite = places.filter((file) => FILES.includes(file)).length;
const elsewhere = places.length - inSite;
// On a pull request, the scanner only lists what is about the lines that change.
if (process.env.GITHUB_EVENT_NAME === "pull_request") console.log(`In what this pull request changes: ${inSite} in the site itself, ${elsewhere} in its tests and tools.`);
else console.log(`In the site itself: ${inSite}. In its tests and tools: ${elsewhere}.`);
if (inSite) {
  console.error("What and where: under the repository's Security tab, for its owner.");
  process.exitCode = 1;
}
