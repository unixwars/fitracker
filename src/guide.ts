// The usage guide (guide.html) is a plain page: it only borrows the app's colours and the chosen appearance.
import './app.css'
import { createConfig } from './lib/config'
import { applyTheme } from './lib/theme'

try {
  applyTheme(createConfig(localStorage).getDevice().theme)
} catch {
  // storage is blocked: the system appearance applies
}
