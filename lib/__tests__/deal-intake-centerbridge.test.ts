import { beforeEach, describe, expect, it, vi } from "vitest";

// New-deal intake saves the Centerbridge returns test inputs to the deal
// (deals.centerbridge_inputs), which the exec summary's slide 25 reads.
const updates: Array<Record<string, unknown>> = [];
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ email: "analyst@test.local" }) }));
vi.mock("@/lib/deals", () => ({ createDeal: async () => ({ deal: { id: "11111111-1111-4111-8111-111111111111" } }) }));
vi.mock("@/lib/market-owners", () => ({ defaultOwner: async () => "analyst@test.local" }));
vi.mock("@/lib/property-taxes/batch", () => ({ runTaxBatch: async () => {} }));
vi.mock("@/lib/supabase", () => ({
  getServiceClient: () => ({ from: () => ({ update: (row: Record<string, unknown>) => { updates.push(row); return { eq: async () => ({ error: null }) }; } }) }),
}));

const post = async (body: Record<string, unknown>) => {
  const { POST } = await import("../../app/api/deals/route");
  const { NextRequest } = await import("next/server");
  return POST(new NextRequest("http://test.local/api/deals", { method: "POST", body: JSON.stringify({ address: "100 Test Road", market: "Houston", ...body }) }));
};

describe("new deal intake: Centerbridge inputs", () => {
  beforeEach(() => { updates.length = 0; });

  it("saves the entered inputs as decimals", async () => {
    const res = await post({ centerbridge: { marketType: "existing", dealType: "single-user", untrendedYoc: 0.0725, stabilizedYoc: 0.078, marketProFormaYield: 0.0835 } });
    expect(res.status).toBe(201);
    expect(updates[0].centerbridge_inputs).toEqual({
      marketType: "existing", dealType: "single-user", untrendedYoc: 0.0725, stabilizedYoc: 0.078,
      waltMonths: null, unleveredIrr: null, marketProFormaYield: 0.0835,
    });
  });

  it("writes nothing when the section is left blank", async () => {
    await post({ centerbridge: { marketType: null, dealType: null, untrendedYoc: null, stabilizedYoc: null, marketProFormaYield: null } });
    await post({});
    expect(updates.map((u) => "centerbridge_inputs" in u)).toEqual([false, false]);
  });

  it("drops values it can't read", async () => {
    await post({ centerbridge: { marketType: "suburban", dealType: "lease-up", untrendedYoc: "abc" } });
    expect(updates[0].centerbridge_inputs).toMatchObject({ marketType: null, dealType: "lease-up", untrendedYoc: null });
  });
});
