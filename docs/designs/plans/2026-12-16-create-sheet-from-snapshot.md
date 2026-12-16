# Create the sheet from a snapshot: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (or subagent-driven-development). Test first, one commit per task.

**Goal:** **Create** builds the user's sheet with one `spreadsheets.create` call from a committed snapshot of the template.

**Architecture:** A dev-only Vite page reads the template, turns it into `public/template-snapshot.json` using pure code in `src/lib`, and proves it by creating a sheet with the app's own API client. The app fetches that file only on **Create** and posts it.

**Tech stack:** Sheets API v4, Vite, TypeScript, Vitest, Playwright. No new dependencies.

**Spec:** `docs/designs/specs/2026-12-16-create-sheet-from-snapshot.md`

## Global constraints

- `template/build-template.gs` is the only definition of the layout; tab names and version come from `src/lib/schema.ts`.
- `drive.file` scope only. No file picker on **Create**.
- The snapshot is public in the repo: it must hold no user data, no editor lists, no metadata but the schema version.
- The new sheet's title is `messages.templateCopyName` (`Fitracker`).
- The snapshot is not precached by the service worker (the `globPatterns` in `vite.config.ts` already exclude `.json`; keep it so).
- User-facing text in `src/lib/messages.ts`; English; no formatter.
- `pnpm` is not installed in the devbox: use `node_modules/.bin/<tool>`.

## Review focus

1. Someone typed real data into the template before regenerating: the tool refuses (Task 2).
2. Tapping **Create** twice while the upload runs makes one sheet (Task 5).
3. Editor email addresses in protected ranges never reach the file (Task 2).
4. No `CompressionStream` (older iOS): the body is sent uncompressed (Task 1).
5. The snapshot request returns an error or an HTML page: "could not create", no link changed (Task 5).

---

### Task 1: `createSpreadsheet` in the Sheets client

**Files:** modify `src/lib/sheets/api.ts`, `src/lib/sheets/types.ts`, `src/lib/sheets/fakeSheets.ts`; test `src/lib/sheets/api.test.ts`.

**Reuse:** the `request` helper in `api.ts` (401, 429, error mapping) and the `stub`/`json` helpers in `api.test.ts`. New: the method itself (searched `spreadsheets.create`, `createSpreadsheet`, `CompressionStream`, `gzip` in `src/`: nothing).

**Interfaces (produces):**
- `export function createSheetsRequest(getToken: () => string | null, fetchImpl: typeof fetch)` returning `request<T>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<T>`: the existing inner function moved out, so the snapshot tool can read with the same error handling. Gzip stays private to `createSpreadsheet` (an internal argument, not part of this signature).
- `SheetsApi.createSpreadsheet(body: object): Promise<string>`: gzipped POST to `BASE`, returns `spreadsheetId`; `ApiError` if the response has none.
- With `typeof CompressionStream !== 'undefined'`: the body is the gzipped JSON, buffered first (`await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()`; a stream body fails in Safari and Firefox), and `Content-Encoding: gzip` is set; otherwise plain JSON. Whether Google accepts it is only proven in Task 4.
- `fakeSheets`: `createSpreadsheet` records the body in a public `created: object[]` and returns `created-<n>`.

- [ ] Write failing tests: `createSpreadsheet posts a gzipped body and returns the new id` (URL is `https://sheets.googleapis.com/v4/spreadsheets`, method POST, header `Content-Encoding: gzip`, the body decompressed with `DecompressionStream` equals the input); `sends plain JSON without CompressionStream` (`vi.stubGlobal('CompressionStream', undefined)`, no `Content-Encoding`); `maps 401 to AuthExpired`; `fails when the response has no id` (`ApiError`).
- [ ] Run `node_modules/.bin/vitest run src/lib/sheets` and see them fail; implement; see the whole folder pass.
- [ ] Commit `feat: create a spreadsheet through the Sheets client`.

### Task 2: turn a template read into a snapshot

