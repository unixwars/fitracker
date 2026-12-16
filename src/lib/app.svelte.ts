// Application state. Components render this; the rules live in the modules it composes.
import type { Auth } from './auth'
import { createConfig, type DeviceSettings } from './config'
import { applyTheme } from './theme'
import { ApiError, AuthExpired, NewerThanApp, ReferenceLayoutMismatch, UnrecognisedLayout } from './errors'
import { createKv, type Kv } from './kv'
import { applyPendingSnapshots, applyPending, makeOp, makeRepairOp, makeSnapshotOp, pendingCount, redo, undo, type Op } from './outbox'
import { createOutboxDb, type OutboxDb } from './outboxDb'
import { createReplayer } from './replayer'
import { todayLocal, type Entry } from './rows'
import { rowUrl, sheetUrl } from './sheetLinks'
import { createLedgerStore } from './sheets/ledgerStore'
import type { SheetsApi } from './sheets/types'
import { ensureVersion } from './sheets/version'
import type { EntryStore } from './store'
import { messages } from './messages'
import { accountEmoji } from './accountIcon'
import { accountIconKey, accountKey, categoryIconKey, isEmoji, applyOverrides, parseOverrides, toggleValue } from './overrides'
import type { AddedItem } from './store'
import type { NameProblem } from './newItem'
import type { Currency, EntryType, RateRow, Reference, Snapshot, Unreadable } from './types'

export type Tab = 'add' | 'month' | 'activity' | 'settings'
export type Status = 'loading' | 'ok' | 'unlinked' | 'newer' | 'unrecognised' | 'error'
export type Env = {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  idb: IDBFactory
  api: SheetsApi
  auth: Auth
  pick: () => Promise<string | null>
  createSheet: () => Promise<string> // a new sheet from the template snapshot; its id
  account?: () => Promise<string | null> // the email of the signed-in Google account, for display only
  ttlMs?: number // overrides the book refresh interval (the offline end-to-end mode uses 0)
  fake?: boolean
  signInFailed?: boolean // the sign-in server sent the person back without signing them in
}
type Book = { entries: Entry[]; lists: Reference; rates: RateRow[]; snapshots: Snapshot[]; unreadable: Unreadable[]; overrides?: Record<string, string> }

const EMPTY_LISTS: Reference = { base: 'EUR', accounts: [], categories: [], budgets: [] }
const BLOCKED: Status[] = ['unlinked', 'newer', 'unrecognised']
const CACHE_KEY = 'book'
const currentMonth = (): string => todayLocal().slice(0, 7)
const PRUNE_AFTER_MS = 30 * 86_400_000
const RETRY_MS = 30_000
const MAX_RETRY_MS = 600_000
const FAILURES_BEFORE_MESSAGE = 3
export class AppState {
  env: Env
  config
  db: OutboxDb
  kv: Kv
  store: EntryStore | null = null
  replayer: ReturnType<typeof createReplayer> | null = null

  tab = $state<Tab>('add')
  month = $state(currentMonth())
  snapshotFormOpen = $state(false) // set by the Year view's "record a balance" button; Activity opens its form
  sheetId = $state<string | null>(null)
  entries = $state<Entry[]>([])
  sheetLists = $state<Reference>(EMPTY_LISTS) // the reference tabs as the sheet holds them
  overrideEntries = $state<Record<string, string>>({}) // shared settings, raw fitracker.* metadata
  rates = $state<RateRow[]>([])
  snapshots = $state<Snapshot[]>([])
  unreadable = $state<Unreadable[]>([])
  gids = $state<Record<string, number>>({}) // numeric tab ids for links into Google Sheets
  sheetName = $state('') // the linked spreadsheet's name
  private infoFetched: string | null = null // the sheet whose info was fetched in this session
  ops = $state<Op[]>([])
  status = $state<Status>('loading')
  online = $state(true)
  authExpired = $state(false)
  signedIn = $state(false) // a valid token is held; Settings shows Sign in or Sign out accordingly
  accountEmail = $state('') // who is signed in (display only, never stored)
  gestureTried = $state(false) // a silent sign-in inside a tap was refused: only then is the Reconnect banner shown
  private userSignedOut = false // the person signed out on purpose (kept across reloads): never sign in silently behind their back
  private silentBusy = false
  private tapFree = $state(false) // the sign-in server is in use: a token needs no tap
  // Only used with the sign-in server (auth.background).
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private renewFailures = 0
  private tokenRejected = false // Google refused the held token during the running sync
  private renewedAfterRejection = false // one renewal per rejection, until a sync succeeds
  device = $state<DeviceSettings>({ kind: 'expense', places: [], lastCategory: {}, theme: 'system' })
  message = $state('')
  signInProblem = $state('') // about the sign-in server; shown on every screen
  pickerHelp = $state(false) // a link attempt ended with no sheet: the first-run screen opens the cookie help
  syncing = $state(false)
  private unopened: string | null = null // a sheet Create made and could not open yet
  creating = $state(false) // the new sheet is being made: the first-run buttons wait
  private again = false // a change arrived while a sync was running

