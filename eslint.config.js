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
      // Text from people never becomes part of the page's code. The browser enforces this too, where it knows Trusted Types.
      "no-restricted-properties": [
        "error",
        ...["innerHTML", "outerHTML", "insertAdjacentHTML", "setHTMLUnsafe", "parseHTMLUnsafe", "createContextualFragment", "srcdoc"].map((property) => ({ property, message: "Use textContent and createElement (XSS)." })),
        ...["write", "writeln"].map((property) => ({ object: "document", property, message: "Use createElement (XSS)." })),
      ],
      "no-restricted-globals": ["error", { name: "DOMParser", message: "Use createElement (XSS)." }],
      "no-restricted-syntax": [
        "error",
        { selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^(on|srcdoc$)/i]", message: "Use addEventListener, not code in an attribute." },
        { selector: "CallExpression[callee.property.name='setAttributeNS'][arguments.1.value=/^(on|srcdoc$)/i]", message: "Use addEventListener, not code in an attribute." },
        { selector: "NewExpression[callee.property.name='DOMParser']", message: "Use createElement (XSS)." },
      ],
    },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { ecmaVersion: 2022, sourceType: "module", globals: { ...globals.node, ...globals.browser } },
  },
];
