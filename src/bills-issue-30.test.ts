import { describe, it, expect, vi } from "vitest";
import { BexioClient } from "./bexio-client.js";
import { toolDefinitions } from "./tools/purchase/definitions.js";
import { handlers } from "./tools/purchase/handlers.js";

/**
 * Issue #30.
 * 1. LLM clients send only the fields an inputSchema lists. create_bill passed
 *    unlisted fields through, but never listed four that bexio's POST
 *    /4.0/purchase/bills takes, so a USD bill failed (no exchange rate) and receipts
 *    were booked without the PDF or the supplier's invoice number.
 * 2. bexio accepts PUT /4.0/purchase/bills/{id} only for DRAFT bills. update_bill
 *    on a booked bill should say how to get there, not fail with bexio's bare 4xx.
 */
describe("issue #30: bills", () => {
  it("create_bill advertises vendor_ref, exchange_rate, base_currency_amount, attachment_ids", () => {
    const def = toolDefinitions.find((t) => t.name === "create_bill");
    const props = (def?.inputSchema.properties?.bill_data as { properties: Record<string, unknown> }).properties;
    for (const field of ["vendor_ref", "exchange_rate", "base_currency_amount", "attachment_ids"]) {
      expect(props).toHaveProperty(field);
    }
    expect(props.attachment_ids).toMatchObject({ type: "array", items: { type: "string" } });
  });

  it("update_bill on a BOOKED bill refuses with the steps, and never sends the PUT", async () => {
    const client = new BexioClient({ apiToken: "test" } as never);
    vi.spyOn(client, "getBill").mockResolvedValue({ id: "b1", status: "BOOKED" });
    const put = vi.spyOn(client, "updateBill").mockResolvedValue({});
    await expect(handlers.update_bill(client, { bill_id: "b1", bill_data: { vendor_ref: "R-1" } })).rejects.toThrow(
      /revert_bill_to_draft.*issue_bill/s
    );
    expect(put).not.toHaveBeenCalled();
  });

  it("update_bill on a DRAFT bill still updates", async () => {
    const client = new BexioClient({ apiToken: "test" } as never);
    vi.spyOn(client, "getBill").mockResolvedValue({ id: "b1", status: "DRAFT", document_no: "LR-1" });
    const put = vi.spyOn(client, "updateBill").mockResolvedValue({ id: "b1" });
    await handlers.update_bill(client, { bill_id: "b1", bill_data: { vendor_ref: "R-1" } });
    expect(put).toHaveBeenCalledOnce();
  });
});
