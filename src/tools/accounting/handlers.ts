/**
 * Accounting tool handlers.
 * Implements the logic for each accounting tool.
 *
 * IMPORTANT: create_manual_entry transforms flat MCP params to nested Bexio API structure.
 * Bexio validates double-entry rules server-side (debits must equal credits).
 */

import { BexioClient } from "../../bexio-client.js";
import { McpError } from "../../shared/errors.js";
import { readUploadSource } from "../../shared/upload-source.js";
import {
  // Accounts
  ListAccountsParamsSchema,
  GetAccountParamsSchema,
  CreateAccountParamsSchema,
  SearchAccountsParamsSchema,
  // Account Groups
  ListAccountGroupsParamsSchema,
  // Calendar Years
  ListCalendarYearsParamsSchema,
  GetCalendarYearParamsSchema,
  // Business Years
  ListBusinessYearsParamsSchema,
  // Manual Entries
  ListManualEntriesParamsSchema,
  GetManualEntryParamsSchema,
  CreateManualEntryParamsSchema,
  CreateManualGroupEntryParamsSchema,
  UpdateManualEntryParamsSchema,
  DeleteManualEntryParamsSchema,
  GetNextManualEntryRefNrParamsSchema,
  // Manual Entry Files
  ListManualEntryFilesParamsSchema,
  GetManualEntryFileParamsSchema,
  AttachFileToManualEntryParamsSchema,
  DetachFileFromManualEntryParamsSchema,
  // VAT Periods
  ListVatPeriodsParamsSchema,
  // Journal
  GetJournalParamsSchema,
  // Account Balances
  GetAccountBalancesParamsSchema,
  GetBusinessYearParamsSchema,
  GetVatPeriodParamsSchema,
  CreateCalendarYearParamsSchema,
  SearchCalendarYearsParamsSchema,
} from "../../types/index.js";

// bexio returns the whole file as base64 in `data` (on get and on attach); keep it out
// of the context. download_file fetches the content when it is needed.
function withoutFileContent(file: unknown): unknown {
  if (!file || typeof file !== "object" || !("data" in file)) return file;
  const { data: _data, ...meta } = file as Record<string, unknown>;
  return { ...meta, content: "omitted, use download_file with this file_id" };
}

export type HandlerFn = (
  client: BexioClient,
  args: unknown
) => Promise<unknown>;

