# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.7.1] - 2026-12-03

### Added — the server reads Claude plugin options
- `CLAUDE_PLUGIN_OPTION_API_TOKEN` and `CLAUDE_PLUGIN_OPTION_READ_ONLY` work as
  `BEXIO_API_TOKEN` and `BEXIO_READ_ONLY`. The Claude directory accepts only these names
  in a plugin's `.mcp.json`. A `BEXIO_*` variable that is set wins.

### Added — Claude plugin
- `plugin/` packages the server as a Claude plugin: it asks for the bexio token as a
  hidden setting, offers a Read-only mode switch, and adds the `bexio-accounting` skill
  (the usual invoice, supplier-bill and payment workflows, and when to ask the user first).
  The directory no longer accepts `.mcpb` desktop extensions; local servers are listed as
  plugins.
- `.claude-plugin/marketplace.json`: install with
  `/plugin install promptpartner-bexio --marketplace PromptPartner/bexio-mcp-server`.
- The plugin launches the npm package pinned to an exact version; `src/version.test.ts`
  fails when the plugin's version or pin falls behind `package.json`.

## [2.7.0] - 2026-12-03

36 new tools (351 single-company, 353 with several companies). Thanks to
@jschwertfeger (#31), @patrick-brielmayer (#33-#36) and @gmottaz-maker (#37) for
the contributions this release is built on.

### Added — read-only mode, allow and deny lists (#37)
- `BEXIO_READ_ONLY=1` registers only tools annotated read-only; every write is refused.
- `BEXIO_ALLOW_TOOLS` names writes to allow back in read-only mode.
- `BEXIO_DENY_TOOLS` refuses tools by exact name, always.
Both the tool list and the handlers are filtered, in stdio and HTTP mode. Unknown names
in either list are reported on stderr, since in a deny list a typo leaves a tool reachable.

### Added — OAuth access tokens are refreshed on 401 (#37)
Set `BEXIO_OAUTH_TOKEN_FILE`, `BEXIO_OAUTH_CLIENT_ID` and `BEXIO_OAUTH_CLIENT_SECRET` to
use a scope-limited OAuth token instead of a full-access Personal Access Token. The
server refreshes it on every request path (v2.0, v3.0, v4.0, downloads and uploads) and
writes the rotated tokens back to the file.

### Added — CI on every pull request
- `.github/workflows/ci.yml` runs `npm ci`, type-check, build, the tests and the tool
  check on Node 18 and 22, for every pull request and every push to master. It uses no
  secrets and never calls bexio.

### Added — `revert_bill_to_draft` (#31)
`PUT /4.0/purchase/bills/{id}/bookings/DRAFT`, the counterpart of `issue_bill`. A booked
bill can now be corrected or deleted.

### Fixed — `create_note` always failed with 422 (#31)
The schema default sent `is_public: false` on every call, and bexio rejects the field.
It is now sent only when the caller sets it.

### Fixed — `create_bill` never sent FX, invoice number or attachments (#30)
`vendor_ref`, `exchange_rate`, `base_currency_amount` and `attachment_ids` are now in the
tool schema. Clients send only listed fields, so a foreign-currency bill was rejected and
receipts were booked without the PDF or invoice number.

### Fixed — `update_bill` on a booked bill (#30)
bexio edits only DRAFT bills. `update_bill` now refuses a BOOKED bill before calling
bexio and names the steps: `revert_bill_to_draft`, `update_bill`, `issue_bill`.

### Fixed — HTTP uploads over about 768 KB failed with 413 (#32)
The HTTP body limit is now 25 MiB (a file of about 18 MB as base64), and
`BEXIO_HTTP_BODY_LIMIT` changes it.

### Fixed — `update_timesheet` could not change date or duration
bexio takes time only in the write-only `tracking` object. The tool now builds
`tracking` from the new or current date and duration, or passes a caller's own
`tracking` (a start/end range) through.

### Fixed — four reference tools always returned 404
`list_contact_sectors` and `search_contact_sectors` called `/contact_sector`,
`list_task_priorities` and `list_task_statuses` called `/task_priority` and `/task_status`,
`list_document_settings` called `/document_setting`. bexio names these resources
`contact_branch`, `todo_priority`, `todo_status` and `kb_item_setting`; the tools now use
those names (verified live). bexio has no `GET /contact_branch/{id}`, so
`get_contact_sector` now picks the sector from the list.

### Fixed — `create_task` dropped priority and status
The tool sent `task_priority_id` / `task_status_id`, which bexio ignores. It now sends
bexio's `todo_priority_id` / `todo_status_id`; the tool parameters keep their names.

### Added — booking expenses, duplicating, document numbers, v4.0 bank payments
- `book_expense` (DRAFT -> DONE) and `revert_expense_to_draft` (DONE -> DRAFT): expenses
  could be created but not booked.
- `duplicate_expense`, `duplicate_bill` (bexio's DUPLICATE action).
- `check_expense_document_number`, `check_bill_document_number`
  (`{ valid, next_available_no }`).
- `list_banking_payments`, `get_banking_payment`, `create_banking_payment`,
  `update_banking_payment`, `cancel_banking_payment`, `delete_banking_payment`: bexio's
  v4.0 payment API (payment ids are UUIDs). bexio marked the 3.0 IBAN/QR payment
  endpoints deprecated on 2025-09-19; `create_iban_payment` and `create_qr_payment` stay
  and point to the new tool in their descriptions.

### Fixed — `get_employee_payslip_pdf` always failed with 415
The tool sent `Accept: application/pdf`; bexio requires `Accept: application/json` on the
paystub endpoints, even though the response is a PDF. It now also uses
`paystub-pdf-download`, which returns the PDF itself; `paystub-pdf` was deprecated on
2026-05-26 and returns JSON. The tool's output is unchanged.

### Added — receipts on manual entries, file search, usage and preview
bexio's v3.0 API attaches receipts to manual entries, but the server had no tools for it.
New tools:
- `attach_file_to_manual_entry`: upload a receipt (from a local `file_path` or base64) and
  attach it to a manual entry
- `list_manual_entry_files`, `get_manual_entry_file`, `detach_file_from_manual_entry`
- `get_next_manual_entry_ref_nr`
- `search_files`, `get_file_usage` (which booking or bill a file is attached to),
  `get_file_preview`

bexio keeps receipts per posting line for single and group entries and on the entry for
compound entries; the tools take the line as `line_id` (from `get_manual_entry`
`entries[].id`) and omit it for compound entries. `get_manual_entry_file` drops the
base64 content bexio includes; `download_file` fetches it. `upload_file` and
`attach_file_to_manual_entry` share the local-file reading (`shared/upload-source.ts`).

### Added — accounting years, reference data searches, edits of countries, units, timesheets and milestones
- `get_business_year`, `get_vat_period`, `create_calendar_year`, `search_calendar_years`
- `get_company_profile` takes an optional `profile_id` (one profile instead of the list)
- `search_countries`, `search_languages`, `search_units`, `search_payment_types`,
  `search_business_activities`, `search_communication_types`
- `search_invoice_reminders`: bexio's native reminder search on one invoice
- `update_country`, `update_unit`, `update_timesheet`, `update_milestone`

bexio's edit endpoints reject a payload without the resource's required fields, even for
a partial edit. `update_country`, `update_timesheet` and `update_milestone` read the
current record and fill those fields (`shared/merge.ts` `withRequiredFields`), so callers
send only what changes. Deleting a tax (`DELETE /3.0/taxes/{id}`) is left out on purpose:
a deleted tax cannot be restored.

## [2.6.2] - 2026-09-27

### Fixed — Claude Desktop stored the bexio token in plain text
The Desktop extension's token fields are now marked sensitive, so Claude Desktop keeps
them in the operating system's keychain instead of its plain-text config. **Re-enter
your token after updating** if Claude Desktop asks for it. The extension listing also
gains a display name, repository and support link.

(2.6.1 was released on GitHub only; npm goes from 2.6.0 to 2.6.2.)

## [2.6.1] - 2026-09-27

### Fixed — tools advertised no titles or read-only/destructive hints
Every tool definition carried `readOnlyHint` / `destructiveHint`, but the server
registered tools in a way that dropped them, so clients (Claude Desktop included) saw no
annotations and no titles on any tool. All tools now arrive with a title ("Get Invoice
PDF") and their hint, which hosts use to decide what to confirm before running a tool.

### Fixed — Desktop extension could not switch on the Interactive panels
The `.mcpb` settings gain **Interactive panels** (off by default), which enables the
invoice preview, contact card and dashboard. The manifest now also marks its tool list
as a sample (`tools_generated`), since the server provides 315 tools.

## [2.6.0] - 2026-09-25

Fixes the open issues #16–#20, adds follow-ups to the merged contributor PRs #21 and #22,
and hardens HTTP mode. Verified against a live bexio company through the real built
handlers (`src/scripts/verify-v2.6.0.mjs`: 24/24, throwaway records only).

### Fixed — v2.0 edits used PUT; `edit_item` silently wiped records (#19)
bexio's 2.0 API edits with **POST**; its spec documents no PUT on these paths. PUT on
`kb_invoice` failed with an empty 422, so `edit_invoice` never worked. Worse, `/article`
still accepts PUT as an undocumented *overwrite*: `edit_item` returned 200 and cleared
every field not in the payload (prices, codes, taxes). All ten v2.0 edits now POST:
`edit_invoice`, `edit_quote`, `edit_order`, `edit_item`, `update_note`,
`update_additional_address`, `update_contact_group`, `update_salutation`, `update_title`,
`edit_order_repetition`. A guard test fails if a v2.0 PUT comes back. `edit_invoice` no
longer re-sends `esr_id` / `qr_invoice_id`, which the edit form rejects.

### Fixed — `upload_file` always failed with HTTP 415 (#20, #21, thanks @gilles-stack)
bexio's `POST /3.0/files` only accepts the exact header `Accept: application/json`;
axios' default Accept was rejected for every file.

### Fixed — bexio's validation details were swallowed (#19, #17, #20)
Errors now include bexio's `errors[]`: "…following errors: Widget schema does not
include the following field(s): esr_id" instead of "…following errors:.". This covers
every transport path; upload, download and payslip previously surfaced a bare
"Request failed with status code NNN".

### Fixed — orphaned stdio servers spinning at 100% CPU (#18)
When a client died half-way (stdout/stderr gone, stdin open), each failed log write
was logged again, forever. The logger now stops writing once stderr is dead. A dead
stdout in stdio mode exits the server; a dead stderr alone only silences logging.
`src/scripts/verify-shutdown.mjs` reproduces the case (before: 99% CPU; after: exit in
~100 ms).

### Fixed — contact street fields (#17)
Contacts take `street_name`, `house_number` and `address_addition`. `create_contact` and
`bulk_create_contacts` advertised only `address`, which bexio rejects, and their schema
stripped the real fields. `address` still works, deprecated, and is split
("Bahnhofstrasse 12a" → `Bahnhofstrasse` + `12a`), also in `update_contact`. Additional
addresses had the same defect: `create_additional_address` dropped the street entirely.

### Fixed — order repetition edit/delete targeted a route that doesn't exist
bexio addresses an order's single repetition as `/kb_order/{id}/repetition`.
`repetition_id` is now optional and ignored.

### Fixed — MCP App panels never loaded
With `BEXIO_ENABLE_UI=true`, the contact card, invoice preview and dashboard stayed on
"Loading…": the build moved their shared code into a separate file that was never
shipped. Each panel is now built as one self-contained HTML file, and the build fails
if one is not. `src/scripts/verify-ui-render.mjs` renders all three in headless Chrome
through the real MCP Apps handshake.

### Fixed — MCP App panels rendered bexio data unescaped
The contact card, invoice preview and dashboard now escape every value. A contact name
containing HTML could otherwise run script next to the host bridge.

### Fixed — HTTP transport reported version 2.0.0
The version now comes from one `src/version.ts`, with a test that keeps package.json,
package-lock.json, server.json and manifest.json in lockstep.

### Added — `upload_file` from a local `file_path` (#16)
The server reads the file and uploads it, so a PDF never passes through the model as
base64. `name` / `content_type` default from the file.

### Added — HTTP bearer auth (`BEXIO_HTTP_TOKEN`) and local-path confinement (`BEXIO_FILE_DIR`)
HTTP mode had no authentication (default bind `0.0.0.0`, CORS open to any origin).
Setting `BEXIO_HTTP_TOKEN` requires `Authorization: Bearer <token>` on every route except
`GET /`; without it the server warns at startup. **Non-breaking**: existing setups keep
working. Local file paths over HTTP (`upload_file` `file_path`, `download_file`
`output_path`, which previously could write anywhere on the host) are refused unless
`BEXIO_FILE_DIR` confines them, with symlink and `../` escapes blocked.

### Fixed — journal ranges with a single bound
A range with only `start_date` or only `end_date` now sends only that bound, instead
of the placeholder dates `0000-01-01` / `9999-12-31`.


### Fixed — Journal date filter used the wrong parameter names (#22, thanks @jschwertfeger)
`GET /3.0/accounting/journal` filters by **`from`** and **`to`** (YYYY-MM-DD), plus an
optional **`account_uuid`**. The client sent `start_date`/`end_date` instead. Bexio
ignores unknown query parameters silently, so nothing failed — the endpoint simply
returned the journal from its very first entry, every time:
- `get_journal` answered with the oldest entries no matter which period was asked for.
- `get_account_balances` aggregates that journal and paged it with a 25-page × 2000-row
  cap (50 000 rows). On a longer history the scan never reached recent years, so an
  account posted to only recently came back **absent from the result** —
  `account_count: 0`, indistinguishable from "no movement" — while `truncated: true`
  was the only, easily missed, hint that the figures were unusable.

Both now send `from`/`to` and get the period straight from bexio. The returned rows are
re-checked against the range locally and the response reports `server_side_filter`,
`scanned_rows`, `matched_rows` and `truncated`, so if the filter ever stops taking
effect the range still holds and it is visible rather than silent. Aggregation is
streamed per row instead of buffering the journal, the page cap is 500 pages, and
`get_journal`'s `limit`/`offset` now page the **filtered** result. The scan never exits
early on a date, so backdated postings are not lost.

### Added — `account_uuid` filter on `get_journal` (#22)
Restricts the journal to a single account, as the API supports. `get_account_balances`
uses it automatically when called with `account_id`, so a single-account balance no
longer pulls the entire journal.

### Added — `create_manual_group_entry` (Sammelbuchung) (#22)
One voucher holding many postings, e.g. a whole payroll run booked as a single document.
Previously only `create_manual_entry` existed, so a 130-line payroll journal meant 130
API round-trips and 130 separate vouchers to correct or delete one by one. Each line
carries its own debit account, credit account, amount and description; `date`,
`currency_id` and `currency_factor` are inherited from the document unless the line sets
its own.

### Fixed — `create_manual_entry` failed with an undiagnosable 422 (#22)
Bexio rejects a posting line that carries no currency with a bare
`422 validation failed` and no field information, even though the API documents
`currency_id` as optional. `currency_id` now defaults to the company's **base currency**
(looked up once: the company profile's `base_currency_id` if present, else a journal
row's `base_currency_id`, else `1`) and `currency_factor` to `1`. Currency ids are global
(1 = CHF, 2 = EUR, ...), so assuming `1` would silently book an EUR mandate's entries
in CHF. The same default applies to `create_manual_group_entry`.

## [2.5.0] - 2026-07-01

### Added — Multiple Bexio companies (mandates) from one server
Bexio binds each API token to a single company, so multi-company users previously had
to run one server instance per company (≈314 tools each in the system prompt). Now **one
instance can hold several companies' tokens and switch between them**, adding just two
tools.
- **`BEXIO_API_TOKENS`** env var configures multiple companies, as JSON
  (`{"Acme":"<token>","Globex":"<token>"}`) or a delimited list
  (`Acme:<token>,Globex:<token>`). **`BEXIO_DEFAULT_COMPANY`** picks the company active at
  startup. The existing single **`BEXIO_API_TOKEN`** still works unchanged.
- **`list_companies`** — shows each configured company's label, real company name, and
  which is active. **`select_company`** — switches the active company; every other tool
  then operates on it ("in Globex, list open invoices"). These two tools are registered
  only when `BEXIO_API_TOKENS` is set, so single-company setups are byte-for-byte
  unchanged (still 314 tools; 316 in multi-company mode).
- In multi-company mode, successful responses include `active_company` in their `meta`
  block so it's always clear which company a result came from.
- The Claude Desktop extension (`.mcpb`) gained optional **Additional companies** and
  **Default company label** config fields.
- Tokens are never logged or returned; `list_companies` exposes labels + company names
  only.

### Notes
- The active company is **process-global** — ideal for the Claude Desktop (stdio) use
  case. For concurrent multi-tenant HTTP/n8n deployments, continue running one instance
  per company.

## [2.4.1] - 2026-06-30

### Fixed (7 issues reported against the bill/payment lifecycle — #6–#12, all live-verified)
- **`update_bill` no longer silently destroys data (#7).** Bexio's v4 `PUT /purchase/bills/{id}` replaces the whole bill and drops every field you don't resend — most damagingly `document_no`, whose loss then blocks booking. `update_bill` is now a safe partial update: it fetches the current bill, deep-merges your changes, and writes back only the writable fields (preserving `document_no`). Send the full `line_items` array to change a line; omit it to leave lines untouched.
- **`issue_bill` works (#6).** The old `POST /purchase/bills/{id}/issue` returned 404 (no such sub-path). Booking a DRAFT bill now uses `PUT /purchase/bills/{id}/bookings/BOOKED`.
- **`mark_bill_as_paid` returns actionable guidance instead of a 404 (#6).** Bexio has no mark-as-paid endpoint; a bill is marked paid by recording a payment. The tool now points you to `create_outgoing_payment` with the bill's `bill_id` (which flips the bill to PAID) rather than firing a request that always fails.
- **`update_outgoing_payment` works (#8).** The old `PUT /purchase/outgoing-payments/{id}` returned 405. The update now uses the collection path with `payment_id` in the body and is reduced to the fields Bexio actually accepts (so passing back a full payment object no longer fails). Note: Bexio only allows updating IBAN/QR payments, not MANUAL ones.
- **`create_bill` / `create_outgoing_payment` now document the real fields (#9).** Schemas were corrected from the wrong `contact_id`/`positions` to the actual `supplier_id`, `line_items` (with `booking_account_id`, not `account_id`), structured `address`, `contact_partner_id`, `manual_amount`/`amount_calc`; and for payments `payment_type` (IBAN/QR/MANUAL), `sender_bank_account_id`, `reference_no` (QR) vs `message` (IBAN), `fee_type`.
- **`download_file` no longer overflows context on large files (#10).** Files above a threshold (default 64 KB decoded, override via `BEXIO_DOWNLOAD_INLINE_MAX_BYTES`) are written to disk and the tool returns `file_path` instead of inline base64. Small files still inline (backward-compatible). New optional `output_path` chooses the destination. In HTTP/n8n mode the path is on the server host.
- **stdio server no longer orphans (#11).** When the MCP client disconnects (stdin closes) or sends SIGINT/SIGTERM, the process now shuts down and exits instead of lingering with the API token. HTTP mode is unaffected.
- **`create_iban_payment` / `create_qr_payment` warn that they are NOT bill-linked (#12).** Their descriptions now steer you to `create_outgoing_payment` (with `bill_id`) when you actually mean to pay a supplier bill, and a `_hint` is attached to the response. `update_iban_payment` notes a bill cannot be attached afterward.

### Added
- Unit tests (vitest) for the new `mergeBillData` (#7) and `shouldInline`/`writeDownloadToTemp` (#10) logic, plus test infra (`vitest.config.ts`).

## [2.4.0] - 2026-06-16

### Added (314 tools, +4)
- **`get_account_balances` (Saldenliste)** — account balances computed from the accounting journal, since Bexio's API has no native balance endpoint. `balance = sum(debits) − sum(credits)` per account over a date range, enriched with `account_no`/`name`. Defaults to the current business year (includes opening/carry-forward entries, so it reflects the current balance). Optional `account_id` filter and `start_date`/`end_date` override. Paginates the journal with a logged safety cap.
- **`get_currency_exchange_rates`** and **`list_currency_codes`** — wrap the Bexio v3.0 currency exchange-rate and ISO-code endpoints (added by Bexio in 2024) for multi-currency reporting.
- **`get_employee_payslip_pdf`** — fetch one employee's payslip (Lohnabrechnung) as a base64 PDF for a given year/month (`/4.0/payroll/employees/{id}/paystub-pdf/{year}/{month}`), replacing the non-functional `list_payroll_documents` stub (which Bexio's API never supported). Requires the Payroll module.

### Notes
- Account balances are **computed, not authoritative**: the figure equals the live balance when the date range covers the full business year (the default); for partial ranges it is the period movement. Validate against Bexio's own Saldenliste/Kontenblatt.

## [2.3.1] - 2026-06-16

### Fixed (critical — server crashed on startup for everyone)
- **Server no longer crashes during the `initialize` handshake.** v2.3.0 registered the MCP Apps UI panels using `path.join(import.meta.dirname, "ui/ui")`. `import.meta.dirname` only exists on Node ≥ 20.11; on the older Node bundled by some Claude Desktop / claude.ai runtimes it is `undefined`, so `path.join(undefined, …)` threw synchronously inside `initialize()` (before the transport connected), which propagated to the top-level handler and called `process.exit(1)` — killing the process ~50 ms after receiving `initialize`, so **no tools ever appeared**. The UI base path is now resolved via a Node-version-safe helper (`import.meta.url` → `cwd` fallback) that can never throw at registration time.
- Global `uncaughtException` / `unhandledRejection` handlers now log the full stack to stderr (and keep the server alive), so a future peripheral failure is diagnosable instead of a silent exit.

### Changed
- **Interactive UI panels (MCP Apps: `preview_invoice`, `show_contact_card`, `show_dashboard`) are now opt-in.** They register only when `BEXIO_ENABLE_UI=true`, and registration is wrapped in try/catch so a UI failure can never take down the 310 core data tools. Default behaviour: all data tools, no UI.
- `.env` loading is now awaited before environment variables are read (the previous fire-and-forget `import("dotenv")` raced the reads, leaving npm/.env users with an undefined token). MCPB / claude.ai users — whose env is injected by the host — are unaffected. The tool registry is imported after env load so `BEXIO_ENABLED_CATEGORIES` is honoured from `.env` too.
- `serverInfo.version` reported over MCP now matches the package version (was hardcoded `2.0.0`).

## [2.3.0] - 2026-05-28

### Added
- `BEXIO_ENABLED_CATEGORIES` env var: comma-separated whitelist of tool categories to register, to reduce system-prompt token usage for focused workflows or smaller models. Empty/unset registers all tools (backward compatible). Thanks to @Fabrik4 (#5).

### Fixed (write operations & schemas, from live API testing)
Incorporated fixes from @ueliwyss (#4), verified against the live Bexio API:
- Edit operations (quote/order/invoice) use a writable-field whitelist and supply Bexio-required defaults (`nb_decimals_amount`, `nb_decimals_price`, `is_compact_view`) that GET doesn't return, fixing PUT rejections.
- Copy (quote/invoice) sends the required `contact_id` (fetched from the source document).
- Subtotal/pagebreak position creation sends the non-empty body Bexio requires.
- `search_bills` uses GET (Bexio v4.0 rejects POST /search for bills); `search_*` tools accept a `query`/`field`/`operator`/`filters` shape.
- Schema corrections: `create_project` required fields; `create_fictional_user` (`email` required, `salutation_type` male/female); `create_additional_address` uses `street_name`/`house_number`; `create_note` only sends `is_public` when provided; `update_contact_relation` fetch-then-merge for partial updates; `create_timesheet` uses the nested `tracking` object; comments are nested under their document.

### Fixed (Bexio API v3.0/v4.0 endpoint migration)
Bexio retired a large set of v2.0 endpoints; the tools below were calling dead paths (404/400) and now target the current API. Verified live against a real Bexio account except where noted.

- Currencies → `/3.0/currencies`; bank accounts → `/3.0/banking/accounts`
- Calendar years, business years, VAT periods → `/3.0/accounting/{calendar_years,business_years,vat_periods}`
- Permissions → `/3.0/permissions`; current user → `/3.0/users/me`; fictional users → `/3.0/fictional_users` (update is PATCH)
- Document templates → `/3.0/document_templates`; files → `/3.0/files` (update is PATCH; upload/download hit v3.0 directly)
- Invoice reminders → `/2.0/kb_invoice/{id}/kb_reminder` (was `/reminder`, 404)
- Expenses → `/4.0/expenses` (moved out of `/4.0/purchase/expenses`)
- Employees → `/4.0/payroll/employees`; **employee IDs are now UUID strings** (were integers)
- Absences → nested `/4.0/payroll/employees/{employee_id}/absences`; `list_absences` now requires `employee_id` and `business_year`; absence IDs are strings
- `list_outgoing_payments` now requires `bill_id` (Bexio lists outgoing payments per bill; previously returned HTTP 400)
- IBAN/QR payments → nested `/3.0/banking/bank_accounts/{bank_account_id}/...`; `get_*`/`update_*` now require `bank_account_id`
- Project milestones → `/3.0/projects/{id}/milestones`; work packages → `/3.0/projects/{id}/packages`; project unarchive action renamed to `reactivate`
- Quote actions corrected to Bexio's names: decline→`reject`, revert→`revertIssue`, create-order→`order`, create-invoice→`invoice`; order create-delivery→`delivery`, create-invoice→`invoice`
- Contact restore now uses PATCH
- `list_payroll_documents` returns a clear error (Bexio v4.0 has no payroll-documents list endpoint)
- `makeVersionedRequest` now normalizes errors to `McpError` (status-based recovery hints; fixes payroll module availability detection)

### Notes
- **Not live-verified on the test account (HTTP 403 — module/scope restricted):** purchase orders (`/3.0/purchase_orders`), stock locations/areas (`/2.0/stock_place`, `/2.0/stock`). Paths follow the current Bexio API; confirm with an account that has these modules enabled.
- Endpoints still served on v2.0 (contacts, invoices, orders, quotes, accounts, items, notes, tasks, reference data) are unchanged.

## [2.2.1] - 2026-05-27

### Fixed
- **Tool parameters were silently dropped for all parametrized tools.** Tools were registered with an empty input schema, so `tools/list` advertised `properties: {}` to MCP clients (e.g. Claude Desktop). Clients stripped every argument before sending, and handlers then reported each required field as `undefined`. Only parameterless tools worked. Tool definitions' JSON-Schema `inputSchema` is now converted to a Zod shape and passed to the SDK, so the full parameter schema is exposed to clients and arguments reach the handlers (new `src/schema-converter.ts`).
- Stringified numbers sent by clients (e.g. `"170"`, `"100.00"`) are now coerced to numbers at the schema boundary, so write tools like `create_manual_entry` accept them.
- `get_journal` now uses `GET /3.0/accounting/journal` (was the non-existent v2.0 `/journal`, which returned 404).
- Manual entries (`list/create/update/delete_manual_entry`) now use `/3.0/accounting/manual_entries` (was the non-existent v2.0 `/manual_entry`, which returned 404). `get_manual_entry` resolves an entry from the list, since Bexio has no single-entry show endpoint.

## [2.2.0] - 2026-03-03

### Added
- Contact CRUD operations: create, edit, delete, and bulk-delete for contacts and companies
- Tasks domain with 8 tools for task management
- Notes domain with 6 tools for contact and company notes
- Sales document completion: quote, order, invoice, and reminder gap tools for full lifecycle coverage
- Position management for all 7 document types (quotes, orders, invoices): default, item, text, subtotal, discount, pagebreak, and sub-position CRUD
- Stock locations and stock areas management
- Real users listing and document settings tools
- Additional reference data tools: edit/search for countries, languages, currencies, titles, salutations

### Fixed
- editOrder, editOrderRepetition, and editInvoice now correctly use PUT instead of POST

### Changed
- Tool count expanded from 221 to 310 tools across 25 domain modules

## [2.1.0] - 2026-02-23

### Fixed
- Bills, expenses, and outgoing payments now use Bexio v4.0 API (`/4.0/purchase/bills`, `/4.0/purchase/expenses`, `/4.0/purchase/payments`) — fixes 404 errors from deprecated v2.0 endpoints
- Purchase orders now use Bexio v3.0 API (`/3.0/purchase_order`)

### Changed
- Bill, expense, and outgoing payment IDs are now UUID strings (previously integers) to match v4.0 API
- Outgoing payments use a flat endpoint (no longer nested under bills)
- All v3.0/v4.0 purchase endpoints use PUT for updates (previously POST)
- Added reusable `makeVersionedRequest` helper for non-v2.0 API calls; refactored tax endpoints to use it

## [2.0.11] - 2026-02-06

### Changed
- Restructured README with clearer install instructions
- MCPB extension download from Releases is now the primary install option
- Added Claude Desktop install path (Extensions > Advanced Settings > Install Extension)

## [2.0.9] - 2026-02-02

### Fixed
- Corrected `mcpName` case to match GitHub organization (`PromptPartner`)
- Shortened server.json description to meet registry 100-char limit

## [2.0.8] - 2026-02-02

### Added
- MCP Registry support with `mcpName` identifier
- `server.json` manifest for registry submission
- `PUBLISHING.md` guide for release workflow

## [2.0.0] - 2026-02-02

### Added
- Complete Bexio API coverage with 221 tools across all domains
- Interactive UI previews for invoices, contacts, and dashboard
- Swiss QR-bill and IBAN payment support (ISO 20022 compliant)
- Project management with milestones, work packages, and time tracking
- Accounting tools: chart of accounts, manual entries, VAT periods
- Purchase cycle: bills, expenses, purchase orders, outgoing payments
- File management with upload/download capabilities
- Payroll tools with automatic module detection
- MCPB bundle for one-click Claude Desktop installation
- Dual transport: stdio (Claude Desktop) and HTTP (n8n/automation)

### Changed
- Complete rewrite with MCP SDK 1.25.2
- Modular architecture with domain-organized code
- Zod 3.25.76 for improved validation

### Technical
- 221 tools organized into 10 domain modules
- TypeScript with strict mode
- Vitest for testing
- Vite for UI bundling

## [1.0.0] - 2025

Initial implementation by [Sebastian Bryner](https://www.linkedin.com/in/sebastian-bryner/) of [bryner.tech](https://bryner.tech/).

### Added
- Initial Bexio MCP server with 83 tools
- Core domains: contacts, invoices, quotes, orders, payments
- MCP SDK 0.5.0 integration
- Basic Bexio API client

[unreleased]: https://github.com/promptpartner/bexio-mcp-server/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/promptpartner/bexio-mcp-server/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/promptpartner/bexio-mcp-server/compare/v2.0.11...v2.1.0
[2.0.11]: https://github.com/promptpartner/bexio-mcp-server/compare/v2.0.10...v2.0.11
[2.0.9]: https://github.com/promptpartner/bexio-mcp-server/compare/v2.0.8...v2.0.9
[2.0.8]: https://github.com/promptpartner/bexio-mcp-server/compare/v2.0.0...v2.0.8
[2.0.0]: https://github.com/promptpartner/bexio-mcp-server/releases/tag/v2.0.0
[1.0.0]: https://bryner.tech/
