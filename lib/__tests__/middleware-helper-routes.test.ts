import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../../middleware";

// The helper authenticates with its bearer token, not a browser session. Its routes
// check that token themselves, so the login check must let them through.
describe("middleware: helper routes", () => {
  for (const path of ["/api/exec-summaries/inputs", "/api/exec-summaries/outbox", "/api/agents/worker"]) {
    it(`lets the helper reach ${path} without a session`, async () => {
      const res = await middleware(new NextRequest(`https://hopper.test${path}?pass=3`, { headers: { authorization: "Bearer x" } }));
      expect(res.status).not.toBe(401);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    });
  }
});
