import { useCallback, useEffect, useRef, useState } from 'react';
import type { HeadersFunction, LoaderFunctionArgs } from 'react-router';
import {
  Outlet,
  isRouteErrorResponse,
  redirect,
  useFetcher,
  useFetchers,
  useLoaderData,
  useLocation,
  useNavigate,
  useNavigation,
  useOutletContext,
  useRouteError,
} from 'react-router';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { AppProvider } from '@shopify/shopify-app-react-router/react';
import { useAdminLoadingBar } from '../lib/appBridge';
import { useBulkDraftWatcher } from '../lib/bulkDraftWatcher';
import type { BulkDraftStatus } from '../lib/bulkDraft.server';
import { POLARIS_URL } from '../lib/polaris';
import { PageBannerContext } from '../components/shell-ui';
import { EmbeddedSessionTokenBoundary } from '../components/EmbeddedSessionTokenBoundary';
import { isBillingReady } from '../lib/billingStatus';
import { getSetupProgress, REQUIRED_STEP_INFO, type SetupWhatsApp } from '../lib/setupProgress';
import { SUPPORT_EMAIL, supportMailto } from '../lib/support';
import type { ShopifyMerchantOverview } from '../platform.server';

const navItems = [
  { to: '/app', label: 'Overview' },
  { to: '/app/billing', label: 'Billing' },
  { to: '/app/products', label: 'Products' },
  { to: '/app/settings', label: 'Settings' },
  { to: '/app/integrations', label: 'Integrations' },
  { to: '/app/dashboard', label: 'Dashboard' },
  { to: '/app/conversations', label: 'Conversations' },
  { to: '/app/customers', label: 'Customers' },
  { to: '/app/analytics', label: 'Analytics' },
] as const;

// Until the required setup steps are done, list only the pages those steps use.
// Integrations is where the store connects its WhatsApp number.
const SETUP_NAV_PATHS = new Set<string>([
  '/app',
  '/app/billing',
  '/app/integrations',
  '/app/products',
  '/app/settings',
]);
const setupNavItems = navItems.filter((item) => SETUP_NAV_PATHS.has(item.to));

function isDocumentRequest(request: Request) {
  if (request.method.toUpperCase() !== 'GET') return false;

  const secFetchDest = request.headers.get('Sec-Fetch-Dest')?.toLowerCase();
  if (secFetchDest === 'document' || secFetchDest === 'iframe') return true;

  const accept = request.headers.get('Accept')?.toLowerCase() || '';
  return accept.includes('text/html');
}

function getStoreHandle(shop: string) {
  return shop.replace(/\.myshopify\.com$/i, '');
}

function getEmbeddedAdminUrl(requestUrl: URL, shop: string) {
  const storeHandle = getStoreHandle(shop);
  const appHandle = process.env.SHOPIFY_MANAGED_PRICING_APP_HANDLE?.trim() || 'blackeagle';
  const embeddedPath = requestUrl.pathname.replace(/\.data$/i, '');
  return `https://admin.shopify.com/store/${storeHandle}/apps/${appHandle}${embeddedPath}${requestUrl.search}`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const shop = url.searchParams.get('shop')?.trim() || '';
  const isEmbeddedRequest =
    url.searchParams.has('host') ||
    url.searchParams.get('embedded') === '1' ||
    url.searchParams.has('id_token');

  if (shop && !isEmbeddedRequest && isDocumentRequest(request)) {
    throw redirect(getEmbeddedAdminUrl(url, shop));
  }

  return {
    apiKey: process.env.SHOPIFY_API_KEY || '',
    initialShop: shop,
  };
};

export type AppBootstrapData = {
  merchantName: string;
  overview: ShopifyMerchantOverview;
  shop: string;
  subscriptionStatus: string;
  billingApproved?: boolean;
  activePlanName?: string | null;
  // Set by /app/bootstrap while the platform is still provisioning a fresh install.
  pending?: boolean;
  whatsapp?: SetupWhatsApp;
  /** Products auto-setup drafts on this plan; null before a plan is approved. */
  productDraftLimit?: number | null;
  /** This load started auto-setup (lib/autoSetup.server.ts). */
  autoSetupStarted?: boolean;
  /** This month's AI chats against the plan's allowance (the cap). */
  chatUsage?: { used: number; included: number } | null;
};

