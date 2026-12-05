/* Fresh profile: startup, a hung IndexedDB, reload, offline, sale, refund, close. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const BASE = 'http://127.0.0.1:8765/';

async function keys(page, text) {
  for (const key of text) await page.click(`[data-action="key"][data-key="${key}"]`);
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const hung = await browser.newContext({
    viewport: { width: 360, height: 740 },
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 10; HUAWEI VOG-L29) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/88.0.4324.93 Mobile Safari/537.36'
  });
  await hung.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = function () {
      const req = open.apply(null, arguments);
      return new Proxy(req, {
        set(target, prop, value) {
          if (prop === 'onsuccess' || prop === 'onerror' || prop === 'onupgradeneeded' || prop === 'onblocked') return true;
          target[prop] = value;
          return true;
        }
      });
    };
  });
  const hungPage = await hung.newPage();
  hungPage.setDefaultTimeout(15000);
  await hungPage.goto(BASE, { waitUntil: 'domcontentloaded' });
  await hungPage.getByRole('button', { name: 'Retry' }).waitFor({ timeout: 9000 });
  const hungText = await hungPage.locator('#main').innerText();
  assert.match(hungText, /Could not open the register/);
  assert.match(hungText, /Storage did not respond/);
  assert.equal(await hungPage.evaluate(() => document.body.innerText.includes('Opening the register')), false);
  await hung.close();

  const context = await browser.newContext({
    viewport: { width: 360, height: 740 },
    isMobile: true,
    hasTouch: true,
    timezoneId: 'Asia/Kuala_Lumpur',
    userAgent: 'Mozilla/5.0 (Linux; Android 10; HUAWEI VOG-L29) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/88.0.4324.93 Mobile Safari/537.36'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);
  assert.match(await page.locator('#main').innerText(), /No products yet/);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);
  const controlled = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return !!reg.active;
  });
  assert.equal(controlled, true);

  await page.click('[data-action="go"][data-view="products"]');
  await page.click('[data-action="new-product"]');
  await page.fill('#prod-name', 'Grower Pellets');
  await page.fill('#prod-category', 'Chicken feed');
  await page.fill('#prod-price', '85');
  await page.click('#save-product');
  await page.click('[data-action="new-product"]');
  await page.fill('#prod-name', 'Fish Starter');
  await page.fill('#prod-category', 'Fish feed');
  await page.click('[data-action="prod-type"][data-type="kg"]');
  await page.fill('#prod-price', '4.50');
  await page.click('#save-product');
  await page.click('[data-action="go"][data-view="sale"]');
  await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
  await page.locator('[data-action="tap-product"]', { hasText: 'Fish Starter' }).click();
  await keys(page, '1.5');
  await page.click('#kg-add');
  await page.click('[data-action="open-pay"]');
  await page.click('[data-action="quick-cash"][data-amount="10000"]');
  assert.match(await page.locator('[data-testid="change-due"]').innerText(), /Change RM 8\.25/);
  await page.click('#save-sale');
  await page.locator('[data-testid="receipt"]').waitFor();
  assert.match(await page.locator('[data-testid="receipt"]').innerText(), /91\.75/);
  await page.locator('.no-print [data-action="close-modal"]').click();

  await page.click('[data-action="go"][data-view="history"]');
  await page.locator('[data-testid="history-row"]').click();
  await page.click('[data-action="start-refund"]');
  const checks = page.locator('.check-line');
  const n = await checks.count();
  for (let i = 0; i < n; i++) {
    const row = checks.nth(i);
    if ((await row.innerText()).includes('1.500')) await row.locator('input').check();
    else await row.locator('input').uncheck();
  }
  await page.click('#refund-go');
  await page.click('[data-action="confirm-yes"]');
  await page.locator('[data-testid="receipt"]').waitFor();
  await page.locator('.no-print [data-action="close-modal"]').click();

  await page.click('[data-action="go"][data-view="reports"]');
  assert.equal((await page.locator('[data-testid="report-net"]').innerText()).trim(), 'RM 85.00');
  assert.equal((await page.locator('[data-testid="report-refunds"]').innerText()).trim(), 'RM 6.75');
  await page.click('[data-action="close-day"]');
  await page.click('[data-action="confirm-yes"]');
  await page.locator('[data-testid="closed-banner"]').waitFor();

  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);
  await page.click('[data-action="go"][data-view="history"]');
  assert.equal(await page.locator('[data-testid="history-row"]').count(), 2);
  console.log('PASS');
  await context.close();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
