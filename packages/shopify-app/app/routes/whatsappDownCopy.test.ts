import { describe, expect, it, vi } from 'vitest';

vi.mock('../shopify.server', () => ({ authenticate: {}, login: vi.fn() }));

import { whatsappDownCopy } from './app';

describe('whatsappDownCopy', () => {
  it('names a temporary ban', () => {
    expect(whatsappDownCopy({ status: 'disconnected', lastError: 'temporarily_banned until 2026-12-18T10:00:00Z' }).heading)
      .toMatch(/temporarily restricted/);
  });
  it('names a logout', () => {
    expect(whatsappDownCopy({ status: 'logged_out', everConnected: true }).heading).toMatch(/logged out/);
  });
  it('says disconnected for a line that worked before', () => {
    expect(whatsappDownCopy({ status: 'disconnected', everConnected: true }).heading).toMatch(/^WhatsApp disconnected/);
  });
  it('says not connected for a line never linked', () => {
    expect(whatsappDownCopy({ status: 'disconnected', everConnected: false }).heading).toMatch(/not connected/);
    expect(whatsappDownCopy(null).heading).toMatch(/not connected/);
  });
});