/** /app/bootstrap's answer when the platform could not be reached. */
type BootstrapFailure = { bootstrapFailed: true; error: string };

function isBootstrapFailure(value: unknown): value is BootstrapFailure {
  return Boolean(value && typeof value === 'object' && 'bootstrapFailed' in value);
}

export type AppBootstrapContext = {
  bootstrapData: AppBootstrapData | null;
  bootstrapError: string | null;
  shellLoading: boolean;
  /** Loads /app/bootstrap again and restarts the pending poll. */
  retryBootstrap: () => void;
  /** The "Draft all with AI" job, followed on every page (lib/bulkDraftWatcher.ts). */
  bulkDraft: BulkDraftStatus | null;
  refreshBulkDraft: () => void;
};

export function useAppBootstrapData() {
  return useOutletContext<AppBootstrapContext>();
}

/**
 * Setup progress exactly as the shell computes it (billing approval from
 * Shopify, WhatsApp step). Pages used to call getSetupProgress
 * with the overview alone, which skipped billing approval and the WhatsApp
 * step: the Dashboard said "3 required steps" while Overview listed 4, and a
 * page could unlock while the checklist still showed work left.
 */
export function shellSetupProgress(
  overview: ShopifyMerchantOverview,
  bootstrapData: AppBootstrapData | null | undefined
) {
  return getSetupProgress(overview, bootstrapData?.billingApproved, bootstrapData?.whatsapp);
}

// While a fresh install is provisioned: poll from 3s, backing off to 15s, and
// stop after a minute with a message instead of polling for as long as the
// tab stays open.
const BOOTSTRAP_POLL_MS = 3_000;
const BOOTSTRAP_POLL_MAX_MS = 15_000;
const BOOTSTRAP_POLL_GIVE_UP_MS = 60_000;
// Navigation and focus reuse a bootstrap younger than this instead of reloading
// it (a Shopify billing check and several platform calls each time).
const BOOTSTRAP_FRESH_MS = 30_000;

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey} polarisUrl={POLARIS_URL}>
      <AppShell />
    </AppProvider>
  );
}

