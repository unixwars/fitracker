import type { Theme } from './config'

/** Puts the chosen appearance on the page; `system` leaves it to the colour-scheme media query (app.css). */
export const applyTheme = (theme: Theme): void => {
  if (typeof document === 'undefined') return
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
}
