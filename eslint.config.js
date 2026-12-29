const js = require("@eslint/js");
const globals = require("globals");

module.exports = [
  { ignores: ["node_modules/**", "vendor/**", "dist/**"] },
  js.configs.recommended,
  {
    files: ["*.js", "tests/**/*.js", "scripts/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      "no-unused-vars": ["error", { args: "after-used" }],
      eqeqeq: ["error", "smart"],
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-properties": [
        "error",
        { property: "innerHTML", message: "Use textContent / createElement (XSS)." },
        { property: "outerHTML", message: "Use textContent / createElement (XSS)." },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: "MemberExpression[property.name='insertAdjacentHTML']", message: "Use createElement (XSS)." },
        { selector: "CallExpression[callee.object.name='document'][callee.property.name='write']", message: "No document.write." },
      ],
    },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { ecmaVersion: 2022, sourceType: "module", globals: { ...globals.node, ...globals.browser } },
  },
];
