# Spec: README: list pnpm test under Other scripts

## Summary
Add `pnpm test` to the README "Other scripts" code block with a one-line comment describing it runs the test suite.

## Acceptance Criteria
- The "Other scripts" code block in README.md includes a `pnpm test` line
- The `pnpm test` line has a one-line trailing comment stating it runs the test suite
- The new line matches the formatting/style of the existing lines (aligned comments, same code block)
- No files other than README.md are changed

## Implementation Plan
### 1. `README.md`
Locate the "Other scripts" section (the code block containing `pnpm dev`, `pnpm build`, `pnpm start`, `pnpm typecheck`). Add a new line `pnpm test       # run the test suite (tsx --test over tests/**/*.test.ts[x])` matching the existing comment alignment and style. Place it after `pnpm typecheck` (or in logical order consistent with the existing list).
*Lines: within the 'Other scripts' fenced bash code block*

## Test Plan
- Render/inspect README.md: the "Other scripts" code block now shows a `pnpm test` line with a comment
- git diff shows only README.md modified, with a single added line inside the Other scripts block
- Comment alignment is visually consistent with neighboring lines

## Edge Cases
- Comment column alignment should remain consistent with the longest command in the block
- Do not duplicate `pnpm test` if it already appears elsewhere
- Preserve the existing fenced code block language (bash) and indentation
- Avoid trailing whitespace on the new line