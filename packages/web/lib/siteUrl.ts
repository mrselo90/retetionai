/** Public origin of the marketing site, for robots.txt, sitemap.xml and metadata. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://recete.co.uk').replace(
  /\/$/,
  ''
);
