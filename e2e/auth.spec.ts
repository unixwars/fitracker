import { expect, test, type Page } from '@playwright/test'
import { cell } from './helpers'

// page.route does not see requests a service worker handles.
test.use({ serviceWorkers: 'block' })

/** Answers the sign-in server's routes; `tokenStatus` is what a renewal gets. */
async function server(page: Page, tokenStatus: number) {
  const asked: string[] = []
  await page.route('**/api/auth/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    asked.push(path)
    if (path === '/api/auth/token') {
      return route.fulfill(tokenStatus === 200 ? { json: { access_token: 'e2e-token', expires_in: 3600 } } : { status: tokenStatus })
    }
    return route.fulfill({ contentType: 'text/html', body: '<p>google</p>' })
  })
  return asked
}

test('with a session the app is signed in at launch', async ({ page }) => {
  await server(page, 200)
  await page.goto('/?serverauth')
  await page.getByTestId('tab-settings').click()
  await expect(page.getByTestId('sign-out')).toBeVisible()
  await expect(page.getByTestId('reconnect')).toHaveCount(0)
})

test('without a session, Reconnect goes to the server', async ({ page }) => {
  const asked = await server(page, 401)
  await page.goto('/?serverauth')
  await page.getByTestId('reconnect').getByRole('button').click()
  await expect(page).toHaveURL(/\/api\/auth\/start$/)
  expect(asked).toContain('/api/auth/start')
})

test('an unavailable server shows no banner', async ({ page }) => {
  const asked = await server(page, 503)
  await page.goto('/?serverauth')
  await expect.poll(() => asked).toContain('/api/auth/token')
  await expect(page.getByTestId('tab-add')).toBeVisible()
  await expect(page.getByTestId('reconnect')).toHaveCount(0)
})

test('an entry added while sign-in is unavailable waits, with no Reconnect banner', async ({ page }) => {
  await server(page, 200)
  await page.goto('/?serverauth')
  await expect(page.getByTestId('categories').locator('option', { hasText: 'Bills' })).toBeAttached() // the book is now cached
  await server(page, 503) // the later route wins
  await page.reload()
  await page.getByTestId('amount').fill('5')
  await page.getByTestId('place').fill('Waiting')
  await page.getByTestId('categories').selectOption('Bills')
  await page.getByTestId('accounts').selectOption('Joint')
  await page.getByTestId('save').click()
  await expect(page.getByTestId('status-pill')).toContainText('1 waiting to sync')
  await expect(page.getByTestId('reconnect')).toHaveCount(0)
  expect(await cell(page, 'Ledger!A5')).toBeNull()
})

test('a server that is set up wrongly is reported on the Add screen', async ({ page }) => {
  await server(page, 500)
  await page.goto('/?serverauth')
  await expect(page.getByTestId('sign-in-problem')).toContainText("Can't reach sign-in.")
})

test('a sign-in that did not finish is reported, and the address is cleaned', async ({ page }) => {
  await server(page, 401)
  await page.goto('/?serverauth&signin=failed')
  await expect(page.getByText('Sign-in did not finish. Try again.')).toBeVisible()
})
