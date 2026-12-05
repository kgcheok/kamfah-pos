/* Kamfah Resources cash register.
   Money is integer sen (RM 1.00 = 100). Weight is integer grams.
   Rounding is half-up. Prices are final unless SST or service charge is turned on. */
(() => {
  'use strict';

  const SHOP = 'Kamfah Resources';
  const DB_NAME = 'kamfah-pos';
  const DB_VERSION = 1;
  const WIDTH = 32;
  const BLE_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb',
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '0000ff00-0000-1000-8000-00805f9b34fb',
    '0000ae30-0000-1000-8000-00805f9b34fb'
  ];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DEFAULTS = {
    address: '',
    phone: '',
    footer: '',
    sstEnabled: false,
    sstBp: 0,
    serviceEnabled: false,
    serviceBp: 0,
    nextReceipt: 1,
    printerId: '',
    printerName: '',
    receiptPrinter: 'label'
  };

  const state = {
    ready: false,
    view: 'sale',
    products: [],
    sales: [],
    closes: [],
    settings: null,
    cart: [],
    cartDiscount: null,
    saleCategory: 'all',
    productCategory: 'all',
    reportDate: '',
    historyDate: '',
    keyTarget: '',
    kgSource: 'weight',
    kgProductId: '',
    kgEditId: '',
    discountTarget: 'cart',
    discountMode: 'rm',
    formType: 'bag',
    editingProductId: '',
    previewBlocks: [],
    previewSaleId: '',
    refundSaleId: '',
    refundPick: [],
    refundPickSale: '',
    confirm: null,
    saving: false
  };

  let dbp = null;
  let toastTimer = 0;

  function uid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function todayKey(date) {
    const d = date || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function formatDateNice(key) {
    const parts = String(key || '').split('-');
    if (parts.length < 3 || !MONTHS[Number(parts[1]) - 1]) return String(key || '');
    return parts[2] + ' ' + MONTHS[Number(parts[1]) - 1] + ' ' + parts[0];
  }

  function formatTime(iso) {
    const d = new Date(iso);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function formatStamp(iso) {
    return formatDateNice(todayKey(new Date(iso))) + ' ' + formatTime(iso);
  }

  function padReceipt(n) {
    return String(n).padStart(4, '0');
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function clip(value, max) {
    return String(value || '').trim().slice(0, max);
  }

  /* Half-up integer division. Positive shop money only needs the positive path;
     the sign is kept so a refund remainder can still round correctly. */
  function divRound(numerator, denominator) {
    if (!denominator) return 0;
    const neg = numerator < 0;
    const n = Math.abs(numerator);
    const q = Math.floor((n + Math.floor(denominator / 2)) / denominator);
    return neg ? -q : q;
  }

  function percentOf(amountSen, basisPoints) {
    return divRound(amountSen * basisPoints, 10000);
  }

  function parseMoneyToSen(str) {
    const s = String(str == null ? '' : str).trim();
    if (!s || !/^\d+(\.\d{0,2})?$/.test(s)) return null;
    const parts = s.split('.');
    const rm = parts[0];
    const cents = parts[1] || '';
    if (rm.length > 7) return null;
    return Number(rm) * 100 + Number((cents + '00').slice(0, 2));
  }

  function parseKgToGrams(str) {
    const s = String(str == null ? '' : str).trim();
    if (!s || !/^\d+(\.\d{0,3})?$/.test(s)) return null;
    const parts = s.split('.');
    if (parts[0].length > 4) return null;
    return Number(parts[0]) * 1000 + Number(((parts[1] || '') + '000').slice(0, 3));
  }

  function parsePercentToBp(str) {
    const s = String(str == null ? '' : str).trim();
    if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
    const parts = s.split('.');
    if (parts[0].length > 3) return null;
    const bp = Number(parts[0]) * 100 + Number(((parts[1] || '') + '00').slice(0, 2));
    if (bp > 10000) return null;
    return bp;
  }

  function formatRM(sen) {
    const neg = sen < 0;
    const v = Math.abs(Math.round(sen));
    const whole = String(Math.floor(v / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '− ' : '') + 'RM ' + whole + '.' + String(v % 100).padStart(2, '0');
  }

  function formatPlain(sen) {
    const neg = sen < 0;
    const v = Math.abs(Math.round(sen));
    return (neg ? '-' : '') + Math.floor(v / 100) + '.' + String(v % 100).padStart(2, '0');
  }

  function formatGrams(grams) {
    const neg = grams < 0;
    const v = Math.abs(Math.round(grams));
    return (neg ? '-' : '') + Math.floor(v / 1000) + '.' + String(v % 1000).padStart(3, '0');
  }

  function formatBp(bp) {
    const whole = Math.floor(bp / 100);
    const frac = bp % 100;
    if (!frac) return String(whole);
    if (frac % 10 === 0) return whole + '.' + String(frac / 10);
    return whole + '.' + String(frac).padStart(2, '0');
  }

  function allocate(amounts, discountSen) {
    const shares = amounts.map(() => 0);
    const sum = amounts.reduce((a, b) => a + b, 0);
    if (!amounts.length || discountSen <= 0 || sum <= 0) return shares;
    const capped = Math.min(discountSen, sum);
    const rems = [];
    let used = 0;
    amounts.forEach((amount, i) => {
      const exact = capped * amount;
      const floor = Math.floor(exact / sum);
      shares[i] = floor;
      used += floor;
      rems.push({ i: i, r: exact % sum });
    });
    let left = capped - used;
    rems.sort((a, b) => b.r - a.r || a.i - b.i);
    rems.forEach((item) => {
      if (left <= 0) return;
      shares[item.i] += 1;
      left -= 1;
    });
    return shares;
  }

  function lineGross(line) {
    if (line.pricingType === 'bag') return line.unitPriceSen * line.qty;
    if (line.inputMode === 'rm') return line.enteredSen;
    return divRound(line.unitPriceSen * line.grams, 1000);
  }

  function priceCart(lines, cartDiscount, settings) {
    const priced = lines.map((line) => {
      const grossSen = lineGross(line);
      let discountSen = 0;
      if (line.discount && grossSen > 0) {
        discountSen = line.discount.mode === 'percent'
          ? percentOf(grossSen, line.discount.bp)
          : Math.min(line.discount.sen, grossSen);
      }
      if (discountSen > grossSen) discountSen = grossSen;
      return Object.assign({}, line, { grossSen: grossSen, discountSen: discountSen, netSen: grossSen - discountSen });
    });
    const subtotalSen = priced.reduce((sum, line) => sum + line.netSen, 0);
    let cartSen = 0;
    if (cartDiscount && subtotalSen > 0) {
      cartSen = cartDiscount.mode === 'percent'
        ? percentOf(subtotalSen, cartDiscount.bp)
        : Math.min(cartDiscount.sen, subtotalSen);
    }
    if (cartSen > subtotalSen) cartSen = subtotalSen;
    const shares = allocate(priced.map((line) => line.netSen), cartSen);
    priced.forEach((line, i) => {
      line.cartShareSen = shares[i];
      line.finalSen = line.netSen - shares[i];
    });
    const taxable = subtotalSen - cartSen;
    const serviceSen = settings && settings.serviceEnabled ? percentOf(taxable, settings.serviceBp || 0) : 0;
    const sstSen = settings && settings.sstEnabled ? percentOf(taxable + serviceSen, settings.sstBp || 0) : 0;
    return {
      lines: priced,
      subtotalSen: subtotalSen,
      cartSen: cartSen,
      serviceSen: serviceSen,
      sstSen: sstSen,
      totalSen: taxable + serviceSen + sstSen
    };
  }

  function openDatabase() {
    if (dbp) return dbp;
    if (!window.indexedDB) {
      return Promise.reject(new Error('This browser has no on-device storage (IndexedDB).'));
    }
    dbp = new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        dbp = null;
        reject(err instanceof Error ? err : new Error('Could not open the register database.'));
      };
      // Chrome on some Android phones, including Huawei, never calls success or error
      // when the first database open races the service worker's cache install.
      const timer = setTimeout(() => {
        fail(new Error('Storage did not respond. In Chrome, allow this site to store data, then retry.'));
      }, 6000);
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        fail(err);
        return;
      }
      req.onblocked = () => fail(new Error('Storage is blocked by another Kamfah tab. Close the other tabs and retry.'));
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('products')) db.createObjectStore('products', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('sales')) {
          const sales = db.createObjectStore('sales', { keyPath: 'id' });
          sales.createIndex('byDate', 'businessDate');
          sales.createIndex('byReceipt', 'receiptNumber');
        }
        if (!db.objectStoreNames.contains('dayCloses')) {
          const closes = db.createObjectStore('dayCloses', { keyPath: 'id' });
          closes.createIndex('byDate', 'businessDate', { unique: true });
        }
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      };
      req.onsuccess = () => {
        if (settled) {
          try { req.result.close(); } catch (err) { /* timed out already */ }
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(req.result);
      };
      req.onerror = () => fail(req.error || new Error('Could not open the register database.'));
    });
    return dbp;
  }

  function getAll(storeName) {
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }));
  }

  function putRecord(storeName, value) {
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }));
  }

  function deleteRecord(storeName, id) {
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }));
  }

  function putSettings(partial) {
    const entries = Object.entries(partial);
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite');
      const store = tx.objectStore('settings');
      entries.forEach(([key, value]) => store.put({ key: key, value: value }));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    })).then(() => {
      entries.forEach(([key, value]) => { state.settings[key] = value; });
    });
  }

  async function loadState() {
    const products = await getAll('products');
    const sales = await getAll('sales');
    const closes = await getAll('dayCloses');
    const rows = await getAll('settings');
    const settings = Object.assign({}, DEFAULTS);
    rows.forEach((row) => { settings[row.key] = row.value; });
    state.products = products;
    state.sales = sales;
    state.closes = closes;
    state.settings = settings;
  }

  function commitNewDocument(build) {
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(['sales', 'settings', 'dayCloses'], 'readwrite');
      let sale = null;
      let failure = null;
      const date = todayKey();
      const closeReq = tx.objectStore('dayCloses').index('byDate').get(date);
      closeReq.onsuccess = () => {
        if (closeReq.result) {
          failure = new Error('Today is closed. The Z-report is locked, so nothing was saved.');
          return;
        }
        const settingsStore = tx.objectStore('settings');
        const nReq = settingsStore.get('nextReceipt');
        nReq.onsuccess = () => {
          try {
            const next = nReq.result && nReq.result.value ? nReq.result.value : 1;
            sale = build(next, date);
            tx.objectStore('sales').add(sale);
            settingsStore.put({ key: 'nextReceipt', value: next + 1 });
          } catch (err) {
            failure = err;
          }
        };
      };
      tx.oncomplete = () => {
        if (failure || !sale) reject(failure || new Error('Nothing was saved.'));
        else resolve(sale);
      };
      tx.onerror = () => reject(failure || tx.error || new Error('Nothing was saved.'));
      tx.onabort = () => reject(failure || tx.error || new Error('Nothing was saved.'));
    }));
  }

  function closeDayRecord(date) {
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(['sales', 'dayCloses'], 'readwrite');
      let record = null;
      let failure = null;
      const existReq = tx.objectStore('dayCloses').index('byDate').get(date);
      existReq.onsuccess = () => {
        if (existReq.result) {
          failure = new Error('This day is already closed.');
          return;
        }
        const salesReq = tx.objectStore('sales').index('byDate').getAll(date);
        salesReq.onsuccess = () => {
          try {
            const daySales = salesReq.result || [];
            const summary = summarize(daySales, date);
            if (summary.tieOutSen !== 0) {
              failure = new Error('Totals do not tie out, so the day was not closed.');
              return;
            }
            record = Object.assign({
              id: uid(),
              closedAt: new Date().toISOString(),
              header: currentHeader()
            }, summary);
            tx.objectStore('dayCloses').add(record);
            const saleStore = tx.objectStore('sales');
            daySales.forEach((sale) => {
              sale.dayCloseId = record.id;
              saleStore.put(sale);
            });
          } catch (err) {
            failure = err;
          }
        };
      };
      tx.oncomplete = () => {
        if (failure || !record) reject(failure || new Error('The day was not closed.'));
        else resolve(record);
      };
      tx.onerror = () => reject(failure || tx.error || new Error('The day was not closed.'));
      tx.onabort = () => reject(failure || tx.error || new Error('The day was not closed.'));
    }));
  }

  function restoreAll(data) {
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const names = ['settings', 'products', 'sales', 'dayCloses'];
      const tx = db.transaction(names, 'readwrite');
      names.forEach((name) => tx.objectStore(name).clear());
      Object.entries(data.settings || {}).forEach(([key, value]) => {
        tx.objectStore('settings').put({ key: key, value: value });
      });
      (data.products || []).forEach((row) => tx.objectStore('products').put(row));
      (data.sales || []).forEach((row) => tx.objectStore('sales').put(row));
      (data.dayCloses || []).forEach((row) => tx.objectStore('dayCloses').put(row));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }));
  }

  function currentHeader() {
    return {
      address: state.settings.address || '',
      phone: state.settings.phone || '',
      footer: state.settings.footer || ''
    };
  }

  function snapshotLine(line) {
    return {
      id: line.id,
      productId: line.productId,
      name: line.name,
      category: line.category,
      pricingType: line.pricingType,
      unitPriceSen: line.unitPriceSen,
      qty: line.pricingType === 'bag' ? line.qty : line.grams,
      inputMode: line.inputMode,
      grossSen: line.grossSen,
      discountSen: line.discountSen,
      netSen: line.netSen,
      cartShareSen: line.cartShareSen,
      finalSen: line.finalSen
    };
  }

  function closeFor(date) {
    return state.closes.find((row) => row.businessDate === date) || null;
  }

  function guardToday() {
    if (closeFor(todayKey())) {
      toast('Today is closed. New sales and refunds have to wait until tomorrow.');
      return false;
    }
    return true;
  }

  function refundsOf(sale) {
    return state.sales.filter((row) => row.type === 'refund' && row.originalSaleId === sale.id);
  }

  function refundableLines(sale) {
    const used = new Set();
    refundsOf(sale).forEach((refund) => refund.lines.forEach((line) => used.add(line.sourceLineId)));
    return sale.lines.filter((line) => !used.has(line.id));
  }

  function computeRefundMoney(original, lines, previousRefunds) {
    const base = lines.reduce((sum, line) => sum + line.finalSen, 0);
    const grossSen = lines.reduce((sum, line) => sum + line.grossSen, 0);
    const cartDiscountSen = lines.reduce((sum, line) => sum + line.cartShareSen, 0);
    const previous = previousRefunds || [];
    const already = previous.reduce((sum, refund) => sum + refund.totalSen, 0);
    const used = new Set();
    previous.forEach((refund) => refund.lines.forEach((line) => used.add(line.sourceLineId)));
    const remaining = original.lines.filter((line) => !used.has(line.id));
    const coversAll = remaining.length === lines.length && remaining.every((line) => lines.some((picked) => picked.id === line.id));
    let serviceSen = 0;
    let sstSen = 0;
    let totalSen = base;
    if (coversAll && !previous.length) {
      serviceSen = original.serviceSen || 0;
      sstSen = original.sstSen || 0;
      totalSen = original.totalSen;
    } else if (coversAll) {
      const prevService = previous.reduce((sum, refund) => sum + (refund.serviceSen || 0), 0);
      const prevSst = previous.reduce((sum, refund) => sum + (refund.sstSen || 0), 0);
      serviceSen = (original.serviceSen || 0) - prevService;
      sstSen = (original.sstSen || 0) - prevSst;
      totalSen = original.totalSen - already;
    } else if (original.sstSen || original.serviceSen) {
      const originalBase = original.lines.reduce((sum, line) => sum + line.finalSen, 0) || 1;
      serviceSen = divRound((original.serviceSen || 0) * base, originalBase);
      sstSen = divRound((original.sstSen || 0) * base, originalBase);
      totalSen = base + serviceSen + sstSen;
    }
    return { base: base, grossSen: grossSen, cartDiscountSen: cartDiscountSen, serviceSen: serviceSen, sstSen: sstSen, totalSen: totalSen };
  }

  function summarize(sales, date) {
    const list = sales.filter((sale) => sale.businessDate === date);
    let grossSen = 0;
    let discountSen = 0;
    let refundSen = 0;
    let netSen = 0;
    let sstSen = 0;
    let serviceSen = 0;
    let cashExpectedSen = 0;
    let saleCount = 0;
    let refundCount = 0;
    let receiptFrom = null;
    let receiptTo = null;
    const productMap = new Map();
    const categoryMap = new Map();
    list.forEach((sale) => {
      if (receiptFrom == null || sale.receiptNumber < receiptFrom) receiptFrom = sale.receiptNumber;
      if (receiptTo == null || sale.receiptNumber > receiptTo) receiptTo = sale.receiptNumber;
      if (sale.type === 'refund') {
        refundCount += 1;
        refundSen += sale.totalSen;
        netSen -= sale.totalSen;
        cashExpectedSen -= sale.totalSen;
      } else {
        saleCount += 1;
        grossSen += sale.lines.reduce((sum, line) => sum + line.grossSen, 0);
        discountSen += sale.lines.reduce((sum, line) => sum + line.discountSen, 0) + (sale.cartDiscountSen || 0);
        sstSen += sale.sstSen || 0;
        serviceSen += sale.serviceSen || 0;
        netSen += sale.totalSen;
        cashExpectedSen += (sale.cashReceivedSen || 0) - (sale.changeSen || 0);
      }
      sale.lines.forEach((line) => {
        const key = (line.productId || line.name) + '|' + line.pricingType;
        if (!productMap.has(key)) {
          productMap.set(key, {
            name: line.name,
            category: line.category || 'General',
            pricingType: line.pricingType,
            soldQty: 0,
            refundQty: 0,
            netSen: 0
          });
        }
        const row = productMap.get(key);
        const sign = sale.type === 'refund' ? -1 : 1;
        if (sale.type === 'refund') row.refundQty += line.qty;
        else row.soldQty += line.qty;
        row.netSen += sign * line.finalSen;
        const cat = line.category || 'General';
        categoryMap.set(cat, (categoryMap.get(cat) || 0) + sign * line.finalSen);
      });
    });
    const products = [...productMap.values()].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    const categories = [...categoryMap.entries()]
      .map(([name, net]) => ({ name: name, netSen: net }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      businessDate: date,
      saleCount: saleCount,
      refundCount: refundCount,
      grossSen: grossSen,
      discountSen: discountSen,
      refundSen: refundSen,
      sstSen: sstSen,
      serviceSen: serviceSen,
      netSen: netSen,
      cashExpectedSen: cashExpectedSen,
      categories: categories,
      products: products,
      tieOutSen: grossSen - discountSen + serviceSen + sstSen - refundSen - netSen,
      receiptFrom: receiptFrom,
      receiptTo: receiptTo
    };
  }

  function dayModel(date) {
    return closeFor(date) || summarize(state.sales, date);
  }

  function sortedProducts() {
    return state.products.slice().sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }

  function categories() {
    return [...new Set(state.products.map((p) => p.category))].sort((a, b) => a.localeCompare(b));
  }

  function visibleProducts(filter) {
    const all = sortedProducts();
    if (!filter || filter === 'all') return all;
    return all.filter((p) => p.category === filter);
  }

  function grouped(list) {
    const map = new Map();
    list.forEach((product) => {
      if (!map.has(product.category)) map.set(product.category, []);
      map.get(product.category).push(product);
    });
    return [...map.entries()];
  }

  function toast(message) {
    const el = document.getElementById('toast');
    el.hidden = false;
    el.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
  }

  function openModal(html) {
    const modal = document.getElementById('modal');
    modal.innerHTML = html;
    modal.hidden = false;
    const focus = modal.querySelector('[autofocus], input, button.primary');
    if (focus) focus.focus();
  }

  function closeModal() {
    const resolve = state.confirm;
    state.confirm = null;
    const modal = document.getElementById('modal');
    modal.hidden = true;
    modal.innerHTML = '';
    if (resolve) resolve(false);
  }

  function answerConfirm(value) {
    const resolve = state.confirm;
    state.confirm = null;
    const modal = document.getElementById('modal');
    modal.hidden = true;
    modal.innerHTML = '';
    if (resolve) resolve(value);
  }

  function askConfirm(opts) {
    return new Promise((resolve) => {
      state.confirm = resolve;
      openModal(
        '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
        '<div class="modal-card" role="dialog" aria-modal="true">' +
        '<h2>' + esc(opts.title) + '</h2><p>' + esc(opts.body) + '</p>' +
        '<div class="row-actions">' +
        '<button type="button" class="ghost" data-action="confirm-no">Cancel</button>' +
        '<button type="button" class="' + (opts.danger ? 'danger' : 'primary') + '" data-action="confirm-yes">' + esc(opts.confirmLabel) + '</button>' +
        '</div></div>'
      );
    });
  }

  function showError(title, message) {
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<div class="modal-card" role="dialog" aria-modal="true"><h2>' + esc(title) + '</h2><p>' + esc(message) + '</p>' +
      '<button type="button" class="primary" data-action="close-modal">OK</button></div>'
    );
  }

  function setFormError(message) {
    const el = document.getElementById('form-error');
    if (!el) {
      showError('Check this', message);
      return;
    }
    el.hidden = false;
    el.textContent = message;
  }

  function render() {
    const main = document.getElementById('main');
    const prev = main.querySelector('.catalog');
    const y = prev ? prev.scrollTop : 0;
    main.innerHTML = viewHtml();
    const next = main.querySelector('.catalog');
    if (next) next.scrollTop = y;
    renderChrome();
  }

  function renderChrome() {
    const el = document.getElementById('top-total');
    const closed = closeFor(todayKey());
    if (state.view === 'sale' && state.cart.length && !closed) {
      el.innerHTML = '<small>Cart</small><strong>' + formatRM(priceCart(state.cart, state.cartDiscount, state.settings).totalSen) + '</strong>';
    } else {
      el.innerHTML = '<small>Today</small><strong>' + formatRM(dayModel(todayKey()).netSen) + '</strong>';
    }
    document.getElementById('top-date').textContent = formatDateNice(todayKey());
    document.querySelectorAll('.tabbar button').forEach((btn) => {
      const on = btn.dataset.view === state.view;
      btn.classList.toggle('active', on);
      if (on) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  function viewHtml() {
    if (state.view === 'products') return productsHtml();
    if (state.view === 'history') return historyHtml();
    if (state.view === 'reports') return reportsHtml();
    if (state.view === 'settings') return settingsHtml();
    return saleHtml();
  }

  function chips(scope, current) {
    const cats = categories();
    if (!cats.length) return '';
    const buttons = ['<button type="button" class="' + (current === 'all' ? 'on' : '') + '" data-action="set-category" data-scope="' + scope + '" data-category="all">All</button>'];
    cats.forEach((cat) => {
      buttons.push('<button type="button" class="' + (current === cat ? 'on' : '') + '" data-action="set-category" data-scope="' + scope + '" data-category="' + esc(cat) + '">' + esc(cat) + '</button>');
    });
    return '<div class="chips">' + buttons.join('') + '</div>';
  }

  function saleHtml() {
    const closed = closeFor(todayKey());
    const list = visibleProducts(state.saleCategory);
    const priced = priceCart(state.cart, state.cartDiscount, state.settings);
    let catalog = '';
    if (closed) catalog += '<p class="banner" data-testid="closed-banner">Today is closed. New sales start again tomorrow.</p>';
    if (!state.products.length) {
      catalog += '<div class="empty"><p><strong>No products yet.</strong></p><p>Add chicken feed and fish feed before the first sale.</p><button type="button" class="primary" data-action="go" data-view="products">Add a product</button></div>';
    } else if (!list.length) {
      catalog += '<p class="empty">No products in this category.</p>';
    } else {
      catalog += '<div class="grid">' + list.map((item) => productCard(item, false)).join('') + '</div>';
    }
    const lines = priced.lines.length
      ? priced.lines.map(cartLineHtml).join('')
      : '';
    return '<section class="view sale-view" data-testid="sale-screen">' + chips('sale', state.saleCategory) +
      '<div class="sale-body"><div class="catalog' + (closed ? ' locked' : '') + '">' + catalog + '</div>' +
      '<aside class="cart"><div class="cart-lines">' + lines + '</div><div class="cart-foot">' + cartFoot(priced, closed) + '</div></aside></div></section>';
  }

  function inCartBadge(product) {
    const lines = state.cart.filter((line) => line.productId === product.id);
    if (!lines.length) return '';
    if (product.pricingType === 'bag') return String(lines.reduce((sum, line) => sum + line.qty, 0));
    return formatGrams(lines.reduce((sum, line) => sum + (line.grams || 0), 0));
  }

function productCard(product, showCategory) {
  const badge = inCartBadge(product);
  const unit = product.pricingType === 'bag' ? 'per bag' : 'per kg';
  return '<button type="button" class="product' + (badge ? ' in-cart' : '') + '" data-action="tap-product" data-id="' + esc(product.id) + '">' +
    (badge ? '<span class="badge">' + esc(badge) + '</span>' : '') +
    (showCategory ? '<span class="pcat">' + esc(product.category) + '</span>' : '') +
    '<span class="pname" data-testid="product-name">' + esc(product.name) + '</span>' +
    '<span class="pprice">' + formatRM(product.priceSen) + '</span><span class="punit">' + unit + '</span></button>';
}

  function cartLineHtml(line) {
    const meta = line.pricingType === 'bag'
      ? line.qty + ' × ' + formatRM(line.unitPriceSen)
      : formatGrams(line.grams) + ' kg × ' + formatRM(line.unitPriceSen);
    const tag = line.inputMode === 'rm' ? '<div class="line-meta">RM amount</div>' : '';
    const disc = line.discountSen ? '<div class="line-meta">Discount − ' + formatRM(line.discountSen) + '</div>' : '';
    const qty = line.pricingType === 'bag'
      ? '<div class="qty"><button type="button" data-action="qty" data-dir="-1" data-id="' + esc(line.id) + '" aria-label="Decrease quantity">−</button><span>' + line.qty + '</span><button type="button" data-action="qty" data-dir="1" data-id="' + esc(line.id) + '" aria-label="Increase quantity">+</button></div>'
      : '<button type="button" class="ghost tiny" data-action="edit-line" data-id="' + esc(line.id) + '">Edit</button>';
    return '<article class="cart-line" data-testid="cart-line"><div class="line-top"><strong>' + esc(line.name) + '</strong><span class="num">' + formatRM(line.netSen) + '</span></div>' +
      '<div class="line-meta">' + meta + '</div>' + tag + disc +
      '<div class="line-actions">' + qty +
      '<button type="button" class="ghost tiny" data-action="open-line-discount" data-id="' + esc(line.id) + '">Discount</button>' +
      '<button type="button" class="ghost tiny" data-action="remove-line" data-id="' + esc(line.id) + '">Remove</button></div></article>';
  }

  function moneyRow(label, value) {
    return '<div class="line-top"><span>' + esc(label) + '</span><span class="num">' + esc(value) + '</span></div>';
  }

  function cartFoot(priced, closed) {
    let rows = '';
    if (priced.cartSen || priced.lines.some((line) => line.discountSen)) rows += moneyRow('Subtotal', formatRM(priced.subtotalSen));
    if (priced.cartSen) {
      const label = state.cartDiscount && state.cartDiscount.mode === 'percent'
        ? 'Discount ' + formatBp(state.cartDiscount.bp) + '%'
        : 'Discount';
      rows += moneyRow(label, '− ' + formatRM(priced.cartSen));
    }
    if (priced.serviceSen) rows += moneyRow('Service ' + formatBp(state.settings.serviceBp) + '%', formatRM(priced.serviceSen));
    if (priced.sstSen) rows += moneyRow('SST ' + formatBp(state.settings.sstBp) + '%', formatRM(priced.sstSen));
    const payOff = !priced.lines.length || closed ? ' disabled' : '';
    const discOff = priced.lines.length ? '' : ' disabled';
    return rows + '<div class="line-top total"><span>Total</span><strong data-testid="cart-total">' + formatRM(priced.totalSen) + '</strong></div>' +
      '<div class="row-actions"><button type="button" class="ghost" data-action="open-cart-discount"' + discOff + '>Discount</button>' +
      '<button type="button" class="primary" data-action="open-pay"' + payOff + '>Pay ' + formatRM(priced.totalSen) + '</button></div>';
  }

  function productsHtml() {
    const list = visibleProducts(state.productCategory);
    const rows = list.map((p) => {
      const unit = p.pricingType === 'bag' ? 'per bag' : 'per kg';
      return '<button type="button" class="hist" data-action="edit-product" data-id="' + esc(p.id) + '"><span><strong data-testid="product-name">' +
        esc(p.name) + '</strong><small>' + esc(p.category) + ' · ' + unit + '</small></span><strong class="num">' + formatRM(p.priceSen) + '</strong></button>';
    }).join('');
    return '<section class="view scroll"><div class="page"><div class="page-head"><h1>Products</h1><button type="button" class="primary" data-action="new-product">Add product</button></div>' +
      '<div class="row-actions"><button type="button" class="ghost" data-action="export-product-list">Export products</button>' +
      '<button type="button" class="ghost" data-action="pick-product-import">Import products</button></div>' +
      '<input id="product-import-file" type="file" accept=".json,.csv,application/json,text/csv" hidden>' +
      chips('products', state.productCategory) + (rows || '<p class="empty">No products yet.</p>') + datalist() + '</div></section>';
  }

  function datalist() {
    return '<datalist id="categories">' + categories().map((cat) => '<option value="' + esc(cat) + '"></option>').join('') + '</datalist>';
  }

  function historyList() {
    return state.sales.filter((sale) => !state.historyDate || sale.businessDate === state.historyDate)
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.receiptNumber - a.receiptNumber);
  }

  function historyHtml() {
    const rows = historyList().map((sale) => {
      const kind = sale.type === 'refund' ? 'Refund' : 'Sale';
      const amount = (sale.type === 'refund' ? '− ' : '') + formatRM(sale.totalSen);
      return '<button type="button" class="hist" data-action="open-sale" data-id="' + esc(sale.id) + '" data-testid="history-row">' +
        '<span class="pill ' + sale.type + '">' + kind + '</span><span><strong>#' + padReceipt(sale.receiptNumber) + '</strong><small>' +
        formatDateNice(sale.businessDate) + ' ' + formatTime(sale.createdAt) +
        (sale.type === 'refund' ? ' · of #' + padReceipt(sale.originalReceiptNumber) : '') +
        '</small></span><strong class="num">' + amount + '</strong></button>';
    }).join('');
    return '<section class="view scroll"><div class="page"><div class="page-head"><h1>Receipts</h1><input id="history-date" type="date" value="' + esc(state.historyDate) + '"></div>' +
      '<button type="button" class="ghost" data-action="history-all">All dates</button>' +
      (rows || '<p class="empty">No receipts for this date.</p>') + '</div></section>';
  }

  function reportsHtml() {
    const date = state.reportDate || todayKey();
    const model = dayModel(date);
    const future = date > todayKey();
    const stats = [
      stat('Gross', formatRM(model.grossSen), 'report-gross'),
      stat('Discounts', formatRM(model.discountSen), 'report-discounts'),
      stat('Refunds', formatRM(model.refundSen), 'report-refunds'),
      stat('Net', formatRM(model.netSen), 'report-net'),
      stat('Cash expected', formatRM(model.cashExpectedSen), 'report-cash'),
      stat('Sales', String(model.saleCount), 'report-sales'),
      stat('Refund count', String(model.refundCount), 'report-refund-count')
    ].join('');
    let action = '';
    if (model.closedAt) action = '<button type="button" class="primary" data-action="preview-z">Print Z-report</button>';
    else if (!future && !model.tieOutSen) action = '<button type="button" class="primary" data-action="close-day">Close day</button>';
    const cats = model.categories.length
      ? model.categories.map((row) => sumRow(row.name, '', formatRM(row.netSen))).join('')
      : '<p class="help">No sales.</p>';
    const products = model.products.length
      ? model.products.map((row) => {
        const sold = row.pricingType === 'bag' ? row.soldQty + (row.soldQty === 1 ? ' bag' : ' bags') : formatGrams(row.soldQty) + ' kg';
        const refunded = row.refundQty
          ? (row.pricingType === 'bag' ? row.refundQty + (row.refundQty === 1 ? ' bag' : ' bags') : formatGrams(row.refundQty) + ' kg')
          : '';
        return sumRow(row.name, row.category + ' · Sold ' + sold + (refunded ? ' · Refund ' + refunded : ''), formatRM(row.netSen));
      }).join('')
      : '<p class="help">No sales.</p>';
    const extra = [];
    if (model.serviceSen) extra.push('+ service');
    if (model.sstSen) extra.push('+ SST');
    return '<section class="view scroll"><div class="page" data-testid="report-body"><div class="page-head"><h1>Daily summary</h1><input id="report-date" type="date" value="' + esc(date) + '"></div>' +
      (model.closedAt ? '<p class="banner" data-testid="closed-banner">Closed ' + esc(formatStamp(model.closedAt)) + '. This Z-report is locked.</p>' : '') +
      (model.tieOutSen ? '<p class="warn" data-testid="tie-out">These totals do not tie out by ' + formatRM(Math.abs(model.tieOutSen)) + '.</p>' : '') +
      '<div class="stats">' + stats + '</div><p class="formula">Net = gross − discounts ' + extra.join(' ') + ' − refunds</p>' +
      '<h2>By category</h2>' + cats + '<h2>By product</h2>' + products +
      '<div class="row-actions">' + action + '</div></div></section>';
  }

  function stat(label, value, id) {
    return '<div class="stat"><span>' + label + '</span><strong data-testid="' + id + '">' + value + '</strong></div>';
  }

  function sumRow(title, detail, amount) {
    return '<article class="sum-row"><div><strong>' + esc(title) + '</strong>' +
      (detail ? '<small>' + esc(detail) + '</small>' : '') + '</div><strong class="num">' + esc(amount) + '</strong></article>';
  }

  function printerChoice(mode, label, current) {
    return '<button type="button" class="ghost printer-choice' + (current === mode ? ' on' : '') + '" data-action="set-printer-mode" data-mode="' + mode + '">' + label + '</button>';
  }

  function settingsHtml() {
    const s = state.settings;
    const mode = s.receiptPrinter || 'label';
    return '<section class="view scroll"><div class="page"><h1>Settings</h1>' +
      '<form data-submit="save-settings">' +
      '<p class="help">The receipt name is always Kamfah Resources. Prices you type are what the customer pays. Leave SST and service charge off unless you have been told to use them.</p>' +
      '<p id="form-error" class="form-error" hidden></p>' +
      '<label class="field">Address<textarea id="shop-address" rows="3">' + esc(s.address) + '</textarea></label>' +
      '<label class="field">Phone<input id="shop-phone" type="text" value="' + esc(s.phone) + '" autocomplete="off"></label>' +
      '<label class="field">Footer line<input id="shop-footer" type="text" value="' + esc(s.footer) + '" autocomplete="off"></label>' +
      '<label class="check"><input id="sst-enabled" type="checkbox"' + (s.sstEnabled ? ' checked' : '') + '> Charge SST</label>' +
      '<label class="field">SST %<input id="sst-percent" data-decimals="2" inputmode="decimal" value="' + esc(s.sstBp ? formatBp(s.sstBp) : '') + '"' + (s.sstEnabled ? '' : ' disabled') + ' placeholder="0"></label>' +
      '<label class="check"><input id="service-enabled" type="checkbox"' + (s.serviceEnabled ? ' checked' : '') + '> Charge service</label>' +
      '<label class="field">Service charge %<input id="service-percent" data-decimals="2" inputmode="decimal" value="' + esc(s.serviceBp ? formatBp(s.serviceBp) : '') + '"' + (s.serviceEnabled ? '' : ' disabled') + ' placeholder="0"></label>' +
      '<button type="submit" class="primary" id="save-settings">Save settings</button></form>' +
      '<h2>Receipt printer</h2>' +
      '<p class="help">The green button on a receipt follows this choice. For the Phomemo label printer, share the picture and open it in Labelife.</p>' +
      '<div class="choice-list">' +
      printerChoice('label', 'Label printer 4x6 (share image)', mode) +
      printerChoice('bluetooth', '58 mm Bluetooth (Chrome only)', mode) +
      printerChoice('browser', 'Browser print', mode) +
      '</div>' +
      (mode === 'bluetooth'
        ? '<p class="help">Chrome on Android can send a 58 mm slip to a Bluetooth Low Energy printer. Classic Bluetooth printers, including the D520BT, cannot be used this way.</p>' +
          '<p id="printer-status">' + esc(printerStatusText()) + '</p>' +
          '<div class="row-actions"><button type="button" class="primary" data-action="pair-printer">Pair printer</button>' +
          '<button type="button" class="ghost" id="forget-printer" data-action="forget-printer"' + (s.printerId ? '' : ' hidden') + '>Forget printer</button>' +
          '<button type="button" class="ghost" data-action="test-print">Test page</button></div>'
        : '') +
      '<h2>Export and backup</h2>' +
      '<p class="help">Sales stay on this phone. Download a backup at least once a week and keep the file somewhere else. Restoring replaces everything on this device.</p>' +
      '<p class="help">Export products copies the list to another phone. Import updates names and prices. Sales, receipts and Z-reports are not changed.</p>' +
      '<div class="row-actions"><button type="button" class="ghost" data-action="export-product-list">Export products</button>' +
      '<button type="button" class="ghost" data-action="pick-product-import">Import products</button>' +
      '<button type="button" class="ghost" data-action="export-products">Export products (CSV)</button>' +
      '<button type="button" class="ghost" data-action="export-sales">Export sales (CSV)</button>' +
      '<button type="button" class="ghost" data-action="backup">Download backup</button>' +
      '<button type="button" class="ghost" data-action="pick-restore">Restore backup</button></div>' +
      '<input id="product-import-file" type="file" accept=".json,.csv,application/json,text/csv" hidden>' +
      '<input id="restore-file" type="file" accept="application/json,.json" hidden></div></section>';
  }

  function printerStatusText() {
    if (!navigator.bluetooth) return 'Web Bluetooth is not available in this browser.';
    if (!state.settings.printerId) return 'No printer paired.';
    return 'Paired: ' + (state.settings.printerName || 'Bluetooth printer');
  }

  function keypadHtml() {
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'];
    return '<div class="keypad">' + keys.map((key) => {
      return '<button type="button" data-action="key" data-key="' + key + '">' + (key === 'back' ? '⌫' : key) + '</button>';
    }).join('') + '<button type="button" class="key-clear" data-action="key" data-key="clear">Clear</button></div>';
  }

  function keyField(id, label, decimals, value, on) {
    const shown = value || '';
    return '<button type="button" class="key-field' + (on ? ' on' : '') + (shown ? '' : ' empty') + '" id="' + id + '" data-action="pick-key" data-keypad data-decimals="' + decimals + '" data-value="' + esc(shown) + '"><span class="lbl">' + label + '</span><strong class="val" data-key-val>' + esc(shown) + '</strong></button>';
  }

  function keyVal(el) {
    if (!el) return '';
    if (el.hasAttribute && el.hasAttribute('data-keypad') && el.tagName !== 'INPUT') return el.dataset.value || '';
    return el.value || '';
  }

  function setKeyVal(el, value, notify) {
    if (!el) return;
    if (el.tagName === 'INPUT') el.value = value;
    else {
      el.dataset.value = value;
      const show = el.querySelector('[data-key-val]');
      if (show) show.textContent = value;
      el.classList.toggle('empty', !value);
    }
    if (notify !== false) el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function openProductForm(product) {
    const title = product ? 'Edit product' : 'New product';
    const name = product ? product.name : '';
    const category = product ? product.category : '';
    const price = product ? formatPlain(product.priceSen) : '';
    const bagOn = state.formType !== 'kg';
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<form class="modal-card" data-submit="save-product" role="dialog" aria-modal="true">' +
      '<h2>' + title + '</h2><p id="form-error" class="form-error" hidden></p>' +
      '<label class="field">Name<input id="prod-name" required maxlength="80" value="' + esc(name) + '" autocomplete="off" autofocus></label>' +
      '<label class="field">Category<input id="prod-category" list="categories" maxlength="40" value="' + esc(category) + '" autocomplete="off" placeholder="Chicken feed"></label>' +
      '<div class="seg" role="group" aria-label="Pricing">' +
      '<button type="button" data-action="prod-type" data-type="bag" class="' + (bagOn ? 'on' : '') + '">Per bag/pack</button>' +
      '<button type="button" data-action="prod-type" data-type="kg" class="' + (bagOn ? '' : 'on') + '">Per kg</button></div>' +
      '<label class="field"><span id="price-label">' + (bagOn ? 'Price per bag (RM)' : 'Price per kg (RM)') + '</span>' +
      '<input id="prod-price" inputmode="decimal" value="' + esc(price) + '" autocomplete="off" placeholder="0.00"></label>' +
      '<button type="submit" class="primary" id="save-product">Save product</button>' +
      (product ? '<button type="button" class="danger" data-action="delete-product">Delete product</button>' : '') +
      '</form>'
    );
  }

  function openKg(product, line) {
    state.kgProductId = product.id;
    state.kgEditId = line ? line.id : '';
    state.kgSource = line && line.inputMode === 'rm' ? 'amount' : 'weight';
    state.keyTarget = 'kg-weight';
    const weight = line ? formatGrams(line.grams) : '';
    const amountSen = line ? (line.inputMode === 'rm' ? line.enteredSen : divRound(line.unitPriceSen * line.grams, 1000)) : 0;
    const amount = line ? formatPlain(amountSen) : '';
    const total = line ? formatGrams(line.grams) + ' kg · ' + formatRM(amountSen) : '';
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<form class="modal-card fit" data-submit="add-kg" role="dialog" aria-modal="true" data-testid="kg-dialog">' +
      '<h2>' + esc(product.name) + '</h2>' +
      '<p class="help">' + formatRM(product.priceSen) + '/kg. Type a weight or an amount.</p>' +
      '<p id="form-error" class="form-error" hidden></p>' +
      keyField('kg-weight', 'Weight (kg)', 3, weight, state.keyTarget === 'kg-weight') +
      keyField('kg-amount', 'Amount (RM)', 2, amount, state.keyTarget === 'kg-amount') +
      '<p id="kg-total" data-testid="kg-total">' + esc(total) + '</p>' +
      keypadHtml() +
      '<div class="row-actions"><button type="button" class="ghost" data-action="close-modal">Cancel</button>' +
      '<button type="submit" class="primary" id="kg-add">' + (line ? 'Update' : 'Add') + '</button></div></form>'
    );
  }

  function openDiscount(target) {
    state.discountTarget = target;
    let existing = null;
    if (target === 'cart') existing = state.cartDiscount;
    else {
      const line = state.cart.find((row) => row.id === target);
      existing = line ? line.discount : null;
    }
    state.discountMode = existing ? existing.mode : 'rm';
    const value = !existing ? '' : existing.mode === 'percent' ? formatBp(existing.bp) : formatPlain(existing.sen);
    state.keyTarget = 'disc-value';
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<form class="modal-card fit" data-submit="apply-discount" role="dialog" aria-modal="true">' +
      '<h2>' + (target === 'cart' ? 'Cart discount' : 'Line discount') + '</h2>' +
      '<p id="form-error" class="form-error" hidden></p>' +
      '<div class="seg">' +
      '<button type="button" data-action="disc-mode" data-mode="rm" class="' + (state.discountMode === 'rm' ? 'on' : '') + '">RM</button>' +
      '<button type="button" data-action="disc-mode" data-mode="percent" class="' + (state.discountMode === 'percent' ? 'on' : '') + '">%</button></div>' +
      keyField('disc-value', state.discountMode === 'percent' ? 'Percent' : 'Amount (RM)', 2, value, true) +
      keypadHtml() +
      '<div class="row-actions"><button type="button" class="ghost" data-action="clear-discount">Remove</button>' +
      '<button type="submit" class="primary" id="save-discount">Apply</button></div></form>'
    );
  }

  function openPay() {
    if (!state.cart.length || !guardToday()) return;
    const total = priceCart(state.cart, state.cartDiscount, state.settings).totalSen;
    state.keyTarget = 'cash-input';
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<form class="modal-card fit" data-submit="save-sale" role="dialog" aria-modal="true" data-testid="pay-dialog">' +
      '<h2>Cash <span class="due-inline">' + formatRM(total) + '</span></h2>' +
      '<p id="form-error" class="form-error" hidden></p>' +
      keyField('cash-input', 'Cash received', 2, '', true) +
      '<div class="quick">' +
      '<button type="button" data-action="quick-cash" data-amount="exact">Exact</button>' +
      '<button type="button" data-action="quick-cash" data-amount="1000">RM 10</button>' +
      '<button type="button" data-action="quick-cash" data-amount="2000">RM 20</button>' +
      '<button type="button" data-action="quick-cash" data-amount="5000">RM 50</button>' +
      '<button type="button" data-action="quick-cash" data-amount="10000">RM 100</button>' +
      '<button type="button" data-action="quick-cash" data-amount="clear">Clear</button></div>' +
      keypadHtml() +
      '<div id="change-due" data-testid="change-due" class="change short">Still due ' + formatRM(total) + '</div>' +
      '<button type="submit" class="primary" id="save-sale" disabled>Save sale</button></form>'
    );
  }

  function openPreview(opts) {
    state.previewBlocks = opts.blocks;
    state.previewSaleId = opts.sale ? opts.sale.id : '';
    state.previewStem = opts.stem || (opts.sale ? 'kamfah-receipt-' + padReceipt(opts.sale.receiptNumber) : 'kamfah-receipt');
    const sale = opts.sale;
    const canRefund = sale && sale.type === 'sale' && refundableLines(sale).length && !closeFor(todayKey());
    const note = sale && sale.type === 'sale' ? refundNote(sale) : '';
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<div class="modal-card preview-card" role="dialog" aria-modal="true"><div class="no-print"><h2>' + esc(opts.title) + '</h2>' + note +
      '<p id="print-error" class="form-error" hidden></p><p id="print-hint" class="help" hidden></p>' +
      printActionsHtml() +
      '<div class="row-actions">' +
      (canRefund ? '<button type="button" class="ghost" data-action="start-refund" data-id="' + esc(sale.id) + '">Refund</button>' : '') +
      '<button type="button" class="ghost" data-action="close-modal">Close</button></div></div>' +
      '<div class="preview-stage"><div class="receipt-paper" data-testid="receipt">' + blocksHtml(opts.blocks) + '</div></div></div>'
    );
  }

  function receiptPrinterMode() {
    const mode = state.settings && state.settings.receiptPrinter;
    if (mode === 'bluetooth' || mode === 'browser' || mode === 'label') return mode;
    return 'label';
  }

  function printActionsHtml() {
    const mode = receiptPrinterMode();
    const save = '<button type="button" class="' + (mode === 'label' ? 'primary' : 'ghost') + '" data-action="save-label" data-testid="save-label">Save label image</button>';
    const share = '<button type="button" class="ghost" data-action="share-label" data-testid="share-label">Share to printer</button>';
    const slip = '<button type="button" class="' + (mode === 'browser' ? 'primary' : 'ghost') + '" data-action="print-58">Print 58 mm</button>';
    const a4 = '<button type="button" class="ghost" data-action="print-a4">Print A4</button>';
    const bluetooth = mode === 'bluetooth'
      ? '<button type="button" class="primary" data-action="print-bt" data-testid="print-main">Bluetooth</button>'
      : '';
    const pair = '<div class="row-actions">' + save + share + '</div>';
    if (mode === 'label') return pair + '<div class="row-actions">' + slip + a4 + '</div>';
    if (mode === 'browser') return '<div class="row-actions">' + slip + a4 + '</div>' + pair;
    return '<div class="row-actions">' + bluetooth + '</div>' + pair + '<div class="row-actions">' + slip + a4 + '</div>';
  }

  function refundNote(sale) {
    const refunds = refundsOf(sale);
    if (!refunds.length) return '';
    const total = refunds.reduce((sum, refund) => sum + refund.totalSen, 0);
    const refs = refunds.map((refund) => '#' + padReceipt(refund.receiptNumber)).join(', ');
    return '<p class="help no-print">Refunded ' + formatRM(total) + ' on ' + esc(refs) + '.</p>';
  }

  function openRefund(saleId) {
    const sale = state.sales.find((row) => row.id === saleId);
    if (!sale || sale.type !== 'sale' || !guardToday()) return;
    const lines = refundableLines(sale);
    if (!lines.length) {
      showError('Nothing to refund', 'Every line on this sale has already been refunded.');
      return;
    }
    if (state.refundPickSale !== sale.id) {
      state.refundPick = lines.map((line) => line.id);
      state.refundPickSale = sale.id;
    }
    state.refundSaleId = sale.id;
    const checks = lines.map((line) => {
      const qty = line.pricingType === 'bag'
        ? line.qty + (line.qty === 1 ? ' bag' : ' bags')
        : formatGrams(line.qty) + ' kg' + (line.inputMode === 'rm' ? ' · RM amount' : '');
      const checked = state.refundPick.indexOf(line.id) !== -1;
      return '<label class="check-line"><input class="refund-check" type="checkbox" value="' + esc(line.id) + '"' + (checked ? ' checked' : '') + '>' +
        '<span><strong>' + esc(line.name) + '</strong><small>' + esc(qty) + '</small></span><strong>' + formatRM(line.finalSen) + '</strong></label>';
    }).join('');
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<div class="modal-card" role="dialog" aria-modal="true"><h2>Refund #' + padReceipt(sale.receiptNumber) + '</h2>' +
      '<p class="help">Choose whole lines. The amount includes discounts from the original sale.</p>' +
      '<p id="form-error" class="form-error" hidden></p>' + checks +
      '<button type="button" class="danger" id="refund-go" data-action="refund-go">Refund</button></div>'
    );
    updateRefundButton();
  }

  function blocksHtml(blocks) {
    return blocks.map((block) => {
      if (block.t === 'center') return '<div class="r-center' + (block.bold ? ' r-bold' : '') + '">' + esc(block.text) + '</div>';
      if (block.t === 'rule') return '<div class="r-rule"></div>';
      if (block.t === 'pair') return '<div class="r-pair' + (block.bold ? ' r-bold' : '') + '"><span>' + esc(block.left) + '</span><span>' + esc(block.right) + '</span></div>';
      if (block.t === 'text') return '<div>' + esc(block.text) + '</div>';
      return '';
    }).join('');
  }

  function pushHeader(blocks, header) {
    blocks.push({ t: 'center', text: SHOP, bold: true });
    String((header && header.address) || '').split('\n').forEach((line) => {
      if (line.trim()) blocks.push({ t: 'center', text: line.trim() });
    });
    if (header && header.phone && String(header.phone).trim()) blocks.push({ t: 'center', text: 'Tel ' + String(header.phone).trim() });
  }

  function saleBlocks(sale) {
    const blocks = [];
    const header = sale.header || currentHeader();
    pushHeader(blocks, header);
    blocks.push({ t: 'rule' });
    if (sale.type === 'refund') blocks.push({ t: 'center', text: 'REFUND', bold: true });
    blocks.push({ t: 'pair', left: 'Receipt', right: '#' + padReceipt(sale.receiptNumber) });
    if (sale.type === 'refund' && sale.originalReceiptNumber) blocks.push({ t: 'pair', left: 'Original', right: '#' + padReceipt(sale.originalReceiptNumber) });
    blocks.push({ t: 'pair', left: formatDateNice(sale.businessDate), right: formatTime(sale.createdAt) });
    blocks.push({ t: 'rule' });
    sale.lines.forEach((line) => {
      blocks.push({ t: 'text', text: line.name });
      const left = line.pricingType === 'bag'
        ? line.qty + ' x ' + formatPlain(line.unitPriceSen)
        : formatGrams(line.qty) + ' kg x ' + formatPlain(line.unitPriceSen);
      blocks.push({ t: 'pair', left: left, right: formatPlain(line.grossSen) });
      if (line.inputMode === 'rm') blocks.push({ t: 'text', text: 'RM amount' });
      if (line.discountSen) blocks.push({ t: 'pair', left: 'Discount', right: '-' + formatPlain(line.discountSen) });
    });
    blocks.push({ t: 'rule' });
    const gross = sale.lines.reduce((sum, line) => sum + line.grossSen, 0);
    blocks.push({ t: 'pair', left: 'Subtotal', right: formatPlain(gross) });
    const lineDisc = sale.lines.reduce((sum, line) => sum + line.discountSen, 0);
    if (lineDisc) blocks.push({ t: 'pair', left: 'Discounts', right: '-' + formatPlain(lineDisc) });
    if (sale.cartDiscountSen) {
      const label = sale.type === 'sale' && sale.cartDiscountMode === 'percent'
        ? 'Cart ' + formatBp(sale.cartDiscountValue) + '%'
        : 'Cart discount';
      blocks.push({ t: 'pair', left: label, right: '-' + formatPlain(sale.cartDiscountSen) });
    }
    if (sale.serviceSen) blocks.push({ t: 'pair', left: 'Service', right: formatPlain(sale.serviceSen) });
    if (sale.sstSen) blocks.push({ t: 'pair', left: 'SST', right: formatPlain(sale.sstSen) });
    blocks.push({ t: 'pair', left: 'TOTAL', right: (sale.type === 'refund' ? '- ' : '') + formatRM(sale.totalSen), bold: true });
    if (sale.type === 'refund') blocks.push({ t: 'pair', left: 'Cash refunded', right: formatRM(sale.totalSen) });
    else {
      blocks.push({ t: 'pair', left: 'Cash', right: formatRM(sale.cashReceivedSen) });
      blocks.push({ t: 'pair', left: 'Change', right: formatRM(sale.changeSen) });
    }
    blocks.push({ t: 'rule' });
    if (header.footer && String(header.footer).trim()) blocks.push({ t: 'center', text: String(header.footer).trim() });
    return blocks;
  }

  function zBlocks(close) {
    const blocks = [];
    pushHeader(blocks, close.header);
    blocks.push({ t: 'center', text: 'Z-REPORT', bold: true });
    blocks.push({ t: 'pair', left: 'Date', right: formatDateNice(close.businessDate) });
    blocks.push({ t: 'pair', left: 'Closed', right: formatTime(close.closedAt) });
    if (close.receiptFrom) {
      const range = close.receiptFrom === close.receiptTo
        ? '#' + padReceipt(close.receiptFrom)
        : '#' + padReceipt(close.receiptFrom) + '-' + padReceipt(close.receiptTo);
      blocks.push({ t: 'pair', left: 'Receipts', right: range });
    }
    blocks.push({ t: 'rule' });
    blocks.push({ t: 'pair', left: 'Sales', right: String(close.saleCount) });
    blocks.push({ t: 'pair', left: 'Refunds', right: String(close.refundCount) });
    blocks.push({ t: 'rule' });
    blocks.push({ t: 'pair', left: 'Gross', right: formatPlain(close.grossSen) });
    blocks.push({ t: 'pair', left: 'Discounts', right: formatPlain(close.discountSen) });
    blocks.push({ t: 'pair', left: 'Refunds', right: formatPlain(close.refundSen) });
    if (close.serviceSen) blocks.push({ t: 'pair', left: 'Service', right: formatPlain(close.serviceSen) });
    if (close.sstSen) blocks.push({ t: 'pair', left: 'SST', right: formatPlain(close.sstSen) });
    blocks.push({ t: 'pair', left: 'NET', right: formatRM(close.netSen), bold: true });
    blocks.push({ t: 'pair', left: 'Cash expected', right: formatRM(close.cashExpectedSen), bold: true });
    blocks.push({ t: 'rule' });
    blocks.push({ t: 'text', text: 'BY CATEGORY' });
    if (!close.categories.length) blocks.push({ t: 'text', text: 'No sales' });
    close.categories.forEach((row) => blocks.push({ t: 'pair', left: row.name, right: formatPlain(row.netSen) }));
    blocks.push({ t: 'rule' });
    blocks.push({ t: 'text', text: 'BY PRODUCT' });
    close.products.forEach((row) => {
      blocks.push({ t: 'text', text: row.name });
      const sold = row.pricingType === 'bag'
        ? row.soldQty + (row.soldQty === 1 ? ' bag' : ' bags')
        : formatGrams(row.soldQty) + ' kg';
      blocks.push({ t: 'pair', left: sold, right: formatPlain(row.netSen) });
      if (row.refundQty) {
        const refunded = row.pricingType === 'bag'
          ? row.refundQty + (row.refundQty === 1 ? ' bag' : ' bags')
          : formatGrams(row.refundQty) + ' kg';
        blocks.push({ t: 'text', text: 'refund ' + refunded });
      }
    });
    blocks.push({ t: 'rule' });
    if (close.header && close.header.footer) blocks.push({ t: 'center', text: close.header.footer });
    blocks.push({ t: 'center', text: 'End of day' });
    return blocks;
  }

  function wrap(text, width) {
    const words = String(text).split(/\s+/).filter(Boolean);
    if (!words.length) return [''];
    const lines = [];
    let cur = '';
    words.forEach((word) => {
      if (word.length > width) {
        if (cur) { lines.push(cur); cur = ''; }
        for (let i = 0; i < word.length; i += width) lines.push(word.slice(i, i + width));
        return;
      }
      if (!cur) cur = word;
      else if (cur.length + 1 + word.length <= width) cur += ' ' + word;
      else { lines.push(cur); cur = word; }
    });
    if (cur) lines.push(cur);
    return lines;
  }

  function pairLine(left, right, width) {
    const size = width || WIDTH;
    let l = String(left);
    let r = String(right);
    if (r.length >= size) r = r.slice(0, size);
    if (l.length + 1 + r.length <= size) return l + ' '.repeat(size - l.length - r.length) + r;
    const lines = wrap(l, Math.max(1, size - r.length - 1));
    const last = lines.pop() || '';
    if (last.length + 1 + r.length <= size) lines.push(last + ' '.repeat(size - last.length - r.length) + r);
    else {
      lines.push(last);
      lines.push(' '.repeat(size - r.length) + r);
    }
    return lines.join('\n');
  }

  function encodeText(str) {
    const out = [];
    for (const ch of String(str)) {
      const code = ch.codePointAt(0);
      out.push(code >= 32 && code <= 255 ? code : 63);
    }
    return out;
  }

  function escposEncode(blocks) {
    const parts = [[0x1b, 0x40], [0x1b, 0x4d, 0x00], [0x1b, 0x61, 0x00]];
    const pushText = (line) => parts.push(encodeText(line).concat([0x0a]));
    blocks.forEach((block) => {
      if (block.t === 'center') {
        parts.push([0x1b, 0x61, 0x01]);
        if (block.bold) parts.push([0x1b, 0x45, 0x01]);
        wrap(block.text, WIDTH).forEach((line) => {
          const pad = Math.max(0, Math.floor((WIDTH - line.length) / 2));
          pushText(' '.repeat(pad) + line);
        });
        if (block.bold) parts.push([0x1b, 0x45, 0x00]);
        parts.push([0x1b, 0x61, 0x00]);
      } else if (block.t === 'rule') pushText('-'.repeat(WIDTH));
      else if (block.t === 'pair') {
        if (block.bold) parts.push([0x1b, 0x45, 0x01]);
        pairLine(block.left, block.right).split('\n').forEach(pushText);
        if (block.bold) parts.push([0x1b, 0x45, 0x00]);
      } else if (block.t === 'text') wrap(block.text, WIDTH).forEach(pushText);
    });
    parts.push([0x1b, 0x64, 0x04]);
    parts.push([0x1d, 0x56, 0x42, 0x00]);
    const lists = parts.map((part) => Array.from(part));
    const out = new Uint8Array(lists.reduce((sum, list) => sum + list.length, 0));
    let offset = 0;
    lists.forEach((list) => { out.set(list, offset); offset += list.length; });
    return out;
  }

  async function findWritable(server) {
    const services = [];
    try {
      services.push(...await server.getPrimaryServices());
    } catch (err) {
      for (const uuid of BLE_SERVICES) {
        try { services.push(await server.getPrimaryService(uuid)); } catch (e) { /* try the next known service */ }
      }
      if (!services.length) throw err;
    }
    let fallback = null;
    for (const service of services) {
      let chars = [];
      try { chars = await service.getCharacteristics(); } catch (e) { continue; }
      for (const characteristic of chars) {
        if (characteristic.properties.writeWithoutResponse) return characteristic;
        if (characteristic.properties.write && !fallback) fallback = characteristic;
      }
    }
    if (fallback) return fallback;
    const error = new Error('NO_CHAR');
    throw error;
  }

  async function writeChunks(characteristic, data) {
    const without = characteristic.properties.writeWithoutResponse;
    let size = without ? 180 : 20;
    const write = (slice) => without ? characteristic.writeValueWithoutResponse(slice) : characteristic.writeValue(slice);
    for (let i = 0; i < data.length;) {
      try {
        await write(data.slice(i, i + size));
        i += size;
        await delay(size > 20 ? 20 : 40);
      } catch (err) {
        if (size > 20) { size = 20; continue; }
        throw err;
      }
    }
  }

  async function bluetoothPrint(blocks) {
    if (!navigator.bluetooth) {
      throw new Error('This browser has no Web Bluetooth. Use Chrome on Android, or tap Print 58 mm.');
    }
    if (!state.settings.printerId) {
      throw new Error('No printer paired yet. Pair it once in Settings, then print again.');
    }
    if (!navigator.bluetooth.getDevices) {
      throw new Error('This browser cannot reconnect a saved printer. Pair it again from Settings in Chrome, or tap Print 58 mm.');
    }
    let devices = [];
    try { devices = await navigator.bluetooth.getDevices(); }
    catch (err) { throw new Error('Could not look up the paired printer. ' + (err.message || '')); }
    const device = devices.find((item) => item.id === state.settings.printerId);
    if (!device) throw new Error('The paired printer is not available. Turn it on and keep it close, then pair it again in Settings.');
    if (!device.gatt) throw new Error('This browser cannot open a connection to the printer. Use Print 58 mm.');
    let server;
    try { server = await device.gatt.connect(); }
    catch (err) { throw new Error('Could not connect to the printer. Check it is on and in range. ' + (err.message || '')); }
    let characteristic;
    try { characteristic = await findWritable(server); }
    catch (err) {
      try { server.disconnect(); } catch (e) { /* already closed */ }
      if (err && err.message === 'NO_CHAR') {
        throw new Error('This printer has no writable Bluetooth characteristic. It may be a classic Bluetooth printer, which Chrome cannot use. Use Print 58 mm instead.');
      }
      throw new Error('Connected, but the printer services could not be read. Use Print 58 mm. ' + (err.message || ''));
    }
    try { await writeChunks(characteristic, escposEncode(blocks)); }
    catch (err) { throw new Error('Printing failed while sending the receipt. ' + (err.message || '')); }
  }

  const LABEL_W = 812;
  const LABEL_H = 1218;
  const LABEL_MARGIN = 32;

  function labelFont(size, bold) {
    return (bold ? '700 ' : '400 ') + size + 'px sans-serif';
  }

  function wrapMeasured(ctx, text, maxWidth) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    if (!words.length) return [''];
    const lines = [];
    let cur = '';
    words.forEach((word) => {
      if (ctx.measureText(word).width > maxWidth) {
        if (cur) { lines.push(cur); cur = ''; }
        let piece = '';
        for (let i = 0; i < word.length; i++) {
          const next = piece + word.charAt(i);
          if (ctx.measureText(next).width <= maxWidth) piece = next;
          else {
            if (piece) lines.push(piece);
            piece = word.charAt(i);
          }
        }
        cur = piece;
        return;
      }
      const trial = cur ? cur + ' ' + word : word;
      if (ctx.measureText(trial).width <= maxWidth) cur = trial;
      else {
        if (cur) lines.push(cur);
        cur = word;
      }
    });
    if (cur) lines.push(cur);
    return lines;
  }

  function labelCanvas() {
    const canvas = document.createElement('canvas');
    canvas.width = LABEL_W;
    canvas.height = LABEL_H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, LABEL_W, LABEL_H);
    ctx.fillStyle = '#000000';
    ctx.textBaseline = 'top';
    return { canvas: canvas, ctx: ctx };
  }

  function layoutLabel(blocks) {
    const ctx = labelCanvas().ctx;
    const width = LABEL_W - LABEL_MARGIN * 2;
    const items = [];
    (blocks || []).forEach((block) => {
      if (block.t === 'rule') {
        items.push({
          h: 18,
          draw(c, x, y, w) {
            c.fillStyle = '#000000';
            c.fillRect(x, y + 8, w, 2);
          }
        });
        return;
      }
      if (block.t === 'center') {
        const size = block.bold ? 48 : 32;
        ctx.font = labelFont(size, block.bold);
        const lines = wrapMeasured(ctx, block.text, width);
        const step = size + 10;
        items.push({
          h: lines.length * step,
          draw(c, x, y, w) {
            c.fillStyle = '#000000';
            c.font = labelFont(size, block.bold);
            c.textAlign = 'center';
            c.textBaseline = 'top';
            lines.forEach((line, i) => c.fillText(line, Math.round(x + w / 2), y + i * step));
          }
        });
        return;
      }
      if (block.t === 'pair') {
        const size = block.bold ? 42 : 32;
        ctx.font = labelFont(size, block.bold);
        const right = String(block.right);
        const rightW = ctx.measureText(right).width;
        const leftLines = wrapMeasured(ctx, String(block.left), Math.max(80, width - rightW - 24));
        const step = size + 10;
        items.push({
          h: leftLines.length * step,
          draw(c, x, y, w) {
            c.fillStyle = '#000000';
            c.font = labelFont(size, block.bold);
            c.textBaseline = 'top';
            c.textAlign = 'left';
            leftLines.forEach((line, i) => c.fillText(line, x, y + i * step));
            c.textAlign = 'right';
            c.fillText(right, x + w, y + (leftLines.length - 1) * step);
          }
        });
        return;
      }
      if (block.t === 'text') {
        const size = 32;
        ctx.font = labelFont(size, false);
        const lines = wrapMeasured(ctx, block.text, width);
        const step = size + 10;
        items.push({
          h: lines.length * step,
          draw(c, x, y, w) {
            c.fillStyle = '#000000';
            c.font = labelFont(size, false);
            c.textAlign = 'left';
            c.textBaseline = 'top';
            lines.forEach((line, i) => c.fillText(line, x, y + i * step));
          }
        });
      }
    });
    return items;
  }

  function packLabel(items, maxH) {
    const pages = [];
    let page = [];
    let used = 0;
    items.forEach((item) => {
      if (page.length && used + item.h > maxH) {
        pages.push(page);
        page = [];
        used = 0;
      }
      page.push(item);
      used += item.h;
    });
    if (page.length) pages.push(page);
    if (!pages.length) pages.push([]);
    return pages;
  }

  function renderLabelCanvases(blocks) {
    const items = layoutLabel(blocks);
    const inner = LABEL_H - LABEL_MARGIN * 2;
    let pages = packLabel(items, inner);
    if (pages.length > 1) pages = packLabel(items, inner - 44);
    const width = LABEL_W - LABEL_MARGIN * 2;
    return pages.map((page, index) => {
      const made = labelCanvas();
      let y = LABEL_MARGIN;
      page.forEach((item) => {
        item.draw(made.ctx, LABEL_MARGIN, y, width);
        y += item.h;
      });
      if (pages.length > 1) {
        made.ctx.fillStyle = '#000000';
        made.ctx.font = labelFont(28, false);
        made.ctx.textAlign = 'center';
        made.ctx.textBaseline = 'top';
        made.ctx.fillText('Page ' + (index + 1) + ' / ' + pages.length, LABEL_W / 2, LABEL_H - LABEL_MARGIN - 28);
      }
      return made.canvas;
    });
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not make the label image.'));
      }, 'image/png');
    });
  }

  function labelFileName(stem, index, count) {
    if (count < 2 || index === 0) return stem + '.png';
    return stem + '-p' + (index + 1) + '.png';
  }

  const LABEL_SAVE_HINT = 'Saved to Downloads. Open Labelife, choose picture/photo print, pick this image, label size 100x150 mm.';

  async function labelImageFiles() {
    const canvases = renderLabelCanvases(state.previewBlocks || []);
    const stem = state.previewStem || 'kamfah-receipt';
    const files = [];
    for (let i = 0; i < canvases.length; i++) {
      const blob = await canvasToBlob(canvases[i]);
      files.push(new File([blob], labelFileName(stem, i, canvases.length), { type: 'image/png' }));
    }
    return files;
  }

  function showLabelHint(text) {
    const hint = document.getElementById('print-hint');
    if (!hint) return;
    hint.hidden = false;
    hint.textContent = text;
  }

  async function onSaveLabel() {
    const box = document.getElementById('print-error');
    if (box) box.hidden = true;
    const files = await labelImageFiles();
    files.forEach((file) => download(file.name, file, 'image/png'));
    showLabelHint(LABEL_SAVE_HINT);
  }

  async function onShareLabel() {
    const hint = document.getElementById('print-hint');
    const box = document.getElementById('print-error');
    if (box) box.hidden = true;
    if (hint) hint.hidden = true;
    const files = await labelImageFiles();
    const stem = state.previewStem || 'kamfah-receipt';
    if (navigator.canShare && navigator.canShare({ files: files })) {
      try {
        await navigator.share({ files: files, title: stem });
        if (hint) hint.hidden = true;
        toast('Choose Labelife to print.');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    files.forEach((file) => download(file.name, file, 'image/png'));
    showLabelHint(LABEL_SAVE_HINT);
  }

  function printViaBrowser(mode) {
    document.body.dataset.print = mode === 'a4' ? 'a4' : '58';
    const clear = () => {
      document.body.dataset.print = '';
      window.removeEventListener('afterprint', clear);
    };
    window.addEventListener('afterprint', clear);
    window.print();
  }

  function csvCell(value) {
    let s = String(value == null ? '' : value);
    if (/^[=+@]/.test(s) || /^-(?!\d)/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCsv(rows) {
    return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function download(filename, content, type) {
    const blob = new Blob([content], { type: type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function productsCsv() {
    const rows = [['name', 'category', 'pricing', 'price_rm', 'id']];
    sortedProducts().forEach((product) => {
      rows.push([product.name, product.category, product.pricingType === 'bag' ? 'per bag' : 'per kg', formatPlain(product.priceSen), product.id]);
    });
    return toCsv(rows);
  }

  function productsFileObject() {
    return {
      app: 'kamfah-pos',
      kind: 'products',
      version: 1,
      exportedAt: new Date().toISOString(),
      products: sortedProducts().map((product) => ({
        id: product.id,
        name: product.name,
        category: product.category,
        pricingType: product.pricingType,
        priceSen: product.priceSen
      }))
    };
  }

  function parseCsvTable(text) {
    const src = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { cell += '"'; i += 1; }
          else quoted = false;
        } else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((line) => line.some((value) => String(value).trim()));
  }

  function normalizeProduct(raw, index) {
    const name = clip(raw.name, 80);
    const category = clip(raw.category, 40);
    const pricing = String(raw.pricingType || raw.pricing || '').trim().toLowerCase();
    const pricingType = pricing === 'bag' || pricing === 'per bag' || pricing === 'per bag/pack' ? 'bag'
      : pricing === 'kg' || pricing === 'per kg' ? 'kg' : '';
    let priceSen = null;
    if (raw.priceSen != null && raw.priceSen !== '' && Number.isFinite(Number(raw.priceSen))) priceSen = Math.round(Number(raw.priceSen));
    else if (raw.price_rm != null && raw.price_rm !== '') priceSen = parseMoneyToSen(String(raw.price_rm).trim());
    else if (raw.price != null && raw.price !== '') priceSen = parseMoneyToSen(String(raw.price).trim());
    if (!name || !category || !pricingType || priceSen == null || priceSen <= 0 || priceSen > 100000000) {
      return { error: 'Row ' + (index + 1) + ' needs a name, category, bag or kg price, and a price above zero.' };
    }
    return { id: raw.id ? String(raw.id).trim() : '', name: name, category: category, pricingType: pricingType, priceSen: priceSen };
  }

  function readProductFile(text) {
    const body = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!body) return { error: 'That file is empty.' };
    let rows = null;
    if (body[0] === '{' || body[0] === '[') {
      let data;
      try { data = JSON.parse(body); }
      catch (err) { return { error: 'That file is not valid JSON.' }; }
      rows = Array.isArray(data) ? data : data && data.products;
      if (!Array.isArray(rows)) return { error: 'This file has no product list.' };
    } else {
      const table = parseCsvTable(body);
      if (!table.length) return { error: 'This CSV has no rows.' };
      const header = table[0].map((value) => String(value).trim().toLowerCase());
      const need = ['name', 'category', 'pricing', 'price_rm'];
      if (need.some((key) => header.indexOf(key) === -1)) return { error: 'This CSV needs name, category, pricing, and price_rm columns.' };
      rows = table.slice(1).map((line) => {
        const raw = {};
        header.forEach((key, i) => { raw[key] = line[i] == null ? '' : line[i]; });
        return raw;
      });
    }
    const products = [];
    const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      const item = normalizeProduct(rows[i], i);
      if (item.error) return { error: item.error };
      if (item.id) {
        if (seen.has(item.id)) return { error: 'This file lists the same product more than once.' };
        seen.add(item.id);
      }
      products.push(item);
    }
    if (!products.length) return { error: 'This file has no products.' };
    return { products: products };
  }

  function planProductImport(products) {
    const byId = new Map(state.products.map((product) => [product.id, product]));
    const used = new Set();
    const added = [];
    const updated = [];
    const unchanged = [];
    products.forEach((item) => {
      let local = item.id ? byId.get(item.id) : null;
      if (local && used.has(local.id)) local = null;
      if (!local && !item.id) {
        const matches = state.products.filter((product) => !used.has(product.id) && product.name === item.name && product.category === item.category && product.pricingType === item.pricingType);
        if (matches.length === 1) local = matches[0];
      }
      if (!local) {
        added.push({ id: item.id || uid(), name: item.name, category: item.category, pricingType: item.pricingType, priceSen: item.priceSen });
        return;
      }
      used.add(local.id);
      const same = local.name === item.name && local.category === item.category && local.pricingType === item.pricingType && local.priceSen === item.priceSen;
      const next = { id: local.id, name: item.name, category: item.category, pricingType: item.pricingType, priceSen: item.priceSen };
      if (same) unchanged.push(next);
      else updated.push(next);
    });
    const removed = state.products.filter((product) => !used.has(product.id));
    return { added: added, updated: updated, unchanged: unchanged, removed: removed };
  }

  function writeProductChanges(puts, deleteIds) {
    return openDatabase().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction('products', 'readwrite');
      const store = tx.objectStore('products');
      deleteIds.forEach((id) => store.delete(id));
      puts.forEach((product) => store.put(product));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }));
  }

  function openImportPreview(plan) {
    state.importPlan = plan;
    const lines = []
      .concat(plan.added.map((product) => 'New · ' + product.name + ' · ' + formatRM(product.priceSen)))
      .concat(plan.updated.map((product) => 'Update · ' + product.name + ' · ' + formatRM(product.priceSen)))
      .slice(0, 8);
    const list = lines.length ? '<ul class="plain">' + lines.map((line) => '<li>' + esc(line) + '</li>').join('') + '</ul>' : '';
    openModal(
      '<button class="backdrop" type="button" data-action="close-modal" aria-label="Close"></button>' +
      '<div class="modal-card" role="dialog" aria-modal="true" data-testid="import-preview">' +
      '<h2>Import products</h2>' +
      '<p class="due" data-testid="import-summary"><strong>' + plan.added.length + ' new, ' + plan.updated.length + ' updated, ' + plan.unchanged.length + ' unchanged</strong></p>' +
      list +
      '<p class="help">Sales, receipts and Z-reports on this device stay as they are.' +
      (plan.removed.length ? ' Replace all also removes ' + plan.removed.length + ' products that are not in this file.' : '') + '</p>' +
      '<button type="button" class="primary" data-action="apply-product-import" data-mode="merge">Add and update</button>' +
      '<button type="button" class="danger" data-action="apply-product-import" data-mode="replace">Replace all products</button>' +
      '<button type="button" class="ghost" data-action="close-modal">Cancel</button></div>'
    );
  }

  async function shareOrDownload(filename, content, type) {
    const blob = new Blob([content], { type: type });
    const file = new File([blob], filename, { type: type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        toast('Products file shared');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    download(filename, content, type);
  }

  async function exportProductList() {
    await shareOrDownload('kamfah-products-' + todayKey() + '.json', JSON.stringify(productsFileObject(), null, 2), 'application/json');
  }

  async function onProductImportFile(file) {
    if (!file) return;
    let parsed;
    try { parsed = readProductFile(await file.text()); }
    catch (err) { showError('Cannot import', 'That file could not be read.'); return; }
    if (parsed.error) { showError('Cannot import', parsed.error); return; }
    openImportPreview(planProductImport(parsed.products));
  }

  async function applyProductImport(btn) {
    const plan = state.importPlan;
    if (!plan) return;
    const replace = btn.dataset.mode === 'replace';
    if (replace) {
      const ok = await askConfirm({
        title: 'Replace all products?',
        body: plan.removed.length + ' products that are not in this file will be removed. Sales, receipts and Z-reports stay.',
        confirmLabel: 'Replace products',
        danger: true
      });
      if (!ok) { openImportPreview(plan); return; }
    }
    const now = new Date().toISOString();
    const puts = [];
    plan.added.forEach((item) => puts.push({ id: item.id, name: item.name, category: item.category, pricingType: item.pricingType, priceSen: item.priceSen, createdAt: now }));
    plan.updated.forEach((item) => {
      const local = state.products.find((product) => product.id === item.id) || {};
      if (local.pricingType && local.pricingType !== item.pricingType) {
        state.cart = state.cart.filter((line) => line.productId !== item.id);
      }
      puts.push({ id: item.id, name: item.name, category: item.category, pricingType: item.pricingType, priceSen: item.priceSen, createdAt: local.createdAt || now });
    });
    const deleteIds = replace ? plan.removed.map((product) => product.id) : [];
    await writeProductChanges(puts, deleteIds);
    const byId = new Map(state.products.map((product) => [product.id, product]));
    deleteIds.forEach((id) => byId.delete(id));
    puts.forEach((product) => byId.set(product.id, product));
    state.products = [...byId.values()];
    if (replace) {
      const keep = new Set(state.products.map((product) => product.id));
      state.cart = state.cart.filter((line) => keep.has(line.productId));
    }
    state.importPlan = null;
    closeModal();
    render();
    toast(replace ? 'Products replaced' : 'Products imported');
  }

  function salesCsv() {
    const rows = [['receipt_no', 'date', 'time', 'business_date', 'type', 'original_receipt', 'product', 'category', 'pricing', 'quantity', 'unit', 'unit_price_rm', 'gross_rm', 'line_discount_rm', 'cart_discount_rm', 'line_total_rm', 'sale_total_rm', 'cash_received_rm', 'change_rm']];
    state.sales.slice().sort((a, b) => a.receiptNumber - b.receiptNumber).forEach((sale) => {
      const sign = sale.type === 'refund' ? -1 : 1;
      sale.lines.forEach((line) => {
        const qty = line.pricingType === 'bag' ? String(sign * line.qty) : (sign < 0 ? '-' : '') + formatGrams(line.qty);
        rows.push([
          sale.receiptNumber, formatDateNice(sale.businessDate), formatTime(sale.createdAt), sale.businessDate, sale.type,
          sale.originalReceiptNumber || '', line.name, line.category, line.pricingType === 'bag' ? 'per bag' : 'per kg',
          qty, line.pricingType === 'bag' ? 'bag' : 'kg', formatPlain(line.unitPriceSen), formatPlain(sign * line.grossSen),
          formatPlain(sign * line.discountSen), formatPlain(sign * line.cartShareSen), formatPlain(sign * line.finalSen),
          formatPlain(sign * sale.totalSen), formatPlain(sale.cashReceivedSen || 0), formatPlain(sale.changeSen || 0)
        ]);
      });
    });
    return toCsv(rows);
  }

  function backupObject() {
    return {
      app: 'kamfah-pos',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: Object.assign({}, state.settings),
      products: state.products,
      sales: state.sales,
      dayCloses: state.closes
    };
  }

  function validateBackup(data) {
    if (!data || data.app !== 'kamfah-pos' || data.version !== 1) return 'This file is not a Kamfah backup.';
    if (!Array.isArray(data.products) || !Array.isArray(data.sales) || !data.settings) return 'This backup is missing products, sales, or settings.';
    if (data.dayCloses && !Array.isArray(data.dayCloses)) return 'This backup has a bad Z-report list.';
    return '';
  }

  function refreshPrinterStatus() {
    const el = document.getElementById('printer-status');
    if (el) el.textContent = printerStatusText();
    const forget = document.getElementById('forget-printer');
    if (forget) forget.hidden = !state.settings.printerId;
  }

  function onKgInput(e) {
    const product = state.products.find((row) => row.id === state.kgProductId);
    const weight = document.getElementById('kg-weight');
    const amount = document.getElementById('kg-amount');
    const total = document.getElementById('kg-total');
    if (!product || !weight || !amount || !total) return;
    if (e.target.id === 'kg-weight') state.kgSource = 'weight';
    if (e.target.id === 'kg-amount') state.kgSource = 'amount';
    if (e.target === weight) {
      const grams = parseKgToGrams(keyVal(weight).trim());
      if (grams == null) {
        if (!keyVal(weight).trim()) setKeyVal(amount, '', false);
        total.textContent = '';
        return;
      }
      const sen = divRound(product.priceSen * grams, 1000);
      setKeyVal(amount, formatPlain(sen), false);
      total.textContent = grams > 0 && sen > 0 ? formatGrams(grams) + ' kg · ' + formatRM(sen) : '';
    } else if (e.target === amount) {
      const sen = parseMoneyToSen(keyVal(amount).trim());
      if (sen == null) {
        if (!keyVal(amount).trim()) setKeyVal(weight, '', false);
        total.textContent = '';
        return;
      }
      const grams = divRound(sen * 1000, product.priceSen);
      setKeyVal(weight, formatGrams(grams), false);
      total.textContent = grams > 0 && sen > 0 ? formatGrams(grams) + ' kg · ' + formatRM(sen) : '';
    }
  }

  function kgPreview(priceSen) {
    const weight = document.getElementById('kg-weight');
    const amount = document.getElementById('kg-amount');
    if (!weight || !amount) return null;
    if (state.kgSource === 'amount') {
      const sen = parseMoneyToSen(keyVal(amount).trim());
      if (sen == null) return null;
      return { grams: divRound(sen * 1000, priceSen), sen: sen, mode: 'rm' };
    }
    const grams = parseKgToGrams(keyVal(weight).trim());
    if (grams == null) return null;
    return { grams: grams, sen: divRound(priceSen * grams, 1000), mode: 'kg' };
  }

  function refreshPay() {
    const box = document.getElementById('change-due');
    const btn = document.getElementById('save-sale');
    const input = document.getElementById('cash-input');
    if (!box || !btn || !input) return;
    const total = priceCart(state.cart, state.cartDiscount, state.settings).totalSen;
    const raw = keyVal(input).trim();
    if (raw && parseMoneyToSen(raw) == null) {
      box.className = 'change short';
      box.textContent = 'Use ringgit and up to 2 decimals, such as 200 or 200.00';
      btn.disabled = true;
      return;
    }
    const cash = raw ? parseMoneyToSen(raw) : 0;
    const diff = cash - total;
    if (diff >= 0) {
      box.className = 'change ok';
      box.textContent = 'Change ' + formatRM(diff);
      btn.disabled = false;
    } else {
      box.className = 'change short';
      box.textContent = 'Still due ' + formatRM(-diff);
      btn.disabled = true;
    }
  }

  function selectedRefundLines(sale) {
    const ids = [...document.querySelectorAll('.refund-check:checked')].map((el) => el.value);
    return sale.lines.filter((line) => ids.indexOf(line.id) !== -1);
  }

  function updateRefundButton() {
    const original = state.sales.find((sale) => sale.id === state.refundSaleId);
    const btn = document.getElementById('refund-go');
    if (!original || !btn) return;
    const lines = selectedRefundLines(original);
    state.refundPick = lines.map((line) => line.id);
    if (!lines.length) {
      btn.disabled = true;
      btn.textContent = 'Refund';
      return;
    }
    const money = computeRefundMoney(original, lines, refundsOf(original));
    btn.disabled = false;
    btn.textContent = 'Refund ' + formatRM(money.totalSen);
  }

  function addBag(product) {
    const existing = state.cart.find((line) => line.productId === product.id && line.pricingType === 'bag');
    if (existing) {
      if (existing.qty >= 999) return toast('Quantity is too large.');
      existing.qty += 1;
    } else {
      state.cart.push({
        id: uid(), productId: product.id, name: product.name, category: product.category,
        pricingType: 'bag', unitPriceSen: product.priceSen, qty: 1, grams: 0, enteredSen: 0,
        inputMode: 'qty', discount: null
      });
    }
    render();
  }

  async function saveProduct() {
    const name = clip(document.getElementById('prod-name').value, 80);
    const category = clip(document.getElementById('prod-category').value, 40);
    const price = parseMoneyToSen(document.getElementById('prod-price').value.trim());
    if (!name) return setFormError('Enter a product name.');
    if (!category) return setFormError('Enter a category, for example Chicken feed.');
    if (price == null || price <= 0) return setFormError('Enter a price above zero, such as 85 or 4.50.');
    if (state.editingProductId) {
      const product = state.products.find((row) => row.id === state.editingProductId);
      if (!product) return setFormError('That product is no longer on this device.');
      const typeChanged = product.pricingType !== state.formType;
      const inCart = state.cart.some((line) => line.productId === product.id && line.unitPriceSen !== price);
      const next = Object.assign({}, product, { name: name, category: category, pricingType: state.formType, priceSen: price });
      await putRecord('products', next);
      Object.assign(product, next);
      if (typeChanged) state.cart = state.cart.filter((line) => line.productId !== product.id);
      closeModal();
      render();
      toast(inCart ? 'Saved. Items already in the cart keep the previous price.' : 'Product saved');
      return;
    }
    const product = { id: uid(), name: name, category: category, pricingType: state.formType, priceSen: price, createdAt: new Date().toISOString() };
    await putRecord('products', product);
    state.products.push(product);
    closeModal();
    render();
    toast('Product saved');
  }

  async function deleteProduct() {
    const product = state.products.find((row) => row.id === state.editingProductId);
    if (!product) return;
    const ok = await askConfirm({
      title: 'Delete ' + product.name + '?',
      body: 'Past sales stay as they are. The product is removed from the register.',
      confirmLabel: 'Delete product',
      danger: true
    });
    if (!ok) {
      openProductForm(product);
      return;
    }
    await deleteRecord('products', product.id);
    state.products = state.products.filter((row) => row.id !== product.id);
    state.cart = state.cart.filter((line) => line.productId !== product.id);
    render();
    toast('Product deleted');
  }

  function addKgLine() {
    const product = state.products.find((row) => row.id === state.kgProductId);
    if (!product) return setFormError('That product is no longer on this device.');
    const preview = kgPreview(product.priceSen);
    if (!preview || preview.grams <= 0 || preview.sen <= 0) return setFormError('Enter a weight or an amount above zero.');
    const line = {
      id: state.kgEditId || uid(),
      productId: product.id,
      name: product.name,
      category: product.category,
      pricingType: 'kg',
      unitPriceSen: product.priceSen,
      qty: 0,
      grams: preview.grams,
      enteredSen: preview.sen,
      inputMode: preview.mode,
      discount: null
    };
    if (state.kgEditId) {
      const index = state.cart.findIndex((row) => row.id === state.kgEditId);
      if (index >= 0) {
        line.discount = state.cart[index].discount;
        state.cart[index] = line;
      } else state.cart.push(line);
    } else state.cart.push(line);
    closeModal();
    render();
  }

  function applyDiscount() {
    const raw = keyVal(document.getElementById('disc-value')).trim();
    let discount = null;
    if (raw && raw !== '0' && raw !== '0.00') {
      if (state.discountMode === 'percent') {
        const bp = parsePercentToBp(raw);
        if (bp == null) return setFormError('Enter a percent from 0 to 100.');
        if (bp > 0) discount = { mode: 'percent', bp: bp };
      } else {
        const sen = parseMoneyToSen(raw);
        if (sen == null || sen < 0) return setFormError('Enter a ringgit amount.');
        if (sen > 0) discount = { mode: 'rm', sen: sen };
      }
    }
    if (discount && discount.mode === 'rm' && state.discountTarget !== 'cart') {
      const line = state.cart.find((row) => row.id === state.discountTarget);
      if (line && discount.sen > lineGross(line)) return setFormError('Discount is larger than this line.');
    }
    if (discount && discount.mode === 'rm' && state.discountTarget === 'cart') {
      const subtotal = priceCart(state.cart, null, state.settings).subtotalSen;
      if (discount.sen > subtotal) return setFormError('Discount is larger than the total.');
    }
    if (state.discountTarget === 'cart') state.cartDiscount = discount;
    else {
      const line = state.cart.find((row) => row.id === state.discountTarget);
      if (line) line.discount = discount;
    }
    closeModal();
    render();
  }

  function buildSale(receiptNumber, businessDate) {
    const priced = priceCart(state.cart, state.cartDiscount, state.settings);
    const cash = parseMoneyToSen(keyVal(document.getElementById('cash-input')).trim() || '0');
    if (cash == null || cash < priced.totalSen) throw new Error('Cash received is less than the total.');
    return {
      id: uid(),
      receiptNumber: receiptNumber,
      type: 'sale',
      originalSaleId: null,
      originalReceiptNumber: null,
      createdAt: new Date().toISOString(),
      businessDate: businessDate,
      header: currentHeader(),
      lines: priced.lines.map(snapshotLine),
      subtotalSen: priced.subtotalSen,
      cartDiscountSen: priced.cartSen,
      cartDiscountMode: state.cartDiscount ? state.cartDiscount.mode : null,
      cartDiscountValue: state.cartDiscount ? (state.cartDiscount.mode === 'percent' ? state.cartDiscount.bp : state.cartDiscount.sen) : 0,
      sstSen: priced.sstSen,
      sstBp: state.settings.sstEnabled ? state.settings.sstBp : 0,
      serviceSen: priced.serviceSen,
      serviceBp: state.settings.serviceEnabled ? state.settings.serviceBp : 0,
      totalSen: priced.totalSen,
      cashReceivedSen: cash,
      changeSen: cash - priced.totalSen,
      dayCloseId: null
    };
  }

  async function saveSale() {
    if (state.saving) return;
    if (!state.cart.length) return setFormError('The cart is empty.');
    if (!guardToday()) return;
    const raw = keyVal(document.getElementById('cash-input')).trim();
    const cash = parseMoneyToSen(raw || '0');
    const total = priceCart(state.cart, state.cartDiscount, state.settings).totalSen;
    if (raw && cash == null) return setFormError('Enter cash as ringgit and cents, such as 200 or 200.00.');
    if (cash == null || cash < total) return setFormError('Cash received is less than the total.');
    state.saving = true;
    const btn = document.getElementById('save-sale');
    if (btn) btn.disabled = true;
    try {
      const sale = await commitNewDocument(buildSale);
      state.cart = [];
      state.cartDiscount = null;
      state.sales.push(sale);
      state.settings.nextReceipt = sale.receiptNumber + 1;
      closeModal();
      render();
      toast('Saved receipt #' + padReceipt(sale.receiptNumber));
      openPreview({ title: 'Receipt #' + padReceipt(sale.receiptNumber), blocks: saleBlocks(sale), sale: sale });
    } catch (err) {
      if (btn) btn.disabled = false;
      setFormError(err.message || 'The sale was not saved.');
    } finally {
      state.saving = false;
    }
  }

  async function refundGo() {
    const original = state.sales.find((sale) => sale.id === state.refundSaleId);
    if (!original) return;
    const lines = selectedRefundLines(original);
    if (!lines.length) return setFormError('Choose at least one line.');
    if (!guardToday()) return;
    const money = computeRefundMoney(original, lines, refundsOf(original));
    const picked = lines.map((line) => line);
    const ok = await askConfirm({
      title: 'Refund ' + formatRM(money.totalSen) + '?',
      body: 'This pays cash back and writes a refund receipt linked to #' + padReceipt(original.receiptNumber) + '.',
      confirmLabel: 'Refund ' + formatRM(money.totalSen),
      danger: true
    });
    if (!ok) {
      openRefund(original.id);
      return;
    }
    const sale = await commitNewDocument((receiptNumber, businessDate) => ({
      id: uid(),
      receiptNumber: receiptNumber,
      type: 'refund',
      originalSaleId: original.id,
      originalReceiptNumber: original.receiptNumber,
      createdAt: new Date().toISOString(),
      businessDate: businessDate,
      header: currentHeader(),
      lines: picked.map((line) => Object.assign({}, line, { sourceLineId: line.id, id: uid() })),
      subtotalSen: money.grossSen,
      cartDiscountSen: money.cartDiscountSen,
      cartDiscountMode: null,
      cartDiscountValue: 0,
      sstSen: money.sstSen,
      sstBp: original.sstBp || 0,
      serviceSen: money.serviceSen,
      serviceBp: original.serviceBp || 0,
      totalSen: money.totalSen,
      cashReceivedSen: 0,
      changeSen: 0,
      dayCloseId: null
    }));
    state.sales.push(sale);
    state.settings.nextReceipt = sale.receiptNumber + 1;
    state.refundPickSale = '';
    render();
    toast('Refund #' + padReceipt(sale.receiptNumber) + ' saved');
    openPreview({ title: 'Refund #' + padReceipt(sale.receiptNumber), blocks: saleBlocks(sale), sale: sale });
  }

  async function onCloseDay() {
    const date = state.reportDate || todayKey();
    if (closeFor(date) || date > todayKey()) return;
    const model = summarize(state.sales, date);
    if (model.tieOutSen !== 0) return showError('Cannot close', 'The totals do not tie out.');
    const ok = await askConfirm({
      title: 'Close ' + formatDateNice(date) + '?',
      body: 'Net ' + formatRM(model.netSen) + ' and cash expected ' + formatRM(model.cashExpectedSen) + ' will be locked into a Z-report.' +
        (date === todayKey() ? ' You cannot add more sales today.' : ' Today’s register stays open.'),
      confirmLabel: 'Close day',
      danger: true
    });
    if (!ok) return;
    const record = await closeDayRecord(date);
    state.closes.push(record);
    state.sales.forEach((sale) => { if (sale.businessDate === date) sale.dayCloseId = record.id; });
    render();
    toast('Day closed');
  }

  async function saveSettings() {
    const sstBp = parsePercentToBp(document.getElementById('sst-percent').value.trim() || '0');
    const serviceBp = parsePercentToBp(document.getElementById('service-percent').value.trim() || '0');
    if (sstBp == null || serviceBp == null) return setFormError('Enter SST and service charge as a percent from 0 to 100.');
    await putSettings({
      address: clip(document.getElementById('shop-address').value, 200),
      phone: clip(document.getElementById('shop-phone').value, 40),
      footer: clip(document.getElementById('shop-footer').value, 120),
      sstEnabled: document.getElementById('sst-enabled').checked,
      sstBp: sstBp,
      serviceEnabled: document.getElementById('service-enabled').checked,
      serviceBp: serviceBp
    });
    render();
    toast('Settings saved');
  }

  async function pairPrinter() {
    if (!navigator.bluetooth || !navigator.bluetooth.requestDevice) {
      showError('Cannot pair', 'This browser has no Web Bluetooth. Use Chrome on Android to pair a BLE 58 mm printer, or use Print 58 mm on the receipt.');
      return;
    }
    try {
      const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES });
      await putSettings({ printerId: device.id, printerName: device.name || 'Bluetooth printer' });
      refreshPrinterStatus();
      toast('Paired ' + (device.name || 'printer'));
    } catch (err) {
      if (err && err.name === 'NotFoundError') return;
      showError('Could not pair', 'Could not pair the printer. ' + (err.message || 'The chooser was closed.'));
    }
  }

  async function forgetPrinter() {
    const ok = await askConfirm({
      title: 'Forget the printer?',
      body: 'You can pair it again later. Receipts can still be printed with the Print button.',
      confirmLabel: 'Forget printer',
      danger: false
    });
    if (!ok) return;
    await putSettings({ printerId: '', printerName: '' });
    refreshPrinterStatus();
    toast('Printer forgotten');
  }

  async function onBluetoothPrint() {
    const box = document.getElementById('print-error');
    try {
      await bluetoothPrint(state.previewBlocks);
      if (box) box.hidden = true;
      toast('Sent to the printer');
    } catch (err) {
      const message = err.message || 'Printing failed.';
      if (box) {
        box.hidden = false;
        box.textContent = message;
      } else showError('Could not print', message);
    }
  }

  async function onRestoreFile(file) {
    if (!file) return;
    try {
      let data;
      try { data = JSON.parse(await file.text()); }
      catch (err) { showError('Cannot restore', 'That file is not valid JSON.'); return; }
      const problem = validateBackup(data);
      if (problem) { showError('Cannot restore', problem); return; }
      const ok = await askConfirm({
        title: 'Replace everything on this device?',
        body: 'The backup has ' + data.products.length + ' products, ' + data.sales.length + ' sales and ' + (data.dayCloses || []).length + ' closed days. Everything on this phone will be overwritten.',
        confirmLabel: 'Restore backup',
        danger: true
      });
      if (!ok) return;
      await restoreAll(data);
      await loadState();
      state.cart = [];
      state.cartDiscount = null;
      state.view = 'sale';
      render();
      toast('Backup restored');
    } catch (err) {
      showError('Cannot restore', err.message || 'The backup could not be written.');
    }
  }

  const actions = {
    go(btn) { state.view = btn.dataset.view; render(); },
    'set-category'(btn) {
      if (btn.dataset.scope === 'products') state.productCategory = btn.dataset.category;
      else state.saleCategory = btn.dataset.category;
      render();
    },
    'tap-product'(btn) {
      if (!guardToday()) return;
      const product = state.products.find((row) => row.id === btn.dataset.id);
      if (!product) return;
      if (product.pricingType === 'kg') openKg(product, null);
      else addBag(product);
    },
    qty(btn) {
      const line = state.cart.find((row) => row.id === btn.dataset.id);
      if (!line || line.pricingType !== 'bag') return;
      line.qty += Number(btn.dataset.dir);
      if (line.qty > 999) line.qty = 999;
      if (line.qty <= 0) state.cart = state.cart.filter((row) => row.id !== line.id);
      render();
    },
    'remove-line'(btn) {
      state.cart = state.cart.filter((line) => line.id !== btn.dataset.id);
      render();
    },
    'edit-line'(btn) {
      const line = state.cart.find((row) => row.id === btn.dataset.id);
      const product = line && state.products.find((row) => row.id === line.productId);
      if (line && product && product.pricingType === 'kg') openKg(product, line);
    },
    'open-line-discount'(btn) { openDiscount(btn.dataset.id); },
    'open-cart-discount'() { openDiscount('cart'); },
    'disc-mode'(btn) {
      state.discountMode = btn.dataset.mode;
      document.querySelectorAll('[data-action="disc-mode"]').forEach((el) => el.classList.toggle('on', el.dataset.mode === state.discountMode));
    },
    'apply-discount': applyDiscount,
    'clear-discount'() {
      if (state.discountTarget === 'cart') state.cartDiscount = null;
      else {
        const line = state.cart.find((row) => row.id === state.discountTarget);
        if (line) line.discount = null;
      }
      closeModal();
      render();
    },
    'open-pay': openPay,
    'pick-key'(btn) {
      state.keyTarget = btn.id;
      document.querySelectorAll('.key-field').forEach((el) => el.classList.toggle('on', el.id === btn.id));
      if (btn.id === 'kg-weight') state.kgSource = 'weight';
      if (btn.id === 'kg-amount') state.kgSource = 'amount';
    },
    key(btn) {
      const input = document.getElementById(state.keyTarget);
      if (!input || !input.hasAttribute('data-keypad')) return;
      const key = btn.dataset.key;
      const maxDec = Number(input.dataset.decimals || '2');
      let value = keyVal(input);
      if (key === 'clear') value = '';
      else if (key === 'back') value = value.slice(0, -1);
      else if (key === '.') {
        if (value.includes('.')) return;
        value = (value || '0') + '.';
      } else if (value === '0') value = key;
      else {
        const next = value + key;
        const parts = next.split('.');
        if (parts[0].length > 7) return;
        if (parts[1] && parts[1].length > maxDec) return;
        value = next;
      }
      setKeyVal(input, value);
    },
    'quick-cash'(btn) {
      const input = document.getElementById('cash-input');
      if (!input) return;
      const amount = btn.dataset.amount;
      const total = priceCart(state.cart, state.cartDiscount, state.settings).totalSen;
      let next = '';
      if (amount === 'clear') next = '';
      else if (amount === 'exact') next = formatPlain(total);
      else {
        const current = parseMoneyToSen(keyVal(input).trim() || '0') || 0;
        const sum = current + Number(amount);
        if (sum > 100000000) return;
        next = formatPlain(sum);
      }
      setKeyVal(input, next);
    },
    'save-sale': saveSale,
    'close-modal': closeModal,
    'confirm-yes'() { answerConfirm(true); },
    'confirm-no'() { answerConfirm(false); },
    'new-product'() { state.editingProductId = ''; state.formType = 'bag'; openProductForm(null); },
    'edit-product'(btn) {
      const product = state.products.find((row) => row.id === btn.dataset.id);
      if (!product) return;
      state.editingProductId = product.id;
      state.formType = product.pricingType;
      openProductForm(product);
    },
    'prod-type'(btn) {
      state.formType = btn.dataset.type;
      document.querySelectorAll('[data-action="prod-type"]').forEach((el) => el.classList.toggle('on', el.dataset.type === state.formType));
      const label = document.getElementById('price-label');
      if (label) label.textContent = state.formType === 'kg' ? 'Price per kg (RM)' : 'Price per bag (RM)';
    },
    'save-product': saveProduct,
    'delete-product': deleteProduct,
    'add-kg': addKgLine,
    'open-sale'(btn) {
      const sale = state.sales.find((row) => row.id === btn.dataset.id);
      if (!sale) return;
      openPreview({
        title: (sale.type === 'refund' ? 'Refund #' : 'Receipt #') + padReceipt(sale.receiptNumber),
        blocks: saleBlocks(sale),
        sale: sale
      });
    },
    'start-refund'(btn) { openRefund((btn && btn.dataset.id) || state.previewSaleId); },
    'refund-go': refundGo,
    'close-day': onCloseDay,
    'preview-z'() {
      const close = closeFor(state.reportDate || todayKey());
      if (!close) return;
      openPreview({
        title: 'Z-report ' + formatDateNice(close.businessDate),
        blocks: zBlocks(close),
        sale: null,
        stem: 'kamfah-z-' + close.businessDate
      });
    },
    'history-all'() { state.historyDate = ''; render(); },
    'save-settings': saveSettings,
    'pair-printer': pairPrinter,
    'forget-printer': forgetPrinter,
    'set-printer-mode'(btn) {
      const mode = btn.dataset.mode;
      if (mode !== 'label' && mode !== 'bluetooth' && mode !== 'browser') return;
      if (mode === receiptPrinterMode()) return;
      return putSettings({ receiptPrinter: mode }).then(() => render());
    },
    'test-print'() {
      openPreview({
        title: 'Printer test',
        sale: null,
        stem: 'kamfah-printer-test',
        blocks: [
          { t: 'center', text: SHOP, bold: true },
          { t: 'center', text: 'Printer test', bold: true },
          { t: 'center', text: formatDateNice(todayKey()) + ' ' + formatTime(new Date().toISOString()) },
          { t: 'rule' },
          { t: 'text', text: 'If you can read this, Bluetooth printing works.' }
        ]
      });
    },
    'print-bt': onBluetoothPrint,
    'save-label': onSaveLabel,
    'share-label': onShareLabel,
    'print-58'() { printViaBrowser('58'); },
    'print-a4'() { printViaBrowser('a4'); },
    'export-products'() { download('kamfah-products-' + todayKey() + '.csv', productsCsv(), 'text/csv;charset=utf-8'); },
    'export-product-list': exportProductList,
    'pick-product-import'() {
      const input = document.getElementById('product-import-file');
      if (input) input.click();
    },
    'apply-product-import': applyProductImport,
    'export-sales'() { download('kamfah-sales-' + todayKey() + '.csv', salesCsv(), 'text/csv;charset=utf-8'); },
    backup() { download('kamfah-backup-' + todayKey() + '.json', JSON.stringify(backupObject(), null, 2), 'application/json'); },
    'pick-restore'() {
      const input = document.getElementById('restore-file');
      if (input) input.click();
    }
  };

  function guard(fn) {
    return function guarded(btn, ev) {
      try {
        const result = fn(btn, ev);
        if (result && typeof result.then === 'function') {
          result.catch((err) => showError('Not completed', err && err.message ? err.message : String(err)));
        }
      } catch (err) {
        showError('Not completed', err && err.message ? err.message : String(err));
      }
    };
  }

  function bind() {
    document.body.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || btn.disabled) return;
      const fn = actions[btn.dataset.action];
      if (!fn || !state.ready) return;
      guard(fn)(btn, e);
    });
    document.body.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.ready) return;
      const fn = actions[e.target.getAttribute('data-submit')];
      if (fn) guard(fn)(e.target, e);
    });
    document.body.addEventListener('input', (e) => {
      if (e.target.id === 'kg-weight' || e.target.id === 'kg-amount') onKgInput(e);
      if (e.target.id === 'cash-input') refreshPay();
      if (e.target.id === 'report-date') { state.reportDate = e.target.value || todayKey(); render(); }
      if (e.target.id === 'history-date') { state.historyDate = e.target.value || ''; render(); }
    });
    document.body.addEventListener('change', (e) => {
      if (e.target.id === 'sst-enabled') document.getElementById('sst-percent').disabled = !e.target.checked;
      if (e.target.id === 'service-enabled') document.getElementById('service-percent').disabled = !e.target.checked;
      if (e.target.classList.contains('refund-check')) updateRefundButton();
      if (e.target.id === 'restore-file') {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        onRestoreFile(file);
      }
      if (e.target.id === 'product-import-file') {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        onProductImportFile(file);
      }
    });
    document.body.addEventListener('focusin', (e) => {
      if (e.target.matches && e.target.matches('[data-keypad]')) state.keyTarget = e.target.id;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !document.getElementById('modal').hidden) closeModal();
    });
  }

  function registerSW() {
    try {
      if (!('serviceWorker' in navigator)) return;
      navigator.serviceWorker.register('sw.js', { scope: './' }).catch((err) => {
        console.error('Service worker registration failed', err);
      });
    } catch (err) {
      console.error('Service worker registration failed', err);
    }
  }

  function showBootError(err) {
    const main = document.getElementById('main');
    if (!main) return;
    main.dataset.boot = 'error';
    const message = err && err.message ? err.message : 'The register did not start.';
    main.innerHTML = '<div class="empty"><p><strong>Could not open the register.</strong></p><p>' + esc(message) + '</p><p><button type="button" class="primary" id="boot-retry">Retry</button></p></div>';
    const button = document.getElementById('boot-retry');
    if (button) button.onclick = () => location.reload();
  }

  async function boot() {
    try {
      await openDatabase();
      await loadState();
      state.reportDate = todayKey();
      state.historyDate = todayKey();
      state.ready = true;
      const main = document.getElementById('main');
      if (main) main.dataset.boot = 'ok';
      render();
      registerSW();
    } catch (err) {
      console.error(err);
      showBootError(err);
    }
  }

  if (typeof window !== 'undefined') {
    window.__kamfah = {
      divRound: divRound,
      percentOf: percentOf,
      allocate: allocate,
      priceCart: priceCart,
      parseMoneyToSen: parseMoneyToSen,
      parseKgToGrams: parseKgToGrams,
      parsePercentToBp: parsePercentToBp,
      escposEncode: escposEncode,
      saleBlocks: saleBlocks,
      renderLabelCanvases: renderLabelCanvases,
      zBlocks: zBlocks,
      pairLine: pairLine,
      summarize: summarize,
      computeRefundMoney: computeRefundMoney,
      getState: () => state
    };
  }

  if (typeof document !== 'undefined') {
    bind();
    boot();
  }
})();
