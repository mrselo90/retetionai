import { describe, expect, it, vi } from 'vitest';

vi.mock('../db.server', () => ({ default: {} }));
vi.mock('./planService.server', () => ({
  ensureShop: vi.fn(),
  getPlanSnapshotByDomain: vi.fn(),
  syncShopBillingState: vi.fn(),
}));

import { mapPlanNameToPlanType, overageUnits } from './billingUsage.server';

describe('mapPlanNameToPlanType', () => {
  it('maps the sold plans', () => {
    expect(mapPlanNameToPlanType('Starter')).toBe('STARTER');
    expect(mapPlanNameToPlanType('Growth yearly')).toBe('GROWTH');
    expect(mapPlanNameToPlanType('Pro')).toBe('PRO');
  });

  it('treats an unknown name as the smallest plan, not the largest', () => {
    expect(mapPlanNameToPlanType('Black Friday Bundle')).toBe('STARTER');
  });
});

describe('overageUnits', () => {
  it('charges only what falls past the allowance', () => {
    expect(overageUnits(150, 1, 150)).toBe(0);
    expect(overageUnits(151, 1, 150)).toBe(1);
    expect(overageUnits(152, 3, 150)).toBe(2);
  });

  it('charges each chat once when two arrive together', () => {
    // Counts read back from each event's own increment: 151 and 152.
    expect(overageUnits(151, 1, 150) + overageUnits(152, 1, 150)).toBe(2);
  });
});
