/**
 * Purchase tool handlers.
 * Implements the logic for bills, expenses, purchase orders, and outgoing payments.
 */

import { BexioClient } from "../../bexio-client.js";
import { McpError } from "../../shared/errors.js";
import { mergeBillData } from "../../shared/merge.js";
import {
  ListBillsParamsSchema,
  GetBillParamsSchema,
  CreateBillParamsSchema,
  UpdateBillParamsSchema,
  DeleteBillParamsSchema,
  SearchBillsParamsSchema,
  IssueBillParamsSchema,
  RevertBillParamsSchema,
  MarkBillAsPaidParamsSchema,
  DuplicateBillParamsSchema,
  CheckDocumentNumberParamsSchema,
  ExpenseIdParamsSchema,
  ListExpensesParamsSchema,
  GetExpenseParamsSchema,
  CreateExpenseParamsSchema,
  UpdateExpenseParamsSchema,
  DeleteExpenseParamsSchema,
  ListPurchaseOrdersParamsSchema,
  GetPurchaseOrderParamsSchema,
  CreatePurchaseOrderParamsSchema,
  UpdatePurchaseOrderParamsSchema,
  DeletePurchaseOrderParamsSchema,
  ListOutgoingPaymentsParamsSchema,
  GetOutgoingPaymentParamsSchema,
  CreateOutgoingPaymentParamsSchema,
  UpdateOutgoingPaymentParamsSchema,
  DeleteOutgoingPaymentParamsSchema,
} from "../../types/index.js";

export type HandlerFn = (
  client: BexioClient,
  args: unknown
) => Promise<unknown>;

