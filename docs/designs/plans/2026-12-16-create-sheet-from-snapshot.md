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
2. Tapping **Create** twice while the upload runs makes one sheet (Task 4).
3. Editor email addresses in protected ranges never reach the file (Task 2).
4. No `CompressionStream` (older iOS): the body is sent uncompressed (Task 1).
5. The snapshot request returns an error or an HTML page: "could not create", no link changed (Task 4).

---

### Task 1: `createSpreadsheet` in the Sheets client

**Files:** modify `src/lib/sheets/api.ts`, `src/lib/sheets/types.ts`, `src/lib/sheets/fakeSheets.ts`; test `src/lib/sheets/api.test.ts`.

**Reuse:** the `request` helper in `api.ts` (401, 429, error mapping) and the `stub`/`json` helpers in `api.test.ts`. New: the method itself (searched `spreadsheets.create`, `createSpreadsheet`, `CompressionStream`, `gzip` in `src/`: nothing).

**Interfaces (produces):**
- `export function createSheetsRequest(getToken: () => string | null, fetchImpl: typeof fetch)` returning `request<T>(method: 'GET' | 'POST', url: string, body?: unknown, opts?: { gzip?: boolean }): Promise<T>`: the existing inner function moved out, so the snapshot tool can read with the same error handling.
- `SheetsApi.createSpreadsheet(body: object): Promise<string>`: POST to `BASE` with `gzip: true`, returns `spreadsheetId`; `ApiError` if the response has none.
- With `gzip` and `typeof CompressionStream !== 'undefined'`: body is the gzipped JSON and `Content-Encoding: gzip` is set; otherwise plain JSON.
- `fakeSheets`: `createSpreadsheet` records the body in a public `created: object[]` and returns `created-<n>`.

- [ ] Write failing tests: `createSpreadsheet posts a gzipped body and returns the new id` (URL is `https://sheets.googleapis.com/v4/spreadsheets`, method POST, header `Content-Encoding: gzip`, the body decompressed with `DecompressionStream` equals the input); `sends plain JSON without CompressionStream` (`vi.stubGlobal('CompressionStream', undefined)`, no `Content-Encoding`); `maps 401 to AuthExpired`; `fails when the response has no id` (`ApiError`).
- [ ] Run `node_modules/.bin/vitest run src/lib/sheets` and see them fail; implement; see the whole folder pass.
- [ ] Commit `feat: create a spreadsheet through the Sheets client`.

### Task 2: turn a template read into a snapshot

**Files:** create `src/lib/templateSnapshot.ts`, `src/lib/templateSnapshot.test.ts`.

**Reuse:** `LEDGER.tab`, `SNAPSHOTS.tab`, `ACCOUNTS.tab`, `CATEGORIES.tab`, `RATES.tab`, `REFERENCE.budgets`, `META_KEY`, `BOOK_VERSION` from `src/lib/schema.ts`. Not named `Snapshot`: `src/lib/types.ts` already uses that for account balances. New: searched `spreadsheets.get`, `includeGridData`, `sha256`, `crypto.subtle` in `src/`; check `src/lib/server/cookie.ts`, which uses `crypto.subtle` for encryption only, not hashing.

**Interfaces (produces):**
- `SNAPSHOT_FILE = 'template-snapshot.json'`
- `SNAPSHOT_FIELDS = 'properties,developerMetadata,namedRanges,sheets(properties,merges,conditionalFormats,protectedRanges,charts,basicFilter,bandedRanges,developerMetadata,data(startRow,startColumn,rowData(values(userEnteredValue,userEnteredFormat,dataValidation,note,textFormatRuns)),rowMetadata,columnMetadata))'`
- `type TemplateSnapshot = { scriptSha256: string; spreadsheet: SpreadsheetBody }` (define `SpreadsheetBody` as loosely as the code allows: `properties`, `sheets`, `developerMetadata`, `namedRanges`)
- `sha256Hex(text: string): Promise<string>`
- `toTemplateSnapshot(read: SpreadsheetBody, script: string): Promise<TemplateSnapshot>`

