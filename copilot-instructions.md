# Copilot Instructions

This project uses Node.js + TypeScript (CommonJS output). Please follow these guidelines:

- Style: Two-space indentation, single quotes, semicolons, Prettier config in `.prettierrc`.
- Lint: Respect ESLint rules in `.eslintrc.js` using `@typescript-eslint`.
- Tests: Use Jest with `ts-jest`, place tests under `__tests__/`. Aim for ≥80% coverage.
- Files: Keep changes minimal and focused; maintain public APIs.
- Commits: Use conventional commits; small, focused diffs.
- Security: Do not relax CORS further than current behavior; avoid `eval`.
- Docs: Update `README.md` when changing CLI options or behavior.

When unsure, propose options with pros/cons before big refactors.
