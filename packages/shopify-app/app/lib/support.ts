/**
 * Where merchants reach Recete. The same address as the App Store listing
 * (docs/shopify-app-store/APP_LISTING.md); billing and setup errors link here.
 */
export const SUPPORT_EMAIL = 'support@recete.co.uk';

export function supportMailto(subject: string) {
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
}
