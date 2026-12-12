import { fileURLToPath } from "url";
import { dirname } from "path";

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import unicorn from "eslint-plugin-unicorn";
import perfectionist from "eslint-plugin-perfectionist";
import reactHooks from "eslint-plugin-react-hooks";
import boundaries from "eslint-plugin-boundaries";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Opt in to Unicorn rules explicitly to avoid automatic style and control-flow rewrites on upgrades.
const unicornRules = [
    "catch-error-name", "consistent-assert", "consistent-compound-words", "consistent-date-clone",
    "consistent-empty-array-spread", "consistent-json-file-read", "consistent-template-literal-escape",
    "dom-node-dataset", "empty-brace-spaces", "error-message", "escape-case", "expiring-todo-comments",
    "explicit-length-check", "import-style", "isolated-functions", "new-for-builtins",
    "no-abusive-eslint-disable", "no-accessor-recursion", "no-anonymous-default-export",
    "no-array-callback-reference", "no-array-from-fill", "no-array-method-this-argument",
    "no-array-reverse", "no-array-sort", "no-await-expression-member", "no-await-in-promise-methods",
    "no-blob-to-file", "no-canvas-to-image", "no-confusing-array-splice", "no-console-spaces",
    "no-document-cookie", "no-duplicate-set-values", "no-empty-file", "no-exports-in-scripts",
    "no-for-each", "no-for-loop", "no-hex-escape", "no-immediate-mutation", "no-incorrect-query-selector",
    "no-instanceof-builtins", "no-invalid-fetch-options", "no-invalid-remove-event-listener",
    "no-late-current-target-access", "no-lonely-if", "no-magic-array-flat-depth", "no-named-default",
    "no-negation-in-equality-check", "no-nested-ternary", "no-new-array", "no-new-buffer", "no-null",
    "no-object-as-default-parameter", "no-process-exit", "no-single-promise-in-promise-methods",
    "no-static-only-class", "no-thenable", "no-this-assignment", "no-this-outside-of-class",
    "no-typeof-undefined", "no-unnecessary-array-flat-depth", "no-unnecessary-array-splice-count",
    "no-unnecessary-await", "no-unnecessary-nested-ternary", "no-unnecessary-polyfills",
    "no-unnecessary-slice-end", "no-unreadable-iife", "no-unused-builtin-method-return",
    "no-useless-collection-argument", "no-useless-error-capture-stack-trace",
    "no-useless-fallback-in-spread", "no-useless-iterator-to-array", "no-useless-length-check",
    "no-useless-promise-resolve-reject", "no-useless-spread", "no-useless-switch-case",
    "no-useless-undefined", "number-literal-case", "numeric-separators-style", "prefer-add-event-listener",
    "prefer-array-find", "prefer-array-flat", "prefer-array-flat-map", "prefer-array-index-of",
    "prefer-array-last-methods", "prefer-array-some", "prefer-at", "prefer-bigint-literals",
    "prefer-blob-reading-methods", "prefer-class-fields", "prefer-classlist-toggle", "prefer-code-point",
    "prefer-date-now", "prefer-dom-node-append", "prefer-dom-node-remove", "prefer-dom-node-text-content",
    "prefer-event-target", "prefer-export-from", "prefer-get-or-insert-computed", "prefer-global-this",
    "prefer-https", "prefer-includes", "prefer-iterator-to-array-at-end", "prefer-keyboard-event-key",
    "prefer-math-abs", "prefer-math-min-max", "prefer-math-trunc", "prefer-modern-dom-apis",
    "prefer-modern-math-apis", "prefer-module", "prefer-native-coercion-functions",
    "prefer-negative-index", "prefer-node-protocol", "prefer-number-properties",
    "prefer-object-from-entries", "prefer-optional-catch-binding", "prefer-prototype-methods",
    "prefer-query-selector", "prefer-queue-microtask", "prefer-reflect-apply", "prefer-regexp-test",
    "prefer-response-static-json", "prefer-set-has", "prefer-set-size", "prefer-single-call",
    "prefer-spread", "prefer-string-match-all", "prefer-string-pad-start-end", "prefer-string-raw",
    "prefer-string-repeat", "prefer-string-replace-all", "prefer-string-slice",
    "prefer-string-starts-ends-with", "prefer-string-trim-start-end", "prefer-structured-clone",
    "prefer-switch", "prefer-top-level-await", "relative-url-style", "require-array-join-separator",
    "require-css-escape", "require-module-attributes", "require-module-specifiers",
    "require-number-to-fixed-digits-argument", "require-passive-events", "switch-case-braces",
    "switch-case-break-position", "template-indent", "text-encoding-identifier-case", "throw-new-error",
];

export default [
    { ignores: ["**/dist/**", "dist", "node_modules", "src-tauri"] },

    js.configs.recommended,

    ...tseslint.configs.recommended,
    ...tseslint.configs.recommendedTypeChecked,

    {
        ...unicorn.configs.recommended,
        rules: Object.fromEntries(unicornRules.map(name => [`unicorn/${name}`, "error"])),
    },
    perfectionist.configs?.["recommended-alphabetical"] ?? {},

    {
        languageOptions: {
            parserOptions: {
                tsconfigRootDir: __dirname,
                projectService: true,
            },
        },

        plugins: {
            unicorn,
        },

        rules: {
            "@typescript-eslint/no-explicit-any": "error",
            "unicorn/consistent-function-scoping": "error",
            "unicorn/name-replacements": ["error", {
                replacements: { application: false, cfg: false, cmd: false, configuration: false, deps: false },
            }],
            "unicorn/prefer-default-parameters": ["error", { checkFallbackExpressions: false }],
            "unicorn/no-array-reduce": "warn",
            "perfectionist/sort-imports": "error",
        },
    },
    {
        files: ["packages/editor/**/*.{ts,tsx}"],

        plugins: {
            "react-hooks": reactHooks,
        },

        rules: {
            ...(reactHooks.configs?.recommended?.rules ?? {}),
            "react-hooks/exhaustive-deps": "error",
            "react-hooks/refs": "off",
            "react-hooks/set-state-in-effect": "off",
        },
    },
    {
        plugins: {
            boundaries,
        },

        settings: {
            "boundaries/elements": [
                { type: "core", pattern: "packages/core/**" },
                { type: "player", pattern: "packages/player/**" },
                { type: "editor", pattern: "packages/editor/**" }
            ]
        },

        rules: {
            "boundaries/dependencies": [
                "error",
                {
                    default: "disallow",
                    policies: [
                        {
                            from: { element: { type: "editor" } },
                            allow: { to: { element: { type: "core" } } }
                        },
                        {
                            from: { element: { type: "player" } },
                            allow: { to: { element: { type: "core" } } }
                        },
                        {
                            from: { element: { type: "core" } },
                            disallow: { to: { element: { type: ["editor", "player"] } } }
                        }
                    ]
                }
            ]
        },
    },
];