**Files:** create `src/lib/templateSnapshot.ts`, `src/lib/templateSnapshot.test.ts`; modify `src/lib/schema.ts`, `src/lib/schema.test.ts`.

**Reuse:** `LEDGER.tab`, `SNAPSHOTS.tab`, `ACCOUNTS.tab`, `CATEGORIES.tab`, `RATES.tab`, `META_KEY`, `BOOK_VERSION` from `src/lib/schema.ts`; `numToCol` from `src/lib/sheets/a1.ts` to name cells in errors. `schema.ts` has no name for the Settings, Budgets and view tabs: add `SETTINGS.tab`, `BUDGETS.tab` (with `REFERENCE` built from them) and `VIEW_TABS`, tied to the script's `TAB` object in `schema.test.ts`. Not named `Snapshot`: `src/lib/types.ts` already uses that for account balances. New: searched `spreadsheets.get`, `includeGridData`, `sha256`, `crypto.subtle` in `src/`; check `src/lib/server/cookie.ts`, which uses `crypto.subtle` for encryption only, not hashing.

**Interfaces (produces):**
- `SNAPSHOT_FILE = 'template-snapshot.json'`
- `SNAPSHOT_FIELDS = 'properties,developerMetadata,namedRanges,sheets(properties,merges,conditionalFormats,protectedRanges,basicFilter,bandedRanges,developerMetadata,data(startRow,startColumn,rowData(values(userEnteredValue,userEnteredFormat,dataValidation,note,textFormatRuns)),rowMetadata,columnMetadata))'`
- Charts (added 2026-12-16): `runAddCharts(script, tabs)` in `src/lib/templateCharts.ts` runs the script's `addCharts` against stand-ins, and `toTemplateSnapshot` puts those charts on their tabs in place of anything read. Reason: the API leaves out series over blank cells.
- `type TemplateSnapshot = { scriptSha256: string; spreadsheet: SpreadsheetBody }` (define `SpreadsheetBody` as loosely as the code allows: `properties`, `sheets`, `developerMetadata`, `namedRanges`)
- `sha256Hex(text: string): Promise<string>`
- `toTemplateSnapshot(read: SpreadsheetBody, script: string): Promise<TemplateSnapshot>`

Rules, from the spike that passed (2026-12-16):
- `properties`: keep only `locale`, `timeZone`, `autoRecalc`, `spreadsheetTheme`.
- Developer metadata: the output holds exactly one entry, the book-level `META_KEY`, as `{ metadataKey, metadataValue, visibility, location: { spreadsheet: true } }`. Sheet-level metadata, and `developerMetadata` inside `rowMetadata`/`columnMetadata`, are dropped.
- A tab that is not one of the thirteen in `schema.ts` is refused.
- `protectedRanges`: drop `editors` and `requestingUserCanEdit`.
- Everything else in `sheets` passes through.
- Throws, naming the tab and cell, when a data tab (`Ledger`, `Snapshots`, `Accounts`, `Categories`, `Budgets`, `Rates`) holds below row 1 a note, or a value that is neither a formula nor an unticked checkbox (`boolValue: false`).
- Throws when `Settings!B1` is not `EUR` or `Settings` holds anything below row 3. Text typed into view tabs cannot be told from labels: the user looks at the new sheet in Task 4.
- Throws when the version tag is missing or is not `String(BOOK_VERSION)`.

- [ ] Write failing tests, one per rule above, including `refuses a template with a typed ledger row` (message contains `Ledger` and `B2`), `allows the J2 formula and unticked boxes`, `drops editor addresses` (`JSON.stringify(result)` does not contain `@`), `output holds exactly one developer metadata entry`, `refuses an unknown tab`, `refuses a note on a data row`, `refuses a wrong schema version`, `hashes the script` (`sha256Hex('abc')` is `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`).
- [ ] Run, see them fail, implement, see them pass.
- [ ] Commit `feat: turn the template into a create request`.

