---
name: bexio-accounting
description: Carry out bookkeeping work in bexio, the Swiss accounting software, through the bexio tools. Use when the user asks to look up or change anything in bexio - customer invoices, quotes, orders, contacts, supplier bills and receipts, expenses, bank payments, time tracking, projects, accounts and reports such as open or overdue invoices and revenue.
---

# Working in bexio

Every write lands in the user's real books. Read first, show the user what you are about to
create or change, and act once they agree.

## Find before you write
- Contacts: `search_contacts` or `find_contact_by_name`. Use the id it returns; a name alone is not enough.
- Accounts, taxes, currencies, units, bank accounts: the matching `list_` tool. bexio ids differ between companies, so look them up every time.
- Dates are `YYYY-MM-DD`. Bills, expenses and outgoing payments use text ids (UUIDs); everything else uses numbers.

## Customer invoices
1. `create_invoice` makes a draft. Show the positions and the total.
2. `issue_invoice` finalises it and posts it to the books. Confirm with the user first.
3. `send_invoice` emails it to the customer. Confirm the recipient first.
- A mistake on an issued, unpaid invoice: `revert_invoice_to_draft`, `edit_invoice`, then `issue_invoice` again.
- Quotes and orders follow the same pattern; `create_invoice_from_quote` and `create_invoice_from_order` carry the positions over.

## Supplier bills and receipts
1. `upload_file` with the receipt's path. Keep the returned id.
2. `create_bill` with that id in `attachment_ids`, the supplier's invoice number in `vendor_ref`, and for foreign currency `exchange_rate` and `base_currency_amount`.
3. `issue_bill` books it. Confirm first.
- A booked bill accepts edits only as a draft: `revert_bill_to_draft`, `update_bill`, `issue_bill`.
- To pay a bill, use `create_outgoing_payment` with its `bill_id`, so bexio marks it paid.

## Moments that need the user's explicit yes
- Any payment (`create_outgoing_payment`, `create_banking_payment`): read back amount, currency, IBAN and execution date.
- Any delete, cancel or revert.
- `create_calendar_year`: it also creates every year in between and cannot be undone.

## Reports
`get_open_invoices`, `get_overdue_invoices`, `get_revenue_report`, `get_top_customers_by_revenue` and `get_account_balances` answer most "how are we doing" questions in one call.

## When a write tool is missing
The plugin is in read-only mode. Tell the user they can turn off "Read-only mode" in the plugin's settings.
