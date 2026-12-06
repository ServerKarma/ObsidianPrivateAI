---
name: weekly-security-review
description: Review this Obsidian plugin for dependency and code vulnerabilities, harden confirmed issues, and prepare a pull request. Use for the scheduled weekly security run or an explicit security audit request.
---

# Weekly security review

Run from the repository root. Read `CLAUDE.md` first, especially its privacy, vault access, confirmation, and pre-PR checks. Use a clean `codex/` branch from current `main`; do not mix unrelated work into the review.

1. **Check dependencies.** Run `npm ci` and `npm audit --json` against the committed lockfile. Review direct runtime and development dependencies, transitive paths, and any relevant upstream advisories. Upgrade affected packages to fixed compatible versions, or document why no fix exists. Do not add packages that make network calls or telemetry. Verify the audit again after changes.
2. **Probe the trust boundaries.** Review model-supplied paths, file exclusions, note read and write tools, confirmation flow, regex and other untrusted input, Markdown and DOM rendering, local server URL handling, and the bundled runtime. Check CodeQL results when available. For each credible issue, reproduce it with a focused test or a small safe example, fix it, and retain a regression test. Avoid broad dependency churn when there is no vulnerability.
3. **Verify.** Run `npm run build`, `npm test`, and `npm run check:review`. When a change affects the agent or real Obsidian behavior, run `npm run eval:offline` only on a virtual display or in CI; do not open its test windows on the user's desktop. If neither is available, let the PR's CI job run it and report that result. Review the production bundle for unexpected network endpoints, dynamic code execution, and credential or environment reads. Record checks that could not run.
4. **Independent test pass.** After the changes are ready, ask Claude to run the relevant checks and fix failures it reports. Tell Claude to keep UI tests on a virtual display or in CI so no test window pops up on the user's desktop. Review Claude's edits and rerun the affected checks. If Claude is unavailable, report that clearly and finish the available verification.
5. **Deliver.** Open a draft pull request only when the required pre-PR checks pass. Describe confirmed findings, fixes, test results, remaining limits, and whether there is a visible UI effect. If nothing needs changing, report a clean run without creating an empty PR. Never publish sensitive vault content or exploit data in the PR.

The weekly run should report a meaningful finding, completed fix or PR, failed check, or required user action. A clean run may simply report the audit and test results.
