/* Layout check: phone portrait, short tablet landscape, and desktop.
   Fresh browser context per size so IndexedDB starts empty. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const BASE = 'http://127.0.0.1:8765/';
const OUT = '/tmp/layout-shots';
const VIEWS = ['sale', 'products', 'history', 'reports', 'settings'];

const sizes = [
  { name: 'phone360', width: 360, height: 740, rail: false },
  { name: 'phone390', width: 390, height: 844, rail: false },
  { name: 'phone420', width: 420, height: 800, rail: false },
  { name: 'tablet800', width: 800, height: 600, rail: false },
  { name: 'short1024', width: 1024, height: 573, rail: true },
  { name: 'desk1280', width: 1280, height: 800, rail: true }
];

async function measure(page) {
  return page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    };
    const textOk = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      const b = el.getBoundingClientRect();
      const view = document.documentElement.clientWidth;
      return b.width > 8 && b.x >= -1 && b.x + Math.min(b.width, el.scrollWidth) <= view + 2 && el.scrollWidth <= el.clientWidth + 2;
    };
    const targets = [...document.querySelectorAll('.tabbar button, .primary, [data-action="tap-product"], [data-action="new-product"]')]
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.width > 0 && b.height > 0)
      .map((b) => ({ w: b.width, h: b.height }));
    return {
      nav: r('.tabbar'),
      main: r('main'),
      catalog: r('.catalog'),
      cart: r('.cart'),
      total: r('[data-testid="cart-total"]'),
      heading: r('h1'),
      targets,
      saleText: textOk('.cart-empty, .empty'),
      headingText: textOk('h1')
    };
  });
}

function bottom(rect) { return rect.y + rect.h; }

function assertFrame(size, m, label) {
  const vw = size.width;
  const vh = size.height;
  assert.ok(m.nav && m.main, label + ' missing nav or main');
  assert.ok(m.nav.w >= 44 && m.nav.h >= 44, label + ' nav too small');
  assert.ok(m.main.w > 200, label + ' main is ' + Math.round(m.main.w) + 'px');
  assert.ok(m.main.x >= -1 && m.main.x + m.main.w <= vw + 2, label + ' main outside the window');
  assert.ok(m.main.y >= 0 && bottom(m.main) <= vh + 2, label + ' main taller than the window');
  if (size.rail) {
    assert.ok(m.nav.x < 8, label + ' rail is not on the left');
    assert.ok(m.nav.w < 140, label + ' rail is too wide');
    assert.ok(m.nav.x + m.nav.w <= m.main.x + 2, label + ' rail overlaps the page');
    assert.ok(m.nav.h > vh * 0.5, label + ' rail is not a full-height bar');
  } else {
    assert.ok(m.nav.w > vw * 0.9, label + ' tab bar is not full width');
    assert.ok(m.nav.y > vh * 0.7, label + ' tab bar is not along the bottom');
    assert.ok(bottom(m.main) <= m.nav.y + 2, label + ' page runs under the tab bar');
  }
  for (const t of m.targets) {
    assert.ok(t.w >= 44 && t.h >= 44, label + ' touch target ' + Math.round(t.w) + 'x' + Math.round(t.h));
  }
  if (m.heading) assert.equal(m.headingText, true, label + ' heading is clipped');
}

async function shot(page, name) {
  await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.hidden = true; });
  await page.screenshot({ path: path.join(OUT, name) });
}

async function addCart(page) {
  await page.click('[data-action="go"][data-view="products"]');
  await page.click('[data-action="new-product"]');
  await page.fill('#prod-name', 'Grower Pellets');
  await page.fill('#prod-category', 'Chicken feed');
  await page.fill('#prod-price', '85');
  await page.click('#save-product');
  await page.click('[data-action="new-product"]');
  await page.fill('#prod-name', 'Fish Feed Mash');
  await page.fill('#prod-category', 'Fish feed');
  await page.click('[data-action="prod-type"][data-type="kg"]');
  await page.fill('#prod-price', '4.50');
  await page.click('#save-product');
  await page.click('[data-action="go"][data-view="sale"]');
  await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
  await page.locator('[data-action="tap-product"]', { hasText: 'Grower Pellets' }).click();
  await page.locator('[data-action="tap-product"]', { hasText: 'Fish Feed Mash' }).click();
  for (const key of ['1', '.', '5']) await page.click(`[data-action="key"][data-key="${key}"]`);
  await page.click('#kg-add');
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
await fs.mkdir(OUT, { recursive: true });
let failed = false;
try {
  for (const size of sizes) {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: 1,
      locale: 'en-MY',
      timezoneId: 'Asia/Kuala_Lumpur'
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__kamfah && window.__kamfah.getState().ready);

    for (const view of VIEWS) {
      await page.click(`[data-action="go"][data-view="${view}"]`);
      const m = await measure(page);
      const label = size.name + ' ' + view + ' empty';
      assertFrame(size, m, label);
      if (view === 'sale') {
        assert.ok(m.catalog && m.cart, label + ' missing sale panes');
        assert.ok(m.total, label + ' total is missing');
        assert.ok(bottom(m.total) <= size.height - (size.rail ? 0 : m.nav.h) + 2, label + ' total is clipped');
        if (size.width >= 800) assert.ok(m.cart.x >= m.catalog.x + m.catalog.w - 4, label + ' cart is not beside the products');
        else assert.ok(m.cart.y >= m.catalog.y + 20, label + ' cart is not under the products');
      }
      if (view === 'products') assert.equal(m.headingText, true, label + ' Products heading clipped');
      if (size.name === 'short1024' || size.name === 'phone390') await shot(page, `after_${view}_${size.name}.png`);
    }

    await addCart(page);
    const withCart = await measure(page);
    assertFrame(size, withCart, size.name + ' sale cart');
    assert.ok(withCart.total && withCart.total.w > 40, size.name + ' total not visible');
    assert.ok(bottom(withCart.total) <= size.height - (size.rail ? 4 : withCart.nav.h) + 4, size.name + ' total clipped with items');
    assert.equal(await page.locator('[data-testid="cart-line"]').count(), 2);
    if (size.name === 'short1024' || size.name === 'phone390' || size.name === 'tablet800' || size.name === 'desk1280') {
      await shot(page, `after_sale_cart_${size.name}.png`);
    }
    console.log('OK', size.name, JSON.stringify({ main: withCart.main, nav: withCart.nav }));
    await context.close();
  }
} catch (err) {
  failed = true;
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
if (!failed) console.log('PASS');
