import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { AppState, type Env } from './lib/app.svelte'
import { createAuth, kvTokenStore } from './lib/auth'
import { fetchAccountEmail } from './lib/driveAbout'
import { createServerAuth } from './lib/serverAuth'
import { signInReturn } from './lib/signInReturn'
import { createKv } from './lib/kv'
import { pickSheet } from './lib/picker'
import { createFromSnapshot } from './lib/createSheet'
import { messages } from './lib/messages'
import { createSheetsApi } from './lib/sheets/api'
import { SNAPSHOT_FILE } from './lib/templateSnapshot'
import { installer } from './lib/installPrompt.svelte'

// First thing, before anything is awaited: Chrome fires the install event once, early.
installer.attach()

async function makeEnv(): Promise<Env> {
  if (import.meta.env.VITE_FAKE_SHEETS === '1') {
    const { createFakeEnv } = await import('./lib/devFake')
    return createFakeEnv()
  }
  const store = kvTokenStore(createKv(indexedDB, 'fitracker-auth'))
  const auth = import.meta.env.VITE_AUTH_SERVER === '1'
    ? createServerAuth({ fetch: (...a) => fetch(...a), navigate: (url) => location.assign(url), online: () => navigator.onLine, store })
    : createAuth(import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '', Date.now, store)
  const { failed, cleanUrl } = signInReturn(location.href)
  if (failed) history.replaceState(null, '', cleanUrl)
  await auth.restore() // a token still valid from the last visit means no sign-in at all
  const api = createSheetsApi(() => auth.token())
  return {
    storage: localStorage,
    idb: indexedDB,
    api,
    auth,
    signInFailed: failed,
    account: () => { const t = auth.token(); return t ? fetchAccountEmail(t) : Promise.resolve(null) },
    pick: () => {
      const token = auth.token()
      return token ? pickSheet(token, import.meta.env.VITE_GOOGLE_API_KEY ?? '', import.meta.env.VITE_GOOGLE_PROJECT_NUMBER ?? '') : Promise.resolve(null)
    },
    createSheet: () => createFromSnapshot(api, import.meta.env.BASE_URL + SNAPSHOT_FILE, messages.templateCopyName),
  }
}

const app = mount(App, { target: document.getElementById('app')!, props: { app: new AppState(await makeEnv()) } })

export default app
