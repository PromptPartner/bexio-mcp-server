/**
 * Bexio API Client.
 * Handles all HTTP communication with the Bexio API.
 * Uses logger for all output (no console.log).
 */

import axios, { AxiosInstance, AxiosResponse } from "axios";
import { logger } from "./logger.js";
import { McpError, bexioErrorMessage } from "./shared/errors.js";
import { refreshConfigured, refreshAccessToken } from "./oauth-refresh.js";
import {
  BexioConfig,
  PaginationParams,
  ContactSearchParams,
  InvoiceSearchParams,
  InvoiceCreate,
  OrderCreate,
  SearchCriteria,
} from "./types/index.js";

export class BexioClient {
  private client: AxiosInstance;
  private config: BexioConfig;
  private baseCurrencyId?: Promise<number>;

  constructor(config: BexioConfig) {
    this.config = config;
    this.client = axios.create({
      baseURL: config.baseUrl,
      headers: {
        Authorization: `Bearer ${config.apiToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      timeout: 30000,
    });

    // Response interceptor: refresh an expired OAuth token once, then normalize
    // whatever is left into an McpError.
    //
    // An OAuth access token lives one hour, so a long-running server will meet
    // 401 in the middle of ordinary work. Retrying once here keeps that
    // invisible, which is what makes a scope-limited token practical to use
    // at all — see oauth-refresh.ts. A Personal Access Token configures no
    // refresh, so nothing changes for it.
    this.client.interceptors.response.use(
      (response) => response,
      // Deliberately NOT async: every path except the refresh keeps throwing
      // synchronously, exactly as before. Only the 401 branch returns a
      // promise, because only it has to await.
      (error) => {
        const original = error?.config;
        if (
          error?.response?.status === 401 &&
          refreshConfigured() &&
          original &&
          // Retry a given request once. Without this a token rejected for some
          // reason other than expiry would loop.
          !original.__bexioRetried
        ) {
          original.__bexioRetried = true;
          return this.refreshAndRetry(original);
        }
        throw BexioClient.toMcpError(error, original?.url, original?.method);
      }
    );
  }

  /**
   * Refresh the access token and replay the request that met the 401, once.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async refreshAndRetry(original: any): Promise<AxiosResponse> {
    let token: string;
    try {
      token = await refreshAccessToken();
    } catch (refreshError) {
      // Surface why the refresh failed — that message says what to do — rather
      // than the original 401, which only says "unauthorized".
      throw McpError.bexioApi((refreshError as Error).message, 401, {
        url: original.url,
        method: original.method,
      });
    }
    this.setApiToken(token);
    original.headers = { ...original.headers, Authorization: `Bearer ${token}` };
    return this.client.request(original);
  }

  /**
   * Point this client at a new access token.
   *
   * Both the axios instance and `config.apiToken` are updated: the binary and
   * multipart paths (PDF download, file upload) build their own headers from
   * `config.apiToken` and would otherwise keep presenting the expired one.
   */
  private setApiToken(token: string): void {
    this.config.apiToken = token;
    this.client.defaults.headers["Authorization"] = `Bearer ${token}`;
  }

  /**
   * The same refresh-once-on-401 for the calls that bypass the shared instance and
   * its interceptor: v3.0/v4.0 requests, binary downloads and multipart uploads.
   * `send` must build its headers (and any stream body) on each call, so the retry
   * presents the new token and a body that has not been read yet.
   */
  private async withAuthRetry<T>(send: () => Promise<T>): Promise<T> {
    try {
      return await send();
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (status !== 401 || !refreshConfigured()) throw error;
      let token: string;
      try {
        token = await refreshAccessToken();
      } catch (refreshError) {
        throw McpError.bexioApi((refreshError as Error).message, 401);
      }
      this.setApiToken(token);
      return send();
    }
  }

  /**
   * Normalize any failed bexio call into an McpError. Every transport path (the shared
   * v2.0 instance, versioned v3.0/v4.0 calls, multipart upload, binary downloads) goes
   * through here, so bexio's `errors` details and the status-based recovery hints reach
   * the caller instead of a bare "Request failed with status code NNN".
   */
  private static toMcpError(error: unknown, url?: string, method?: string): McpError {
    if (error instanceof McpError) return error;
    if (axios.isAxiosError(error)) {
      if (error.response) {
        const message = bexioErrorMessage(error.response.data, error.response.statusText);
        return McpError.bexioApi(message, error.response.status, { url, method });
      }
      if (error.request) {
        return McpError.bexioApi("No response received from server", undefined, {
          error: "NETWORK_ERROR",
        });
      }
    }
    return McpError.internal(error instanceof Error ? error.message : String(error));
  }

  private async makeRequest<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
    endpoint: string,
    params?: Record<string, unknown> | PaginationParams,
    data?: unknown
  ): Promise<T> {
    logger.debug(`${method} ${endpoint}`, { params, hasData: !!data });
    const response: AxiosResponse<T> = await this.client.request({
      method,
      url: endpoint,
      params,
      data,
    });
    return response.data;
  }

  /**
   * Make a request to a non-default API version (e.g. 3.0, 4.0).
   * Bypasses the v2.0 baseURL by constructing the full URL directly.
   */
  private async makeVersionedRequest<T = unknown>(
    version: string,
    method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
    endpoint: string,
    params?: Record<string, unknown> | PaginationParams,
    data?: unknown
  ): Promise<T> {
    const url = `https://api.bexio.com/${version}/${endpoint}`;
    logger.debug(`${method} ${url}`, { params, hasData: !!data });
    try {
      const response: AxiosResponse<T> = await this.withAuthRetry(() =>
        axios.request({
          method,
          url,
          headers: {
            Authorization: `Bearer ${this.config.apiToken}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          params,
          data,
        })
      );
      return response.data;
    } catch (error) {
      // This call bypasses the shared axios instance's interceptor, so normalize
      // errors to McpError here the same way (status-based recovery hints, and so
      // callers like the payroll module probe can inspect statusCode).
      throw BexioClient.toMcpError(error, url, method);
    }
  }

  // ===== CONTACT GROUPS =====
  async listContactGroups(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/contact_group", params);
  }

  async getContactGroup(groupId: number): Promise<unknown> {
    return this.makeRequest("GET", `/contact_group/${groupId}`);
  }

  async createContactGroup(data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", "/contact_group", undefined, data);
  }

  async deleteContactGroup(groupId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/contact_group/${groupId}`);
  }

  async updateContactGroup(groupId: number, data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", `/contact_group/${groupId}`, undefined, data);
  }

  async searchContactGroups(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/contact_group/search", { limit }, criteria);
  }

  // ===== CONTACT SECTORS =====
  async listContactSectors(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/contact_branch", params);
  }

  async getContactSector(sectorId: number): Promise<unknown> {
    const sectors = (await this.makeRequest("GET", "/contact_branch")) as Array<{ id?: number }>;
    return sectors.find((s) => s.id === sectorId) ?? null;
  }

  async searchContactSectors(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/contact_branch/search", { limit }, criteria);
  }

  // ===== SALUTATIONS =====
  async listSalutations(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/salutation", params);
  }

  async getSalutation(salutationId: number): Promise<unknown> {
    return this.makeRequest("GET", `/salutation/${salutationId}`);
  }

  async createSalutation(data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", "/salutation", undefined, data);
  }

  async deleteSalutation(salutationId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/salutation/${salutationId}`);
  }

  async updateSalutation(salutationId: number, data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", `/salutation/${salutationId}`, undefined, data);
  }

  async searchSalutations(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/salutation/search", { limit }, criteria);
  }

  // ===== TITLES =====
  async listTitles(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/title", params);
  }

  async getTitle(titleId: number): Promise<unknown> {
    return this.makeRequest("GET", `/title/${titleId}`);
  }

  async createTitle(data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", "/title", undefined, data);
  }

  async deleteTitle(titleId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/title/${titleId}`);
  }

  async updateTitle(titleId: number, data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", `/title/${titleId}`, undefined, data);
  }

  async searchTitles(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/title/search", { limit }, criteria);
  }

  // ===== COUNTRIES =====
  async listCountries(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/country", params);
  }

  async getCountry(countryId: number): Promise<unknown> {
    return this.makeRequest("GET", `/country/${countryId}`);
  }

  async updateCountry(countryId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/country/${countryId}`, undefined, data);
  }

  /** Search countries by name (bexio search, criteria "like"). */
  async searchCountries(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/country/search", { limit }, criteria);
  }

  async createCountry(data: { name: string; name_short: string; iso3166_alpha2: string }): Promise<unknown> {
    return this.makeRequest("POST", "/country", undefined, data);
  }

  async deleteCountry(countryId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/country/${countryId}`);
  }

  // ===== LANGUAGES =====
  async listLanguages(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/language", params);
  }

  async getLanguage(languageId: number): Promise<unknown> {
    return this.makeRequest("GET", `/language/${languageId}`);
  }

  /** Search languages by name (bexio search, criteria "like"). */
  async searchLanguages(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/language/search", { limit }, criteria);
  }

  async createLanguage(data: { name: string; iso_639_1: string }): Promise<unknown> {
    return this.makeRequest("POST", "/language", undefined, data);
  }

  // ===== UNITS =====
  async listUnits(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/unit", params);
  }

  async getUnit(unitId: number): Promise<unknown> {
    return this.makeRequest("GET", `/unit/${unitId}`);
  }

  async updateUnit(unitId: number, data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", `/unit/${unitId}`, undefined, data);
  }

  /** Search units by name (bexio search, criteria "like"). */
  async searchUnits(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/unit/search", { limit }, criteria);
  }

  async createUnit(data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", "/unit", undefined, data);
  }

  async deleteUnit(unitId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/unit/${unitId}`);
  }

  // ===== COMPANY PROFILE =====
  async getCompanyProfile(profileId?: number): Promise<unknown> {
    return profileId === undefined
      ? this.makeRequest("GET", "/company_profile")
      : this.makeRequest("GET", `/company_profile/${profileId}`);
  }

  async updateCompanyProfile(data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", "/company_profile", undefined, data);
  }

  /**
   * The mandate's base currency id. Used as the default currency for manual entries:
   * bexio rejects a posting line without one, and currency ids are global (1 = CHF,
   * 2 = EUR, ...), so a hard-coded 1 would book an EUR mandate's entries in CHF.
   * bexio's spec lists company_profile.base_currency_id, but the live API does not
   * return it; every journal row carries base_currency_id, so one row is read as the
   * fallback. Asked once per client; 1 only if both are absent (an empty mandate).
   */
  async getBaseCurrencyId(): Promise<number> {
    const valid = (v: unknown): number | undefined => {
      const n = Number(v);
      return Number.isInteger(n) && n > 0 ? n : undefined;
    };
    this.baseCurrencyId ??= (async () => {
      const raw = await this.makeRequest<unknown>("GET", "/company_profile");
      const profile = (Array.isArray(raw) ? raw[0] : raw) as
        | { base_currency_id?: unknown; base_currency?: { id?: unknown } }
        | undefined;
      const fromProfile = valid(profile?.base_currency_id ?? profile?.base_currency?.id);
      if (fromProfile) return fromProfile;

      const rows = await this.makeVersionedRequest<Array<{ base_currency_id?: unknown }>>(
        "3.0", "GET", "accounting/journal", { limit: 1 }
      );
      const fromJournal = valid(Array.isArray(rows) ? rows[0]?.base_currency_id : undefined);
      if (fromJournal) return fromJournal;

      logger.warn("getBaseCurrencyId: no base currency in company profile or journal; defaulting to currency 1.");
      return 1;
    })();
    try {
      return await this.baseCurrencyId;
    } catch (err) {
      this.baseCurrencyId = undefined; // don't cache a failed lookup
      throw err;
    }
  }

  // ===== PERMISSIONS (v3.0 API; v2.0 /permission returns 404) =====
  async listPermissions(): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", "permissions");
  }

  // ===== PAYMENT TYPES =====
  async listPaymentTypes(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/payment_type", params);
  }

  async getPaymentType(paymentTypeId: number): Promise<unknown> {
    return this.makeRequest("GET", `/payment_type/${paymentTypeId}`);
  }

  /** Search payment types by name (bexio search, criteria "like"). */
  async searchPaymentTypes(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/payment_type/search", { limit }, criteria);
  }

  async createPaymentType(data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", "/payment_type", undefined, data);
  }

  // ===== BANK ACCOUNTS (v3.0 banking API; v2.0 /bank_account returns 404) =====
  async listBankAccounts(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "banking/accounts", params);
  }

  async getBankAccount(accountId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `banking/accounts/${accountId}`);
  }

  // ===== CURRENCIES (v3.0 API; v2.0 /currency returns 404) =====
  async listCurrencies(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "currencies", params);
  }

  async getCurrency(currencyId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `currencies/${currencyId}`);
  }

  async createCurrency(data: { name: string; round_factor: number }): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", "currencies", undefined, data);
  }

  async updateCurrency(currencyId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PATCH", `currencies/${currencyId}`, undefined, data);
  }

  async deleteCurrency(currencyId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `currencies/${currencyId}`);
  }

  // Exchange rates + ISO currency codes (added by Bexio in 2024). Verified live:
  // exchange rates are nested PER currency (/3.0/currencies/{id}/exchange_rates);
  // codes are a flat list (/3.0/currencies/codes).
  async getCurrencyExchangeRates(
    currencyId: number,
    params: { date?: string } = {}
  ): Promise<unknown[]> {
    return this.makeVersionedRequest(
      "3.0",
      "GET",
      `currencies/${currencyId}/exchange_rates`,
      params
    );
  }

  async listCurrencyCodes(): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "currencies/codes");
  }

  // ===== IBAN PAYMENTS (Swiss ISO 20022) =====
  async createIbanPayment(data: {
    bank_account_id: number;
    iban: string;
    instructed_amount: { currency: string; amount: number };
    recipient: {
      name: string;
      street?: string;
      house_number?: string;
      zip: string;
      city: string;
      country_code: string;
    };
    execution_date: string;
    message?: string;
    is_salary_payment?: boolean;
    allowance_type?: string;
  }): Promise<unknown> {
    // v3.0 banking API: payments are nested under the bank account.
    return this.makeVersionedRequest("3.0", "POST", `banking/bank_accounts/${data.bank_account_id}/iban_payments`, undefined, data);
  }

  // ===== BANKING PAYMENTS (v4.0) =====
  // bexio's current payment API (2025-09-19). It replaces the 3.0 iban_payments /
  // qr_payments endpoints, which bexio marked deprecated. The list is wrapped:
  // { query, sort-by, pagination, results }.
  async listBankingPayments(params: { "filter-by"?: string; page?: number; "per-page"?: number } = {}): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", "banking/payments", params);
  }

  async getBankingPayment(paymentId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", `banking/payments/${paymentId}`);
  }

  async createBankingPayment(data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", "banking/payments", undefined, data);
  }

  async updateBankingPayment(paymentId: string, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "PUT", `banking/payments/${paymentId}`, undefined, data);
  }

  /** Cancel a payment; bexio allows it only in status downloaded, transferred or error. */
  async cancelBankingPayment(paymentId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", `banking/payments/${paymentId}/cancel`);
  }

  async deleteBankingPayment(paymentId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "DELETE", `banking/payments/${paymentId}`);
  }

  async getIbanPayment(bankAccountId: number, paymentId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `banking/bank_accounts/${bankAccountId}/iban_payments/${paymentId}`);
  }

  async updateIbanPayment(bankAccountId: number, paymentId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PATCH", `banking/bank_accounts/${bankAccountId}/iban_payments/${paymentId}`, undefined, data);
  }

  // ===== QR PAYMENTS (Swiss QR-invoice standard) =====
  async createQrPayment(data: {
    bank_account_id: number;
    iban: string;
    instructed_amount: { currency: string; amount: number };
    recipient: {
      name: string;
      street?: string;
      house_number?: string;
      zip: string;
      city: string;
      country_code: string;
    };
    execution_date: string;
    qr_reference_nr?: string;
    additional_information?: string;
  }): Promise<unknown> {
    // v3.0 banking API: payments are nested under the bank account.
    return this.makeVersionedRequest("3.0", "POST", `banking/bank_accounts/${data.bank_account_id}/qr_payments`, undefined, data);
  }

  async getQrPayment(bankAccountId: number, paymentId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `banking/bank_accounts/${bankAccountId}/qr_payments/${paymentId}`);
  }

  async updateQrPayment(bankAccountId: number, paymentId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PATCH", `banking/bank_accounts/${bankAccountId}/qr_payments/${paymentId}`, undefined, data);
  }

  // ===== ORDERS =====
  async listOrders(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/kb_order", params);
  }

  async getOrder(orderId: number): Promise<unknown> {
    return this.makeRequest("GET", `/kb_order/${orderId}`);
  }

  async createOrder(orderData: OrderCreate): Promise<unknown> {
    return this.makeRequest("POST", "/kb_order", undefined, orderData);
  }

  async searchOrders(searchFilters: Array<{ field: string; operator: string; value: unknown }>, queryParams?: { limit?: number }): Promise<unknown[]> {
    return this.makeRequest("POST", "/kb_order/search", queryParams, searchFilters);
  }

  async searchOrdersByContactId(contactId: number): Promise<unknown[]> {
    const searchParams = [
      { field: "contact_id", operator: "=", value: contactId.toString() },
    ];
    return this.makeRequest("POST", "/kb_order/search", undefined, searchParams);
  }

  async createDeliveryFromOrder(orderId: number): Promise<unknown> {
    // Bexio action is "delivery" (not "create_delivery").
    return this.makeRequest("POST", `/kb_order/${orderId}/delivery`);
  }

  async createInvoiceFromOrder(orderId: number): Promise<unknown> {
    // Bexio action is "invoice" (not "create_invoice").
    return this.makeRequest("POST", `/kb_order/${orderId}/invoice`);
  }

  async editOrder(orderId: number, orderData: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/kb_order/${orderId}`, undefined, orderData);
  }

  async deleteOrder(orderId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/kb_order/${orderId}`);
  }

  async getOrderPdf(orderId: number): Promise<unknown> {
    const response = await this.client.get(`/kb_order/${orderId}/pdf`, {
      responseType: "arraybuffer",
    });
    const base64 = Buffer.from(response.data).toString("base64");
    return { content: base64, content_type: "application/pdf", filename: `order_${orderId}.pdf` };
  }

  async getOrderRepetition(orderId: number): Promise<unknown> {
    return this.makeRequest("GET", `/kb_order/${orderId}/repetition`);
  }

  // An order has at most one repetition; bexio addresses it by the order id alone
  // (/kb_order/{id}/repetition). There is no /repetition/{repetition_id} route.
  async editOrderRepetition(orderId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/kb_order/${orderId}/repetition`, undefined, data);
  }

  async deleteOrderRepetition(orderId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/kb_order/${orderId}/repetition`);
  }

  // ===== CONTACTS =====
  async listContacts(params: ContactSearchParams = {}): Promise<unknown[]> {
    const searchParams: Record<string, unknown> = {
      limit: params.limit ?? 50,
      offset: params.offset ?? 0,
    };

    if (params.search_term) {
      searchParams["search"] = params.search_term;
    }
    if (params.contact_type_id) {
      searchParams["contact_type_id"] = params.contact_type_id;
    }

    return this.makeRequest("GET", "/contact", searchParams);
  }

  async getContact(contactId: number): Promise<unknown> {
    return this.makeRequest("GET", `/contact/${contactId}`);
  }

  async searchContacts(query: string, limit = 50): Promise<unknown[]> {
    const searchCriteria: SearchCriteria[] = [
      { field: "name_1", value: query, criteria: "like" },
    ];
    return this.advancedSearchContacts(searchCriteria, limit);
  }

  async advancedSearchContacts(
    searchCriteria: SearchCriteria[],
    limit = 50
  ): Promise<unknown[]> {
    const params = { limit };
    return this.makeRequest("POST", "/contact/search", params, searchCriteria);
  }

  async findContactByNumber(contactNumber: string): Promise<unknown> {
    const searchCriteria: SearchCriteria[] = [
      { field: "nr", value: contactNumber, criteria: "=" },
    ];
    const contacts = await this.advancedSearchContacts(searchCriteria, 1);

    if (Array.isArray(contacts) && contacts.length > 0) {
      return contacts[0];
    }

    throw McpError.notFound("Contact", contactNumber);
  }

  async findContactByName(name: string): Promise<unknown[]> {
    const searchCriteria: SearchCriteria[] = [
      { field: "name_1", value: name, criteria: "like" },
    ];
    return this.advancedSearchContacts(searchCriteria, 100);
  }

  async updateContact(
    contactId: number,
    contactData: Record<string, unknown>
  ): Promise<unknown> {
    return this.makeRequest("POST", `/contact/${contactId}`, undefined, contactData);
  }

  async createContact(data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", "/contact", undefined, data);
  }

  async deleteContact(contactId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/contact/${contactId}`);
  }

  async bulkCreateContacts(
    contacts: Record<string, unknown>[]
  ): Promise<{ results: Array<{ success: true; contact: unknown } | { success: false; error: string }>; summary: { created: number; failed: number; total: number } }> {
    const results: Array<{ success: true; contact: unknown } | { success: false; error: string }> = [];
    for (const contactData of contacts) {
      try {
        const contact = await this.makeRequest("POST", "/contact", undefined, contactData);
        results.push({ success: true, contact });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        results.push({ success: false, error: message });
      }
    }
    const created = results.filter((r) => r.success).length;
    return {
      results,
      summary: { created, failed: results.length - created, total: results.length },
    };
  }

  async restoreContact(contactId: number): Promise<unknown> {
    // Bexio uses PATCH for contact restore.
    return this.makeRequest("PATCH", `/contact/${contactId}/restore`);
  }

  // ===== QUOTES =====
  async createQuote(quoteData: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", "/kb_offer", undefined, quoteData);
  }

  async listQuotes(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/kb_offer", params);
  }

  async getQuote(quoteId: number): Promise<unknown> {
    return this.makeRequest("GET", `/kb_offer/${quoteId}`);
  }

  async searchQuotes(searchFilters: Array<{ field: string; operator: string; value: unknown }>, queryParams?: { limit?: number }): Promise<unknown[]> {
    return this.makeRequest("POST", "/kb_offer/search", queryParams, searchFilters);
  }

  async searchQuotesByContactId(contactId: number): Promise<unknown[]> {
    const searchParams = [
      { field: "contact_id", operator: "=", value: contactId.toString() },
    ];
    return this.makeRequest("POST", "/kb_offer/search", undefined, searchParams);
  }

  async issueQuote(quoteId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_offer/${quoteId}/issue`);
  }

  async acceptQuote(quoteId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_offer/${quoteId}/accept`);
  }

  async declineQuote(quoteId: number): Promise<unknown> {
    // Bexio action is "reject" (not "decline").
    return this.makeRequest("POST", `/kb_offer/${quoteId}/reject`);
  }

  async sendQuote(quoteId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_offer/${quoteId}/send`);
  }

  async createOrderFromQuote(quoteId: number): Promise<unknown> {
    // Bexio action is "order" (not "create_order").
    return this.makeRequest("POST", `/kb_offer/${quoteId}/order`);
  }

  async createInvoiceFromQuote(quoteId: number): Promise<unknown> {
    // Bexio action is "invoice" (not "create_invoice").
    return this.makeRequest("POST", `/kb_offer/${quoteId}/invoice`);
  }

  async editQuote(quoteId: number, quoteData: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/kb_offer/${quoteId}`, undefined, quoteData);
  }

