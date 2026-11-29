/**
 * Both languages and both themes on the key pages: the top bar switches the
 * language (Bahasa Indonesia first, English) and the theme (dark, light); the
 * choice survives a reload; headings, navigation and number formats follow
 * the language. Every combination leaves documentation screenshots
 * (ui/screenshots/i18n-<lang>-<theme>-<page>.png).
 */
import { expect, test, type Page } from '@playwright/test';

import { screenshot, sidebar, signIn, watchProblems } from './support/app.js';
import { loadWorld } from './support/world.js';

type Language = 'id' | 'en';
type Theme = 'dark' | 'light';

const HEADINGS: Record<
  Language,
  { dashboard: string; alerts: string; nav: string }
> = {
  id: { dashboard: 'Dashboard Armada', alerts: 'Alert', nav: 'Navigasi utama' },
  en: {
    dashboard: 'Fleet Dashboard',
    alerts: 'Alerts',
    nav: 'Main navigation',
  },
};

async function setLanguage(page: Page, language: Language) {
  await page.getByTestId('language-toggle').click();
  await page
    .getByRole('menuitem', {
      name: language === 'id' ? /Bahasa Indonesia/ : /English/,
    })
    .click();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

async function setTheme(page: Page, theme: Theme) {
  const html = page.locator('html');
  if ((await html.getAttribute('data-theme')) !== theme)
    await page.getByTestId('theme-toggle').click();
  await expect(html).toHaveAttribute('data-theme', theme);
  await expect(html).toHaveClass(
    theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
  );
}

test('key pages in both languages and both themes', async ({ page }) => {
  test.setTimeout(240_000);
  const world = loadWorld();
  const { voyager } = world;
  await signIn(page, world.users.fleetManager);
  const problems = watchProblems(page);

  for (const language of ['id', 'en'] as const) {
    for (const theme of ['dark', 'light'] as const) {
      await test.step(`${language} / ${theme}`, async () => {
        await page.goto('/dashboard');
        await setLanguage(page, language);
        await setTheme(page, theme);
        // The choice is kept by the browser.
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('lang', language);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const text = HEADINGS[language];
        await expect(
          page.getByRole('heading', { level: 1, name: text.dashboard }),
        ).toBeVisible();
        await expect(
          page.getByRole('navigation', { name: text.nav }),
        ).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => undefined);
        await screenshot(page, `i18n-${language}-${theme}-dashboard`);

        await sidebar(page)
          .or(page.getByRole('navigation', { name: text.nav }))
          .first()
          .locator('a[href="/alerts"]')
          .click();
        await expect(
          page.getByRole('heading', { level: 1, name: text.alerts }),
        ).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => undefined);
        await screenshot(page, `i18n-${language}-${theme}-alerts`);

        await page.goto(`/cii/vessels/${voyager.mmsi}`);
        await expect(
          page.getByRole('heading', { level: 1, name: voyager.name }),
        ).toBeVisible();
        // Decimal comma in Bahasa Indonesia, decimal point in English.
        const main = page.getByRole('main');
        await expect(
          main.getByText(language === 'id' ? /\d,\d{2}/ : /\d\.\d{2}/).first(),
        ).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => undefined);
        await screenshot(page, `i18n-${language}-${theme}-cii-vessel`);
      });
    }
  }
  // Back to the defaults for the other tests of this browser profile.
  await setLanguage(page, 'id');
  await setTheme(page, 'dark');
  expect(problems).toEqual([]);
});
