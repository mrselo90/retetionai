import { describe, it, expect } from 'vitest';
import { resolveCorsOrigin } from './cors.js';

const prod = {
  NODE_ENV: 'production',
  ALLOWED_ORIGINS: 'https://recete.co.uk, https://admin.shopify.com',
};

describe('resolveCorsOrigin', () => {
  it('reflects an exactly listed origin in production', () => {
    expect(resolveCorsOrigin('https://recete.co.uk', prod)).toBe('https://recete.co.uk');
    expect(resolveCorsOrigin('https://admin.shopify.com', prod)).toBe('https://admin.shopify.com');
  });

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://localhost.evil.com',
    'https://evil.com/?127.0.0.1',
    'https://recete.co.uk.evil.com',
    'https://evil-recete.co.uk',
  ])('refuses %s in production', (origin) => {
    expect(resolveCorsOrigin(origin, prod)).toBeNull();
  });

  it('allows nothing in production when ALLOWED_ORIGINS is unset', () => {
    expect(resolveCorsOrigin('http://localhost:3000', { NODE_ENV: 'production' })).toBeNull();
    expect(resolveCorsOrigin(undefined, prod)).toBeNull();
  });

  it('stays permissive outside production', () => {
    expect(resolveCorsOrigin('http://localhost:3000', { NODE_ENV: 'development' })).toBe(
      'http://localhost:3000'
    );
    expect(resolveCorsOrigin(undefined, {})).toBe('*');
  });
});