### Task 3: the snapshot tool

**Files:** create `scripts/snapshot/index.html`, `scripts/snapshot/main.ts`, `scripts/snapshot/vite.config.ts`; modify `src/lib/auth.ts` (export the `GIS` script URL), `package.json` (`"snapshot": "vite --config scripts/snapshot/vite.config.ts"`), `tsconfig.app.json` (include `scripts/snapshot/main.ts`), `tsconfig.node.json` (include `scripts/snapshot/vite.config.ts`).

**Reuse:** `createAuth` (`src/lib/auth.ts`), `pickSheet` without `fileIds` (`src/lib/picker.ts`), `loadScript`, `createSheetsRequest` and `createSheetsApi` (Task 1), `toTemplateSnapshot`, `SNAPSHOT_FIELDS`, `SNAPSHOT_FILE` (Task 2). The script text comes from `import script from '../../template/build-template.gs?raw'`, as `src/lib/schema.test.ts` does. New: the page and the save endpoint (searched `scripts/`: only image generators).

**Behaviour:**
- Vite config: `root` this folder, `envDir` the repo root, `server` `{ port: 5173, strictPort: true, host: 'localhost', fs: { allow: [repoRoot] } }`, and a `configureServer` middleware: `POST /save` from origin `http://localhost:5173` writes the body to `public/template-snapshot.json`; anything else is 403.
- The page states first: "Rebuild the template from build-template.gs before you continue."
- The page loads the `GIS` script on load, so the sign-in window is not blocked. One button: sign in, pick the template, read it with `SNAPSHOT_FIELDS`, `toTemplateSnapshot`, create a sheet titled `Fitracker snapshot test` with `createSpreadsheet` (the app's own path, gzip included), and only then save. It shows the new sheet's link, or the error and saves nothing.

- [ ] Write the files. No unit test: it is wiring over tested parts.
- [ ] Run `node_modules/.bin/tsc -p tsconfig.node.json`, `node_modules/.bin/svelte-check --tsconfig ./tsconfig.app.json` (only the two existing errors in `ledgerStore.overrides.test.ts`) and `node_modules/.bin/eslint .`. Start it with `timeout 15` and check `curl` gets the page, and that `POST /save` with another origin is 403.
- [ ] Commit `feat: tool that regenerates the template snapshot`.

### Task 4: generate the snapshot (needs the user)

**Files:** create `public/template-snapshot.json`; modify `src/lib/templateSnapshot.test.ts`.

This runs before the app is wired, so a rejected gzip body is found here.

**Reuse:** `sha256Hex` (Task 2), the `?raw` import of the script as in `schema.test.ts`, `LEDGER.headers`, `SNAPSHOTS.headers`.

- [ ] The user rebuilds the template if `build-template.gs` changed since they last ran it, then runs `with-secrets fitracker local -- node_modules/.bin/vite --config scripts/snapshot/vite.config.ts`, opens `http://localhost:5173`, clicks the button, and checks the new sheet's charts. If the create fails on the gzip body, drop `gzip` in Task 1 and repeat.
- [ ] Add tests on the committed file: `was generated from the current template script` (hash equal); `has the Ledger and Snapshots headers and the schema version` (compare with `schema.ts`); `holds no email address`. Watch the first fail by editing the hash once, then restore it.
- [ ] Commit `feat: template snapshot`.

### Task 5: **Create** uses the snapshot

**Files:** create `src/lib/createSheet.ts`, `src/lib/createSheet.test.ts`; modify `src/main.ts`, `src/lib/app.svelte.ts`, `src/lib/devFake.ts`, `src/lib/ui/FirstRunScreen.svelte`, `src/lib/messages.ts`, `src/lib/app.test.ts`, `src/lib/app.add.test.ts`, `src/lib/app.settings.test.ts`, `src/lib/app.snapshots.test.ts`, `src/lib/app.undo.test.ts` (each builds an `Env` with `copyTemplate`), `.env.example`, `playwright.config.ts`, `e2e/ledger.spec.ts`, `public/_headers`; delete `src/lib/driveCopy.ts`, `src/lib/driveCopy.test.ts`, `src/lib/templateCopy.ts`, `src/lib/templateCopy.test.ts` (and `VITE_TEMPLATE_COPY_URL` everywhere outside `docs/designs/`).

**Reuse:** `SheetsApi.createSpreadsheet` (Task 1), `SNAPSHOT_FILE` and `TemplateSnapshot` (Task 2), `messages.templateCopyName`, the existing `createFromTemplate`/`linkId`/`blockedByPending` flow, the `setup` helper in `app.test.ts`. New: `createSheet.ts` replaces `driveCopy.ts`.

**Interfaces:**
- `createFromSnapshot(api: Pick<SheetsApi, 'createSpreadsheet'>, url: string, title: string, fetchImpl?: typeof fetch): Promise<string>`: GET `url`, throw `ApiError` when not ok or when the file has no `spreadsheet.sheets` array, set `spreadsheet.properties.title`, and create with `spreadsheet` only (not the wrapper).
- `Env.copyTemplate` becomes `createSheet: () => Promise<string>`. `main.ts` passes `import.meta.env.BASE_URL + SNAPSHOT_FILE`.
- `AppState.creating = $state(false)`: true while `createFromTemplate` runs; `createFromTemplate` and `link` return at once when it is true; both first-run buttons are `disabled` then.
- `createFromTemplate` no longer sets `pickerHelp` and has no cancel case. `AppState.templateCopyUrl` and the `{#if}` around the button go.
- `messages.copyFailed` becomes `createFailed`: "Could not create your sheet. Check your connection and try again."
- `_headers`: `/template-snapshot.json` with `Cache-Control: no-cache`.

- [ ] Write failing tests. `createSheet.test.ts`: `posts the snapshot with the title`; `fails on a 404 without creating`; `fails on an HTML page without creating`. `app.test.ts`: change the `copy` cases to `createSheet`; add `a second tap while creating makes one sheet`; replace the copy half of the `pickerHelp` test with `a failed create does not open the Picker help`, and update the other `copy` users (the `createFromTemplate` block and the pending-changes case).
- [ ] See them fail, implement, then run `node_modules/.bin/vitest run`, lint and both type checks.
- [ ] Run Playwright (`node_modules/.bin/playwright test`, with a `pnpm` shim on `PATH`), after removing `VITE_TEMPLATE_COPY_URL` from its build command.
Playwright's fake returns a fixed id, so fetching and posting the snapshot are covered by unit tests and the hand check only.

- [ ] Commit `feat: create the sheet from the snapshot, no file picker`.

### Task 6: documentation

**Files:** `docs/deploy-your-own.md` (Drive API is now used only to show the account email; `VITE_TEMPLATE_COPY_URL` is gone; first run has no picker), `docs/template.md` (the app creates the sheet; the public copy link stays for people who prefer it), `template/README.md` (after a template change: rebuild, then regenerate the snapshot), `docs/verification-checklist.md` (steps 1, 4, 5: create with no picker, then add an entry and check summaries and charts), `docs/corner-cases.md` (the new sheet opens on the year and month selected when the snapshot was made, as a copy did), `AGENTS.md` (Commands: `pnpm snapshot`), `CHANGELOG.md` (`Unreleased`).

- [ ] Make the edits; `grep -rn "files.copy\|copyTemplate\|copyFailed" src docs/*.md README.md template` finds nothing stale.
- [ ] Commit `docs: the app creates the sheet itself`.

## After the last task

Run `/simplify` on the branch diff, re-run tests and checks, then one independent review of the whole branch (latest Opus). Failure classes: data published in the snapshot, double creation, token handling in the tool, the save endpoint. Before any PR, the user checks on a deployed copy: **Create** makes a linked sheet, an added entry shows in the summaries and charts.
