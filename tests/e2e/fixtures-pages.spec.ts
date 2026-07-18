import { test, expect } from '@playwright/test';

/** Does not load the extension: only verifies the fixture server and page interaction work. */
test('fixture pages are reachable', async ({ page }) => {
  await page.goto('/tech-doc.html');
  await expect(page.locator('h1')).toHaveText(/Getting Started/);

  await page.goto('/news.html');
  await expect(page.locator('h1')).toHaveText(/Riverfront Library/);

  await page.goto('/spa-shell.html');
  await expect(page.locator('#title')).toHaveText('Home Feed');
  await page.click('[data-route="docs"]');
  await expect(page.locator('#title')).toHaveText('Docs Route');
  await page.click('#load-more');
  await expect(page.locator('.card')).toHaveCount(5);
});
