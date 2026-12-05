/**
 * Browser walkthrough for the Kamfah register.
 *
 * Worked example (integer sen, half-up):
 *   Grower Pellets 2 x RM 85.00 = 17000, line discount RM 5.00 → 16500
 *   Fish 1.500 kg x RM 4.50 = 675
 *   Fish RM 10.00 → 2222 g (2.222 kg), gross 1000
 *   Subtotal after line discounts 18175; cart 10% = 1818; total 16357
 *   Cash RM 200.00 → change 3643
 *   Refund the RM 10 line at its final 900 (RM 9.00)
 *   Day: gross 18675, discounts 2318, refunds 900, net 15457
 */
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = '/workspace';
const ART = '/opt/cursor/artifacts';
const SHOTS = '/tmp/pos-shots';
const PORT = 8765;
const BASE = `http://127.0.0.1:${PORT}/`;

let step = 'init';
const log = (name) => { step = name; console.log('STEP', name); };

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
  cwd: ROOT,
  stdio: 'ignore'
});

async function waitForServer() {
  const start = Date.now();
  while (Date.now() - start < 8000) {
    try {
      const res = await fetch(BASE);
      if (res.ok) return;
    } catch (err) { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('local server did not start');
}

async function text(page, selector) {
  return (await page.locator(selector).textContent()).replace(/\s+/g, ' ').trim();
}

async function main() {
  await fs.mkdir(SHOTS, { recursive: true });
  await waitForServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'en-MY',
    timezoneId: 'Asia/Kuala_Lumpur',
    recordVideo: { dir: '/tmp/pos-video', size: { width: 390, height: 844 } }
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => console.log('PAGEERROR', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('CONSOLE', msg.text());
  });
  await page.addInitScript(() => {
    window.__printed = [];
    window.print = () => window.__printed.push(document.body.dataset.print || '');
  });

  try {
    log('load');
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);

    log('money math');
    const math = await page.evaluate(() => {
      const k = window.__kamfah;
      const settings = { sstEnabled: false, serviceEnabled: false, sstBp: 0, serviceBp: 0 };
      const grams = k.divRound(1000 * 1000, 450);
      const lines = [
        { id: 'a', pricingType: 'bag', unitPriceSen: 8500, qty: 2, grams: 0, enteredSen: 0, inputMode: 'qty', discount: { mode: 'rm', sen: 500 } },
        { id: 'b', pricingType: 'kg', unitPriceSen: 450, qty: 0, grams: 1500, enteredSen: 0, inputMode: 'kg', discount: null },
        { id: 'c', pricingType: 'kg', unitPriceSen: 450, qty: 0, grams: grams, enteredSen: 1000, inputMode: 'rm', discount: null }
      ];
      const priced = k.priceCart(lines, { mode: 'percent', bp: 1000 }, settings);
      const pair = k.pairLine('TOTAL', 'RM 163.57');
      return {
        grams,
        total: priced.totalSen,
        cart: priced.cartSen,
        gross: priced.lines.map((line) => line.grossSen),
        finals: priced.lines.map((line) => line.finalSen),
        pairLen: pair.length
      };
    });
    assert.equal(math.grams, 2222, JSON.stringify(math));
    assert.deepEqual(math.gross, [17000, 675, 1000]);
    assert.equal(math.cart, 1818);
    assert.deepEqual(math.finals, [14850, 607, 900]);
    assert.equal(math.total, 16357);
    assert.equal(math.pairLen, 32);

    log('service worker');
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      if (!reg.active) throw new Error('service worker is not active');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);

    log('settings');
    await page.click('[data-action="go"][data-view="settings"]');
    assert.equal(await page.locator('#sst-enabled').isChecked(), false);
    assert.equal(await page.locator('#service-enabled').isChecked(), false);
    assert.match(await page.locator('main').innerText(), /Labelife/);
    assert.match(await page.locator('.printer-choice.on').innerText(), /Label printer 4x6/);
    assert.equal(await page.locator('[data-action="pair-printer"]').count(), 0);
    await page.fill('#shop-address', 'Lot 8, Jalan Perindustrian\n81100 Johor Bahru');
    await page.fill('#shop-phone', '012-345 6789');
    await page.fill('#shop-footer', 'Terima kasih');
    await page.click('#save-settings');
    await page.locator('#toast').waitFor({ state: 'visible' });
    assert.match(await page.locator('#shop-address').inputValue(), /Jalan Perindustrian/);

    const hasBluetooth = await page.evaluate(() => !!navigator.bluetooth);
    console.log('Web Bluetooth present:', hasBluetooth);
    if (!hasBluetooth) {
      log('pair error');
      await page.click('[data-action="set-printer-mode"][data-mode="bluetooth"]');
      await page.locator('[data-action="pair-printer"]').waitFor();
      assert.match(await page.locator('main').innerText(), /Classic Bluetooth/);
      await page.click('[data-action="pair-printer"]');
      await page.locator('.modal-card').waitFor();
      assert.match(await page.locator('.modal-card').innerText(), /Web Bluetooth/);
      await page.click('[data-action="close-modal"]');
      await page.locator('#modal').waitFor({ state: 'hidden' });
      await page.click('[data-action="set-printer-mode"][data-mode="label"]');
      assert.equal(await page.locator('[data-action="pair-printer"]').count(), 0);
    }

    log('products');
    await page.click('[data-action="go"][data-view="products"]');
    await page.click('[data-action="new-product"]');
    await page.fill('#prod-name', 'Grower Pellets');
    await page.fill('#prod-category', 'Chicken feed');
    await page.click('[data-action="prod-type"][data-type="bag"]');
    await page.fill('#prod-price', '80');
    await page.click('#save-product');
    await page.locator('[data-action="edit-product"]', { hasText: 'Grower Pellets' }).waitFor();
    assert.match(await page.locator('[data-action="edit-product"]', { hasText: 'Grower Pellets' }).innerText(), /RM 80\.00/);
    await page.locator('[data-action="edit-product"]', { hasText: 'Grower Pellets' }).click();
    await page.fill('#prod-price', '85');
    await page.click('#save-product');
    assert.match(await page.locator('[data-action="edit-product"]', { hasText: 'Grower Pellets' }).innerText(), /RM 85\.00/);

    await page.click('[data-action="new-product"]');
    await page.fill('#prod-name', 'Fish Feed Mash');
    await page.fill('#prod-category', 'Fish feed');
    await page.click('[data-action="prod-type"][data-type="kg"]');
    await page.fill('#prod-price', '4.50');
    await page.click('#save-product');
    await page.locator('[data-action="edit-product"]', { hasText: 'Fish Feed Mash' }).waitFor();

    log('sale');
    await page.click('[data-action="go"][data-view="sale"]');
    const productBox = await page.locator('[data-action="tap-product"]').first().boundingBox();
    assert.ok(productBox.height >= 48 && productBox.width >= 48, 'product tap target');
    const catalog = await page.locator('.catalog').boundingBox();
    const cartBox = await page.locator('.cart').boundingBox();
    assert.ok(cartBox.y >= catalog.y + 40, 'phone stacks the cart under the products');

    await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
    await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
    await page.locator('[data-testid="cart-line"]', { hasText: 'Grower Pellets' }).locator('[data-action="open-line-discount"]').click();
    await page.click('[data-action="key"][data-key="5"]');
    await page.click('#save-discount');
    assert.match(await page.locator('[data-testid="cart-line"]', { hasText: 'Grower Pellets' }).innerText(), /RM 165\.00/);
    assert.match(await page.locator('[data-testid="cart-line"]', { hasText: 'Grower Pellets' }).innerText(), /RM 5\.00/);

    await page.locator('[data-action="tap-product"]', { hasText: 'Fish Feed Mash' }).click();
    for (const key of ['1', '.', '5']) await page.click(`[data-action="key"][data-key="${key}"]`);
    assert.equal(await page.locator('#kg-amount').getAttribute('data-value'), '6.75');
    assert.match(await text(page, '[data-testid="kg-total"]'), /1\.500 kg/);
    await page.click('#kg-add');

    await page.locator('[data-action="tap-product"]', { hasText: 'Fish Feed Mash' }).click();
    await page.click('#kg-amount');
    for (const key of ['1', '0']) await page.click(`[data-action="key"][data-key="${key}"]`);
    assert.equal(await page.locator('#kg-weight').getAttribute('data-value'), '2.222');
    assert.match(await text(page, '[data-testid="kg-total"]'), /RM 10\.00/);
    await page.click('#kg-add');

    await page.click('[data-action="open-cart-discount"]');
    await page.click('[data-action="disc-mode"][data-mode="percent"]');
    for (const key of ['1', '0']) await page.click(`[data-action="key"][data-key="${key}"]`);
    await page.click('#save-discount');
    assert.equal(await text(page, '[data-testid="cart-total"]'), 'RM 163.57');
    const cartText = await page.locator('.cart').innerText();
    assert.match(cartText, /181\.75/);
    assert.match(cartText, /10%/);
    assert.match(cartText, /18\.18/);
    assert.match(cartText, /1\.500 kg/);
    assert.match(cartText, /2\.222 kg/);
    assert.match(cartText, /RM amount/);

    log('tablet layout');
    await page.setViewportSize({ width: 1024, height: 768 });
    const wideCat = await page.locator('.catalog').boundingBox();
    const wideCart = await page.locator('.cart').boundingBox();
    assert.ok(wideCart.x >= wideCat.x + wideCat.width - 4, 'tablet puts the cart beside the products');
    const wideNav = await page.locator('.tabbar').boundingBox();
    assert.ok(wideNav.x + wideNav.width <= wideCat.x + 4, 'nav rail stays left of the products');
    assert.ok(wideCat.width > 240, 'products keep a usable width');
    await page.setViewportSize({ width: 1280, height: 800 });
    const deskCart = await page.locator('.cart').boundingBox();
    const deskCat = await page.locator('.catalog').boundingBox();
    assert.ok(deskCart.x >= deskCat.x + deskCat.width - 4, 'desktop puts the cart beside the products');
    await page.setViewportSize({ width: 390, height: 844 });

    log('sale screenshot');
    await page.evaluate(() => { document.getElementById('toast').hidden = true; });
    await page.locator('[data-testid="cart-total"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'sale_screen.png') });

    log('pay');
    const pay = await page.locator('[data-action="open-pay"]').boundingBox();
    assert.ok(pay.height >= 48, 'pay button');
    await page.click('[data-action="open-pay"]');
    await page.click('[data-action="quick-cash"][data-amount="exact"]');
    assert.equal(await page.locator('#cash-input').getAttribute('data-value'), '163.57');
    assert.match(await text(page, '[data-testid="change-due"]'), /Change RM 0\.00/);
    await page.click('[data-action="quick-cash"][data-amount="clear"]');
    for (const key of ['2', '0', '0']) {
      await page.click(`[data-action="key"][data-key="${key}"]`);
    }
    assert.equal(await page.locator('#cash-input').getAttribute('data-value'), '200');
    assert.match(await text(page, '[data-testid="change-due"]'), /Change RM 36\.43/);
    await page.click('#save-sale');
    await page.locator('[data-testid="receipt"]').waitFor();

    log('receipt');
    const receipt = await page.locator('[data-testid="receipt"]').innerText();
    assert.match(receipt, /Kamfah Resources/);
    assert.match(receipt, /Jalan Perindustrian/);
    assert.match(receipt, /012-345 6789/);
    assert.match(receipt, /#0001/);
    assert.match(receipt, /Grower Pellets/);
    assert.match(receipt, /1\.500 kg/);
    assert.match(receipt, /2\.222 kg/);
    assert.match(receipt, /RM amount/);
    assert.match(receipt, /186\.75/);
    assert.match(receipt, /18\.18/);
    assert.match(receipt, /RM 163\.57/);
    assert.match(receipt, /RM 200\.00/);
    assert.match(receipt, /RM 36\.43/);
    assert.match(receipt, /Terima kasih/);
    assert.doesNotMatch(receipt, /SST/);
    await page.evaluate(() => { document.getElementById('toast').hidden = true; });
    await page.locator('[data-testid="receipt"]').screenshot({ path: path.join(SHOTS, 'receipt_58mm.png') });

    await page.evaluate(() => { window.__printed = []; });
    await page.click('[data-action="print-58"]');
    await page.click('[data-action="print-a4"]');
    const printed = await page.evaluate(() => window.__printed);
    assert.deepEqual(printed, ['58', 'a4']);
    assert.equal(await page.locator('[data-action="print-bt"]').count(), 0);
    assert.notEqual(await page.locator('#print-error').getAttribute('hidden'), null);
    await page.evaluate(() => {
      window.__shared = [];
      navigator.canShare = (data) => !!(data && data.files && data.files.length);
      navigator.share = async (data) => {
        window.__shared = await Promise.all(data.files.map(async (file) => {
          const bytes = new Uint8Array(await file.arrayBuffer());
          return { name: file.name, type: file.type, w: pngSize(bytes).w, h: pngSize(bytes).h };
        }));
      };
      function pngSize(bytes) {
        return {
          w: (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19],
          h: (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]
        };
      }
    });
    await page.click('[data-testid="share-label"]');
    await page.waitForFunction(() => window.__shared && window.__shared.length >= 1);
    const sharedReceipt = await page.evaluate(() => window.__shared);
    assert.ok(sharedReceipt.length >= 1);
    sharedReceipt.forEach((file, i) => {
      const expected = sharedReceipt.length === 1 ? 'kamfah-receipt-0001.png' : (i === 0 ? 'kamfah-receipt-0001.png' : 'kamfah-receipt-0001-p' + (i + 1) + '.png');
      assert.equal(file.name, expected);
      assert.equal(file.type, 'image/png');
      assert.equal(file.w, 812);
      assert.equal(file.h, 1218);
    });

    log('bluetooth error');
    await page.locator('.no-print [data-action="close-modal"]').click();
    await page.click('[data-action="go"][data-view="settings"]');
    await page.click('[data-action="set-printer-mode"][data-mode="bluetooth"]');
    await page.click('[data-action="go"][data-view="history"]');
    await page.locator('[data-testid="history-row"]', { hasText: '#0001' }).click();
    await page.click('[data-action="print-bt"]');
    await page.locator('#print-error').waitFor({ state: 'visible', timeout: 8000 });
    const printError = (await page.locator('#print-error').innerText()).trim();
    console.log('Bluetooth print error:', printError);
    assert.ok(printError.length > 20);
    assert.match(printError, /Bluetooth|printer|Print 58/i);
    await page.locator('.no-print [data-action="close-modal"]').click();
    await page.click('[data-action="go"][data-view="settings"]');
    await page.click('[data-action="set-printer-mode"][data-mode="label"]');

    const escpos = await page.evaluate(() => {
      const sale = window.__kamfah.getState().sales.find((row) => row.type === 'sale');
      const blocks = window.__kamfah.saleBlocks(sale);
      const bytes = window.__kamfah.escposEncode(blocks);
      return {
        head: [bytes[0], bytes[1]],
        tail: Array.from(bytes.slice(-4)),
        text: new TextDecoder('iso-8859-1').decode(bytes)
      };
    });
    assert.deepEqual(escpos.head, [0x1b, 0x40]);
    assert.deepEqual(escpos.tail, [0x1d, 0x56, 0x42, 0x00]);
    assert.match(escpos.text, /Kamfah Resources/);
    assert.match(escpos.text, /163\.57/);

    log('refund');
    await page.click('[data-action="go"][data-view="history"]');
    await page.locator('[data-testid="history-row"]', { hasText: '#0001' }).click();
    await page.click('[data-action="start-refund"]');
    const checks = page.locator('.check-line');
    const n = await checks.count();
    assert.equal(n, 3);
    for (let i = 0; i < n; i++) {
      const row = checks.nth(i);
      const label = await row.innerText();
      if (label.includes('2.222')) await row.locator('input').check();
      else await row.locator('input').uncheck();
    }
    assert.match(await text(page, '#refund-go'), /RM 9\.00/);
    await page.click('#refund-go');
    await page.click('[data-action="confirm-yes"]');
    await page.locator('[data-testid="receipt"]').waitFor();
    const refund = await page.locator('[data-testid="receipt"]').innerText();
    assert.match(refund, /REFUND/);
    assert.match(refund, /2\.222/);
    assert.match(refund, /#0001/);
    assert.match(refund, /RM 9\.00/);
    await page.locator('.no-print [data-action="close-modal"]').click();

    log('reports');
    await page.click('[data-action="go"][data-view="reports"]');
    async function assertReport() {
      assert.equal(await text(page, '[data-testid="report-gross"]'), 'RM 186.75');
      assert.equal(await text(page, '[data-testid="report-discounts"]'), 'RM 23.18');
      assert.equal(await text(page, '[data-testid="report-refunds"]'), 'RM 9.00');
      assert.equal(await text(page, '[data-testid="report-net"]'), 'RM 154.57');
      assert.equal(await text(page, '[data-testid="report-cash"]'), 'RM 154.57');
      assert.equal(await text(page, '[data-testid="report-sales"]'), '1');
      assert.equal(await text(page, '[data-testid="report-refund-count"]'), '1');
      assert.equal(await page.locator('[data-testid="tie-out"]').count(), 0);
      const body = await page.locator('[data-testid="report-body"]').innerText();
      assert.match(body, /Chicken feed/);
      assert.match(body, /RM 148\.50/);
      assert.match(body, /RM 6\.07/);
      assert.match(body, /2\.222 kg/);
    }
    await assertReport();
    await page.click('[data-action="close-day"]');
    await page.click('[data-action="confirm-yes"]');
    await page.locator('[data-testid="closed-banner"]').waitFor();
    await assertReport();
    await page.click('[data-action="preview-z"]');
    await page.locator('[data-testid="receipt"]').waitFor();
    const z = await page.locator('[data-testid="receipt"]').innerText();
    assert.match(z, /Z-REPORT/);
    assert.match(z, /186\.75/);
    assert.match(z, /23\.18/);
    assert.match(z, /154\.57/);
    assert.match(z, /Grower Pellets/);
    assert.match(z, /Fish Feed Mash/);
    await page.evaluate(() => { document.getElementById('toast').hidden = true; window.__shared = []; });
    await page.locator('[data-testid="receipt"]').screenshot({ path: path.join(SHOTS, 'z_report.png') });
    await page.click('[data-testid="share-label"]');
    await page.waitForFunction(() => window.__shared && window.__shared.length >= 1);
    const sharedZ = await page.evaluate(() => window.__shared);
    assert.ok(sharedZ.length >= 1);
    sharedZ.forEach((file) => {
      assert.match(file.name, sharedZ.length === 1 ? /^kamfah-z-\d{4}-\d{2}-\d{2}\.png$/ : /^kamfah-z-\d{4}-\d{2}-\d{2}(-p\d+)?\.png$/);
      assert.equal(file.w, 812);
      assert.equal(file.h, 1218);
    });
    await page.locator('.no-print [data-action="close-modal"]').click();

    log('day locked');
    await page.click('[data-action="go"][data-view="sale"]');
    await page.locator('[data-testid="closed-banner"]').waitFor();
    await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
    await page.locator('#toast').waitFor({ state: 'visible' });
    assert.match(await page.locator('#toast').innerText(), /closed/i);
    assert.equal(await page.locator('[data-testid="cart-line"]').count(), 0);

    log('csv and backup');
    await page.click('[data-action="go"][data-view="settings"]');
    const salesDownload = page.waitForEvent('download');
    await page.click('[data-action="export-sales"]');
    const salesFile = await (await salesDownload).path();
    const salesCsv = await fs.readFile(salesFile, 'utf8');
    assert.equal(salesCsv.charCodeAt(0), 0xfeff);
    assert.match(salesCsv, /\r\n/);
    assert.match(salesCsv, /Grower Pellets/);
    assert.match(salesCsv, /Fish Feed Mash/);
    assert.match(salesCsv, /refund/);
    assert.match(salesCsv, /-9\.00/);

    const productsDownload = page.waitForEvent('download');
    await page.click('[data-action="export-products"]');
    const productsCsv = await fs.readFile(await (await productsDownload).path(), 'utf8');
    assert.equal(productsCsv.charCodeAt(0), 0xfeff);
    assert.match(productsCsv, /Fish Feed Mash,Fish feed,per kg,4\.50/);
    assert.match(productsCsv, /Grower Pellets,Chicken feed,per bag,85\.00/);

    const backupDownload = page.waitForEvent('download');
    await page.click('[data-action="backup"]');
    const backupPath = await (await backupDownload).path();
    const backupRaw = await fs.readFile(backupPath, 'utf8');
    const backup = JSON.parse(backupRaw);
    assert.equal(backup.app, 'kamfah-pos');
    assert.equal(backup.sales.length, 2);
    const backupFile = '/tmp/kamfah-backup.json';
    await fs.writeFile(backupFile, backupRaw);

    log('delete and restore');
    await page.click('[data-action="go"][data-view="products"]');
    await page.click('[data-action="new-product"]');
    await page.fill('#prod-name', 'Scratch Feed');
    await page.fill('#prod-category', 'Other');
    await page.fill('#prod-price', '1');
    await page.click('#save-product');
    await page.locator('[data-action="edit-product"]', { hasText: 'Scratch Feed' }).click();
    await page.click('[data-action="delete-product"]');
    await page.click('[data-action="confirm-yes"]');
    await page.locator('[data-action="edit-product"]', { hasText: 'Scratch Feed' }).waitFor({ state: 'hidden' });

    await page.click('[data-action="new-product"]');
    await page.fill('#prod-name', 'Scratch Feed');
    await page.fill('#prod-category', 'Other');
    await page.fill('#prod-price', '1');
    await page.click('#save-product');
    await page.locator('[data-action="edit-product"]', { hasText: 'Scratch Feed' }).waitFor();

    await page.click('[data-action="go"][data-view="settings"]');
    await page.setInputFiles('#restore-file', backupFile);
    await page.locator('.modal-card', { hasText: 'Replace everything' }).waitFor();
    await page.click('[data-action="confirm-yes"]');
    await page.locator('[data-testid="product-name"]', { hasText: 'Grower Pellets' }).waitFor();
    assert.equal(await page.locator('[data-testid="product-name"]', { hasText: 'Scratch Feed' }).count(), 0);
    assert.match(await page.locator('#top-total').innerText(), /154\.57/);

    log('offline reload');
    assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="product-name"]', { hasText: 'Grower Pellets' }).waitFor({ timeout: 8000 });
    await page.locator('[data-testid="product-name"]', { hasText: 'Fish Feed Mash' }).waitFor();
    assert.match(await page.locator('#top-total').innerText(), /154\.57/);
    const offline = await page.evaluate(async () => {
      const controlled = !!navigator.serviceWorker.controller;
      const sales = window.__kamfah.getState().sales.length;
      return { controlled, sales };
    });
    assert.equal(offline.controlled, true);
    assert.equal(offline.sales, 2);

    log('save artifacts');
    await fs.mkdir(ART, { recursive: true });
    for (const name of ['sale_screen.png', 'receipt_58mm.png', 'z_report.png']) {
      await fs.copyFile(path.join(SHOTS, name), path.join(ART, name));
    }
    const video = page.video();
    await context.close();
    const videoPath = await video.path();
    await fs.copyFile(videoPath, path.join(ART, 'pos_walkthrough.mp4'));
    await browser.close();
    console.log('PASS');
  } catch (err) {
    console.error('FAILED AT', step);
    console.error(err);
    try { await page.screenshot({ path: path.join(SHOTS, 'failure.png') }); } catch (e) { /* ignore */ }
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    process.exitCode = 1;
  } finally {
    server.kill();
  }
}

main();
