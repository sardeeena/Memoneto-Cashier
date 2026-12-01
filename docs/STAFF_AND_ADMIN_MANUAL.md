# MOMENTO Staff & Administration Operations Manual

## 1. First-Run Setup (Owner)
1. Open MOMENTO in browser or Windows Electron shell.
2. Complete **Initialize MOMENTO Café** with Organization Name, Branch Name, Owner Name, Username, Password (8+ chars), and 4–6 digit PIN.
3. This bootstrap route locks permanently once the Owner account is created.

## 2. Cashier & Waiter Operations
- **Open Shift**: Navigate to **Cash & Shifts**, enter the physical drawer float in EGP, and click **Open Cash Shift**.
- **Take Order**: Select Dine-In (with Table), Takeaway, or Delivery. Tap menu tiles, choose sizes/modifiers, optionally associate a Customer by phone, and click **Send Ticket** or **Collect Payment**.
- **Split / Partial Payments**: Add multiple payment lines (e.g. Cash + Card) inside the Payment dialog.
- **Receipt Printing**: After payment saves, inspect the receipt preview. If paper failed to print, click **Reprint (Marked)** and **Confirm Paper Printed** once resolved.
- **Void / Refund**: Requires Manager/Owner PIN and a recorded reason. Refunds optionally restore recipe stock.
- **Close Shift**: Count physical drawer cash, enter **Actual Counted Cash**, provide a **Reason for Variance** if actual differs from expected, and close shift.

## 3. Barista & Kitchen (KDS)
- Filter by **Barista**, **Kitchen**, or **All**.
- Advance tickets through **New → Preparing → Ready → Delivered** while tracking elapsed preparation timers.

## 4. Storekeeper & Purchasing
- Manage **Ingredients**, **Size-Specific Recipes**, and **Stock Adjustments / Wastage / Physical Counts** (authorization PIN required).
- Record **Purchase Invoices** and click **Receive Stock** (guarded against double-receiving). Track supplier debts and partial payments.

## 5. Owner Reporting & Administration
- **Owner Reports**: View Net Sales, Estimated Gross Profit, COGS, Expenses, Inventory Valuation, and Cash Closings. Export **Excel CSV (UTF-8 BOM)** or **Print / PDF**.
- **Admin & Sync**: Configure Tax/Service Charge rates, 58mm/80mm receipt headers/footers, monitor the Offline Sync Outbox, and run/verify SQLite hot backups.
