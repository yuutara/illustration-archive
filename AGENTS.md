# Illustration Archive

This Java backend learning and portfolio project aims to deliver a working Windows desktop app. Explain key design, business logic and transaction decisions. Start with `docs/PROJECT_STATE.md` for the current phase and authorizations, then read the roadmap, topic docs or code as needed. By default, Gemini leads planning, upfront user alignment, architecture and independent review; Codex implements Java/backend, Windows toolchain and cross-layer work; Claude implements frontend UI/CSS, visual prototypes and designated modules (the user may override per package). Before coding a package or design change, settle open scope, UX and trade-off decisions with the user in one concise batch of structured options (expanding to deeper Q&A for major initiatives), then pass an executable brief with invariants, adversarial self-check items and required checks to the implementer. The user selects roadmap packages and approves material changes to product scope.

## Architecture and data

- Java 21, Spring Boot, Maven, Flyway and filesystem storage. Keep Controller / Service / Repository boundaries and JdbcTemplate. Only gallery list count, page and page assets use MyBatis behind `IllustrationRepository`. Move further SQL only for an authorized whole use case. Reuse existing infrastructure and integrations.
- Desktop uses file-based H2 and SWT + WebView2. Server mode uses MySQL. Never edit applied Flyway migrations. Add equivalent versions under `db/migration` and `db/migration-h2`.
- Keep user media outside Git and the storage root configurable. Store relative `storage_key` values. Preserve transaction boundaries and filesystem compensation. Make one-off maintenance opt-in, disabled by default and safe to rerun where practical.
- Preserve X Sync request budgets, concurrency, idempotency, checkpointing, page transactions, SHA-256 uniqueness and post-commit cleanup. Keep cleanup failures observable. Product networking follows the system network configuration. Keep credentials and X account identifiers out of tracked files.
- Never run Maven clean in the repository. A running app may use `target\classes`, which `scripts/build-desktop.ps1` removes. Build `dist` from a separate copy. Use isolated homes and an isolated temp directory outside the repository for acceptance evidence. Keep open acceptance evidence, real library copies and backups unless the user authorizes deletion.

## Product and UI

- Explore alternatives and prototype material visual direction changes for the user to choose. Within that direction, make and iterate UI/UX decisions directly. Read `DESIGN.md` before any UI change; it is the target spec, and each section states whether it has landed. Retain established Gallery, Viewer, Inbox and mobile behavior within scope.

## Verification and acceptance

| Tier | Owner | Evidence |
| --- | --- | --- |
| A | Developer | Relevant automated, HTTP or CLI checks. Full suite for core or cross-layer changes when warranted. A manually constructed service test cannot verify Spring rollback. |
| B | User | Visuals, copy, interaction, tray, install, double-click startup and exit on an isolated copy with a desktop shortcut. Record once in the state table. Review open items before release. |
| C | Independent reviewer (not implementer) | Independent sign-off for migrations, real-data and file-deletion paths, authorization, credentials, cross-layer core flows and packaged release candidates (Codex work → Gemini signs off; Claude work → Gemini leads review, with optional Codex double-check on high-risk migrations, deletion, security/credentials or release packages). Implementer fixes findings. |
| D | User | Explicitly authorized isolated checks using a real library, real X or Gemini app requests, or other real-data or paid operations. |

- Fast Lane covers ordinary small changes with focused checks, plus B for relevant UI. B can stay open across packages. For a limited self-check use the isolated, no-auto-open `CGalleryAcceptanceServer`. The desktop launcher can open the default browser.
- Report commands, outcomes and pending acceptance. Confirm checks that require material user time, installs, large downloads or uploads. Documentation-only changes usually need `git diff --check`. For Maven Wrapper cache and temp problems, follow the Windows Maven Wrapper troubleshooting skill.

## Project state and Git

- Keep `docs/PROJECT_STATE.md` short and include phase, current work, standing authorization scope and end conditions, pending acceptance and next steps. Update `docs/PROJECT_MAP.md` when package status or the idea pool changes. Put details in topic docs. Keep `docs/PROJECT_HISTORY.md` frozen. Route `想法：…` to the current package for a defect, Fast Lane for a small change or the idea pool for a new feature. At sign-off show the user next-package options in plain language.
- Use ignored `docs/handoffs/NEXT.md` for the current handoff. Keep it around 30 lines with the review target, checks, evidence and remaining decisions. Include no credentials or X identifiers.
- Watch conversation length and topic boundaries: keep iterative fixes and review loops for the same package in one thread, and proactively remind the user to start a new conversation whenever context gets crowded (e.g. after compaction or high context usage), when finishing a package/review cycle, or when switching to a new package or unrelated topic (relying on `docs/PROJECT_STATE.md` and `docs/handoffs/NEXT.md` to carry state). When starting or proposing a new thread, give a concise, scannable title in `<Action/Package> <Topic>` form (e.g. `R4.7 启动加速 规划`, `验收 0.7.1 X 收藏同步`) plus a short 2–4 line opening prompt the user can paste directly; rename directly if your tool supports it.
- Git staging, commits, pushes, merges and branch cleanup are user operations unless delegated. A package is saved before review, fixes use later commits, and push follows sign-off. Review the commit named in `NEXT.md`. At a handoff give one clear next action with the recipient, exact PowerShell staging paths and commit message when needed, and the commit hash to pass on. Preserve unrelated working-tree edits.
- Keep scratch files outside the source tree. Keep the latest signed-off desktop package and the package under acceptance. After sign-off retain the small evidence result and clean bulky intermediates within the task scope.