  overrides = $derived(parseOverrides(this.overrideEntries))
  lists = $derived(applyOverrides(this.sheetLists, this.overrides)) // what every screen uses: the sheet's lists with the shared settings on top
  displayed = $derived(applyPending(this.entries, this.ops))
  displayedSnapshots = $derived(applyPendingSnapshots(this.snapshots, this.ops))
  attention = $derived(this.ops.filter((o) => o.status === 'flagged'))
  needsAttention = $derived(this.attention.length + this.unreadable.length)
  pendingCount = $derived(pendingCount(this.ops))
  canWrite = $derived(!BLOCKED.includes(this.status))
  reconnectNeeded = $derived(this.authExpired && !this.signedIn && (this.gestureTried || this.userSignedOut) && (!this.tapFree || Boolean(this.sheetId)))
  sheetLink = $derived(this.sheetId ? sheetUrl(this.sheetId, this.gids.Ledger) : '')

  constructor(env: Env) {
    this.env = env
    this.config = createConfig(env.storage)
    this.db = createOutboxDb(env.idb)
    this.kv = createKv(env.idb)
    this.signedIn = Boolean(env.auth.token())
    this.tapFree = Boolean(env.auth.background)
    this.userSignedOut = this.config.getSignedOut()
    this.sheetId = this.config.getSheetId()
    this.device = this.config.getDevice()
    applyTheme(this.device.theme)
    this.build()
  }

  private build() {
    if (!this.sheetId) {
      this.store = null
      this.replayer = null
      return
    }
    this.store = createLedgerStore(this.env.api, this.sheetId, { ttlMs: this.env.ttlMs })
    this.replayer = createReplayer(this.store, this.db)
    this.replayer.onAuthExpired(() => this.noteRejected())
  }

  private async refreshAccount() {
    const lookup = this.env.account
    if (!lookup || !this.env.auth.token()) { this.accountEmail = ''; return }
    this.accountEmail = (await lookup().catch(() => null)) ?? ''
  }