export const handlers: Record<string, HandlerFn> = {
  // ===== BILLS (v4.0, UUID IDs) =====
  list_bills: async (client, args) => {
    const { limit, offset } = ListBillsParamsSchema.parse(args);
    return client.listBills({ limit, offset });
  },

  get_bill: async (client, args) => {
    const { bill_id } = GetBillParamsSchema.parse(args);
    const bill = await client.getBill(bill_id);
    if (!bill) {
      throw McpError.notFound("Bill", bill_id);
    }
    return bill;
  },

  create_bill: async (client, args) => {
    const { bill_data } = CreateBillParamsSchema.parse(args);
    return client.createBill(bill_data);
  },

  update_bill: async (client, args) => {
    const { bill_id, bill_data } = UpdateBillParamsSchema.parse(args);
    // #7: the v4 PUT replaces the whole bill and rejects the raw GET body, so a
    // naive update nulls every omitted field (notably document_no, which then
    // breaks booking). Read-modify-write: fetch current, deep-merge the patch,
    // PUT back only the writable fields (mergeBillData carries document_no).
    const current = await client.getBill(bill_id);
    if (!current || typeof current !== "object") {
      throw McpError.notFound("Bill", bill_id);
    }
    // #30: bexio takes the PUT only while a bill is DRAFT. Say how to get there
    // rather than un-booking automatically: if re-booking then failed, the bill
    // would silently stay out of the books.
    if ((current as { status?: unknown }).status === "BOOKED") {
      throw McpError.validation(
        `Bill ${bill_id} is BOOKED, and bexio edits only DRAFT bills. Call revert_bill_to_draft, then update_bill, then issue_bill to book it again. The bill_date must lie in an open business year.`
      );
    }
    const merged = mergeBillData(
      current as Record<string, unknown>,
      (bill_data ?? {}) as Record<string, unknown>
    );
    return client.updateBill(bill_id, merged);
  },

  delete_bill: async (client, args) => {
    const { bill_id } = DeleteBillParamsSchema.parse(args);
    return client.deleteBill(bill_id);
  },

  search_bills: async (client, args) => {
    const { criteria, limit, offset } = SearchBillsParamsSchema.parse(args);
    return client.searchBills(criteria, { limit, offset });
  },

  issue_bill: async (client, args) => {
    const { bill_id } = IssueBillParamsSchema.parse(args);
    return client.issueBill(bill_id);
  },

  revert_bill_to_draft: async (client, args) => {
    const { bill_id } = RevertBillParamsSchema.parse(args);
    return client.revertBill(bill_id);
  },

  duplicate_bill: async (client, args) => {
    const { bill_id } = DuplicateBillParamsSchema.parse(args);
    return client.executeBillAction(bill_id, "DUPLICATE");
  },

  check_bill_document_number: async (client, args) => {
    const { document_no } = CheckDocumentNumberParamsSchema.parse(args);
    return client.checkBillDocumentNumber(document_no);
  },

  mark_bill_as_paid: async (client, args) => {
    const { bill_id } = MarkBillAsPaidParamsSchema.parse(args);
    return client.markBillAsPaid(bill_id);
  },

  // ===== EXPENSES (v4.0 API at /4.0/expenses, UUID IDs — verified working) =====
  list_expenses: async (client, args) => {
    const { limit, offset } = ListExpensesParamsSchema.parse(args);
    return client.listExpenses({ limit, offset });
  },

  get_expense: async (client, args) => {
    const { expense_id } = GetExpenseParamsSchema.parse(args);
    const expense = await client.getExpense(expense_id);
    if (!expense) {
      throw McpError.notFound("Expense", expense_id);
    }
    return expense;
  },

  create_expense: async (client, args) => {
    const { expense_data } = CreateExpenseParamsSchema.parse(args);
    return client.createExpense(expense_data);
  },

  update_expense: async (client, args) => {
    const { expense_id, expense_data } = UpdateExpenseParamsSchema.parse(args);
    return client.updateExpense(expense_id, expense_data);
  },

  delete_expense: async (client, args) => {
    const { expense_id } = DeleteExpenseParamsSchema.parse(args);
    return client.deleteExpense(expense_id);
  },

  book_expense: async (client, args) => {
    const { expense_id } = ExpenseIdParamsSchema.parse(args);
    return client.setExpenseStatus(expense_id, "DONE");
  },

  revert_expense_to_draft: async (client, args) => {
    const { expense_id } = ExpenseIdParamsSchema.parse(args);
    return client.setExpenseStatus(expense_id, "DRAFT");
  },

  duplicate_expense: async (client, args) => {
    const { expense_id } = ExpenseIdParamsSchema.parse(args);
    return client.executeExpenseAction(expense_id, "DUPLICATE");
  },

  check_expense_document_number: async (client, args) => {
    const { document_no } = CheckDocumentNumberParamsSchema.parse(args);
    return client.checkExpenseDocumentNumber(document_no);
  },

  // ===== PURCHASE ORDERS (v3.0, integer IDs) =====
  list_purchase_orders: async (client, args) => {
    const { limit, offset } = ListPurchaseOrdersParamsSchema.parse(args);
    return client.listPurchaseOrders({ limit, offset });
  },

  get_purchase_order: async (client, args) => {
    const { purchase_order_id } = GetPurchaseOrderParamsSchema.parse(args);
    const purchaseOrder = await client.getPurchaseOrder(purchase_order_id);
    if (!purchaseOrder) {
      throw McpError.notFound("Purchase Order", purchase_order_id);
    }
    return purchaseOrder;
  },

  create_purchase_order: async (client, args) => {
    const { purchase_order_data } = CreatePurchaseOrderParamsSchema.parse(args);
    return client.createPurchaseOrder(purchase_order_data);
  },

  update_purchase_order: async (client, args) => {
    const { purchase_order_id, purchase_order_data } = UpdatePurchaseOrderParamsSchema.parse(args);
    return client.updatePurchaseOrder(purchase_order_id, purchase_order_data);
  },

  delete_purchase_order: async (client, args) => {
    const { purchase_order_id } = DeletePurchaseOrderParamsSchema.parse(args);
    return client.deletePurchaseOrder(purchase_order_id);
  },

  // ===== OUTGOING PAYMENTS (v4.0, requires bill_id) =====
  list_outgoing_payments: async (client, args) => {
    const { bill_id, limit, offset } = ListOutgoingPaymentsParamsSchema.parse(args);
    return client.listOutgoingPayments({ bill_id, limit, offset });
  },

  get_outgoing_payment: async (client, args) => {
    const { payment_id } = GetOutgoingPaymentParamsSchema.parse(args);
    const payment = await client.getOutgoingPayment(payment_id);
    if (!payment) {
      throw McpError.notFound("Outgoing Payment", payment_id);
    }
    return payment;
  },

  create_outgoing_payment: async (client, args) => {
    const { payment_data } = CreateOutgoingPaymentParamsSchema.parse(args);
    return client.createOutgoingPayment(payment_data);
  },

  update_outgoing_payment: async (client, args) => {
    const { payment_id, payment_data } = UpdateOutgoingPaymentParamsSchema.parse(args);
    return client.updateOutgoingPayment(payment_id, payment_data);
  },

  delete_outgoing_payment: async (client, args) => {
    const { payment_id } = DeleteOutgoingPaymentParamsSchema.parse(args);
    return client.deleteOutgoingPayment(payment_id);
  },
};
