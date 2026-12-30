// The code checker is one of the protections, so it is tested too: it has to notice every way of
// turning text into code that it is there for. Skipped where the tools aren't installed.
const test = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");

const UNSAFE = `
x.innerHTML = t;
x["innerHTML"] = t;
x.outerHTML = t;
x.insertAdjacentHTML("beforeend", t);
x.setHTMLUnsafe(t);
Document.parseHTMLUnsafe(t);
document.createRange().createContextualFragment(t);
x.srcdoc = t;
document.write(t);
document.writeln(t);
new DOMParser().parseFromString(t, "text/html");
new window.DOMParser().parseFromString(t, "text/html");
x.setAttribute("onclick", t);
x.setAttributeNS(null, "srcdoc", t);
eval(t);
new Function(t)();
setTimeout("alert(1)", 1);
`;

test("the code checker refuses every way to turn text into code", async (t) => {
  let ESLint;
  try {
    ({ ESLint } = require("eslint"));
  } catch {
    return t.skip("eslint isn't installed (npm ci)");
  }
  const eslint = new ESLint({ cwd: join(__dirname, "..") });
  const lines = UNSAFE.trim().split("\n");
  const [{ messages }] = await eslint.lintText(`const x = document.body;\nconst t = x.title;\n${lines.join("\n")}\n`, { filePath: "example.js" });
  const found = new Set(messages.map((m) => m.line - 3));
  assert.deepEqual(lines.filter((_, i) => !found.has(i)), []);
  const [fine] = await eslint.lintText('const x = document.createElement("p");\nx.textContent = "a";\nx.setAttribute("aria-label", "on");\n', { filePath: "example.js" });
  assert.deepEqual(fine.messages, []);
});
