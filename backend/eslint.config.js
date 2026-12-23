import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { ignores: ["node_modules", ".wrangler"] },
  {
    // Ported house-ads modules/tests (plain .mjs, Node globals).
    // next.mjs deliberately matches control chars to reject them.
    files: ["src/ads/*.mjs", "test/*.test.mjs"],
    languageOptions: {
      globals: { process: "readonly", TextEncoder: "readonly", URL: "readonly" },
    },
    rules: {
      "no-control-regex": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { ignoreRestSiblings: true },
      ],
    },
  },
);