  async init() {
    void this.refreshAccount()
    this.online = typeof navigator === 'undefined' ? true : navigator.onLine
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => { this.online = true; void this.sync() })
      window.addEventListener('offline', () => { this.online = false })
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void this.sync()
      })
    }
    this.env.auth.onExpired(() => { this.authExpired = true; this.signedIn = false; this.accountEmail = '' })
    const background = this.env.auth.background
    if (background) this.env.auth.onExpiring(() => void this.trySilent(false, true))
    try {
      this.ops = await this.db.all()
      await this.db.prune(PRUNE_AFTER_MS)
    } catch {
      this.status = 'error'
      this.message = messages.storageUnavailable
      return
    }
    await this.loadCache()
    // Without the server there is no silent sign-in here: the browser blocks Google's window unless it opens inside a tap
    // (see the first-tap listener).
    if (!background) return this.sync()
    if (this.env.signInFailed) this.signInProblem = messages.signInFailed
    if (this.userSignedOut) {
      if (this.online) this.env.auth.signOut() // a sign-out made offline has not reached the server yet
    } else if (!this.signedIn) {
      await this.trySilent() // also with no sheet linked, so the first-run screen knows who is signed in
      return
    }
    await this.sync()
  }

  /**
   * Signs in without a screen when Google allows it (the person consented before and has a Google session). `fromGesture`
   * is the first tap of a session, the one moment a browser lets the sign-in window open; if that is refused too, the
   * Reconnect banner appears. `force` refreshes a token that is still valid, shortly before it expires.
   * Returns true when it signed in and synced.
   */
  async trySilent(fromGesture = false, force = false): Promise<boolean> {
    const background = this.env.auth.background
    // Without the server: nothing to sync yet, and a first-run tap (opening How it works) must not flash Google's window.
    // With it: no window exists, a tap adds nothing, and offline is not a failure to count.
    if (background ? fromGesture || !this.online : !this.sheetId) return false
    if (this.userSignedOut || this.silentBusy || (this.signedIn && !force)) return false
    if (fromGesture && this.gestureTried) return false // refused once this session: stop trying on every tap
    this.silentBusy = true
    const ok = await this.env.auth.silentSignIn().finally(() => { this.silentBusy = false })
    if (background && this.userSignedOut) return false // signed out while the renewal ran
    if (!ok) {
      if (background) this.renewalFailed(background)
      else if (fromGesture && !this.signedIn) this.gestureTried = true
      return false
    }
    if (background) {
      this.stopRetrying()
      this.signInProblem = ''
    }
    const wasSignedIn = this.signedIn
    this.signedIn = true
    this.authExpired = false
    this.gestureTried = false
    void this.refreshAccount()
    if (!wasSignedIn) await this.sync()
    return !wasSignedIn
  }

  private renewalFailed(background: NonNullable<Auth['background']>) {
    if (background.refused()) {
      this.stopRetrying()
      this.askToReconnect()
      return
    }
    this.renewFailures++
    if (background.broken() || this.renewFailures >= FAILURES_BEFORE_MESSAGE) this.signInProblem = messages.signInUnavailable
    this.retryTimer ??= setTimeout(() => {
      this.retryTimer = undefined
      void this.trySilent(false, true)
    }, Math.min(RETRY_MS * 2 ** (this.renewFailures - 1), MAX_RETRY_MS))
  }

  private stopRetrying() {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.renewFailures = 0
    if (this.signInProblem === messages.signInUnavailable) this.signInProblem = ''
  }

  private askToReconnect() {
    this.signedIn = false
    this.authExpired = true
    this.gestureTried = true
    this.accountEmail = ''
  }

  // Google refused a token we hold (revoked, for example by Sign out on another device).
  private noteRejected() {
    this.authExpired = true
    this.tokenRejected = true
  }

  private async renewAfterRejection(background: NonNullable<Auth['background']>) {
    background.invalidate()
    this.signedIn = false
    if (this.renewedAfterRejection) return this.askToReconnect()
    this.renewedAfterRejection = true
    await this.trySilent()
  }

  private async loadCache() {
    const book = this.sheetId ? await this.kv.get<Book>(CACHE_KEY) : undefined
    if (book) {
      this.entries = book.entries
      this.sheetLists = book.lists
      this.overrideEntries = book.overrides ?? {}
      this.rates = book.rates
      this.snapshots = book.snapshots ?? []
      this.unreadable = book.unreadable ?? []
      this.status = 'ok'
    } else {
      this.entries = []
      this.sheetLists = EMPTY_LISTS
      this.overrideEntries = {}
      this.rates = []
      this.snapshots = []
      this.unreadable = []
      this.status = this.sheetId ? 'loading' : 'unlinked'
    }
  }

  async sync() {
    if (this.syncing) {
      this.again = true
      return
    }
    const { store, replayer } = this
    if (!this.sheetId || !store || !replayer) {
      this.status = 'unlinked'
      return
    }
    if (!this.online) return
    if (!this.env.auth.token() && !this.env.fake) {
      if (this.env.auth.background && !this.userSignedOut) {
        this.signedIn = false
        await this.trySilent() // syncs when it gets a token
      } else this.authExpired = true
      return
    }
    this.syncing = true
    this.authExpired = false
    this.tokenRejected = false
    try {
      await replayer.run()
      await this.readBook(store)
      this.status = 'ok'
      this.message = ''
      if (this.canWrite) await this.rollRates(store)
      await replayer.verify()
      if (!this.tokenRejected) this.renewedAfterRejection = false
    } catch (err) {
      this.handleSyncError(err)
    } finally {
      this.ops = await this.db.all()
      this.syncing = false
      const background = this.env.auth.background
      if (this.tokenRejected && background) {
        this.again = false // the renewal syncs
        await this.renewAfterRejection(background)
      } else if (this.again) {
        this.again = false
        void this.sync()
      }
    }
  }

  private async readBook(store: EntryStore) {
    const [entries, lists, rates, snapshots, unreadable, overrides] = [await store.list(), await store.lists(), await store.rates(), await store.snapshots(), await store.unreadable(), await store.overrides()]
    if (store !== this.store) return // the sheet was unlinked or replaced while this ran
    this.entries = entries
    this.sheetLists = lists
    if (overrides) this.overrideEntries = overrides // null: the read failed, keep the settings already known
    this.rates = rates
    this.snapshots = snapshots
    this.unreadable = unreadable
    await this.kv.set(CACHE_KEY, $state.snapshot({ entries, lists, rates, snapshots, unreadable, overrides: this.overrideEntries }))
  }

  // Month-roll of the Rates tab (spec 3.4). Best effort: a failure here must not hide the data that was read.
  private async rollRates(store: EntryStore) {
    try {
      await store.maintainRates(todayLocal())
      this.rates = await store.rates()
    } catch (err) {
      if (err instanceof AuthExpired) throw err
    }
  }

  private handleSyncError(err: unknown) {
    if (err instanceof AuthExpired) this.noteRejected()
    else if (err instanceof NewerThanApp) this.status = 'newer'
    else if (err instanceof ApiError && err.status === 403 && err.message.includes('PERMISSION_DENIED')) {
      // Usually a token of another Google account than the one that owns the sheet: drop it and ask for a fresh choice.
      this.env.auth.signOut({ keepGrant: true }) // this account stays signed in on its other devices
      this.setUserSignedOut(true)
      this.signedIn = false
      this.authExpired = true
      this.message = messages.wrongAccount(this.accountEmail || undefined)
      this.accountEmail = ''
    }
    else if (err instanceof UnrecognisedLayout) {
      this.status = 'unrecognised'
      this.message = err.message
    } else {
      this.status = 'error'
      this.message = err instanceof Error ? err.message : String(err)
    }
  }

  private async enqueue(op: Op) {
    await this.db.put($state.snapshot(op) as Op)
    this.ops = await this.db.all()
    void this.sync()
  }

  setDevice(patch: Partial<DeviceSettings>) {
    this.config.setDevice(patch)
    this.device = this.config.getDevice()
    applyTheme(this.device.theme)
  }

  // Shared settings (spec 2026-11-15): written straight to the sheet's metadata, not queued, so they need a connection.
  // The change shows at once and only its own key is rolled back, with a message, when the write fails. Writes run one
  // after another so two changes to the same new key cannot both create it.
  private settingsQueue: Promise<unknown> = Promise.resolve()
  private writeSetting(makeKey: () => string, value: string): Promise<boolean> {
    const run = this.settingsQueue.then(() => this.writeSettingNow(makeKey, value))
    this.settingsQueue = run.catch(() => undefined)
    return run
  }
  private async writeSettingNow(makeKey: () => string, value: string): Promise<boolean> {
    const store = this.store
    if (!store || !this.canWrite) return false
    if (!this.online || !this.signedIn) { this.message = messages.settingNeedsConnection; return false }
    let key: string
    try { key = makeKey() } catch { this.message = messages.settingNotSaved; return false } // a name too long to store
    const previous = this.overrideEntries[key]
    this.overrideEntries = { ...this.overrideEntries, [key]: value }
    try {
      await store.setOverride(key, value)
      this.message = ''
      await this.kv.set(CACHE_KEY, $state.snapshot({ entries: this.entries, lists: this.sheetLists, rates: this.rates, snapshots: this.snapshots, unreadable: this.unreadable, overrides: this.overrideEntries }))
      return true
    } catch (err) {
      if (this.overrideEntries[key] === value) {
        const rest = { ...this.overrideEntries }
        if (previous === undefined) delete rest[key]
        else rest[key] = previous
        this.overrideEntries = rest
      }
      if (err instanceof AuthExpired) this.authExpired = true
      else this.message = messages.settingNotSaved
      return false
    }
  }
  // Adding an account or category (spec 2026-11-16): written straight to the sheet like a shared setting (it needs a
  // connection and runs one at a time). Success means the read-back confirmed the row; the refresh that follows is in the
  // background, so a failed refresh never reads as "not saved".
  lastAdded = $state<AddedItem | null>(null) // what a session-only Undo would clear; cleared on leaving Settings
  private addItem(kind: 'account' | 'category', name: string, run: (store: EntryStore) => Promise<{ ok: true; added: AddedItem } | { ok: false; reason: NameProblem | 'tryAgain' }>): Promise<{ ok: true } | { ok: false; reason: NameProblem | 'tryAgain' | 'offline' | 'failed' }> {
    const store = this.store
    if (!store || !this.canWrite) return Promise.resolve({ ok: false, reason: 'failed' })
    if (!this.online || !this.signedIn) { this.message = messages.settingNeedsConnection; return Promise.resolve({ ok: false, reason: 'offline' }) }
    const job = this.settingsQueue.then(async () => {
      try {
        const r = await run(store)
        if (!r.ok) return r
        this.message = ''
        if (this.tab === 'settings') this.lastAdded = r.added // an add that finishes after Settings was left offers no Undo
        void this.sync().then(() => this.checkListed(kind, r.added.name))
        return { ok: true } as const
      } catch (err) {
        if (err instanceof ReferenceLayoutMismatch) this.message = messages.referenceLayout(err.tab, err.found, err.expected) // local to this add: the book stays usable
        else if (err instanceof AuthExpired || err instanceof NewerThanApp || err instanceof UnrecognisedLayout) this.handleSyncError(err)
        else this.message = messages.settingNotSaved
        return { ok: false, reason: 'failed' } as const
      }
    })
    this.settingsQueue = job.catch(() => undefined)
    return job
  }
  // Another device can write a different name to the same row a moment later and silently replace a confirmed add: the
  // refresh that follows every add checks that the name is really in the sheet's list.
  private checkListed(kind: 'account' | 'category', name: string) {
    const lower = name.toLowerCase()
    const listed = kind === 'account' ? this.sheetLists.accounts.some((a) => a.name.toLowerCase() === lower) : this.sheetLists.categories.some((c) => c.name.toLowerCase() === lower)
    if (!listed && this.status === 'ok') this.message = messages.itemVanished(name)
  }
  addAccount(name: string, currency: Currency) { return this.addItem('account', name, (s) => s.addAccount({ name, currency })) }
  addCategory(name: string, type: EntryType) { return this.addItem('category', name, (s) => s.addCategory({ name, type })) }
  /** Clears the row the last add wrote, when that is still safe (see EntryStore.undoAddItem). Runs in the same queue as adds. */
  undoLastAdd(): Promise<'ok' | 'changed' | 'inUse' | 'failed'> {
    const store = this.store
    const added = this.lastAdded
    if (!store || !added || !this.canWrite) return Promise.resolve('failed')
    if (!this.online || !this.signedIn) { this.message = messages.settingNeedsConnection; return Promise.resolve('failed') }
    this.lastAdded = null // forgotten at once: a second tap has nothing to undo
    const job = this.settingsQueue.then(async () => {
      try {
        const r = await store.undoAddItem(added)
        if (r.ok) { this.message = ''; void this.sync(); return 'ok' as const }
        return r.reason
      } catch (err) {
        if (err instanceof AuthExpired || err instanceof NewerThanApp || err instanceof UnrecognisedLayout) this.handleSyncError(err)
        else this.message = messages.settingNotSaved
        return 'failed' as const
      }
    })
    this.settingsQueue = job.catch(() => undefined)
    return job
  }
  /** True when the setting was saved. */
  async setAccountToggle(name: string, field: 'inMonthly' | 'inAnnual', value: boolean): Promise<boolean> {
    const sheet = this.sheetLists.accounts.find((a) => a.name === name)
    if (!sheet) return false
    return this.writeSetting(() => accountKey(name), toggleValue(this.overrides.accounts.get(name), field, value, sheet[field]))
  }
  /** Back to the sheet's own In Monthly / In Annual ticks. */
  async resetAccountToggles(name: string): Promise<boolean> {
    return this.writeSetting(() => accountKey(name), '')
  }
  /** '' resets to the icon the app guesses from the name. */
  async setIcon(kind: 'account' | 'category', name: string, emoji: string): Promise<boolean> {
    if (emoji !== '' && !isEmoji(emoji)) return false
    return this.writeSetting(() => (kind === 'account' ? accountIconKey(name) : categoryIconKey(name)), emoji)
  }
  accountEmoji(name: string): string { return this.overrides.accountIcons.get(name) ?? accountEmoji(name) }
  /** The emoji chosen for a category, if any; otherwise the built-in glyph is drawn. */
  categoryCustom(name: string): string | undefined { return this.overrides.categoryIcons.get(name) }
  accountCustom(name: string): string | undefined { return this.overrides.accountIcons.get(name) }

  async save(entry: Entry, remember: Partial<DeviceSettings>) {
    if (!this.canWrite) throw new Error('read-only')
    this.setDevice(remember)
    await this.enqueue(makeOp('add', entry))
  }
  // Records an account balance on a date: queued like an entry, so it works offline and Undo removes it.
  async addSnapshot(snapshot: Snapshot) {
    if (!this.canWrite) throw new Error('read-only')
    await this.enqueue(makeSnapshotOp('add', snapshot))
  }
  async edit(entry: Entry, previous: Entry) {
    if (this.canWrite) await this.enqueue(makeOp('edit', entry, previous))
  }
  async remove(entry: Entry) {
    if (this.canWrite) await this.enqueue(makeOp('delete', entry, entry))
  }
  // Fixing or removing a row the app could not read (found by its id, which occurs once in the book).
  // `at` is given for a row without a usable id: it is found by row number, and only while it still holds `raw`.
  async fixRow(entry: Entry, at?: { row: number; raw: unknown[] }) {
    if (this.canWrite) await this.enqueue(makeRepairOp('edit', entry, at))
  }
  async deleteRow(entry: Entry, at?: { row: number; raw: unknown[] }) {
    if (this.canWrite) await this.enqueue(makeRepairOp('delete', entry, at))
  }

  rowUrl(u: Unreadable): string {
    return this.sheetId ? rowUrl(this.sheetId, this.gids, u) : ''
  }
  // The sheet's name and tab ids: from the device first (works while signed out), then one request per session once a
  // token exists. A failed or token-less attempt is not remembered, so it is retried after signing in.
  async loadSheetInfo() {
    const id = this.sheetId
    if (!id) return
    if (!this.sheetName) {
      const saved = await this.kv.get<{ name: string; gids: Record<string, number> }>(`meta:${id}`)
      if (saved && id === this.sheetId) { this.sheetName = saved.name; this.gids = saved.gids }
    }
    if (!this.signedIn || this.infoFetched === id) return
    try {
      const info = await this.env.api.sheetInfo(id)
      if (id !== this.sheetId) return
      this.sheetName = info.title
      this.gids = info.tabs
      this.infoFetched = id
      await this.kv.set(`meta:${id}`, { name: info.title, gids: { ...info.tabs } })
    } catch { /* the links keep opening the file; the next call tries again */ }
  }

  async undoOp(op: Op) {
    if (!this.canWrite) return
    await this.db.update(op.opId, { undone: true })
    await this.enqueue({ ...undo(op), undoOf: op.opId })
  }
  // Redo re-applies an undone op. Undo and Redo only toggle the original row; the ops they queue stay out of Recent changes.
  async redoOp(op: Op) {
    if (!this.canWrite) return
    await this.db.update(op.opId, { undone: false })
    await this.enqueue({ ...redo(op), undoOf: op.opId })
  }
  async discard(op: Op) {
    await this.db.remove(op.opId)
    this.ops = await this.db.all()
  }
  // Re-add: a flagged add or a vanished row is added again; a flagged edit whose row still exists is written again as a
  // deliberate overwrite (last write wins), because an add with an existing id would be reported as done and write nothing.
  async readd(op: Op) {
    if (!this.canWrite || op.subject !== 'entry' || !op.entry || op.type === 'delete') return
    const vanished = op.reason === 'RowGone' || op.reason === 'Missing'
    const next = op.type === 'edit' && !vanished ? makeOp('edit', op.entry) : makeOp('add', op.entry)
    await this.db.put($state.snapshot(next) as Op)
    await this.db.remove(op.opId)
    this.ops = await this.db.all()
    void this.sync()
  }

  // With the server, signing in leaves the page for Google and never returns here: the remembered sign-out is cleared on
  // the way out, and a server that does not answer is reported. False when the person stayed signed out.
  private async interactiveSignIn(): Promise<boolean> {
    try {
      await this.env.auth.signIn(() => this.setUserSignedOut(false))
      return true
    } catch (err) {
      if (!this.env.auth.background) throw err
      this.signInProblem = this.online ? messages.signInUnavailable : messages.signInNeedsConnection
      return false
    }
  }

  private async ensureSignedIn(): Promise<boolean> {
    if (this.env.auth.token() || this.env.fake) return true
    // A renewal may still be on its way (first run, back from Google): wait for it before sending the person to Google.
    if (this.env.auth.background && !this.userSignedOut && (await this.env.auth.silentSignIn())) return true
    return this.interactiveSignIn()
  }

  async reconnect() {
    if (!(await this.interactiveSignIn())) return
    this.setUserSignedOut(false)
    this.gestureTried = false
    this.signedIn = true
    this.authExpired = false
    void this.refreshAccount()
    await this.sync()
  }
  signOut() {
    this.stopRetrying()
    this.env.auth.signOut()
    this.setUserSignedOut(true)
    this.signedIn = false
    this.authExpired = true
    this.accountEmail = ''
  }

  private setUserSignedOut(value: boolean) {
    this.userSignedOut = value
    this.config.setSignedOut(value)
  }

  private resetSheetInfo() {
    this.gids = {}
    this.sheetName = ''
    this.infoFetched = null
  }

  // Forgets everything tied to the previously linked sheet: its finished and flagged ops and the cached book.
  private async forgetBook() {
    for (const op of await this.db.all()) await this.db.remove(op.opId)
    this.ops = []
    await this.kv.set(CACHE_KEY, undefined)
  }

  async link() {
    if (this.creating) return
    this.message = ''
    this.pickerHelp = false
    if (this.blockedByPending()) return
    try {
      if (!(await this.ensureSignedIn())) return
      this.setUserSignedOut(false)
      this.signedIn = true
      void this.refreshAccount()
      const id = await this.env.pick()
      if (id) await this.linkId(id)
      else this.pickerHelp = true
    } catch {
      this.pickerHelp = true
      this.message = messages.linkFailed
    }
  }

  // Makes the user's own sheet from the template snapshot and links it.
  async createFromTemplate() {
    if (this.creating) return
    this.message = ''
    this.pickerHelp = false
    if (this.blockedByPending()) return
    try {
      if (!(await this.ensureSignedIn())) return
      // Set after signing in: a sign-in that leaves the page never comes back to clear it.
      if (this.creating) return
      this.creating = true
      try {
        this.setUserSignedOut(false)
        this.signedIn = true
        void this.refreshAccount()
        this.unopened ??= await this.env.createSheet()
        await this.linkId(this.unopened)
        this.unopened = null
      } finally {
        this.creating = false
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) this.unopened = null // deleted since: make another
      this.message = this.unopened ? messages.createdNotOpened : messages.createFailed
    }
  }

  private blockedByPending(): boolean {
    const waiting = pendingCount(this.ops)
    if (waiting) this.message = messages.relinkBlocked(waiting)
    return waiting > 0
  }

  // Verifies the sheet is a ledger before linking it: a legacy yearly sheet leaves the current link unchanged.
  private async linkId(id: string) {
    try {
      await ensureVersion(this.env.api, id)
    } catch (err) {
      if (err instanceof UnrecognisedLayout) { this.message = messages.linkNotLedger; return }
      if (!(err instanceof NewerThanApp)) throw err // a newer sheet links read-only
    }
    if (this.sheetId !== id) { await this.forgetBook(); this.resetSheetInfo() }
    this.unopened = null
    this.config.linkSheet(id)
    this.sheetId = id
    this.build()
    await this.loadCache()
    await this.sync()
  }

  // Forgets this device's link to the sheet. The sheet itself is never touched.
  async unlink() {
    this.message = ''
    if (this.blockedByPending()) return
    this.config.unlinkSheet()
    this.sheetId = null
    this.build()
    await this.forgetBook()
    this.resetSheetInfo()
    await this.loadCache()
  }
}
