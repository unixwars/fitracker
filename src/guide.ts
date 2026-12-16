// The usage guide (guide.html) is a plain page: it only borrows the app's colours and the chosen appearance.
import './app.css'
import { createConfig } from './lib/config'
import { applyTheme } from './lib/theme'

try {
  applyTheme(createConfig(localStorage).getDevice().theme)
} catch {
  // storage is blocked: the system appearance applies
}

// Opened from the app: go back to it, so that the history does not grow and the browser can restore it as it was.
document.querySelector('[data-back]')?.addEventListener('click', (e) => {
  const app = new URL('./', location.href).href
  if (document.referrer !== app && document.referrer !== app + 'index.html') return
  e.preventDefault()
  history.back()
})
