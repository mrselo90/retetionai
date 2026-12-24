import type { HeadersFunction, LoaderFunctionArgs } from 'react-router';
import { useLoaderData } from 'react-router';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { authenticateEmbeddedAdmin } from '../lib/embeddedAuth.server';
import { shellSetupProgress, useAppBootstrapData } from './app';
import { analyticsStatus } from '../lib/analyticsStatus';
import {
  fetchMerchantOverviewFromRequest,
  settle,
  type ShopifyMerchantOverview,
} from '../platform.server';
import {
  ActionCard,
  DetailRows,
  AppPage,
  MetricCard,
  MetricGrid,
  SectionCard,
  SetupDependencyList,
  type SetupDependencyItem,
  StatePanel,
  StatusBadge,
  ValuePreview,
} from '../components/shell-ui';
import { getAnalyticsLevel, getPlanSnapshotByDomain } from '../services/planService.server';

const EMPTY_OVERVIEW: ShopifyMerchantOverview = {
  merchant: { id: '', name: '' },
  shop: '',
  integration: { id: '', provider: 'shopify', status: 'unknown' },
  subscription: null,
  metrics: { totalOrders: 0, activeUsers: 0, totalProducts: 0, responseRate: 0 },
  analytics: {
    returnRate: 0,
    preventedReturns: 0,
    totalConversations: 0,
    resolvedConversations: 0,
  },
  settings: {},
  integrations: [],
  products: [],
  recentOrders: [],
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticateEmbeddedAdmin(request);
  const [overviewResult, plan] = await Promise.all([
    settle(fetchMerchantOverviewFromRequest(request), EMPTY_OVERVIEW),
    getPlanSnapshotByDomain(session.shop),
  ]);

  return {
    ...overviewResult.value,
    overviewUnavailable: !overviewResult.ok,
    plan,
    analyticsLevel: await getAnalyticsLevel(plan.shopId),
  };
};