Rules, from the spike that passed (2026-12-16):
- `properties`: keep only `locale`, `timeZone`, `autoRecalc`, `spreadsheetTheme`.
- Developer metadata (book and sheet level): keep only `META_KEY`, as `{ metadataKey, metadataValue, visibility, location: { spreadsheet: true } }`.
- `protectedRanges`: drop `editors` and `requestingUserCanEdit`.
- Everything else in `sheets` passes through.
- Throws, naming the tab and cell, when a data tab (`Ledger`, `Snapshots`, `Accounts`, `Categories`, `Budgets`, `Rates`) holds below row 1 a value that is neither a formula nor an unticked checkbox (`boolValue: false`).
- Throws when the version tag is missing or is not `String(BOOK_VERSION)`.

- [ ] Write failing tests, one per rule above, including `refuses a template with a typed ledger row` (message contains `Ledger` and `B2`), `allows the J2 formula and unticked boxes`, `drops editor addresses` (`JSON.stringify(result)` does not contain `@`), `drops other fitracker metadata`, `refuses a wrong schema version`, `hashes the script` (`sha256Hex('abc')` is `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`).
- [ ] Run, see them fail, implement, see them pass.
- [ ] Commit `feat: turn the template into a create request`.

### Task 3: the snapshot tool

**Files:** create `scripts/snapshot/index.html`, `scripts/snapshot/main.ts`, `scripts/snapshot/vite.config.ts`; modify `package.json` (`"snapshot": "vite --config scripts/snapshot/vite.config.ts"`), `tsconfig.app.json` (include `scripts/snapshot/main.ts`), `tsconfig.node.json` (include `scripts/snapshot/vite.config.ts`).

**Reuse:** `createAuth` (`src/lib/auth.ts`), `pickSheet` with `{ fileIds }` (`src/lib/picker.ts`), `templateFileId` (`src/lib/templateCopy.ts`), `createSheetsRequest` and `createSheetsApi` (Task 1), `toTemplateSnapshot`, `SNAPSHOT_FIELDS`, `SNAPSHOT_FILE` (Task 2). The script text comes from `import script from '../../template/build-template.gs?raw'`, as `src/lib/schema.test.ts` does. New: the page and the save endpoint (searched `scripts/`: only image generators).

