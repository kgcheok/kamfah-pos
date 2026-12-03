/* Product list copy: export from one profile, import into another. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const BASE = 'http://127.0.0.1:8765/';
const OUT = '/opt/cursor/artifacts';

function launch() {
  return chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
}

async function ready(page) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);
}

async function addProduct(page, name, category, price, type) {
  await page.click('[data-action="go"][data-view="products"]');
  await page.click('[data-action="new-product"]');
  await page.fill('#prod-name', name);
  await page.fill('#prod-category', category);
  if (type === 'kg') await page.click('[data-action="prod-type"][data-type="kg"]');
  await page.fill('#prod-price', price);
  await page.click('#save-product');
  await page.locator('[data-action="edit-product"]', { hasText: name }).waitFor();
}

async function saleOneBag(page) {
  await page.click('[data-action="go"][data-view="sale"]');
  await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
  await page.click('[data-action="open-pay"]');
  await page.click('[data-action="quick-cash"][data-amount="exact"]');
  await page.click('#save-sale');
  await page.locator('[data-testid="receipt"]').waitFor();
  await page.locator('.no-print [data-action="close-modal"]').click();
}

const browser = await launch();
const shots = [];
try {
  const source = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Kuala_Lumpur' });
  const src = await source.newPage();
  src.setDefaultTimeout(8000);
  await ready(src);
  await addProduct(src, 'Grower Pellets', 'Chicken feed', '85', 'bag');
  await addProduct(src, 'Fish Feed Mash', 'Fish feed', '4.50', 'kg');
  await saleOneBag(src);
  const saleBefore = await src.evaluate(() => {
    const sale = window.__kamfah.getState().sales[0];
    return { total: sale.totalSen, lines: sale.lines.map((line) => line.finalSen), count: window.__kamfah.getState().sales.length };
  });
  assert.equal(saleBefore.total, 8500);

  const shared = src.waitForEvent('download');
  await src.click('[data-action="go"][data-view="products"]');
  await src.click('[data-action="export-product-list"]');
  const download = await shared;
  const jsonPath = '/tmp/kamfah-products.json';
  await download.saveAs(jsonPath);
  assert.match(download.suggestedFilename(), /^kamfah-products-\d{4}-\d{2}-\d{2}\.json$/);
  const file = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
  assert.equal(file.kind, 'products');
  assert.equal(file.products.length, 2);
  assert.ok(file.products.every((product) => product.id && product.priceSen));
  assert.equal(await src.evaluate(() => window.__kamfah.getState().sales.length), 1);

  await src.evaluate(() => {
    navigator.canShare = (data) => !!(data && data.files && data.files.length);
    navigator.share = async (data) => { window.__sharedName = data.files[0].name; };
  });
  await src.click('[data-action="export-product-list"]');
  await src.waitForFunction(() => window.__sharedName && window.__sharedName.indexOf('kamfah-products-') === 0);
  await source.close();

  const other = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Kuala_Lumpur' });
  const page = await other.newPage();
  page.setDefaultTimeout(8000);
  await ready(page);
  await page.click('[data-action="go"][data-view="products"]');
  await page.setInputFiles('#product-import-file', jsonPath);
  await page.locator('[data-testid="import-summary"]').waitFor();
  assert.match(await page.locator('[data-testid="import-summary"]').innerText(), /2 new, 0 updated, 0 unchanged/);
  await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.hidden = true; });
  await page.locator('[data-testid="import-preview"]').screenshot({ path: OUT + '/import_preview_new.png' });
  shots.push('import_preview_new.png');
  await page.click('[data-action="apply-product-import"][data-mode="merge"]');
  await page.locator('[data-action="edit-product"]', { hasText: 'RM 85.00' }).waitFor();
  await page.locator('[data-action="edit-product"]', { hasText: 'RM 4.50' }).waitFor();

  await saleOneBag(page);
  const priced = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
  const grower = priced.products.find((product) => product.name === 'Grower Pellets');
  grower.priceSen = 9000;
  const updatedPath = '/tmp/kamfah-products-updated.json';
  await fs.writeFile(updatedPath, JSON.stringify(priced));
  await page.click('[data-action="go"][data-view="products"]');
  await page.setInputFiles('#product-import-file', updatedPath);
  await page.locator('[data-testid="import-summary"]').waitFor();
  const summary = await page.locator('[data-testid="import-summary"]').innerText();
  assert.match(summary, /0 new, 1 updated, 1 unchanged/);
  assert.match(await page.locator('[data-testid="import-preview"]').innerText(), /Update · Grower Pellets · RM 90\.00/);
  await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.hidden = true; });
  await page.locator('[data-testid="import-preview"]').screenshot({ path: OUT + '/import_preview_update.png' });
  shots.push('import_preview_update.png');
  await page.click('[data-action="apply-product-import"][data-mode="merge"]');
  await page.locator('[data-action="edit-product"]', { hasText: 'RM 90.00' }).waitFor();
  assert.equal(await page.locator('[data-action="edit-product"]', { hasText: 'RM 4.50' }).count(), 1);

  const after = await page.evaluate(() => {
    const state = window.__kamfah.getState();
    const sale = state.sales[0];
    return { sales: state.sales.length, closes: state.closes.length, total: sale.totalSen, name: sale.lines[0].name };
  });
  assert.equal(after.sales, 1);
  assert.equal(after.closes, 0);
  assert.equal(after.total, 8500);
  assert.equal(after.name, 'Grower Pellets');

  const csv = 'name,category,pricing,price_rm\nFish Feed Mash,Fish feed,per kg,5.00\n';
  await fs.writeFile('/tmp/kamfah-products.csv', csv);
  await page.setInputFiles('#product-import-file', '/tmp/kamfah-products.csv');
  await page.locator('[data-testid="import-summary"]').waitFor();
  assert.match(await page.locator('[data-testid="import-summary"]').innerText(), /0 new, 1 updated, 0 unchanged/);
  await page.click('[data-action="apply-product-import"][data-mode="merge"]');
  await page.locator('[data-action="edit-product"]', { hasText: 'RM 5.00' }).waitFor();
  await page.locator('[data-action="edit-product"]', { hasText: 'RM 90.00' }).waitFor();
  assert.equal(await page.evaluate(() => window.__kamfah.getState().sales[0].totalSen), 8500);

  await addProduct(page, 'Scratch Feed', 'Other', '1', 'bag');
  await page.setInputFiles('#product-import-file', jsonPath);
  await page.click('[data-action="apply-product-import"][data-mode="replace"]');
  await page.click('[data-action="confirm-yes"]');
  await page.locator('[data-action="edit-product"]', { hasText: 'Scratch Feed' }).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-action="edit-product"]').count(), 2);
  assert.equal(await page.evaluate(() => window.__kamfah.getState().sales.length), 1);

  await page.setViewportSize({ width: 1024, height: 573 });
  await page.click('[data-action="go"][data-view="products"]');
  const wide = await page.evaluate(() => {
    const nav = document.querySelector('.tabbar').getBoundingClientRect();
    const main = document.querySelector('main').getBoundingClientRect();
    const heading = document.querySelector('h1').getBoundingClientRect();
    return { navX: nav.x, navW: nav.width, mainX: main.x, mainW: main.width, headingW: heading.width };
  });
  assert.ok(wide.navX < 2 && wide.navW < 140);
  assert.ok(wide.mainX >= wide.navW - 1 && wide.mainW > 400);
  assert.ok(wide.headingW > 80);
  await page.screenshot({ path: OUT + '/import_products_1024.png' });

  await page.setViewportSize({ width: 390, height: 844 });
  const phone = await page.evaluate(() => {
    const nav = document.querySelector('.tabbar').getBoundingClientRect();
    const main = document.querySelector('main').getBoundingClientRect();
    return { navY: nav.y, navW: nav.width, mainW: main.width };
  });
  assert.ok(phone.navY > 700 && phone.navW > 360 && phone.mainW > 300);
  console.log('PASS', shots.join(', '), 'sale still', after.total);
  await other.close();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