function AppShell() {
  const location = useLocation();
  const navigation = useNavigation();

  const fetcher = useFetcher<AppBootstrapData | BootstrapFailure>();
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  // The last good bootstrap: a failed refresh keeps the pages on it.
  const [lastGood, setLastGood] = useState<AppBootstrapData | null>(null);
  const [pollGaveUp, setPollGaveUp] = useState(false);
  const [pollRun, setPollRun] = useState(0);
  const { bulkDraft, refreshBulkDraft } = useBulkDraftWatcher();

  // The listeners below outlive the render that created them, so they read the
  // fetcher through a ref. Reading `fetcher.state` from the closure saw the
  // first render's "idle" forever and fired a new load on every tick.
  // The refs are refreshed in an effect, not during render (React's rules for
  // refs). It is declared before the effects that call load(), so it runs first
  // in every commit and they always see this render's values.
  const fetcherRef = useRef(fetcher);
  const locationSearchRef = useRef(location.search);
  useEffect(() => {
    fetcherRef.current = fetcher;
    locationSearchRef.current = location.search;
  });

  // When the last complete (not pending) bootstrap arrived. Navigation and
  // focus skip the reload inside BOOTSTRAP_FRESH_MS of it; the provisioning
  // poll and "Try again" always load. Submissions need nothing here: React
  // Router revalidates this fetcher itself after every action.
  const lastFreshAtRef = useRef(0);

  const load = useCallback((force = false) => {
    if (!force && Date.now() - lastFreshAtRef.current < BOOTSTRAP_FRESH_MS) return;
    if (fetcherRef.current.state === 'idle') {
      fetcherRef.current.load(`/app/bootstrap${locationSearchRef.current}`);
    }
  }, []);

  // Refresh on navigation, so returning to Overview after billing, products or
  // messaging shows the new progress, and whenever the merchant comes back to
  // the tab.
  useEffect(() => {
    load();
  }, [load, location.pathname, location.search]);

  useEffect(() => {
    const handleFocus = () => load();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') load();
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [load]);

  const latest = fetcher.data;
  const latestFailed = isBootstrapFailure(latest);
  useEffect(() => {
    if (latest && !isBootstrapFailure(latest) && !latest.pending) lastFreshAtRef.current = Date.now();
  }, [latest]);
  // Adjusted during render: keep the newest good data, flag the first load.
  if (latest && !latestFailed && latest !== lastGood) setLastGood(latest);
  if (latest && !hasLoadedOnce) setHasLoadedOnce(true);

  // Poll only while the platform is still provisioning a fresh install. This
  // used to run every 3s for as long as the app was open — a Shopify billing
  // check and a platform call per tick, per open tab.
  const bootstrapPending = !latest || (!latestFailed && Boolean(latest.pending));
  if (!bootstrapPending && pollGaveUp) setPollGaveUp(false);
  useEffect(() => {
    if (!bootstrapPending) return;
    const startedAt = Date.now();
    let delay = BOOTSTRAP_POLL_MS;
    let timer: number;
    const tick = () => {
      if (Date.now() - startedAt >= BOOTSTRAP_POLL_GIVE_UP_MS) {
        setPollGaveUp(true);
        return;
      }
      load(true);
      delay = Math.min(Math.round(delay * 1.5), BOOTSTRAP_POLL_MAX_MS);
      timer = window.setTimeout(tick, delay);
    };
    timer = window.setTimeout(tick, delay);
    return () => window.clearTimeout(timer);
  }, [bootstrapPending, load, pollRun]);

  const retryBootstrap = useCallback(() => {
    setPollGaveUp(false);
    setPollRun((run) => run + 1);
    load(true);
  }, [load]);

  const bootstrapData = latest && !latestFailed ? latest : lastGood;

  // Auto-setup may have started the product drafts; the watcher only polls a
  // job it knows about.
  const autoSetupStarted = Boolean(bootstrapData?.autoSetupStarted);
  useEffect(() => {
    if (autoSetupStarted) refreshBulkDraft();
  }, [autoSetupStarted, refreshBulkDraft]);
  const bootstrapError = latestFailed
    ? latest.error
    : pollGaveUp
      ? 'Recete is taking longer than usual to load your store.'
      : fetcher.state === 'idle' && hasLoadedOnce && !latest
        ? 'Bootstrap returned empty data'
        : null;

  const subscriptionStatus = bootstrapData?.subscriptionStatus || 'loading';
  const hasBillingApproved = bootstrapData?.billingApproved ?? isBillingReady(subscriptionStatus);
  const shellLoading = !bootstrapData && !bootstrapError;
  const overview = bootstrapData?.overview;
  const setupProgress = overview
    ? getSetupProgress(overview, hasBillingApproved, bootstrapData?.whatsapp)
    : null;

  // Navigation lives in the Shopify admin's own sidebar (App Bridge nav menu),
  // not in a card inside the page. The in-page sidebar was hidden below
  // 1040px — which includes the Shopify mobile app and most laptop admin
  // windows — leaving no way to move between pages at all. Until setup is
  // done, only the pages that setup needs are listed.
  const visibleNavItems = setupProgress?.setupComplete ? navItems : setupNavItems;

  // Moving to another page: show a skeleton in its place at once. A small
  // spinner above the old page read as "nothing happened" when the next page
  // took a second to load.
  const nextPathname = navigation.state === 'loading' ? navigation.location?.pathname : undefined;
  const changingPage = Boolean(nextPathname) && nextPathname !== location.pathname;

  // Admin header loading bar for navigation and merchant-started submissions.
  // Fetcher *loads* are left out: the bootstrap poll would flash it every 3s.
  const fetchers = useFetchers();
  useAdminLoadingBar(
    navigation.state !== 'idle' || fetchers.some((item) => item.state === 'submitting')
  );

  // Every paying store needs its own WhatsApp number linked; without it nothing
  // is sent. Bootstrap only says linked or not (not whether it was linked
  // before and dropped), so one banner covers both. Hidden while the status
  // could not be read, so a platform hiccup does not raise a false alarm.
  const whatsappDown = Boolean(
    hasBillingApproved &&
      bootstrapData?.whatsapp?.enabled &&
      !bootstrapData.whatsapp.connected &&
      !bootstrapData.whatsapp.unknown
  );

  // The WhatsApp banner already points at that step; don't stack a second one.
  const showSetupTrail =
    setupProgress &&
    !setupProgress.setupComplete &&
    location.pathname !== '/app' &&
    !(whatsappDown && setupProgress.nextStep === 'whatsapp');

  // No Polaris React Frame or in-iframe wrapper: each route owns its s-page,
  // which handles the page width, padding and admin title bar.
  return (
    <>
      <EmbeddedSessionTokenBoundary />
      {bootstrapData ? (
        // App Bridge's s-app-nav (replaces the React NavMenu). Clicks fire
        // shopify:navigate, which AppProvider hands to React Router.
        <s-app-nav>
          {visibleNavItems.map((item) => (
            <a key={item.to} href={item.to} rel={item.to === '/app' ? 'home' : undefined}>
              {item.label}
            </a>
          ))}
        </s-app-nav>
      ) : null}
      {(shellLoading && location.pathname === '/app') || changingPage ? (
        <s-page heading={pageHeading(nextPathname ?? location.pathname)}>
          <s-section>
            <s-stack alignItems="center" paddingBlock="large-400">
              <s-spinner size="large" accessibilityLabel="Loading page" />
            </s-stack>
          </s-section>
        </s-page>
      ) : (
        <PageBannerContext.Provider
          value={
            <>
              {latestFailed || pollGaveUp ? (
                <BootstrapErrorBanner
                  message={bootstrapError}
                  retrying={fetcher.state !== 'idle'}
                  onRetry={retryBootstrap}
                />
              ) : null}
              {whatsappDown ? (
                <WhatsAppDownBanner
                  onConnectPage={location.pathname.startsWith(REQUIRED_STEP_INFO.whatsapp.path)}
                  state={bootstrapData?.whatsapp as WhatsAppBannerState | undefined}
                />
              ) : null}
              <ChatLimitBanner usage={bootstrapData?.chatUsage ?? null} />
              {showSetupTrail ? (
                <SetupTrail
                  pathname={location.pathname}
                  done={setupProgress.completedCount}
                  total={setupProgress.totalSteps}
                  nextStep={setupProgress.nextStep}
                />
              ) : null}
            </>
          }
        >
          <Outlet
            context={{
              bootstrapData,
              bootstrapError,
              shellLoading,
              retryBootstrap,
              bulkDraft,
              refreshBulkDraft,
            } satisfies AppBootstrapContext}
          />
        </PageBannerContext.Provider>
      )}
    </>
  );
}

/** A failed or stalled /app/bootstrap, inline on the page instead of the app-wide error boundary. */
function BootstrapErrorBanner({
  message,
  retrying,
  onRetry,
}: {
  message: string | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <s-banner tone="warning" heading={message || "Recete couldn't load your store data"}>
      <s-paragraph>
        {`Try again in a moment or reload the page. If this continues, contact us at ${SUPPORT_EMAIL}.`}
      </s-paragraph>
      <s-button slot="secondary-actions" loading={retrying || undefined} onClick={onRetry}>
        Try again
      </s-button>
      <s-button slot="secondary-actions" href={supportMailto('Recete is not loading')} target="_blank">
        Contact support
      </s-button>
    </s-banner>
  );
}

/** Title-bar heading while a page loads: the nav label of the page being opened. */
function pageHeading(pathname: string) {
  const match = navItems
    .filter((item) => pathname === item.to || pathname.startsWith(`${item.to}/`))
    .sort((a, b) => b.to.length - a.to.length)[0];
  return match?.label ?? 'Recete';
}

/**
 * Shown on every page while the plan is active but no WhatsApp number is
 * linked: Recete sends from the store's own number, so nothing goes out.
 */
type WhatsAppBannerState = {
  status?: string | null;
  lastError?: string | null;
  everConnected?: boolean;
};

/** Heading and reason for the banner, from the line's last known state. */
export function whatsappDownCopy(state: WhatsAppBannerState | null | undefined): { heading: string; reason: string } {
  const lastError = String(state?.lastError || '').toLowerCase();
  if (lastError.startsWith('temporarily_banned')) {
    return {
      heading: 'WhatsApp has temporarily restricted your number. No messages are being sent.',
      reason: 'Recete paused messages and will try again when the restriction ends. You can also link another number.',
    };
  }
  if (state?.status === 'logged_out') {
    return {
      heading: 'Your WhatsApp number was logged out. No messages are being sent.',
      reason: 'The link was removed from the phone (Linked devices). Link the number again to resume.',
    };
  }
  if (state?.everConnected) {
    return {
      heading: 'WhatsApp disconnected. No messages are being sent.',
      reason: 'Recete keeps trying to reconnect. If this stays, open WhatsApp on the phone and link the number again.',
    };
  }
  return {
    heading: 'WhatsApp is not connected. No messages are being sent.',
    reason: 'Recete sends messages from your store\'s own WhatsApp number. Until it is linked, customers get no message after delivery and their replies are not answered.',
  };
}

function WhatsAppDownBanner({
  onConnectPage,
  state,
}: {
  onConnectPage: boolean;
  state?: WhatsAppBannerState | null;
}) {
  const navigate = useNavigate();
  const copy = whatsappDownCopy(state);
  return (
    <s-banner tone="critical" heading={copy.heading}>
      <s-paragraph>
        {copy.reason}
        {onConnectPage ? ' Link your number below to start again.' : ''}
      </s-paragraph>
      {onConnectPage ? null : (
        <s-button
          slot="secondary-actions"
          onClick={() => navigate(REQUIRED_STEP_INFO.whatsapp.path)}
        >
          Connect WhatsApp
        </s-button>
      )}
    </s-banner>
  );
}

/**
 * The plan's AI chats are a monthly cap (Managed Pricing can't bill overage).
 * From 80% the merchant is told; at 100% new customer messages go to the
 * manual queue with a "the team will reply" note until next month or an upgrade.
 */
function ChatLimitBanner({ usage }: { usage: { used: number; included: number } | null }) {
  const navigate = useNavigate();
  if (!usage || usage.included <= 0 || usage.used < usage.included * 0.8) return null;
  const reached = usage.used >= usage.included;
  return (
    <s-banner
      tone={reached ? 'critical' : 'warning'}
      heading={
        reached
          ? `All ${usage.included} AI chats in your plan are used this month`
          : `${usage.used} of ${usage.included} AI chats used this month`
      }
    >
      <s-paragraph>
        {reached
          ? 'New customer messages now go to your manual queue in Conversations, with a note that your team will reply. AI answers return next month, or now with a larger plan.'
          : 'When all are used, new customer messages go to your manual queue instead of the AI until next month.'}
      </s-paragraph>
      <s-button slot="secondary-actions" onClick={() => navigate('/app/billing')}>
        See plans
      </s-button>
    </s-banner>
  );
}

/**
 * Keeps the merchant on the setup path from any page. The Overview checklist was
 * the only place that said what comes next, so a merchant who opened Products
 * or Settings had no way back but the nav. On the next step's own page it says
 * which step this is; anywhere else it points at that step.
 */
function SetupTrail({
  pathname,
  done,
  total,
  nextStep,
}: {
  pathname: string;
  done: number;
  total: number;
  nextStep: string | null;
}) {
  const navigate = useNavigate();
  const info =
    nextStep && nextStep in REQUIRED_STEP_INFO
      ? REQUIRED_STEP_INFO[nextStep as keyof typeof REQUIRED_STEP_INFO]
      : null;
  if (!info) return null;

  const onNextStep = pathname === info.path || pathname.startsWith(`${info.path}/`);

  return onNextStep ? (
    <s-banner tone="info" heading={`Setup step ${done + 1} of ${total}: ${info.title}`}>
      <s-paragraph>When you&apos;re done here, go back to setup for the next step.</s-paragraph>
      <s-button slot="secondary-actions" onClick={() => navigate('/app')}>
        Back to setup
      </s-button>
    </s-banner>
  ) : (
    <s-banner tone="info" heading={`Setup ${done} of ${total} done`}>
      <s-button slot="secondary-actions" onClick={() => navigate(info.path)}>
        {`Next: ${info.title}`}
      </s-button>
    </s-banner>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  const error = useRouteError();

  if (isRouteErrorResponse(error)) {
    const message =
      typeof error.data === 'object' &&
      error.data !== null &&
      'error' in error.data &&
      typeof error.data.error === 'string'
        ? error.data.error
        : error.statusText || 'Unexpected route error';

    return (
      <AppProvider apiKey="" polarisUrl={POLARIS_URL}>
        <s-page heading="Something went wrong" inlineSize="small">
          <s-banner tone="critical" heading={`This page could not be loaded (${error.status})`}>
            <s-paragraph>Reload to try again.</s-paragraph>
            <s-paragraph color="subdued">{message}</s-paragraph>
          </s-banner>
        </s-page>
      </AppProvider>
    );
  }

  return boundary.error(error);
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