**Behaviour:**
- Vite config: `root` this folder, `envDir` the repo root, `server` `{ port: 5173, strictPort: true, host: 'localhost', fs: { allow: [repoRoot] } }`, and a `configureServer` middleware: `POST /save` from origin `http://localhost:5173` writes the body to `public/template-snapshot.json`; anything else is 403.
- The page states first: "Rebuild the template from build-template.gs before you continue."
- One button: sign in, pick the template, read it with `SNAPSHOT_FIELDS`, `toTemplateSnapshot`, create a sheet titled `Fitracker snapshot test` with `createSpreadsheet` (the app's own path, gzip included), and only then save. It shows the new sheet's link, or the error and saves nothing.

- [ ] Write the files. No unit test: it is wiring over tested parts.
- [ ] Run `node_modules/.bin/tsc -p tsconfig.node.json`, `node_modules/.bin/svelte-check --tsconfig ./tsconfig.app.json` (only the two existing errors in `ledgerStore.overrides.test.ts`) and `node_modules/.bin/eslint .`. Start it with `timeout 15` and check `curl` gets the page, and that `POST /save` with another origin is 403.
- [ ] Commit `feat: tool that regenerates the template snapshot`.

### Task 4: **Create** uses the snapshot

**Files:** create `src/lib/createSheet.ts`, `src/lib/createSheet.test.ts`; modify `src/main.ts`, `src/lib/app.svelte.ts`, `src/lib/devFake.ts`, `src/lib/ui/FirstRunScreen.svelte`, `src/lib/messages.ts`, `src/lib/templateCopy.ts`, `src/lib/app.test.ts`, `playwright.config.ts`, `e2e/ledger.spec.ts`, `public/_headers`; delete `src/lib/driveCopy.ts`, `src/lib/driveCopy.test.ts`.

**Reuse:** `SheetsApi.createSpreadsheet` (Task 1), `SNAPSHOT_FILE` and `TemplateSnapshot` (Task 2), `messages.templateCopyName`, the existing `createFromTemplate`/`linkId`/`blockedByPending` flow, the `setup` helper in `app.test.ts`. New: `createSheet.ts` replaces `driveCopy.ts`.

**Interfaces:**
- `createFromSnapshot(api: Pick<SheetsApi, 'createSpreadsheet'>, url: string, title: string, fetchImpl?: typeof fetch): Promise<string>`: GET `url`, throw `ApiError` when not ok, set `properties.title`, create.
- `Env.copyTemplate` becomes `createSheet: () => Promise<string>`. `main.ts` passes `import.meta.env.BASE_URL + SNAPSHOT_FILE`.
- `AppState.creating = $state(false)`: true while `createFromTemplate` runs; `createFromTemplate` and `link` return at once when it is true; both first-run buttons are `disabled` then.
- `createFromTemplate` no longer sets `pickerHelp` and has no cancel case. `AppState.templateCopyUrl` and the `{#if}` around the button go.
- `messages.copyFailed` becomes `createFailed`: "Could not create your sheet. Check your connection and try again."
- `templateCopy.ts` keeps only `templateFileId` (used by the tool).
- `_headers`: `/template-snapshot.json` with `Cache-Control: no-cache`.

- [ ] Write failing tests. `createSheet.test.ts`: `posts the snapshot with the title`; `fails on a 404 without creating`; `fails on an HTML page without creating`. `app.test.ts`: change the `copy` cases to `createSheet`; add `a second tap while creating makes one sheet`; replace the copy half of the `pickerHelp` test with `a failed create does not open the Picker help`.
- [ ] See them fail, implement, then run `node_modules/.bin/vitest run`, lint and both type checks.
- [ ] Run Playwright (`node_modules/.bin/playwright test`, with a `pnpm` shim on `PATH`), after removing `VITE_TEMPLATE_COPY_URL` from its build command.
- [ ] Commit `feat: create the sheet from the snapshot, no file picker`.

### Task 5: generate the snapshot (needs the user)

**Files:** create `public/template-snapshot.json`; modify `src/lib/templateSnapshot.test.ts`.

**Reuse:** `sha256Hex` (Task 2), the `?raw` import of the script as in `schema.test.ts`, `LEDGER.headers`, `SNAPSHOTS.headers`.

- [ ] The user rebuilds the template if `build-template.gs` changed since they last ran it, then runs `with-secrets fitracker local -- node_modules/.bin/vite --config scripts/snapshot/vite.config.ts`, opens `http://localhost:5173`, clicks the button, and checks the new sheet's charts. If the create fails on the gzip body, drop `gzip` in Task 1 and repeat.
- [ ] Add tests on the committed file: `was generated from the current template script` (hash equal); `has the Ledger and Snapshots headers and the schema version` (compare with `schema.ts`); `holds no email address`. Watch the first fail by editing the hash once, then restore it.
- [ ] Commit `feat: template snapshot`.

### Task 6: documentation

**Files:** `docs/deploy-your-own.md` (Drive API is now used only to show the account email; `VITE_TEMPLATE_COPY_URL` is only for the snapshot tool; first run has no picker), `docs/template.md` (the app creates the sheet; the public copy link stays for people who prefer it), `template/README.md` (after a template change: rebuild, then regenerate the snapshot), `docs/verification-checklist.md` (steps 1, 4, 5: create with no picker, then add an entry and check summaries and charts), `.env.example` (comment on `VITE_TEMPLATE_COPY_URL`), `AGENTS.md` (Commands: `pnpm snapshot`), `CHANGELOG.md` (`Unreleased`).

- [ ] Make the edits; `grep -rn "files.copy\|copyTemplate\|copyFailed" src docs/*.md README.md template` finds nothing stale.
- [ ] Commit `docs: the app creates the sheet itself`.

## After the last task

Run `/simplify` on the branch diff, re-run tests and checks, then one independent review of the whole branch (latest Opus). Failure classes: data published in the snapshot, double creation, token handling in the tool, the save endpoint. Before any PR, the user checks on a deployed copy: **Create** makes a linked sheet, an added entry shows in the summaries and charts.
