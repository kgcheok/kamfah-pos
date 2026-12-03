# Kamfah Resources cash register

This is the shop’s offline till. It runs in Chrome on a phone or tablet, keeps products and sales on that device, and does not need a signal after the first open. Prices are in ringgit (RM) and are the amount the customer pays.

## Open the register

1. On the shop phone, open Chrome.
2. Go to the register address (after the page is published this is `https://kgcheok.github.io/kamfah-pos/`).
3. Leave the page open once while you have internet, so the phone can save the app.

The register works with no signal after that. Do not clear Chrome’s data for this site. That deletes products and sales.

## Add it to the home screen

1. In Chrome, open the register.
2. Tap the menu (three dots).
3. Tap **Add to Home screen** or **Install app**.
4. Open **Kamfah** from the home screen icon after that.

Use the home-screen icon, not a bookmark. The phone can be portrait. A tablet can be landscape.

## Add products

1. Tap **Products**, then **Add product**.
2. Enter the name and a category, such as `Chicken feed` or `Fish feed`.
3. Choose **Per bag/pack** (one price each) or **Per kg**.
4. Enter the price and tap **Save product**.
5. Tap a product later to change or delete it. Old receipts keep the old name and price.

## Copy the product list to another phone

Key the products in once, then copy the list. Sales on each phone stay on that phone.

1. On the phone that has the products, tap **Products**, then **Export products**. The same buttons are in **Settings**.
2. On Android, Chrome can share the file. Choose Google Drive and save it. The file is named `kamfah-products-YYYY-MM-DD.json`. On a computer it downloads instead.
3. On the other phone, tap **Import products** and choose that file.
4. Read the summary: how many products are new, updated, or unchanged. Tap **Add and update**.
5. **Replace all products** removes products that are not in the file. It asks again before it does that.

Receipts and the Z-report are not changed. You can also import **Export products (CSV)**. A CSV without ids matches a product with the same name, category, and bag or kg price.

## Make a sale

1. Tap **Sale**.
2. Tap a bag product to add one. Use **+** and **−** to change how many.
3. Tap a per-kg product. Type the weight in kg, **or** the ringgit amount the customer asked for (for example RM 10 worth). The other figure fills in. Kilograms show 3 decimal places. Money is rounded to the sen.
4. **Discount** on a line, or **Discount** under the cart, can be a ringgit amount or a percent.
5. Tap **Pay**. Tap **Exact**, **RM 10**, **RM 20**, **RM 50**, or **RM 100** (these add up), or type the cash received. The change due is shown.
6. Tap **Save sale**. The receipt number counts up. You can print it straight away.

## Print a receipt

On the receipt, choose one:

- **Bluetooth** — sends the slip to a paired 58 mm printer.
- **Print 58 mm** — the phone’s normal print window, laid out for 58 mm paper.
- **Print A4** — the same slip on an A4 page.

To pair a printer: **Settings → Pair printer**, choose the printer once, then **Test page**. The phone remembers it.

Bluetooth printing needs **Chrome on Android** and a printer that speaks **Bluetooth Low Energy**. Many cheap printers are “classic” Bluetooth only. Chrome cannot talk to those. If pairing or printing fails, the screen says why. Use **Print 58 mm** or **Print A4** instead.

Past receipts are under **History**. Open one to print it again.

## Refund

1. Tap **History** and open the sale.
2. Tap **Refund**.
3. Leave ticked the lines you are giving back. Untick the rest.
4. Confirm. The refund is its own receipt, linked to the original, and shows in the day’s totals.

You can refund a whole sale or only some lines. Refund the rest later if you need to.

## End of day

1. Tap **Reports**.
2. Check the date, the totals, and the product lines.
3. Tap **Close day**.

Closing locks that day into a Z-report. You cannot add more sales for a closed day. Tap **Print Z-report** for a 58 mm copy. Gross, discounts, refunds, net, and cash expected are on it. With only cash payments, cash expected matches the net.

**Net = gross − discounts − refunds.** SST and service charge are off unless you turn them on in Settings. Leave them off.

## Back up

1. Tap **Settings**.
2. Tap **Download backup** and keep the file somewhere else (a computer, or send it to yourself).
3. Do this at least once a week, and before a new phone.

**Export products (CSV)** and **Export sales (CSV)** open in Excel. Refund rows are negative, so a column total is the net.

**Restore backup** replaces everything on this phone. Read the confirmation before you tap it.

The receipt heading is **Kamfah Resources**. Address, phone, and the footer line are set under Settings. They start blank.

## One-time: publish the page

Someone with access to the GitHub repository turns on Pages:

1. Open the repository **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**.
3. Branch **main**, folder **/ (root)**, then save.

The address will be `https://kgcheok.github.io/kamfah-pos/`. The app uses relative paths so it can live in that folder. Pages is not on for this repository yet, and this register cannot switch that setting on by itself.

A technician can repeat the browser check with `node tests/walkthrough.mjs` where Playwright and Chromium are installed.
