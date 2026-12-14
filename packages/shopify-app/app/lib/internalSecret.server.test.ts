import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertInternalSecret, hasInternalSecret } from "./internalSecret.server";

const req = (secret?: string) =>
  new Request("http://localhost/internal/plan", {
    headers: secret === undefined ? {} : { "X-Internal-Secret": secret },
  });

function thrownStatus(fn: () => void): number | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof Response ? err.status : -1;
  }
}

describe("internal secret", () => {
  const saved = { ...process.env };

  beforeEach(() => {
    process.env.INTERNAL_SERVICE_SECRET = "service-secret";
    process.env.PLATFORM_INTERNAL_SECRET = "platform-secret";
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it("accepts either configured secret", () => {
    expect(hasInternalSecret(req("service-secret"))).toBe(true);
    expect(hasInternalSecret(req(" platform-secret "))).toBe(true);
    expect(thrownStatus(() => assertInternalSecret(req("service-secret")))).toBeNull();
  });

  it.each([undefined, "", "service-secreT", "service-secret-longer", "s"])(
    "rejects %s with 403",
    (secret) => {
      expect(hasInternalSecret(req(secret))).toBe(false);
      expect(thrownStatus(() => assertInternalSecret(req(secret)))).toBe(403);
    },
  );

  it("answers 500 when no secret is configured", () => {
    delete process.env.INTERNAL_SERVICE_SECRET;
    delete process.env.PLATFORM_INTERNAL_SECRET;
    expect(thrownStatus(() => assertInternalSecret(req("anything")))).toBe(500);
    expect(hasInternalSecret(req("anything"))).toBe(false);
  });
});