  async deleteQuote(quoteId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/kb_offer/${quoteId}`);
  }

  async revertQuote(quoteId: number): Promise<unknown> {
    // Bexio uses camelCase "revertIssue" for offers (invoices use revert_issue).
    return this.makeRequest("POST", `/kb_offer/${quoteId}/revertIssue`);
  }

  async reissueQuote(quoteId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_offer/${quoteId}/reissue`);
  }

  async markQuoteAsSent(quoteId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_offer/${quoteId}/mark_as_sent`);
  }

  async getQuotePdf(quoteId: number): Promise<unknown> {
    const response = await this.client.get(`/kb_offer/${quoteId}/pdf`, {
      responseType: "arraybuffer",
    });
    const base64 = Buffer.from(response.data).toString("base64");
    return { content: base64, content_type: "application/pdf", filename: `quote_${quoteId}.pdf` };
  }

  async copyQuote(quoteId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_offer/${quoteId}/copy`);
  }

  // ===== INVOICES =====
  async listInvoices(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/kb_invoice", params);
  }

  async getInvoice(invoiceId: number): Promise<unknown> {
    return this.makeRequest("GET", `/kb_invoice/${invoiceId}`);
  }

  async createInvoice(invoiceData: InvoiceCreate): Promise<unknown> {
    // Set current date if not provided
    if (!invoiceData.is_valid_from) {
      invoiceData.is_valid_from = new Date().toISOString().split("T")[0];
    }
    return this.makeRequest("POST", "/kb_invoice", undefined, invoiceData);
  }

  async listAllInvoices(chunkSize = 100): Promise<unknown[]> {
    if (chunkSize <= 0) {
      throw McpError.validation("chunk_size must be positive");
    }

    const invoices: unknown[] = [];
    let offset = 0;

    while (offset < 10000) {
      const batch = await this.listInvoices({ limit: chunkSize, offset });
      if (!Array.isArray(batch) || batch.length === 0) {
        break;
      }

      invoices.push(...batch);

      if (batch.length < chunkSize) {
        break;
      }

      offset += chunkSize;
    }

    return invoices;
  }

  async searchInvoices(params: InvoiceSearchParams): Promise<unknown[]> {
    const searchFilters: Array<{
      field: string;
      operator: string;
      value: unknown;
    }> = [];

    if (params.filters) {
      if (!Array.isArray(params.filters)) {
        throw McpError.validation("filters must be a list of search expressions");
      }
      searchFilters.push(...params.filters);
    }

    if (params.query !== undefined) {
      const op = params.operator?.toUpperCase() ?? "LIKE";
      let value = params.query;
      if (op === "LIKE" && !value.includes("%")) {
        value = `%${params.query}%`;
      }

      searchFilters.push({
        field: params.field ?? "title",
        operator: op,
        value: value,
      });
    }

    if (searchFilters.length === 0) {
      throw McpError.validation("Either query or filters must be provided");
    }

    const requestParams = params.limit ? { limit: params.limit } : undefined;
    return this.makeRequest(
      "POST",
      "/kb_invoice/search",
      requestParams,
      searchFilters
    );
  }

  async issueInvoice(invoiceId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}/issue`);
  }

  async cancelInvoice(invoiceId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}/cancel`);
  }

  async markInvoiceAsSent(invoiceId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}/mark_as_sent`);
  }

  async sendInvoice(invoiceId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}/send`);
  }

  async copyInvoice(invoiceId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}/copy`);
  }

  async editInvoice(invoiceId: number, invoiceData: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}`, undefined, invoiceData);
  }

  async deleteInvoice(invoiceId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/kb_invoice/${invoiceId}`);
  }

  async getInvoicePdf(invoiceId: number): Promise<unknown> {
    const response = await this.client.get(`/kb_invoice/${invoiceId}/pdf`, {
      responseType: "arraybuffer",
    });
    const base64 = Buffer.from(response.data).toString("base64");
    return { content: base64, content_type: "application/pdf", filename: `invoice_${invoiceId}.pdf` };
  }

  async revertInvoice(invoiceId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}/revert_issue`);
  }

  // ===== TAXES (3.0 API) =====
  async listTaxes(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "taxes", params);
  }

  async getTax(taxId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `taxes/${taxId}`);
  }

  // ===== ITEMS (Articles) =====
  async listItems(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/article", params);
  }

  async getItem(itemId: number): Promise<unknown> {
    return this.makeRequest("GET", `/article/${itemId}`);
  }

  async createItem(itemData: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", "/article", undefined, itemData);
  }

  async editItem(
    itemId: number,
    itemData: Record<string, unknown>
  ): Promise<unknown> {
    return this.makeRequest("POST", `/article/${itemId}`, undefined, itemData);
  }

  async deleteItem(itemId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/article/${itemId}`);
  }

  async searchItems(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [
      { field: "name_1", value: query, criteria: "like" },
    ];
    return this.makeRequest("POST", "/article/search", { limit }, criteria);
  }

  // ===== DELIVERIES =====
  async listDeliveries(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/kb_delivery", params);
  }

  async getDelivery(deliveryId: number): Promise<unknown> {
    return this.makeRequest("GET", `/kb_delivery/${deliveryId}`);
  }

  async issueDelivery(deliveryId: number): Promise<unknown> {
    return this.makeRequest("POST", `/kb_delivery/${deliveryId}/issue`);
  }

  async searchDeliveries(
    searchFilters: Array<{ field: string; operator: string; value: unknown }>,
    queryParams?: { limit?: number }
  ): Promise<unknown[]> {
    return this.makeRequest("POST", "/kb_delivery/search", queryParams, searchFilters);
  }

  // ===== PAYMENTS =====
  async listPayments(invoiceId: number): Promise<unknown[]> {
    return this.makeRequest("GET", `/kb_invoice/${invoiceId}/payment`);
  }

  async createPayment(
    invoiceId: number,
    paymentData: Record<string, unknown>
  ): Promise<unknown> {
    return this.makeRequest(
      "POST",
      `/kb_invoice/${invoiceId}/payment`,
      undefined,
      paymentData
    );
  }

  async getPayment(invoiceId: number, paymentId: number): Promise<unknown> {
    return this.makeRequest(
      "GET",
      `/kb_invoice/${invoiceId}/payment/${paymentId}`
    );
  }

  async deletePayment(invoiceId: number, paymentId: number): Promise<unknown> {
    return this.makeRequest(
      "DELETE",
      `/kb_invoice/${invoiceId}/payment/${paymentId}`
    );
  }

  // ===== REMINDERS =====
  /** Search the reminders of one invoice (fields: title, reminder_level, is_sent, is_valid_from, is_valid_to). */
  async searchInvoiceReminders(invoiceId: number, criteria: SearchCriteria[]): Promise<unknown[]> {
    return this.makeRequest("POST", `/kb_invoice/${invoiceId}/kb_reminder/search`, undefined, criteria);
  }

  async listReminders(invoiceId: number): Promise<unknown[]> {
    return this.makeRequest("GET", `/kb_invoice/${invoiceId}/kb_reminder`);
  }

  async createReminder(
    invoiceId: number,
    reminderData: Record<string, unknown>
  ): Promise<unknown> {
    return this.makeRequest(
      "POST",
      `/kb_invoice/${invoiceId}/kb_reminder`,
      undefined,
      reminderData
    );
  }

  async getReminder(invoiceId: number, reminderId: number): Promise<unknown> {
    return this.makeRequest(
      "GET",
      `/kb_invoice/${invoiceId}/kb_reminder/${reminderId}`
    );
  }

  async deleteReminder(invoiceId: number, reminderId: number): Promise<unknown> {
    return this.makeRequest(
      "DELETE",
      `/kb_invoice/${invoiceId}/kb_reminder/${reminderId}`
    );
  }

  async markReminderAsSent(
    invoiceId: number,
    reminderId: number
  ): Promise<unknown> {
    return this.makeRequest(
      "POST",
      `/kb_invoice/${invoiceId}/kb_reminder/${reminderId}/mark_as_sent`
    );
  }

  async sendReminder(invoiceId: number, reminderId: number): Promise<unknown> {
    return this.makeRequest(
      "POST",
      `/kb_invoice/${invoiceId}/kb_reminder/${reminderId}/send`
    );
  }

  async markReminderAsUnsent(
    invoiceId: number,
    reminderId: number
  ): Promise<unknown> {
    return this.makeRequest(
      "POST",
      `/kb_invoice/${invoiceId}/kb_reminder/${reminderId}/mark_as_unsent`
    );
  }

  async getReminderPdf(
    invoiceId: number,
    reminderId: number
  ): Promise<unknown> {
    const response = await this.client.request({
      method: "GET",
      url: `/kb_invoice/${invoiceId}/kb_reminder/${reminderId}/pdf`,
      responseType: "arraybuffer",
    });
    const base64 = Buffer.from(response.data).toString("base64");
    return {
      content: base64,
      content_type: "application/pdf",
      filename: `reminder_${reminderId}.pdf`,
    };
  }

  // ===== CONTACT RELATIONS =====
  async listContactRelations(): Promise<unknown[]> {
    return this.makeRequest("GET", "/contact_relation");
  }

  async createContactRelation(
    relationData: Record<string, unknown>
  ): Promise<unknown> {
    return this.makeRequest("POST", "/contact_relation", undefined, relationData);
  }

  async getContactRelation(relationId: number): Promise<unknown> {
    return this.makeRequest("GET", `/contact_relation/${relationId}`);
  }

  async updateContactRelation(
    relationId: number,
    relationData: Record<string, unknown>
  ): Promise<unknown> {
    return this.makeRequest(
      "POST",
      `/contact_relation/${relationId}`,
      undefined,
      relationData
    );
  }

  async deleteContactRelation(relationId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/contact_relation/${relationId}`);
  }

  async searchContactRelations(
    searchFilters: Array<{ field: string; operator: string; value: unknown }>,
    queryParams?: { limit?: number }
  ): Promise<unknown[]> {
    return this.makeRequest("POST", "/contact_relation/search", queryParams, searchFilters);
  }

  // ===== REAL USERS (USERS-01, v3.0 API) =====
  async listUsers(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "users", params);
  }

  async getUser(userId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `users/${userId}`);
  }

  // ===== FICTIONAL USERS & CURRENT USER (v3.0 API; v2.0 paths return 404) =====
  async getCurrentUser(): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", "users/me");
  }

  async listFictionalUsers(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "fictional_users", params);
  }

  async getFictionalUser(userId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `fictional_users/${userId}`);
  }

  async createFictionalUser(userData: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", "fictional_users", undefined, userData);
  }

  async updateFictionalUser(
    userId: number,
    userData: Record<string, unknown>
  ): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PATCH", `fictional_users/${userId}`, undefined, userData);
  }

  async deleteFictionalUser(userId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `fictional_users/${userId}`);
  }

  // ===== COMMENTS =====
  async listComments(documentType: string, documentId: number): Promise<unknown[]> {
    return this.makeRequest("GET", `/${documentType}/${documentId}/comment`);
  }

  async getComment(documentType: string, documentId: number, commentId: number): Promise<unknown> {
    return this.makeRequest("GET", `/${documentType}/${documentId}/comment/${commentId}`);
  }

  async createComment(documentType: string, documentId: number, commentData: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/${documentType}/${documentId}/comment`, undefined, commentData);
  }

  // ===== SEARCH REMINDERS =====
  async searchReminders(searchParams: Record<string, unknown>): Promise<unknown[]> {
    // Search across all invoices to find reminders matching criteria
    // This is a computed operation - get all recent invoices and their reminders
    const invoices = await this.listAllInvoices(100);
    const allReminders: unknown[] = [];

    for (const invoice of invoices.slice(0, 50)) {
      const invoiceId = (invoice as { id?: number }).id;
      if (invoiceId) {
        try {
          const reminders = await this.listReminders(invoiceId);
          allReminders.push(
            ...(reminders as unknown[]).map((r) => ({
              ...(r as object),
              invoice_id: invoiceId,
            }))
          );
        } catch {
          // Invoice may not have reminders, skip
        }
      }
    }

    return allReminders;
  }

  async getRemindersSentThisWeek(): Promise<unknown[]> {
    // Get reminders sent this week
    const now = new Date();
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - now.getDay());
    startOfWeek.setHours(0, 0, 0, 0);

    const allReminders = await this.searchReminders({});
    return allReminders.filter((r) => {
      const sentDate = (r as { sent_date?: string }).sent_date;
      if (!sentDate) return false;
      const date = new Date(sentDate);
      return date >= startOfWeek;
    });
  }

  // ===== REPORTS (Computed from invoice data) =====
  async getRevenueReport(
    startDate: string,
    endDate: string,
    groupBy?: string
  ): Promise<unknown> {
    // Compute revenue from paid invoices in date range
    const invoices = await this.listAllInvoices(100);
    const filteredInvoices = invoices.filter((inv) => {
      const invoice = inv as {
        is_valid_from?: string;
        kb_item_status_id?: number;
      };
      const invDate = invoice.is_valid_from;
      // Status 9 = paid
      const isPaid = invoice.kb_item_status_id === 9;
      if (!invDate || !isPaid) return false;
      return invDate >= startDate && invDate <= endDate;
    });

    const totalRevenue = filteredInvoices.reduce((sum: number, inv) => {
      const total = (inv as { total?: number }).total ?? 0;
      return sum + total;
    }, 0);

    return {
      start_date: startDate,
      end_date: endDate,
      total_revenue: totalRevenue,
      invoice_count: filteredInvoices.length,
      group_by: groupBy || null,
    };
  }

  async getCustomerRevenueReport(
    startDate: string,
    endDate: string,
    limit = 10
  ): Promise<unknown[]> {
    const invoices = await this.listAllInvoices(100);
    const customerRevenue: Record<number, { contact_id: number; total: number; count: number }> =
      {};

    invoices.forEach((inv) => {
      const invoice = inv as {
        contact_id?: number;
        is_valid_from?: string;
        total?: number;
        kb_item_status_id?: number;
      };
      if (
        invoice.contact_id &&
        invoice.is_valid_from &&
        invoice.is_valid_from >= startDate &&
        invoice.is_valid_from <= endDate &&
        invoice.kb_item_status_id === 9
      ) {
        if (!customerRevenue[invoice.contact_id]) {
          customerRevenue[invoice.contact_id] = {
            contact_id: invoice.contact_id,
            total: 0,
            count: 0,
          };
        }
        customerRevenue[invoice.contact_id].total += invoice.total ?? 0;
        customerRevenue[invoice.contact_id].count += 1;
      }
    });

    return Object.values(customerRevenue)
      .sort((a, b) => b.total - a.total)
      .slice(0, limit);
  }

  async getInvoiceStatusReport(
    startDate: string,
    endDate: string
  ): Promise<unknown> {
    const invoices = await this.listAllInvoices(100);
    const statusCounts: Record<number, number> = {};

    invoices.forEach((inv) => {
      const invoice = inv as {
        is_valid_from?: string;
        kb_item_status_id?: number;
      };
      if (
        invoice.is_valid_from &&
        invoice.is_valid_from >= startDate &&
        invoice.is_valid_from <= endDate &&
        invoice.kb_item_status_id
      ) {
        statusCounts[invoice.kb_item_status_id] =
          (statusCounts[invoice.kb_item_status_id] || 0) + 1;
      }
    });

    return {
      start_date: startDate,
      end_date: endDate,
      status_counts: statusCounts,
    };
  }

  async getOverdueInvoicesReport(): Promise<unknown[]> {
    return this.getOverdueInvoices();
  }

  async getMonthlyRevenueReport(year: number, month: number): Promise<unknown> {
    const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${String(month).padStart(2, "0")}-${lastDay}`;

    return this.getRevenueReport(startDate, endDate);
  }

  async getTopCustomersByRevenue(
    limit = 10,
    startDate?: string,
    endDate?: string
  ): Promise<unknown[]> {
    const start = startDate || "2000-01-01";
    const end = endDate || new Date().toISOString().split("T")[0];
    return this.getCustomerRevenueReport(start, end, limit);
  }

  // ===== BUSINESS LOGIC =====
  async getOpenInvoices(): Promise<unknown[]> {
    // Status 7 = Draft/Open, Status 8 = Sent/Pending
    const invoices = await this.listAllInvoices(100);
    return invoices.filter((inv) => {
      const statusId = (inv as { kb_item_status_id?: number }).kb_item_status_id;
      return statusId === 7 || statusId === 8;
    });
  }

  async getOverdueInvoices(): Promise<unknown[]> {
    const today = new Date().toISOString().split("T")[0];
    const invoices = await this.listAllInvoices(100);

    return invoices.filter((inv) => {
      const invoice = inv as {
        kb_item_status_id?: number;
        is_valid_until?: string;
      };
      // Status 8 = Sent but not paid, and due date passed
      return (
        invoice.kb_item_status_id === 8 &&
        invoice.is_valid_until &&
        invoice.is_valid_until < today
      );
    });
  }

  async getTasksDueThisWeek(): Promise<unknown[]> {
    const now = new Date();
    const endOfWeek = new Date(now);
    endOfWeek.setDate(now.getDate() + (6 - now.getDay()));

    const today = now.toISOString().split("T")[0];
    const weekEnd = endOfWeek.toISOString().split("T")[0];

    const invoices = await this.listAllInvoices(100);

    return invoices.filter((inv) => {
      const invoice = inv as {
        kb_item_status_id?: number;
        is_valid_until?: string;
      };
      // Open or sent invoices with due date this week
      const isOpen = invoice.kb_item_status_id === 7 || invoice.kb_item_status_id === 8;
      const dueDate = invoice.is_valid_until;
      return isOpen && dueDate && dueDate >= today && dueDate <= weekEnd;
    });
  }

  // ===== STATIC DATA =====
  async listInvoiceStatuses(): Promise<unknown[]> {
    return [
      {
        id: 7,
        name: "Entwurf/Offen",
        english_name: "Draft/Open",
        is_open: true,
        is_sent: false,
        is_paid: false,
        is_cancelled: false,
      },
      {
        id: 8,
        name: "Versendet/Ausstehend",
        english_name: "Sent/Pending",
        is_open: false,
        is_sent: true,
        is_paid: false,
        is_cancelled: false,
      },
      {
        id: 9,
        name: "Bezahlt/Abgeschlossen",
        english_name: "Paid/Completed",
        is_open: false,
        is_sent: true,
        is_paid: true,
        is_cancelled: false,
      },
      {
        id: 19,
        name: "Storniert",
        english_name: "Cancelled",
        is_open: false,
        is_sent: false,
        is_paid: false,
        is_cancelled: true,
      },
    ];
  }

  async listAllStatuses(
    documentType: "all" | "invoices" | "quotes" | "orders" = "all"
  ): Promise<unknown[]> {
    const statuses = {
      invoices: await this.listInvoiceStatuses(),
      quotes: [
        { id: 1, name: "Entwurf", english_name: "Draft", document_type: "quote" },
        { id: 3, name: "Versendet", english_name: "Sent", document_type: "quote" },
      ],
      orders: [
        {
          id: 5,
          name: "Bestatigt",
          english_name: "Confirmed",
          document_type: "order",
        },
        {
          id: 21,
          name: "Wiederkehrend",
          english_name: "Recurring",
          document_type: "order",
        },
      ],
    };

    if (documentType === "all") {
      return [...statuses.invoices, ...statuses.quotes, ...statuses.orders];
    }

    return statuses[documentType] || [];
  }

  // ===== PROJECTS =====
  async listProjects(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/pr_project", params);
  }

  async getProject(projectId: number): Promise<unknown> {
    return this.makeRequest("GET", `/pr_project/${projectId}`);
  }

  async createProject(data: {
    user_id: number;
    name: string;
    contact_id?: number;
    pr_state_id?: number;
    pr_project_type_id?: number;
    start_date?: string;
    end_date?: string;
    comment?: string;
  }): Promise<unknown> {
    return this.makeRequest("POST", "/pr_project", undefined, data);
  }

  async updateProject(projectId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/pr_project/${projectId}`, undefined, data);
  }

  async deleteProject(projectId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/pr_project/${projectId}`);
  }

  async archiveProject(projectId: number): Promise<unknown> {
    return this.makeRequest("POST", `/pr_project/${projectId}/archive`);
  }

  async unarchiveProject(projectId: number): Promise<unknown> {
    // Bexio renamed the action unarchive -> reactivate on /2.0/pr_project.
    return this.makeRequest("POST", `/pr_project/${projectId}/reactivate`);
  }

  async searchProjects(searchParams: Record<string, unknown>[]): Promise<unknown[]> {
    return this.makeRequest("POST", "/pr_project/search", undefined, searchParams);
  }

  // ===== PROJECT TYPES =====
  async listProjectTypes(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/pr_project_type", params);
  }

  async getProjectType(typeId: number): Promise<unknown> {
    return this.makeRequest("GET", `/pr_project_type/${typeId}`);
  }

  // ===== PROJECT STATUSES =====
  async listProjectStatuses(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/pr_project_state", params);
  }

  async getProjectStatus(statusId: number): Promise<unknown> {
    return this.makeRequest("GET", `/pr_project_state/${statusId}`);
  }

  // ===== MILESTONES (PROJ-04, v3.0 API under /projects; v2.0 /pr_project/.../milestone retired) =====
  async listMilestones(projectId: number, params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", `projects/${projectId}/milestones`, params);
  }

  async getMilestone(projectId: number, milestoneId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `projects/${projectId}/milestones/${milestoneId}`);
  }

  async updateMilestone(projectId: number, milestoneId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", `projects/${projectId}/milestones/${milestoneId}`, undefined, data);
  }

  async createMilestone(projectId: number, data: { name: string; end_date?: string }): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", `projects/${projectId}/milestones`, undefined, data);
  }

  async deleteMilestone(projectId: number, milestoneId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `projects/${projectId}/milestones/${milestoneId}`);
  }

  // ===== WORK PACKAGES (PROJ-05, v3.0 API as "packages" under /projects; v2.0 /workpackage retired) =====
  async listWorkPackages(projectId: number, params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", `projects/${projectId}/packages`, params);
  }

  async getWorkPackage(projectId: number, workpackageId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `projects/${projectId}/packages/${workpackageId}`);
  }

  async createWorkPackage(projectId: number, data: { name: string; estimated_time?: string }): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", `projects/${projectId}/packages`, undefined, data);
  }

  async updateWorkPackage(projectId: number, workpackageId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PATCH", `projects/${projectId}/packages/${workpackageId}`, undefined, data);
  }

  async deleteWorkPackage(projectId: number, workpackageId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `projects/${projectId}/packages/${workpackageId}`);
  }

  // ===== TIMESHEETS (PROJ-06) =====
  // Note: Duration format is "HH:MM" (e.g., "02:30" for 2.5 hours)
  async listTimesheets(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/timesheet", params);
  }

  async getTimesheet(timesheetId: number): Promise<unknown> {
    return this.makeRequest("GET", `/timesheet/${timesheetId}`);
  }

  async updateTimesheet(timesheetId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/timesheet/${timesheetId}`, undefined, data);
  }

  async createTimesheet(data: {
    user_id: number;
    client_service_id: number;
    tracking: {
      date: string; // DD.MM.YYYY format
      duration: string; // HH:MM format
    };
    pr_project_id?: number;
    pr_package_id?: number;
    pr_milestone_id?: number;
    text?: string;
    allowable_bill?: boolean;
  }): Promise<unknown> {
    return this.makeRequest("POST", "/timesheet", undefined, data);
  }

  async deleteTimesheet(timesheetId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/timesheet/${timesheetId}`);
  }

  async searchTimesheets(searchParams: Record<string, unknown>[]): Promise<unknown[]> {
    return this.makeRequest("POST", "/timesheet/search", undefined, searchParams);
  }

  // ===== TIMESHEET STATUSES (PROJ-07) =====
  async listTimesheetStatuses(): Promise<unknown[]> {
    return this.makeRequest("GET", "/timesheet_status");
  }

  // ===== BUSINESS ACTIVITIES (PROJ-08) =====
  // Also known as "client_service" in Bexio API
  async listBusinessActivities(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/client_service", params);
  }

  async getBusinessActivity(activityId: number): Promise<unknown> {
    return this.makeRequest("GET", `/client_service/${activityId}`);
  }

  /** Search business activities by name (bexio search, criteria "like"). */
  async searchBusinessActivities(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/client_service/search", { limit }, criteria);
  }

  async createBusinessActivity(data: { name: string }): Promise<unknown> {
    return this.makeRequest("POST", "/client_service", undefined, data);
  }

  // ===== COMMUNICATION TYPES (PROJ-09) =====
  async listCommunicationTypes(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/communication_kind", params);
  }

  /** Search communication types by name (bexio search, criteria "like"). */
  async searchCommunicationTypes(query: string, limit = 100): Promise<unknown[]> {
    const criteria: SearchCriteria[] = [{ field: "name", value: query, criteria: "like" }];
    return this.makeRequest("POST", "/communication_kind/search", { limit }, criteria);
  }

  async getCommunicationType(typeId: number): Promise<unknown> {
    return this.makeRequest("GET", `/communication_kind/${typeId}`);
  }

  // ===== ACCOUNTS (Chart of Accounts - ACCT-01) =====
  async listAccounts(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/accounts", params);
  }

  async getAccount(accountId: number): Promise<unknown> {
    return this.makeRequest("GET", `/accounts/${accountId}`);
  }

  async createAccount(data: {
    account_no: number;
    name: string;
    account_group_id: number;
    is_active?: boolean;
    tax_id?: number;
  }): Promise<unknown> {
    return this.makeRequest("POST", "/accounts", undefined, data);
  }

  async searchAccounts(searchParams: Record<string, unknown>[]): Promise<unknown[]> {
    return this.makeRequest("POST", "/accounts/search", undefined, searchParams);
  }

  // ===== ACCOUNT GROUPS (ACCT-02) =====
  async listAccountGroups(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/account_groups", params);
  }

  // ===== CALENDAR YEARS (ACCT-03, v3.0 API; v2.0 /calendar_year returns 404) =====
  async listCalendarYears(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "accounting/calendar_years", params);
  }

  async getCalendarYear(yearId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `accounting/calendar_years/${yearId}`);
  }

  // ===== BUSINESS YEARS (ACCT-04, v3.0 API; v2.0 /business_year returns 404) =====
  async createCalendarYear(data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", "accounting/calendar_years", undefined, data);
  }

  async searchCalendarYears(criteria: SearchCriteria[], params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "POST", "accounting/calendar_years/search", params, criteria);
  }

  async getBusinessYear(businessYearId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `accounting/business_years/${businessYearId}`);
  }

  async listBusinessYears(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "accounting/business_years", params);
  }

  // ===== MANUAL ENTRIES (ACCT-05) =====
  // Bexio serves manual entries on the v3.0 API under /accounting/manual_entries
  // (plural). The old v2.0 /manual_entry path returns 404.
  async listManualEntries(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "accounting/manual_entries", params);
  }

  async getManualEntry(entryId: number): Promise<unknown> {
    // Bexio's v3.0 API has no single-entry "show" endpoint for manual entries,
    // so fetch the list and find the entry by id. A large page covers typical
    // datasets; returns null when not found so the handler can report notFound.
    const entries = await this.makeVersionedRequest<Array<{ id?: number }>>(
      "3.0",
      "GET",
      "accounting/manual_entries",
      { limit: 2000, offset: 0 }
    );
    if (Array.isArray(entries)) {
      return entries.find((entry) => entry?.id === entryId) ?? null;
    }
    return null;
  }

  async createManualEntry(data: {
    type: string;
    date: string;
    reference_nr?: string;
    entries: Array<{
      debit_account_id: number;
      credit_account_id: number;
      tax_id?: number;
      tax_account_id?: number;
      description: string;
      amount: number;
      currency_id?: number;
      currency_factor?: number;
    }>;
  }): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", "accounting/manual_entries", undefined, data);
  }

  /**
   * Create a manual GROUP entry: one document (Sammelbuchung) carrying many postings.
   *
   * Bexio accepts this on the same endpoint as a single entry, with type
   * "manual_group_entry" and an entries array of arbitrary length. Every line needs its
   * own date/currency_id/currency_factor - omitting them makes bexio answer 422 with a
   * bare "validation failed", so the caller-side handler fills them in.
   */
  async createManualGroupEntry(data: {
    date: string;
    reference_nr?: string;
    entries: Array<{
      date?: string;
      debit_account_id: number;
      credit_account_id: number;
      tax_id?: number;
      tax_account_id?: number;
      description: string;
      amount: number;
      currency_id?: number;
      currency_factor?: number;
    }>;
  }): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", "accounting/manual_entries", undefined, {
      ...data,
      type: "manual_group_entry",
    });
  }

  async updateManualEntry(entryId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PUT", `accounting/manual_entries/${entryId}`, undefined, data);
  }

  async deleteManualEntry(entryId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `accounting/manual_entries/${entryId}`);
  }

  /** Reference number bexio proposes for the next manual entry ({ next_ref_nr }). */
  async getNextManualEntryRefNr(): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", "accounting/manual_entries/next_ref_nr");
  }

  // ===== MANUAL ENTRY FILES (receipts on manual entries) =====
  // bexio attaches files per posting line for single and group entries
  // (/manual_entries/{id}/entries/{line_id}/files) and to the entry itself for compound
  // entries (/manual_entries/{id}/files). lineId selects the first form.
  private manualEntryFilesPath(manualEntryId: number, lineId?: number): string {
    return lineId === undefined
      ? `accounting/manual_entries/${manualEntryId}/files`
      : `accounting/manual_entries/${manualEntryId}/entries/${lineId}/files`;
  }

  async listManualEntryFiles(manualEntryId: number, lineId?: number, params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", this.manualEntryFilesPath(manualEntryId, lineId), params);
  }

  async getManualEntryFile(manualEntryId: number, lineId: number | undefined, fileId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `${this.manualEntryFilesPath(manualEntryId, lineId)}/${fileId}`);
  }

  /** Upload a file and attach it to a manual entry (line); bexio returns the created file(s). */
  async attachManualEntryFile(
    manualEntryId: number,
    lineId: number | undefined,
    name: string,
    bytes: Buffer,
    contentType: string
  ): Promise<unknown> {
    return this.postMultipartFile(this.manualEntryFilesPath(manualEntryId, lineId), name, bytes, contentType);
  }

  /** Remove the link between a file and a manual entry (line). The file itself stays in bexio. */
  async detachManualEntryFile(manualEntryId: number, lineId: number | undefined, fileId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `${this.manualEntryFilesPath(manualEntryId, lineId)}/${fileId}`);
  }

  // ===== VAT PERIODS (ACCT-06, v3.0 API; v2.0 /vat_period returns 404) =====
  async getVatPeriod(vatPeriodId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `accounting/vat_periods/${vatPeriodId}`);
  }

  async listVatPeriods(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "accounting/vat_periods", params);
  }

  // ===== ACCOUNTING JOURNAL (ACCT-07) =====
  // Journal is a v3.0 reporting endpoint under /accounting. The old v2.0 /journal
  // path returns 404.
  //
  // The date filter parameters are named `from` and `to` (YYYY-MM-DD), NOT
  // start_date/end_date. Bexio ignores unknown query parameters silently, so sending
  // the wrong names does not fail - it just returns the entire journal from the first
  // entry, which then gets truncated by paging caps and silently yields wrong answers.
  // `account_uuid` additionally narrows the journal to a single account.

  /** One raw journal page. Maps the caller's date range onto bexio's `from`/`to`. */
  async getJournalPage(params: {
    start_date?: string;
    end_date?: string;
    account_uuid?: string;
    limit?: number;
    offset?: number;
  }): Promise<unknown[]> {
    const query: Record<string, unknown> = {
      limit: params.limit,
      offset: params.offset,
    };
    if (params.start_date) query["from"] = params.start_date;
    if (params.end_date) query["to"] = params.end_date;
    if (params.account_uuid) query["account_uuid"] = params.account_uuid;
    return this.makeVersionedRequest("3.0", "GET", "accounting/journal", query);
  }

  /** Normalise a journal row's date ("2026-01-23T00:00:00+01:00") to "2026-01-23". */
  private static journalRowDate(row: { date?: unknown }): string | null {
    const raw = row?.date;
    if (typeof raw !== "string" || raw.length < 10) return null;
    return raw.slice(0, 10);
  }

  /**
   * Page through the journal for [startDate, endDate] and hand each row to `onRow`.
   * Either bound may be omitted (open-ended range); only the given bounds are sent,
   * because bexio may reject a placeholder such as 0000-01-01.
   *
   * The range is pushed down to bexio via `from`/`to`, so normally every returned row
   * already qualifies. Rows are nevertheless re-checked locally: if the server ever
   * returns something outside the range (wrong parameter names, an API change, a proxy
   * dropping the query string), the range still holds and `serverSideFilter` reports
   * false instead of the caller silently getting a wrong period.
   *
   * Rows can be backdated, so the scan never exits early on a date - it stops only when
   * the journal is exhausted or the page cap is reached.
   */
  private async scanJournalRange(
    startDate: string | undefined,
    endDate: string | undefined,
    onRow: (row: Record<string, unknown>) => void,
    opts: { pageSize?: number; maxPages?: number; accountUuid?: string } = {}
  ): Promise<{ scanned: number; matched: number; truncated: boolean; serverSideFilter: boolean }> {
    const PAGE = opts.pageSize ?? 2000;
    const MAX_PAGES = opts.maxPages ?? 500;

    let scanned = 0;
    let matched = 0;
    let truncated = false;
    let serverSideFilter = true; // until a row outside the range proves otherwise
    let offset = 0;

    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) {
        truncated = true;
        break;
      }
      const batch = (await this.getJournalPage({
        start_date: startDate,
        end_date: endDate,
        account_uuid: opts.accountUuid,
        limit: PAGE,
        offset,
      })) as Array<Record<string, unknown>>;
      if (!Array.isArray(batch) || batch.length === 0) break;

      for (const row of batch) {
        scanned++;
        const d = BexioClient.journalRowDate(row);
        if (d !== null && ((startDate && d < startDate) || (endDate && d > endDate))) {
          serverSideFilter = false;
          continue;
        }
        matched++;
        onRow(row);
      }

      if (batch.length < PAGE) break;
      offset += PAGE;
    }

    const range = `${startDate ?? "(open)"}..${endDate ?? "(open)"}`;
    if (truncated) {
      logger.warn(
        `scanJournalRange: journal exceeded ${MAX_PAGES * PAGE} rows for ${range}; result may be incomplete.`
      );
    }
    if (!serverSideFilter) {
      logger.warn(
        `scanJournalRange: bexio returned rows outside ${range}; the range was enforced client-side.`
      );
    }
    return { scanned, matched, truncated, serverSideFilter };
  }

  /**
   * Journal rows for a date range. Pagination applies to the filtered result.
   * Without a range this is a plain pass-through page of the raw journal.
   */
  async getJournal(params: {
    start_date?: string;
    end_date?: string;
    account_uuid?: string;
    limit?: number;
    offset?: number;
  }): Promise<unknown> {
    const { start_date, end_date, account_uuid, limit = 100, offset = 0 } = params;

    if (!start_date && !end_date) {
      return this.getJournalPage({ account_uuid, limit, offset });
    }

    const matches: Array<Record<string, unknown>> = [];
    const stats = await this.scanJournalRange(
      start_date,
      end_date,
      (row) => {
        matches.push(row);
      },
      { accountUuid: account_uuid }
    );

    return {
      start_date: start_date ?? null,
      end_date: end_date ?? null,
      account_uuid: account_uuid ?? null,
      total_matched: matches.length,
      scanned_rows: stats.scanned,
      server_side_filter: stats.serverSideFilter,
      truncated: stats.truncated,
      ...(stats.serverSideFilter
        ? {}
        : {
            note: "bexio returned rows outside the requested range; the range was enforced client-side.",
          }),
      limit,
      offset,
      entries: matches.slice(offset, offset + limit),
    };
  }

  // ===== ACCOUNT BALANCES / SALDENLISTE (computed, ACCT-08) =====
  // Bexio has no native balance/trial-balance endpoint, so balances are DERIVED by
  // aggregating the journal (/3.0/accounting/journal). Each posting carries a
  // debit_account_id and credit_account_id; an account's balance over the range is
  // sum(amounts debited to it) - sum(amounts credited from it). When the range covers
  // the full business year (the default), Bexio's opening/carry-forward (Saldovortrag)
  // entries are included, so the figure equals the account's current balance.
  async getAccountBalances(params: {
    start_date?: string;
    end_date?: string;
    account_id?: number;
  } = {}): Promise<unknown> {
    // 1. Resolve the date range. Default to the current business year so opening
    //    balances are included (yields true balances, not just period movement).
    let startDate = params.start_date;
    let endDate = params.end_date;
    if (!startDate || !endDate) {
      const range = await this.resolveCurrentBusinessYearRange();
      startDate = startDate ?? range.start;
      endDate = endDate ?? range.end;
    }

    // 2. Chart of accounts first: it supplies account_no/name for the output and, for a
    //    single-account query, the uuid that lets bexio narrow the journal server-side.
    const accountMeta = await this.fetchAllAccounts();
    const accountUuid = params.account_id ? accountMeta.get(params.account_id)?.uuid : undefined;

    // 3. Scan the journal and aggregate per account as rows arrive, so memory stays flat
    //    even on journals with hundreds of thousands of rows.
    const agg = new Map<number, { debit_total: number; credit_total: number }>();
    const bump = (id: unknown, field: "debit_total" | "credit_total", amt: number) => {
      if (typeof id !== "number" || !id || !Number.isFinite(amt)) return;
      const entry = agg.get(id) ?? { debit_total: 0, credit_total: 0 };
      entry[field] += amt;
      agg.set(id, entry);
    };

    const stats = await this.scanJournalRange(
      startDate,
      endDate,
      (row) => {
        const amt = Number(row["base_currency_amount"] ?? row["amount"] ?? 0);
        bump(row["debit_account_id"], "debit_total", amt);
        bump(row["credit_account_id"], "credit_total", amt);
      },
      { accountUuid }
    );

    // 4. Enrich with account_no + name from the chart of accounts.
    const round2 = (n: number) => Math.round(n * 100) / 100;
    let accounts = Array.from(agg.entries()).map(([account_id, totals]) => {
      const meta = accountMeta.get(account_id);
      return {
        account_id,
        account_no: meta?.account_no ?? null,
        name: meta?.name ?? null,
        account_group_id: meta?.account_group_id ?? null,
        debit_total: round2(totals.debit_total),
        credit_total: round2(totals.credit_total),
        balance: round2(totals.debit_total - totals.credit_total),
      };
    });
    if (params.account_id) {
      accounts = accounts.filter((a) => a.account_id === params.account_id);
    }
    accounts.sort((a, b) => Number(a.account_no ?? 0) - Number(b.account_no ?? 0));

    return {
      start_date: startDate,
      end_date: endDate,
      source: "computed from /3.0/accounting/journal (Bexio has no native balance endpoint)",
      note:
        "balance = sum(debits) - sum(credits) over the date range. When the range covers the full business year (the default), Bexio's opening/carry-forward entries are included, so this equals the account's current balance; for partial ranges it is the period movement only.",
      server_side_filter: stats.serverSideFilter,
      scanned_rows: stats.scanned,
      matched_rows: stats.matched,
      account_count: accounts.length,
      truncated: stats.truncated,
      accounts,
    };
  }

  /** Resolve the date range of the business year containing today (fallback: calendar year). */
  private async resolveCurrentBusinessYearRange(): Promise<{ start: string; end: string }> {
    const today = new Date().toISOString().slice(0, 10);
    try {
      const years = (await this.listBusinessYears({ limit: 100 })) as Array<Record<string, unknown>>;
      if (Array.isArray(years)) {
        const ranges = years
          .map((y) => {
            const start = (y["start"] ?? y["from"] ?? y["start_date"]) as string | undefined;
            const end = (y["end"] ?? y["to"] ?? y["end_date"]) as string | undefined;
            return start && end ? { start, end } : null;
          })
          .filter((r): r is { start: string; end: string } => r !== null);
        const containing = ranges.find((r) => r.start <= today && today <= r.end);
        if (containing) return containing;
        if (ranges.length > 0) {
          return ranges.sort((a, b) => (a.end < b.end ? 1 : -1))[0]!;
        }
      }
    } catch {
      // fall through to the calendar-year default
    }
    const year = today.slice(0, 4);
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }

  /** Fetch the full chart of accounts as an id -> {account_no, name, account_group_id} map. */
  private async fetchAllAccounts(): Promise<
    Map<number, { account_no: number | string; name: string; account_group_id?: number; uuid?: string }>
  > {
    const map = new Map<
      number,
      { account_no: number | string; name: string; account_group_id?: number; uuid?: string }
    >();
    const PAGE = 2000;
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      const batch = (await this.listAccounts({ limit: PAGE, offset })) as Array<Record<string, unknown>>;
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const a of batch) {
        const id = Number(a["id"]);
        if (Number.isFinite(id)) {
          map.set(id, {
            account_no: (a["account_no"] as number | string) ?? "",
            name: (a["name"] as string) ?? "",
            account_group_id: a["account_group_id"] as number | undefined,
            uuid: a["uuid"] as string | undefined,
          });
        }
      }
      if (batch.length < PAGE) break;
      offset += PAGE;
    }
    return map;
  }

  // ===== BILLS (Creditor Invoices - PURCH-01, v4.0 API) =====
  async listBills(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("4.0", "GET", "purchase/bills", params);
  }

  async getBill(billId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", `purchase/bills/${billId}`);
  }

  async createBill(data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", "purchase/bills", undefined, data);
  }

  async updateBill(billId: string, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "PUT", `purchase/bills/${billId}`, undefined, data);
  }

  async deleteBill(billId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "DELETE", `purchase/bills/${billId}`);
  }

  async searchBills(searchParams: Record<string, unknown>[], queryParams?: { limit?: number; offset?: number }): Promise<unknown[]> {
    // Bexio v4.0 bills API does not support POST /search — use GET with query params.
    const params: Record<string, unknown> = { ...queryParams };
    for (const criterion of searchParams) {
      if (criterion.field && criterion.value !== undefined) {
        params[criterion.field as string] = criterion.value;
      }
    }
    return this.makeVersionedRequest("4.0", "GET", "purchase/bills", params);
  }

  async issueBill(billId: string): Promise<unknown> {
    // #6: v4 has no POST /issue sub-path (it 404s). "Issuing" a creditor bill =
    // booking it (DRAFT -> BOOKED) via the bookings endpoint, which takes no body.
    return this.makeVersionedRequest("4.0", "PUT", `purchase/bills/${billId}/bookings/BOOKED`);
  }

  async revertBill(billId: string): Promise<unknown> {
    // Same bookings endpoint as issueBill, in the other direction (BOOKED -> DRAFT, no body).
    return this.makeVersionedRequest("4.0", "PUT", `purchase/bills/${billId}/bookings/DRAFT`);
  }

  /** Run a bill action. bexio offers DUPLICATE (creates a new draft copy). */
  async executeBillAction(billId: string, action: "DUPLICATE"): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", `purchase/bills/${billId}/actions`, undefined, { action });
  }

  /** Whether a bill document number is still free ({ valid, next_available_no }). */
  async checkBillDocumentNumber(documentNo: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", "purchase/documentnumbers/bills", { document_no: documentNo });
  }

  async markBillAsPaid(billId: string): Promise<unknown> {
    // #6: Bexio v4 has no mark-as-paid endpoint (the old POST /mark_as_paid 404s).
    // A bill is marked paid by recording a payment against it, so steer the caller
    // to the working path instead of firing a request that always fails.
    throw McpError.validation(
      `Bexio has no dedicated 'mark bill as paid' endpoint. To mark bill ${billId} as paid, ` +
        `create an outgoing payment linked to it: call create_outgoing_payment with ` +
        `payment_data.bill_id="${billId}" (payment_type IBAN, QR, or MANUAL). That records the ` +
        `payment and flips the bill's status to PAID.`
    );
  }

  // ===== EXPENSES (PURCH-02, v4.0 API) =====
  async listExpenses(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("4.0", "GET", "expenses", params);
  }

  async getExpense(expenseId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", `expenses/${expenseId}`);
  }

  async createExpense(data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", "expenses", undefined, data);
  }

  async updateExpense(expenseId: string, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "PUT", `expenses/${expenseId}`, undefined, data);
  }

  async deleteExpense(expenseId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "DELETE", `expenses/${expenseId}`);
  }

  /** Book (DRAFT -> DONE) or reopen (DONE -> DRAFT) an expense. The endpoint takes no body. */
  async setExpenseStatus(expenseId: string, status: "DONE" | "DRAFT"): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "PUT", `expenses/${expenseId}/bookings/${status}`);
  }

  /** Run an expense action. bexio offers DUPLICATE (creates a new draft copy). */
  async executeExpenseAction(expenseId: string, action: "DUPLICATE"): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", `expenses/${expenseId}/actions`, undefined, { action });
  }

  /** Whether an expense document number is still free ({ valid, next_available_no }). */
  async checkExpenseDocumentNumber(documentNo: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", "expenses/documentnumbers", { document_no: documentNo });
  }

  // ===== PURCHASE ORDERS (PURCH-03, v3.0 API) =====
  async listPurchaseOrders(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "purchase_orders", params);
  }

  async getPurchaseOrder(purchaseOrderId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `purchase_orders/${purchaseOrderId}`);
  }

  async createPurchaseOrder(data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "POST", "purchase_orders", undefined, data);
  }

  async updatePurchaseOrder(purchaseOrderId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PUT", `purchase_orders/${purchaseOrderId}`, undefined, data);
  }

  async deletePurchaseOrder(purchaseOrderId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `purchase_orders/${purchaseOrderId}`);
  }

  // ===== OUTGOING PAYMENTS (PURCH-04, v4.0 API, flat endpoint) =====
  async listOutgoingPayments(params: PaginationParams & { bill_id?: string } = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("4.0", "GET", "purchase/outgoing-payments", params);
  }

  async getOutgoingPayment(paymentId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", `purchase/outgoing-payments/${paymentId}`);
  }

  async createOutgoingPayment(paymentData: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", "purchase/outgoing-payments", undefined, paymentData);
  }

  // #8: the only fields the v4 update accepts (everything else — currency_code,
  // exchange_rate, status, id, … — is rejected as "Unrecognized property").
  private static readonly OUTGOING_PAYMENT_UPDATE_FIELDS = [
    "execution_date", "amount", "fee_type", "is_salary_payment", "reference_no",
    "message", "receiver_iban", "receiver_name", "receiver_street",
    "receiver_house_no", "receiver_city", "receiver_postcode", "receiver_country_code",
  ];

  async updateOutgoingPayment(paymentId: string, paymentData: Record<string, unknown>): Promise<unknown> {
    // #8: update is a PUT to the COLLECTION path with payment_id in the BODY
    // (PUT and PATCH on /{id} both 405). Reduce to the writable update fields so
    // passing back a full payment object (with create-only/computed fields)
    // doesn't get rejected. The API still requires execution_date, amount and
    // is_salary_payment — surfaced loudly if omitted.
    const body: Record<string, unknown> = { payment_id: paymentId };
    for (const k of BexioClient.OUTGOING_PAYMENT_UPDATE_FIELDS) {
      if (paymentData[k] !== undefined && paymentData[k] !== null) body[k] = paymentData[k];
    }
    return this.makeVersionedRequest("4.0", "PUT", "purchase/outgoing-payments", undefined, body);
  }

  async deleteOutgoingPayment(paymentId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "DELETE", `purchase/outgoing-payments/${paymentId}`);
  }

  // ===== EMPLOYEES (PAY-01, v4.0 payroll API; v2.0 /employee returns 404) =====
  // Note: Payroll module may not be enabled - handlers check availability
  async listEmployees(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("4.0", "GET", "payroll/employees", params);
  }

  async getEmployee(employeeId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", `payroll/employees/${employeeId}`);
  }

  async createEmployee(data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", "payroll/employees", undefined, data);
  }

  async updateEmployee(employeeId: string, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "PATCH", `payroll/employees/${employeeId}`, undefined, data);
  }

  // ===== ABSENCES (PAY-02, v4.0 payroll API; nested under employee) =====
  // GET requires a `businessYear` query param (Bexio returns 400 otherwise).
  async listAbsences(employeeId: string, params: PaginationParams & { businessYear?: number } = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("4.0", "GET", `payroll/employees/${employeeId}/absences`, params);
  }

  async getAbsence(employeeId: string, absenceId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "GET", `payroll/employees/${employeeId}/absences/${absenceId}`);
  }

  async createAbsence(employeeId: string, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "POST", `payroll/employees/${employeeId}/absences`, undefined, data);
  }

  async updateAbsence(employeeId: string, absenceId: string, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "PUT", `payroll/employees/${employeeId}/absences/${absenceId}`, undefined, data);
  }

  async deleteAbsence(employeeId: string, absenceId: string): Promise<unknown> {
    return this.makeVersionedRequest("4.0", "DELETE", `payroll/employees/${employeeId}/absences/${absenceId}`);
  }

  // ===== PAYROLL DOCUMENTS (PAY-03) =====
  // Bexio's v4.0 payroll API has no payroll-documents list endpoint; payslips are
  // retrieved per employee/period via /4.0/payroll/employees/{id}/paystub-pdf/{year}/{month}.
  async listPayrollDocuments(_params: PaginationParams & { employee_id?: number } = {}): Promise<unknown[]> {
    throw McpError.validation(
      "Bexio's v4.0 payroll API has no payroll-documents list endpoint. Use get_employee_payslip_pdf (employee_id + year + month) to fetch a specific employee's payslip PDF."
    );
  }

  // Payslip PDF for one employee + period. Binary endpoint, so bypass the JSON
  // helper and request an arraybuffer directly (mirrors downloadFile), then base64.
  async getEmployeePayslipPdf(employeeId: string, year: number, month: number): Promise<unknown> {
    // paystub-pdf-download returns the PDF itself (paystub-pdf, deprecated 2026-05-26,
    // returns JSON). bexio requires Accept: application/json on both and answers 415
    // to Accept: application/pdf, even though the response is a PDF.
    const url = `https://api.bexio.com/4.0/payroll/employees/${employeeId}/paystub-pdf-download/${year}/${month}`;
    try {
      const response = await this.withAuthRetry(() =>
        axios.get(url, {
          responseType: "arraybuffer",
          headers: { Authorization: `Bearer ${this.config.apiToken}`, Accept: "application/json" },
        })
      );
      const base64 = Buffer.from(response.data).toString("base64");
      return {
        content: base64,
        content_type: "application/pdf",
        filename: `payslip_${employeeId}_${year}_${String(month).padStart(2, "0")}.pdf`,
      };
    } catch (error) {
      // arraybuffer error bodies arrive as buffers; bexioErrorMessage decodes them.
      throw BexioClient.toMcpError(error, url, "get");
    }
  }

  // ===== FILES (FILE-01, v3.0 API; v2.0 /file returns 404) =====
  async listFiles(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "files", params);
  }

  async getFile(fileId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `files/${fileId}`);
  }

  async uploadFile(data: { name: string; content_base64: string; content_type: string }): Promise<unknown> {
    return this.uploadFileBuffer(data.name, Buffer.from(data.content_base64, "base64"), data.content_type);
  }

  /** Multipart upload of raw bytes (upload_file's file_path reads straight into this). */
  async uploadFileBuffer(name: string, bytes: Buffer, contentType: string): Promise<unknown> {
    return this.postMultipartFile("files", name, bytes, contentType);
  }

  /** Multipart POST of one file to a v3.0 endpoint (files, manual entry files). */
  private async postMultipartFile(endpoint: string, name: string, bytes: Buffer, contentType: string): Promise<unknown> {
    // Use form-data for multipart upload (transitive dep of axios). The shared
    // axios instance is bound to the v2.0 baseURL, so hit the v3.0 URL directly.
    const FormData = (await import("form-data")).default;
    const url = `https://api.bexio.com/3.0/${endpoint}`;
    try {
      // The form is built inside the callback: a form-data body is a stream, read
      // once, so an OAuth retry needs a new one.
      const response = await this.withAuthRetry(() => {
        const formData = new FormData();
        formData.append("file", bytes, {
          filename: name,
          contentType,
        });
        return axios.post(url, formData, {
          headers: {
            ...formData.getHeaders(),
            Authorization: `Bearer ${this.config.apiToken}`,
            // Bexio validates Accept strictly on POST /3.0/files and rejects the
            // axios default ("application/json, text/plain, */*") with HTTP 415.
            Accept: "application/json",
          },
        });
      });
      return response.data;
    } catch (error) {
      throw BexioClient.toMcpError(error, url, "post");
    }
  }

  async downloadFile(fileId: number): Promise<string> {
    const url = `https://api.bexio.com/3.0/files/${fileId}/download`;
    try {
      const response = await this.withAuthRetry(() =>
        axios.get(url, {
          responseType: "arraybuffer",
          headers: { Authorization: `Bearer ${this.config.apiToken}` },
        })
      );
      return Buffer.from(response.data).toString("base64");
    } catch (error) {
      throw BexioClient.toMcpError(error, url, "get");
    }
  }

  /** Search files (v3.0 search criteria); archived_state: all | archived | not_archived. */
  async searchFiles(
    criteria: SearchCriteria[],
    params: { limit?: number; offset?: number; archived_state?: string } = {}
  ): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "POST", "files/search", params, criteria);
  }

  /**
   * Where a file is used (e.g. the journal entry or bill it is attached to). bexio
   * documents an object but returns a list: [{ id, ref_class, document_nr, description }].
   */
  async getFileUsage(fileId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "GET", `files/${fileId}/usage`);
  }

  /** Preview image of a file (bexio renders a JPEG, also for PDFs). */
  async getFilePreview(fileId: number): Promise<{ bytes: Buffer; contentType: string | undefined }> {
    const url = `https://api.bexio.com/3.0/files/${fileId}/preview`;
    try {
      const response = await this.withAuthRetry(() =>
        axios.get(url, {
          responseType: "arraybuffer",
          headers: { Authorization: `Bearer ${this.config.apiToken}`, Accept: "application/json" },
        })
      );
      const type = response.headers["content-type"];
      return { bytes: Buffer.from(response.data), contentType: typeof type === "string" ? type : undefined };
    } catch (error) {
      throw BexioClient.toMcpError(error, url, "get");
    }
  }

  async updateFile(fileId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "PATCH", `files/${fileId}`, undefined, data);
  }

  async deleteFile(fileId: number): Promise<unknown> {
    return this.makeVersionedRequest("3.0", "DELETE", `files/${fileId}`);
  }

  // ===== ADDITIONAL ADDRESSES (FILE-02) =====
  async listAdditionalAddresses(contactId: number, params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", `/contact/${contactId}/additional_address`, params);
  }

  async getAdditionalAddress(contactId: number, addressId: number): Promise<unknown> {
    return this.makeRequest("GET", `/contact/${contactId}/additional_address/${addressId}`);
  }

  async createAdditionalAddress(contactId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/contact/${contactId}/additional_address`, undefined, data);
  }

  async updateAdditionalAddress(contactId: number, addressId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/contact/${contactId}/additional_address/${addressId}`, undefined, data);
  }

  async searchAdditionalAddresses(contactId: number, criteria: SearchCriteria[], limit = 50): Promise<unknown[]> {
    return this.makeRequest("POST", `/contact/${contactId}/additional_address/search`, { limit }, criteria);
  }

  async deleteAdditionalAddress(contactId: number, addressId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/contact/${contactId}/additional_address/${addressId}`);
  }

  // ===== NOTES (NOTES-01) =====
  async listAllNotes(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/note", params);
  }

  async listNotes(resourceType: string, resourceId: number, params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/note", {
      ...params,
      event_module: resourceType,
      event_module_id: resourceId,
    });
  }

  async getNote(noteId: number): Promise<unknown> {
    return this.makeRequest("GET", `/note/${noteId}`);
  }

  async createNote(data: {
    event_module: string;
    event_module_id: number;
    title: string;
    info?: string;
    is_public?: boolean;
  }): Promise<unknown> {
    return this.makeRequest("POST", "/note", undefined, data);
  }

  async updateNote(noteId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/note/${noteId}`, undefined, data);
  }

  async deleteNote(noteId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/note/${noteId}`);
  }

  async searchNotes(criteria: Record<string, unknown>[], params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("POST", "/note/search", params, criteria);
  }

  // ===== TASKS (TASKS-01, TASKS-02) =====
  async listTasks(params: Record<string, unknown> = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/task", params);
  }

  async getTask(taskId: number): Promise<unknown> {
    return this.makeRequest("GET", `/task/${taskId}`);
  }

  async createTask(data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", "/task", undefined, data);
  }

  async updateTask(taskId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/task/${taskId}`, undefined, data);
  }

  async deleteTask(taskId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/task/${taskId}`);
  }

  async searchTasks(criteria: Record<string, unknown>[], params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("POST", "/task/search", params, criteria);
  }

  // bexio names these resources todo_priority / todo_status; /task_priority and
  // /task_status return 404.
  async listTaskPriorities(): Promise<unknown[]> {
    return this.makeRequest("GET", "/todo_priority");
  }

  async listTaskStatuses(): Promise<unknown[]> {
    return this.makeRequest("GET", "/todo_status");
  }

  // ===== STOCK LOCATIONS (STOCK-01) =====
  // Bexio resource is "stock_place" (storage locations); v2.0 /stock_location returns 404.
  async listStockLocations(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/stock_place", params);
  }

  async searchStockLocations(criteria: SearchCriteria[], limit = 100): Promise<unknown[]> {
    return this.makeRequest("POST", "/stock_place/search", { limit }, criteria);
  }

  // ===== STOCK AREAS (STOCK-02) =====
  // Bexio resource is "stock"; v2.0 /stock_area returns 404.
  async listStockAreas(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/stock", params);
  }

  async searchStockAreas(criteria: SearchCriteria[], limit = 100): Promise<unknown[]> {
    return this.makeRequest("POST", "/stock/search", { limit }, criteria);
  }

  // ===== DOCUMENT SETTINGS (DOCS-01) =====
  // bexio's resource is "kb_item_setting"; /document_setting returns 404.
  async listDocumentSettings(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", "/kb_item_setting", params);
  }

  // ===== DOCUMENT TEMPLATES (DOCS-02, v3.0 API; v2.0 /kb_document_template returns 404) =====
  async listDocumentTemplates(params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeVersionedRequest("3.0", "GET", "document_templates", params);
  }

  // ===== POSITIONS (POS-01 through POS-07) =====

  async listPositions(documentType: string, documentId: number, positionType: string, params: PaginationParams = {}): Promise<unknown[]> {
    return this.makeRequest("GET", `/${documentType}/${documentId}/${positionType}`, params);
  }

  async getPosition(documentType: string, documentId: number, positionType: string, positionId: number): Promise<unknown> {
    return this.makeRequest("GET", `/${documentType}/${documentId}/${positionType}/${positionId}`);
  }

  async createPosition(documentType: string, documentId: number, positionType: string, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/${documentType}/${documentId}/${positionType}`, undefined, data);
  }

  async editPosition(documentType: string, documentId: number, positionType: string, positionId: number, data: Record<string, unknown>): Promise<unknown> {
    return this.makeRequest("POST", `/${documentType}/${documentId}/${positionType}/${positionId}`, undefined, data);
  }

  async deletePosition(documentType: string, documentId: number, positionType: string, positionId: number): Promise<unknown> {
    return this.makeRequest("DELETE", `/${documentType}/${documentId}/${positionType}/${positionId}`);
  }
}