export const handlers: Record<string, HandlerFn> = {
  // ===== ACCOUNTS - Chart of Accounts (ACCT-01) =====
  list_accounts: async (client, args) => {
    const params = ListAccountsParamsSchema.parse(args);
    return client.listAccounts(params);
  },

  get_account: async (client, args) => {
    const { account_id } = GetAccountParamsSchema.parse(args);
    const account = await client.getAccount(account_id);
    if (!account) {
      throw McpError.notFound("Account", account_id);
    }
    return account;
  },

  create_account: async (client, args) => {
    const params = CreateAccountParamsSchema.parse(args);
    return client.createAccount(params);
  },

  search_accounts: async (client, args) => {
    const { search_criteria } = SearchAccountsParamsSchema.parse(args);
    return client.searchAccounts(search_criteria);
  },

  // ===== ACCOUNT GROUPS (ACCT-02) =====
  list_account_groups: async (client, args) => {
    const params = ListAccountGroupsParamsSchema.parse(args);
    return client.listAccountGroups(params);
  },

  // ===== CALENDAR YEARS (ACCT-03) =====
  list_calendar_years: async (client, args) => {
    const params = ListCalendarYearsParamsSchema.parse(args);
    return client.listCalendarYears(params);
  },

  get_calendar_year: async (client, args) => {
    const { year_id } = GetCalendarYearParamsSchema.parse(args);
    const year = await client.getCalendarYear(year_id);
    if (!year) {
      throw McpError.notFound("Calendar Year", year_id);
    }
    return year;
  },

  // ===== BUSINESS YEARS (ACCT-04) =====
  list_business_years: async (client, args) => {
    const params = ListBusinessYearsParamsSchema.parse(args);
    return client.listBusinessYears(params);
  },

  // ===== MANUAL ENTRIES (ACCT-05) =====
  list_manual_entries: async (client, args) => {
    const params = ListManualEntriesParamsSchema.parse(args);
    return client.listManualEntries(params);
  },

  get_manual_entry: async (client, args) => {
    const { entry_id } = GetManualEntryParamsSchema.parse(args);
    const entry = await client.getManualEntry(entry_id);
    if (!entry) {
      throw McpError.notFound("Manual Entry", entry_id);
    }
    return entry;
  },

  create_manual_entry: async (client, args) => {
    const params = CreateManualEntryParamsSchema.parse(args);

    // Transform flat MCP params to Bexio API nested structure
    // Bexio expects an entries array even for single-entry bookings
    const entryData = {
      type: params.type || "manual_single_entry",
      date: params.date,
      reference_nr: params.reference_nr,
      entries: [{
        debit_account_id: params.debit_account_id,
        credit_account_id: params.credit_account_id,
        tax_id: params.tax_id,
        tax_account_id: params.tax_account_id,
        description: params.description,
        amount: params.amount,
        // bexio answers a bare 422 when a line has no currency; default to the
        // mandate's base currency rather than assuming id 1.
        currency_id: params.currency_id ?? (await client.getBaseCurrencyId()),
        currency_factor: params.currency_factor,
      }],
    };

    return client.createManualEntry(entryData);
  },

  create_manual_group_entry: async (client, args) => {
    const params = CreateManualGroupEntryParamsSchema.parse(args);

    // bexio rejects lines without their own date/currency with a bare 422, so inherit
    // the document-level values wherever a line does not set its own. The document
    // currency defaults to the mandate's base currency, looked up only when needed.
    const needsDefault =
      params.currency_id === undefined && params.entries.some((l) => l.currency_id === undefined);
    const documentCurrency = params.currency_id ?? (needsDefault ? await client.getBaseCurrencyId() : undefined);
    const entries = params.entries.map((line) => ({
      date: line.date ?? params.date,
      debit_account_id: line.debit_account_id,
      credit_account_id: line.credit_account_id,
      tax_id: line.tax_id,
      tax_account_id: line.tax_account_id,
      description: line.description,
      amount: line.amount,
      currency_id: line.currency_id ?? documentCurrency,
      currency_factor: line.currency_factor ?? params.currency_factor,
    }));

    return client.createManualGroupEntry({
      date: params.date,
      reference_nr: params.reference_nr,
      entries,
    });
  },

  update_manual_entry: async (client, args) => {
    const { entry_id, entry_data } = UpdateManualEntryParamsSchema.parse(args);
    return client.updateManualEntry(entry_id, entry_data);
  },

  delete_manual_entry: async (client, args) => {
    const { entry_id } = DeleteManualEntryParamsSchema.parse(args);
    return client.deleteManualEntry(entry_id);
  },

  get_next_manual_entry_ref_nr: async (client, args) => {
    GetNextManualEntryRefNrParamsSchema.parse(args ?? {});
    return client.getNextManualEntryRefNr();
  },

  // ===== MANUAL ENTRY FILES =====
  list_manual_entry_files: async (client, args) => {
    const { manual_entry_id, line_id, limit, offset } = ListManualEntryFilesParamsSchema.parse(args);
    return client.listManualEntryFiles(manual_entry_id, line_id, { limit, offset });
  },

  get_manual_entry_file: async (client, args) => {
    const { manual_entry_id, line_id, file_id } = GetManualEntryFileParamsSchema.parse(args);
    const file = await client.getManualEntryFile(manual_entry_id, line_id, file_id);
    if (!file) throw McpError.notFound("Manual entry file", file_id);
    return withoutFileContent(file);
  },

  attach_file_to_manual_entry: async (client, args) => {
    const params = AttachFileToManualEntryParamsSchema.parse(args);
    const { name, bytes, contentType } = await readUploadSource(params);
    const created = await client.attachManualEntryFile(params.manual_entry_id, params.line_id, name, bytes, contentType);
    return Array.isArray(created) ? created.map(withoutFileContent) : withoutFileContent(created);
  },

  detach_file_from_manual_entry: async (client, args) => {
    const { manual_entry_id, line_id, file_id } = DetachFileFromManualEntryParamsSchema.parse(args);
    return client.detachManualEntryFile(manual_entry_id, line_id, file_id);
  },

  // ===== VAT PERIODS (ACCT-06) =====
  list_vat_periods: async (client, args) => {
    const params = ListVatPeriodsParamsSchema.parse(args);
    return client.listVatPeriods(params);
  },

  // ===== ACCOUNTING JOURNAL (ACCT-07) =====
  get_journal: async (client, args) => {
    const params = GetJournalParamsSchema.parse(args);
    return client.getJournal(params);
  },

  // ===== ACCOUNT BALANCES / SALDENLISTE (ACCT-08) =====
  get_account_balances: async (client, args) => {
    const params = GetAccountBalancesParamsSchema.parse(args);
    return client.getAccountBalances(params);
  },

  get_business_year: async (client, args) => {
    const { business_year_id } = GetBusinessYearParamsSchema.parse(args);
    return client.getBusinessYear(business_year_id);
  },

  get_vat_period: async (client, args) => {
    const { vat_period_id } = GetVatPeriodParamsSchema.parse(args);
    return client.getVatPeriod(vat_period_id);
  },

  create_calendar_year: async (client, args) => {
    return client.createCalendarYear(CreateCalendarYearParamsSchema.parse(args));
  },

  search_calendar_years: async (client, args) => {
    const { search_criteria, limit, offset } = SearchCalendarYearsParamsSchema.parse(args);
    return client.searchCalendarYears(search_criteria, { limit, offset });
  },
};
