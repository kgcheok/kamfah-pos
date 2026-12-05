/* 4x6 label share: fresh phone profile, sale, refund, Z-report, long receipt, download fallback. */
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = '/agent/repos/kamfah-pos';
const ART = '/opt/cursor/artifacts';
const BASE = 'http://127.0.0.1:8765/';

const server = spawn('python3', ['-m', 'http.server', '8765', '--bind', '127.0.0.1'], {
  cwd: ROOT,
  stdio: 'ignore'
});

async function captureDownloads(page, count, action) {
  const got = [];
  const onDownload = async (download) => {
    const bytes = await fs.readFile(await download.path());
    got.push({ name: download.suggestedFilename(), bytes: bytes });
  };
  page.on('download', onDownload);
  try {
    await action();
    const start = Date.now();
    while (got.length < count && Date.now() - start < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  } finally {
    page.off('download', onDownload);
  }
  assert.equal(got.length, count, 'downloads: ' + got.map((file) => file.name).join(', '));
  return got;
}

function pngSize(bytes) {
  return {
    w: (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19],
    h: (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]
  };
}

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

async function ink(page, blocks) {
  return page.evaluate((rows) => {
    const canvases = window.__kamfah.renderLabelCanvases(rows);
    return canvases.map((canvas) => {
      const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let minX = canvas.width;
      let maxX = 0;
      let black = 0;
      let title = 0;
      const corner = [img.data[0], img.data[1], img.data[2]];
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          if (img.data[i] > 30 || img.data[i + 1] > 30 || img.data[i + 2] > 30) continue;
          black += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y >= 32 && y < 100) title += 1;
        }
      }
      return { w: canvas.width, h: canvas.height, black: black, span: maxX - minX, title: title, corner: corner, pages: canvases.length };
    });
  }, blocks);
}

async function main() {
  await fs.mkdir(ART, { recursive: true });
  await waitForServer();
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try { await run(browser); }
  finally { await browser.close(); }
}

