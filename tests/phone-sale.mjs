/* Phone sale: flat grid, on-screen keypad, full sale, refund, close. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const BASE = 'http://127.0.0.1:8765/';
const OUT = '/opt/cursor/artifacts';

async function keys(page, text) {
  for (const key of text) await page.click(`[data-action="key"][data-key="${key}"]`);
}

async function addProduct(page, name, category, price, kg) {
  await page.click('[data-action="go"][data-view="products"]');
  await page.click('[data-action="new-product"]');
  await page.fill('#prod-name', name);
  await page.fill('#prod-category', category);
  if (kg) await page.click('[data-action="prod-type"][data-type="kg"]');
  await page.fill('#prod-price', price);
  await page.click('#save-product');
}

async function hideToast(page) {
  await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.hidden = true; });
}

async function fullRows(page) {
  return page.evaluate(() => {
    const box = document.querySelector('.catalog').getBoundingClientRect();
    const cards = [...document.querySelectorAll('.product')].map((el) => el.getBoundingClientRect());
    const full = cards.filter((b) => b.top >= box.top - 1 && b.bottom <= box.bottom + 1);
    const pay = document.querySelector('[data-action="open-pay"]').getBoundingClientRect();
    const total = document.querySelector('[data-testid="cart-total"]').getBoundingClientRect();
    const nav = document.querySelector('.tabbar').getBoundingClientRect();
    return {
      full: full.length,
      headings: document.querySelectorAll('.group-title').length,
      chips: document.querySelectorAll('.chips button').length,
      payBottom: pay.bottom,
      totalBottom: total.bottom,
      navTop: nav.top,
      viewH: window.innerHeight
    };
  });
}

function assertGrid(info, label) {
  assert.equal(info.headings, 0, label + ' still has category headings');
  assert.ok(info.chips >= 2, label + ' missing filter chips');
  assert.ok(info.full >= 4, label + ' fully visible tiles ' + info.full);
  assert.ok(info.payBottom <= info.navTop + 1, label + ' Pay is under the tab bar');
  assert.ok(info.totalBottom <= info.navTop + 1, label + ' Total is clipped');
  assert.ok(info.payBottom <= info.viewH + 1, label + ' Pay is off screen');
}

async function assertDialog(page) {
  const info = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="kg-dialog"]');
    const active = document.activeElement;
    const box = card.getBoundingClientRect();
    const buttons = ['#kg-add', '[data-action="key"][data-key="clear"]', '[data-action="key"][data-key="back"]', '[data-action="key"][data-key="."]', '[data-action="close-modal"]']
      .map((sel) => document.querySelector(sel).getBoundingClientRect());
    return {
      inputs: card.querySelectorAll('input').length,
      active: active ? active.tagName : '',
      weightTag: document.getElementById('kg-weight').tagName,
      scrolls: card.scrollHeight > card.clientHeight + 1,
      cardBottom: box.bottom,
      cardTop: box.top,
      buttonsInside: buttons.every((b) => b.top >= box.top - 1 && b.bottom <= box.bottom + 1 && b.height >= 36),
      viewH: window.innerHeight
    };
  });
  assert.equal(info.inputs, 0, 'dialog has a real input');
  assert.notEqual(info.active, 'INPUT');
  assert.equal(info.weightTag, 'BUTTON');
  assert.equal(info.scrolls, false, 'dialog scrolls');
  assert.ok(info.cardTop >= -1 && info.cardBottom <= info.viewH + 1, 'dialog outside the screen');
  assert.equal(info.buttonsInside, true, 'keypad or buttons clipped');
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, timezoneId: 'Asia/Kuala_Lumpur' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);
  const products = [
    ['105M', 'Chicken Feeds', '3.20', true],
    ['201C', 'Chicken Feeds', '3.40', true],
    ['Bird Mix', 'Bird Feeds', '4.00', true],
    ['Cat Grow', 'Cat Feeds', '5.50', true],
    ['Layer Mash', 'Chicken Feeds', '3.10', true],
    ['Fish Starter', 'Fish Feeds', '4.50', true],
    ['Sack', 'Chicken Feeds', '85', false]
  ];
  for (const row of products) await addProduct(page, ...row);
  await page.click('[data-action="go"][data-view="sale"]');
  await hideToast(page);
  assertGrid(await fullRows(page), '360 empty');
  await page.screenshot({ path: OUT + '/after_sale_empty_360x640.png' });
  await page.locator('[data-action="tap-product"]', { hasText: '201C' }).click();
  await assertDialog(page);
  await page.screenshot({ path: OUT + '/after_kg_dialog_360x640.png' });
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.setViewportSize({ width: 412, height: 915 });
  await hideToast(page);
  assertGrid(await fullRows(page), '412 empty');
  await page.screenshot({ path: OUT + '/after_sale_empty_412x915.png' });
  await page.locator('[data-action="tap-product"]', { hasText: '201C' }).click();
  await assertDialog(page);
  await page.screenshot({ path: OUT + '/after_kg_dialog_412x915.png' });
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.setViewportSize({ width: 360, height: 640 });
  await page.locator('[data-action="tap-product"]', { hasText: 'Sack' }).click();
  await page.locator('[data-action="tap-product"]', { hasText: 'Fish Starter' }).click();
  await keys(page, '1.5');
  assert.equal(await page.locator('#kg-amount').getAttribute('data-value'), '6.75');
  await page.click('#kg-add');
  await page.locator('[data-action="tap-product"]', { hasText: 'Fish Starter' }).click();
  await page.click('#kg-amount');
  await keys(page, '10');
  assert.equal(await page.locator('#kg-weight').getAttribute('data-value'), '2.222');
  await page.click('#kg-add');
  assert.equal(await page.locator('[data-testid="cart-line"]').count(), 3);
  await hideToast(page);
  assertGrid(await fullRows(page), '360 cart');
  await page.screenshot({ path: OUT + '/after_sale_cart_360x640.png' });

  await page.setViewportSize({ width: 412, height: 915 });
  await hideToast(page);
  assertGrid(await fullRows(page), '412 cart');
  await page.screenshot({ path: OUT + '/after_sale_cart_412x915.png' });

  await page.setViewportSize({ width: 360, height: 640 });
  await page.click('[data-action="open-cart-discount"]');
  assert.equal(await page.locator('.modal-card input').count(), 0);
  await page.keyboard.press('Escape');
  await page.click('[data-action="open-pay"]');
  assert.equal(await page.locator('[data-testid="pay-dialog"] input').count(), 0);
  const payScrolls = await page.locator('[data-testid="pay-dialog"]').evaluate((el) => el.scrollHeight > el.clientHeight + 1);
  assert.equal(payScrolls, false, 'pay dialog scrolls');
  await page.click('[data-action="quick-cash"][data-amount="10000"]');
  await page.click('[data-action="quick-cash"][data-amount="2000"]');
  assert.equal(await page.locator('#cash-input').getAttribute('data-value'), '120.00');
  assert.match(await page.locator('[data-testid="change-due"]').innerText(), /Change RM 18\.25/);
  await page.click('#save-sale');
  await page.locator('[data-testid="receipt"]').waitFor();
  const receipt = await page.locator('[data-testid="receipt"]').innerText();
  assert.match(receipt, /101\.75/);
  assert.match(receipt, /120\.00/);
  assert.match(receipt, /18\.25/);
  assert.match(receipt, /1\.500 kg/);
  assert.match(receipt, /2\.222 kg/);
  await page.locator('.no-print [data-action="close-modal"]').click();

  await page.click('[data-action="go"][data-view="history"]');
  await page.locator('[data-testid="history-row"]').click();
  await page.click('[data-action="start-refund"]');
  const checks = page.locator('.check-line');
  const n = await checks.count();
  for (let i = 0; i < n; i++) {
    const row = checks.nth(i);
    const label = await row.innerText();
    if (label.includes('2.222')) await row.locator('input').check();
    else await row.locator('input').uncheck();
  }
  assert.match(await page.locator('#refund-go').innerText(), /RM 10\.00/);
  await page.click('#refund-go');
  await page.click('[data-action="confirm-yes"]');
  await page.locator('[data-testid="receipt"]').waitFor();
  await page.locator('.no-print [data-action="close-modal"]').click();

  await page.click('[data-action="go"][data-view="reports"]');
  assert.equal((await page.locator('[data-testid="report-net"]').innerText()).trim(), 'RM 91.75');
  assert.equal((await page.locator('[data-testid="report-refunds"]').innerText()).trim(), 'RM 10.00');
  await page.click('[data-action="close-day"]');
  await page.click('[data-action="confirm-yes"]');
  await page.locator('[data-testid="closed-banner"]').waitFor();
  assert.match(await page.locator('[data-testid="closed-banner"]').innerText(), /Closed/);
  console.log('PASS');
  await context.close();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
