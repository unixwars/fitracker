# Create the sheet from a snapshot

**BLUF:** **Create** builds the user's sheet with one Sheets API call from a snapshot of the template shipped with the
app. No file picker, no template copy. `template/build-template.gs` stays the only definition of the layout.

## Why

`drive.file` lets the app copy only a file the user has picked, so creating a sheet means finding the template in
Google's file picker (which also fails when third-party cookies are blocked). A sheet the app creates needs neither.

## Goals and non-goals

- One tap on **Create** (after sign-in) gives a linked sheet equal to the template.
- Not a goal: styling the sheet better. It is a later change to `build-template.gs`; the snapshot carries it
  unchanged once regenerated.
- Not a goal: starter accounts or categories, or updating sheets that already exist.

## Approaches

1. **Snapshot the finished template and replay it (chosen).** One source for the layout; the file must be regenerated
   when the template changes.
2. Port the Apps Script to the Sheets API in the app. No generated file, but a large rewrite or two copies of the layout.
3. Upload an `.xlsx` for Google to convert. Little code, but Google-only formulas and protections are at risk.

## Design

- A developer tool reads the template (`spreadsheets.get`: sheet properties, cells, formats, validation, merges,
  protected ranges, row and column sizes, named ranges, developer metadata) and writes the snapshot file.
  Editor lists and server-only fields are dropped. It needs a Google sign-in and one pick of the template.
- Charts are not read from the template: the tool runs the script's `addCharts` against stand-ins and takes the
  chart definitions from its request. The Sheets API leaves out every series whose cells are blank, which on an
  empty template is most of them. A chart changed by hand in the template does not carry over.
- The snapshot is committed to the repository, fetched only when someone taps **Create**, and left out of the service
  worker's precache. Creating needs a connection, as before.
- **Create** calls `spreadsheets.create` with the snapshot and the title `Fitracker`, then links the new sheet through
  the existing link path (version check included). Pending changes still block it.
- A failure shows a "could not create your sheet" message and changes no link. Retrying is safe: at worst an extra
  sheet is left in Drive.
- A unit test fails when `build-template.gs` changes and the snapshot was not regenerated. It cannot tell whether the
  template was rebuilt in Google before regenerating; the tool's instructions say to do that first.
- The Drive copy code, the Picker step on **Create** and `VITE_TEMPLATE_COPY_URL` are removed where nothing else uses
  them. Forks get **Create** with no configuration. The public template and **I already have a sheet** stay.
- `docs/deploy-your-own.md`, `docs/template.md`, `template/README.md` and the verification checklist are updated.

## Tradeoffs

- A template change reaches new users only with an app release.
- One large upload per new sheet: 5.6 MB as read from the template. Repetition is trimmed or the request compressed
  (53 KB gzipped).

## Spike result (2026-12-16)

A sheet created from the raw snapshot had the same cells, formats, validation, protected ranges, charts and version
tag as the template, no formula errors when empty, and converted test amounts correctly (10 and 11.7). The only
differences were the order of two unprotected cells on `Monthly Summary` and a default empty axis on two charts.
Some charts show nothing until there is data, as with a copy.

The "same charts" result was wrong: both reads lacked the blank series, so comparing them could not show it. Found
on the first snapshot; see **Charts** under Design.

## Testing

Test first: trimming the snapshot, the create request and the app flow against the fake API, and the staleness test.
By hand, on a deployed copy: create a sheet in the app, add an entry, check the summaries and charts.

## Left to the builder

The snapshot's format and size trimming, where the tool and file live, and message wording.
