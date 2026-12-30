// The daily check of the live site, run against a pretend one, so that it is known to notice things.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

/** A stand-in for the internet: the site as it should be, except for what `change` spoils. */
function check(change = "") {
  const fake = `
    import { readFileSync } from "node:fs";
    import { join } from "node:path";
    import { FILES, ROOT, headersFor } from "${new URL("../scripts/site.mjs", `file://${__filename}`)}";
    const site = "https://foodpantrytracker.web.app/";
    const page = "https://pantry-tracker-eb8da.firebaseapp.com/";
    globalThis.fetch = async (url, { headers }) => {
      url = String(url);
      let status = 200, body = "", sent = {};
      if (url.startsWith("http:")) { ${change === "silent" ? 'throw new TypeError("fetch failed");' : ""} status = 301; sent = { location: site }; }
      else if (url.startsWith(site)) {
        const f = url.slice(site.length) || "index.html";
        sent = { ...headersFor("/" + f), "strict-transport-security": "max-age=31556926" };
        if (FILES.includes(f)) body = readFileSync(join(ROOT, f));
        else status = 404;
        ${change === "old" ? 'if (f === "index.html") body = Buffer.from(String(body).replace(/[?]v=[0-9.]+/g, "?v=1.0.0"));' : ""}
        ${change === "file" ? 'if (f === "app.js") body = Buffer.concat([body, Buffer.from("//")]);' : ""}
        ${change === "front" ? 'if (url === site + "index.html") body = Buffer.from("something else");' : ""}
        ${change === "header" ? 'delete sent["content-security-policy"];' : ""}
        ${change === "extra" ? 'if (f === "firestore.rules") status = 200;' : ""}
        ${change === "cookie" ? 'sent["set-cookie"] = "a=b";' : ""}
      } else if (url.includes("firestore.googleapis.com")) status = ${change === "open" ? 'url.includes("/people?") ? 200 : 403' : 403};
      else if (url.includes("passwordPolicy")) {
        if (!${change === "page" ? "[site]" : "[site, page]"}.includes(headers.referer)) status = ${change === "key" ? 200 : 403};
        body = JSON.stringify({ enforcementState: "ENFORCE", customStrengthOptions: { minPasswordLength: ${change === "password" ? 6 : 30} } });
      } else if (url.includes("identitytoolkit.googleapis.com/v1/projects?")) {
        const domains = [site, page].map((a) => new URL(a).host);
        body = JSON.stringify({ projectId: "1", authorizedDomains: ${change === "domain" ? '[...domains, "localhost"]' : "domains"} });
      } else if (url.startsWith("https://github.com/")) status = ${change === "link" ? 'url.endsWith("SECURITY_DESIGN.md") ? 404 : 200' : change === "busy" ? 429 : 200};
      else throw new Error("nobody should ask for " + url);
      return new Response(body, { status, headers: sent });
    };`;
  const r = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(fake)}`, join(__dirname, "../scripts/check-live.mjs")], { encoding: "utf8", timeout: 30000 });
  return { status: r.status, out: r.stdout, failed: [...r.stdout.matchAll(/^FAIL (.*)$/gm)].map((m) => m[1]), err: r.stderr };
}

test("a site that matches the code passes the daily check", () => {
  const r = check();
  assert.deepEqual(r.failed, [], r.err);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /All good at https:\/\/foodpantrytracker\.web\.app\//);
});

test("a busy moment at GitHub isn't called a broken link", () => {
  const r = check("busy");
  assert.deepEqual(r.failed, [], r.err);
  assert.match(r.out, /couldn't look at 4 of the page's links to GitHub/);
});

test("the daily check notices anything that isn't as it should be", () => {
  for (const [change, what] of [
    ["old", /^version 1\.0\.0 is live, and this code is version \d+\.\d+\.\d+/],
    ["file", /^app\.js differs/],
    ["front", /^index\.html differs/],
    ["silent", /^an unencrypted visit/],
    ["header", /^headers are missing or changed: content-security-policy/],
    ["extra", /^firestore\.rules isn't published/],
    ["cookie", /^no cookies/],
    ["open", /^a stranger can't read \/people/],
    ["password", /^Google refuses any password/],
    ["key", /^the site's key doesn't work for another site/],
    ["page", /^the site's key works on Google's page for links in emails/],
    ["domain", /^links in emails can only lead to this site/],
    ["link", /^the page links to something that isn't there: https:\/\/github\.com\/amendrinos\/pantry-inventory-tracker\/blob\/main\/docs\/SECURITY_DESIGN\.md$/],
  ]) {
    const r = check(change);
    assert.equal(r.status, 1, change);
    assert.match(r.failed[0] || "", what, change + r.err);
  }
});