export default function AnalyticsPage() {
  const { bootstrapData: shellBootstrap } = useAppBootstrapData();
  const data = useLoaderData<typeof loader>();

  // A platform outage zeroes the overview, which getSetupProgress reads as
  // "onboarding incomplete" — without this, a fully onboarded merchant would
  // see the setup checklist here instead of their real analytics state.
  if (data.overviewUnavailable) {
    return (
      <AppPage heading="Analytics">
        <s-banner tone="warning" heading="Couldn't reach Recete">
          <s-paragraph>
            We couldn&apos;t load your analytics data right now. This isn&apos;t your real setup or
            performance status — refresh in a moment.
          </s-paragraph>
        </s-banner>
      </AppPage>
    );
  }

  const progress = shellSetupProgress(data, shellBootstrap);
  const hasBilling = progress.hasBilling;
  const hasProducts = progress.hasProducts;
  const hasMessagingConfigured = progress.hasMessagingConfigured;
  const hasConversations = data.analytics.totalConversations > 0;
  const hasAnalyticsSignals =
    hasConversations || data.analytics.preventedReturns > 0 || data.analytics.returnRate > 0;
  // An unread status is not "down": the shell's banner treats it the same way.
  const whatsappDown =
    progress.whatsappRequired && !progress.hasWhatsApp && !progress.whatsappUnknown;
  // A store that has data keeps seeing it when its number drops; one without
  // data is still waiting for this step, not for customers.
  const onboardingIncomplete =
    !hasBilling ||
    !hasProducts ||
    !hasMessagingConfigured ||
    (whatsappDown && !hasAnalyticsSignals);
  const readyNoData = !onboardingIncomplete && !hasAnalyticsSignals;
  const isPro = data.analyticsLevel === 'ADVANCED';
  const analyticsState: 'onboarding_incomplete' | 'ready_no_data' | 'has_data' =
    onboardingIncomplete ? 'onboarding_incomplete' : readyNoData ? 'ready_no_data' : 'has_data';

  const resolvedRate =
    data.analytics.totalConversations > 0
      ? Math.round((data.analytics.resolvedConversations / data.analytics.totalConversations) * 100)
      : 0;

  const setupAction = !hasBilling
    ? { content: 'Activate plan', url: '/app/billing' }
    : !hasProducts
      ? { content: 'Add products', url: '/app/products' }
      : !hasMessagingConfigured
        ? { content: 'Configure messaging', url: '/app/setup/messaging' }
        : whatsappDown
          ? { content: 'Connect WhatsApp', url: '/app/integrations' }
          : { content: 'Open conversations', url: '/app/conversations' };

  const contactedConversations = data.analytics.contactedConversations ?? 0;
  const status = analyticsStatus({
    whatsappDown,
    contactedConversations,
    responseRate: data.metrics.responseRate,
  });

  const primaryAction =
    analyticsState === 'onboarding_incomplete'
      ? setupAction
      : analyticsState === 'ready_no_data'
        ? { content: 'Start conversations', url: '/app/conversations' }
        : status.recommendation.action;

  const topInsight =
    analyticsState === 'has_data'
      ? { title: status.title, description: status.description, tone: status.tone }
      : analyticsState === 'ready_no_data'
        ? {
            title: 'Setup is complete. Waiting for first interactions',
            description: 'Analytics will populate after first orders and customer conversations.',
            tone: 'info' as const,
          }
        : {
            title: 'This section is not available yet because setup is incomplete',
            description: 'Complete setup to unlock customer analytics and performance insights.',
            tone: 'attention' as const,
          };

  const setupDependencies: SetupDependencyItem[] = [
    {
      label: 'Plan activation',
      state: hasBilling ? 'completed' : 'current',
      hint: hasBilling ? 'Billing approved.' : 'Activate your plan to continue.',
    },
    {
      label: 'Product sync',
      state: hasProducts ? 'completed' : hasBilling ? 'current' : 'locked',
      hint: hasProducts
        ? 'Products are available.'
        : hasBilling
          ? 'Add products to enrich analytics context.'
          : 'Available after plan activation.',
    },
    {
      label: 'Messaging setup',
      state: hasMessagingConfigured
        ? 'completed'
        : hasBilling && hasProducts
          ? 'current'
          : 'locked',
      hint: hasMessagingConfigured
        ? 'Messaging configuration is ready.'
        : hasBilling && hasProducts
          ? 'Configure bot and WhatsApp settings.'
          : 'Available after product sync.',
    },
    ...(progress.whatsappRequired
      ? [
          {
            label: 'WhatsApp number',
            state: progress.hasWhatsApp
              ? ('completed' as const)
              : hasBilling && hasProducts && hasMessagingConfigured
                ? ('current' as const)
                : ('locked' as const),
            hint: progress.hasWhatsApp
              ? 'Your number is linked.'
              : progress.whatsappUnknown
                ? "Couldn't check the connection right now."
                : "Link your store's WhatsApp number to send messages.",
          },
        ]
      : []),
    {
      label: 'First conversations',
      state: hasConversations ? 'completed' : !onboardingIncomplete ? 'current' : 'locked',
      hint: hasConversations
        ? 'Analytics is receiving conversation data.'
        : !onboardingIncomplete
          ? 'Waiting for first customer interactions.'
          : 'Available after the steps above.',
    },
  ];

  return (
    <AppPage
      heading="Analytics"
      subtitle={
        analyticsState === 'onboarding_incomplete'
          ? 'This section unlocks after setup milestones are complete.'
          : analyticsState === 'ready_no_data'
            ? 'Setup is complete. Analytics will appear after first interactions.'
            : 'Performance insights for post-purchase conversations and retention.'
      }
      primaryAction={
        primaryAction ? { content: primaryAction.content, url: primaryAction.url } : undefined
      }
    >
      <StatePanel
        title={topInsight.title}
        description={topInsight.description}
        tone={topInsight.tone}
        statusLabel={
          analyticsState === 'onboarding_incomplete'
            ? 'In progress'
            : analyticsState === 'ready_no_data'
              ? 'Ready'
              : status.label
        }
      />

      {analyticsState === 'onboarding_incomplete' ? (
        <>
          <SectionCard title="Setup dependencies" subtitle="Follow this order to unlock analytics.">
            <SetupDependencyList items={setupDependencies} />
          </SectionCard>

          <SectionCard
            title="What you'll see here after setup"
            subtitle="Preview of analytics value once live data starts flowing."
          >
            <ValuePreview
              items={[
                {
                  title: 'Return prevention',
                  description: 'Measure prevented returns and identify risky patterns early.',
                },
                {
                  title: 'Conversation performance',
                  description: 'Track reply quality and resolution outcomes over time.',
                },
              ]}
            />
          </SectionCard>
        </>
      ) : null}

      {analyticsState === 'ready_no_data' ? (
        <>
          <SectionCard
            title="Waiting for first live interactions"
            subtitle="The analytics model is ready. Insights appear after first customer activity."
          >
            <MetricGrid>
              <MetricCard
                label="Return rate"
                value="No data yet"
                hint="Will appear after order outcomes are tracked."
              />
              <MetricCard
                label="Prevented returns"
                value="No data yet"
                hint="Will appear after prevention workflows run."
              />
              <MetricCard
                label="Conversations"
                value="No data yet"
                hint="Waiting for first buyer conversations."
              />
            </MetricGrid>
          </SectionCard>

          <SectionCard
            title="What to do now"
            subtitle="Trigger first activity to unlock real analytics."
          >
            <s-stack gap="small-200">
              <s-paragraph>Start a conversation to see analytics begin populating.</s-paragraph>
              <s-paragraph>
                Receive your first order and conversation events to unlock real recommendations.
              </s-paragraph>
            </s-stack>
          </SectionCard>

          <SectionCard
            title="What will be recommended once data is available"
            subtitle="Recommendations are generated only from real conversation and return signals."
          >
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(260px, 1fr))" gap="base">
              <ActionCard
                title="Quality interventions"
                description="Recete will suggest message or timing changes when response quality drops."
              />
              <ActionCard
                title="Retention opportunities"
                description="Recete will surface high-impact actions when churn risk signals emerge."
              />
            </s-grid>
          </SectionCard>
        </>
      ) : null}

      {analyticsState === 'has_data' ? (
        <>
          <MetricGrid>
            <MetricCard
              label="Return rate"
              value={`${data.analytics.returnRate}%`}
              hint="Returned orders relative to tracked order pool."
            />
            <MetricCard
              label="Prevented returns"
              value={data.analytics.preventedReturns}
              hint="Recorded return prevention outcomes."
            />
            <MetricCard
              label="Conversations"
              value={data.analytics.totalConversations}
              hint={`${data.analytics.resolvedConversations} with 2+ messages.`}
            />
          </MetricGrid>

          <SectionCard
            title="Recommended next action"
            subtitle="Generated from current analytics signals."
          >
            <ActionCard
              title={status.recommendation.title}
              description={status.recommendation.description}
              badge={status.recommendation.badge}
              action={status.recommendation.action}
            />
          </SectionCard>
        </>
      ) : null}

      {analyticsState === 'has_data' ? (
        isPro ? (
          <SectionCard
            title="Advanced interpretation"
            subtitle="How many customers replied after Recete messaged them, to decide whether to adjust settings or products."
            badge={
              <StatusBadge status={data.metrics.responseRate >= 25 ? 'active' : 'pending'}>
                {contactedConversations > 0
                  ? `${data.metrics.responseRate}% replied`
                  : 'No reply rate yet'}
              </StatusBadge>
            }
          >
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(260px, 1fr))" gap="base">
              <CardSummaryRows
                title="Trend coverage"
                rows={[
                  { label: 'Total conversations', value: data.analytics.totalConversations },
                  {
                    label: 'Resolved conversations',
                    value: data.analytics.resolvedConversations,
                  },
                  { label: 'Resolution rate', value: `${resolvedRate}%` },
                ]}
              />
            </s-grid>
          </SectionCard>
        ) : (
          <SectionCard
            title="Unlock deeper insights with Pro"
            subtitle="Expand from core monitoring to customer-level trend and predictive analytics."
          >
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(260px, 1fr))" gap="base">
              <ActionCard
                title="What Pro adds"
                description="Customer-level breakdowns, trend analysis, and predictive signals for retention decisions."
              />
              <ActionCard
                title="Upgrade path"
                description="Keep current workflows and add deeper interpretation layers when ready."
                action={{
                  content: 'Compare plans',
                  url: '/app/billing',
                }}
              />
            </s-grid>
          </SectionCard>
        )
      ) : null}
    </AppPage>
  );
}

function CardSummaryRows({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ label: string; value: string | number }>;
}) {
  return (
    <s-section>
      <s-stack gap="base">
        <s-heading>{title}</s-heading>
        <DetailRows rows={rows.map((row) => ({ label: row.label, value: row.value }))} />
      </s-stack>
    </s-section>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