async function run(browser) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 640 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    timezoneId: 'Asia/Kuala_Lumpur',
    userAgent: 'Mozilla/5.0 (Linux; Android 10; HUAWEI VOG-L29) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/88.0.4324.93 Mobile Safari/537.36'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);

  await page.click('[data-action="go"][data-view="settings"]');
  assert.match(await page.locator('.printer-choice.on').innerText(), /Label printer 4x6/);
  assert.equal(await page.locator('[data-action="pair-printer"]').count(), 0);
  assert.equal(await page.locator('[data-action="print-bt"]').count(), 0);
  await page.click('[data-action="set-printer-mode"][data-mode="browser"]');
  await page.locator('.printer-choice.on', { hasText: 'Browser print' }).waitFor();
  await page.click('[data-action="set-printer-mode"][data-mode="bluetooth"]');
  await page.locator('[data-action="pair-printer"]').waitFor();
  await page.click('[data-action="set-printer-mode"][data-mode="label"]');
  await page.locator('.printer-choice.on', { hasText: 'Label printer 4x6' }).waitFor();

  await page.click('[data-action="go"][data-view="products"]');
  await page.click('[data-action="new-product"]');
  await page.fill('#prod-name', 'Grower Pellets');
  await page.fill('#prod-category', 'Chicken feed');
  await page.fill('#prod-price', '85');
  await page.click('#save-product');
  await page.click('[data-action="go"][data-view="sale"]');
  await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
  await page.click('[data-action="open-pay"]');
  await page.click('[data-action="quick-cash"][data-amount="exact"]');
  await page.click('#save-sale');
  await page.locator('[data-testid="receipt"]').waitFor();

  const saveBtn = page.locator('[data-testid="save-label"]');
  const shareBtn = page.locator('[data-testid="share-label"]');
  assert.match(await saveBtn.getAttribute('class'), /primary/);
  assert.doesNotMatch(await shareBtn.getAttribute('class'), /primary/);
  assert.equal(await page.locator('[data-action="print-bt"]').count(), 0);
  assert.notEqual(await page.locator('#print-error').getAttribute('hidden'), null);
  await page.evaluate(() => { const toast = document.getElementById('toast'); if (toast) toast.hidden = true; });
  await page.screenshot({ path: path.join(ART, 'save_label_dialog.png') });

  const savedReceipt = await captureDownloads(page, 1, () => page.click('[data-testid="save-label"]'));
  assert.equal(savedReceipt[0].name, 'kamfah-receipt-0001.png');
  assert.deepEqual(pngSize(savedReceipt[0].bytes), { w: 812, h: 1218 });
  assert.equal(savedReceipt[0].bytes[0], 0x89);
  await fs.writeFile(path.join(ART, 'label_receipt.png'), savedReceipt[0].bytes);
  assert.match(await page.locator('#print-hint').innerText(), /Saved to Downloads\. Open Labelife, choose picture\/photo print, pick this image, label size 100x150 mm\./);

  await page.evaluate(() => {
    window.__shared = [];
    navigator.canShare = (data) => !!(data && data.files && data.files.length);
    navigator.share = async (data) => {
      window.__shared = await Promise.all(data.files.map((file) => new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: file.name, type: file.type, b64: String(reader.result).split(',')[1] });
        reader.readAsDataURL(file);
      })));
    };
  });
  await page.click('[data-testid="share-label"]');
  await page.locator('#toast', { hasText: 'Labelife' }).waitFor();
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].name, 'kamfah-receipt-0001.png');
  assert.equal(shared[0].type, 'image/png');
  const receiptPng = Buffer.from(shared[0].b64, 'base64');
  const receiptSize = pngSize(receiptPng);
  assert.deepEqual(receiptSize, { w: 812, h: 1218 });
  await fs.writeFile(path.join(ART, 'label_receipt.png'), receiptPng);

  const saleBlocks = await page.evaluate(() => {
    const sale = window.__kamfah.getState().sales.find((row) => row.type === 'sale');
    return window.__kamfah.saleBlocks(sale);
  });
  const marks = await ink(page, saleBlocks);
  assert.equal(marks.length, 1);
  assert.equal(marks[0].w, 812);
  assert.equal(marks[0].h, 1218);
  assert.ok(marks[0].span > 600, 'text should span the 4 inch label, span=' + marks[0].span);
  assert.ok(marks[0].title > 80, 'shop name should be large enough to ink the title band');
  assert.deepEqual(marks[0].corner, [255, 255, 255]);

  await context.setOffline(true);
  const offlinePages = await page.evaluate(() => window.__kamfah.renderLabelCanvases([
    { t: 'center', text: 'Kamfah Resources', bold: true },
    { t: 'text', text: 'Offline label' }
  ]).length);
  assert.equal(offlinePages, 1);
  await context.setOffline(false);

  const long = await page.evaluate(() => {
    const blocks = [{ t: 'center', text: 'Kamfah Resources', bold: true }, { t: 'rule' }];
    for (let i = 1; i <= 20; i++) {
      blocks.push({ t: 'text', text: 'Feed ' + i });
      blocks.push({ t: 'pair', left: '1 x 10.00', right: '10.00' });
    }
    blocks.push({ t: 'rule' });
    blocks.push({ t: 'pair', left: 'TOTAL', right: 'RM 200.00', bold: true });
    const canvases = window.__kamfah.renderLabelCanvases(blocks);
    return canvases.map((canvas, index) => ({
      name: 'page-' + (index + 1),
      b64: canvas.toDataURL('image/png').split(',')[1]
    }));
  });
  assert.equal(long.length, 2, 'a 20-line receipt should be 2 label pages');
  for (let i = 0; i < long.length; i++) {
    const buf = Buffer.from(long[i].b64, 'base64');
    assert.deepEqual(pngSize(buf), { w: 812, h: 1218 });
    await fs.writeFile(path.join(ART, 'label_long_page' + (i + 1) + '.png'), buf);
  }
  const kept = await page.evaluate(() => {
    const state = window.__kamfah.getState();
    const snapshot = { stem: state.previewStem, blocks: state.previewBlocks };
    const blocks = [{ t: 'center', text: 'Kamfah Resources', bold: true }, { t: 'rule' }];
    for (let i = 1; i <= 20; i++) {
      blocks.push({ t: 'text', text: 'Feed ' + i });
      blocks.push({ t: 'pair', left: '1 x 10.00', right: '10.00' });
    }
    blocks.push({ t: 'rule' });
    blocks.push({ t: 'pair', left: 'TOTAL', right: 'RM 200.00', bold: true });
    state.previewBlocks = blocks;
    state.previewStem = 'kamfah-receipt-0005';
    return snapshot;
  });
  const longSaved = await captureDownloads(page, 2, () => page.click('[data-testid="save-label"]'));
  assert.deepEqual(longSaved.map((file) => file.name), ['kamfah-receipt-0005.png', 'kamfah-receipt-0005-p2.png']);
  longSaved.forEach((file) => assert.deepEqual(pngSize(file.bytes), { w: 812, h: 1218 }));
  await page.evaluate((snapshot) => {
    const state = window.__kamfah.getState();
    state.previewStem = snapshot.stem;
    state.previewBlocks = snapshot.blocks;
  }, kept);

  await page.evaluate(() => {
    navigator.canShare = () => false;
    window.__downloads = [];
    document.addEventListener('click', (event) => {
      const link = event.target.closest && event.target.closest('a[download]');
      if (!link) return;
      window.__downloads.push(link.download);
    }, true);
  });
  await page.click('[data-testid="share-label"]');
  await page.locator('#print-hint').waitFor({ state: 'visible' });
  assert.match(await page.locator('#print-hint').innerText(), /Saved to Downloads\. Open Labelife, choose picture\/photo print/);
  const downloads = await page.evaluate(() => window.__downloads);
  assert.deepEqual(downloads, ['kamfah-receipt-0001.png']);

  await page.evaluate(() => {
    navigator.canShare = () => true;
    navigator.share = async () => { const err = new Error('abort'); err.name = 'AbortError'; throw err; };
    window.__downloads = [];
  });
  await page.click('[data-testid="share-label"]');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#print-hint').getAttribute('hidden'), '');
  assert.deepEqual(await page.evaluate(() => window.__downloads), []);

  await page.locator('.no-print [data-action="close-modal"]').click();
  await page.click('[data-action="go"][data-view="history"]');
  await page.locator('[data-testid="history-row"]').click();
  await page.click('[data-action="start-refund"]');
  await page.click('#refund-go');
  await page.click('[data-action="confirm-yes"]');
  await page.locator('[data-testid="receipt"]').waitFor();
  assert.match(await page.locator('[data-testid="receipt"]').innerText(), /REFUND/);
  const savedRefund = await captureDownloads(page, 1, () => page.click('[data-testid="save-label"]'));
  assert.equal(savedRefund[0].name, 'kamfah-receipt-0002.png');
  assert.deepEqual(pngSize(savedRefund[0].bytes), { w: 812, h: 1218 });
  await fs.writeFile(path.join(ART, 'label_refund.png'), savedRefund[0].bytes);
  await page.evaluate(() => {
    window.__shared = [];
    navigator.canShare = (data) => !!(data && data.files && data.files.length);
    navigator.share = async (data) => {
      window.__shared = await Promise.all(data.files.map((file) => new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: file.name, b64: String(reader.result).split(',')[1] });
        reader.readAsDataURL(file);
      })));
    };
  });
  await page.click('[data-testid="share-label"]');
  await page.waitForFunction(() => window.__shared && window.__shared.length === 1);
  const refundFile = await page.evaluate(() => window.__shared[0]);
  assert.equal(refundFile.name, 'kamfah-receipt-0002.png');
  const refundPng = Buffer.from(refundFile.b64, 'base64');
  assert.deepEqual(pngSize(refundPng), { w: 812, h: 1218 });
  await fs.writeFile(path.join(ART, 'label_refund.png'), refundPng);
  await page.locator('.no-print [data-action="close-modal"]').click();

  await page.click('[data-action="go"][data-view="reports"]');
  await page.click('[data-action="close-day"]');
  await page.click('[data-action="confirm-yes"]');
  await page.locator('[data-testid="closed-banner"]').waitFor();
  await page.click('[data-action="preview-z"]');
  await page.locator('[data-testid="receipt"]').waitFor();
  assert.match(await saveBtn.getAttribute('class'), /primary/);
  const savedZ = await captureDownloads(page, 1, () => page.click('[data-testid="save-label"]'));
  assert.match(savedZ[0].name, /^kamfah-z-\d{4}-\d{2}-\d{2}\.png$/);
  assert.deepEqual(pngSize(savedZ[0].bytes), { w: 812, h: 1218 });
  await fs.writeFile(path.join(ART, 'label_z.png'), savedZ[0].bytes);
  await page.evaluate(() => { window.__shared = []; });
  await page.click('[data-testid="share-label"]');
  await page.waitForFunction(() => window.__shared && window.__shared.length === 1);
  const zFile = await page.evaluate(() => window.__shared[0]);
  assert.match(zFile.name, /^kamfah-z-\d{4}-\d{2}-\d{2}\.png$/);
  const zPng = Buffer.from(zFile.b64, 'base64');
  assert.deepEqual(pngSize(zPng), { w: 812, h: 1218 });
  await fs.writeFile(path.join(ART, 'label_z.png'), zPng);

  console.log('PASS');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
}).finally(() => server.kill());
