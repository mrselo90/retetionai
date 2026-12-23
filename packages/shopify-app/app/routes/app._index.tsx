import type { ActionFunctionArgs, HeadersFunction } from 'react-router';
import { useFetcher, useLocation, useNavigate } from 'react-router';
import { useState } from 'react';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { SectionCard, ShellPage } from '../components/shell-ui';
import {
  getSetupProgress,
  REQUIRED_STEP_INFO,
  type SetupStepKey,
  type SetupWhatsApp,
} from '../lib/setupProgress';
import type { BulkDraftStatus } from '../lib/bulkDraft.server';
import type { ShopifyMerchantOverview } from '../platform.server';
import { extractPlatformErrorMessage, triggerTestOrderFlow } from '../platform.server';
import { useAppBootstrapData } from './app';
import { STARTING_PRICE } from '../lib/planTiers';
import { BULK_DRAFT_LIMIT } from '../lib/productWorkspace';
import { useActionToast, useReviewRequest } from '../lib/appBridge';
import { authenticateEmbeddedAdmin } from '../lib/embeddedAuth.server';
import { OwnerTestMessage, PreviewCard } from '../components/PreviewCard';

type SetupStepStatus = 'done' | 'in_progress' | 'not_started';

type StepIcon = 'cart' | 'chat' | 'catalog-product' | 'settings' | 'connect';

type SetupStep = {
  id: SetupStepKey;
  title: string;
  description: string;
  to: string;
  icon: StepIcon;
  status: SetupStepStatus;
  estimateMinutes: number;
  /** Recete is doing this step itself (lib/autoSetup.server.ts): no Start button. */
  automatic?: boolean;
  /** A Shopify admin page this step needs first, e.g. adding products. */
  externalAction?: { label: string; href: string };
};

// Per-step time estimates (minutes). Used for "X minutes left" hint.
const STEP_ESTIMATES: Record<SetupStepKey, number> = {
  billing: 2,
  whatsapp: 3,
  products: 5,
  messaging: 3,
  orders: 5,
};

export const action = async ({ request }: ActionFunctionArgs) => {
  await authenticateEmbeddedAdmin(request);
  const formData = await request.formData();
  const intent = String(formData.get('intent') || '');

  if (intent === 'runTestOrder') {
    const phone = String(formData.get('phone') || '').trim();
    const productId = String(formData.get('product_id') || '').trim();
    const productName = String(formData.get('product_name') || 'Test Product').trim();

    if (!phone) {
      return Response.json(
        {
          ok: false,
          error: 'Enter your WhatsApp number to receive the test message.',
          intent: 'runTestOrder',
        },
        { status: 400 }
      );
    }

    // Without a country code the number would be read as a Turkish one.
    if (!/^(\+|00)/.test(phone)) {
      return Response.json(
        {
          ok: false,
          error: 'Start the number with its country code, e.g. +44 7911 123456.',
          intent: 'runTestOrder',
        },
        { status: 400 }
      );
    }

    try {
      const result = await triggerTestOrderFlow(request, phone, [
        { name: productName, external_id: productId || null },
      ]);
      if (!result.success) {
        return Response.json(
          {
            ok: false,
            error: 'No message was sent: this number has opted out of your WhatsApp messages. Try another number.',
            intent: 'runTestOrder',
          },
          { status: 409 }
        );
      }
      return Response.json({
        ok: true,
        intent: 'runTestOrder',
        externalOrderId: result.externalOrderId,
      });
    } catch (err) {
      const message = await extractPlatformErrorMessage(err, 'Failed to create test order');
      return Response.json({ ok: false, error: message, intent: 'runTestOrder' }, { status: 500 });
    }
  }

  return Response.json({ ok: false, error: 'Unknown intent' }, { status: 400 });
};

export default function Index() {
  const { bootstrapData, bootstrapError, shellLoading, retryBootstrap, bulkDraft } = useAppBootstrapData();
  const location = useLocation();
  const data = bootstrapData?.overview;

  if (!data) {
    return (
      <ShellPage title="Welcome to Recete" subtitle="Complete setup to start using Recete.">
        <s-section>
          <s-paragraph color="subdued">
            {bootstrapError
              ? "We couldn't load your store data. Please refresh the page to try again."
              : shellLoading
                ? 'Preparing your setup workspace…'
                : 'Setup data is not ready yet. Refresh if this persists.'}
          </s-paragraph>
          {bootstrapError ? (
            <s-stack direction="inline" paddingBlockStart="small">
              <s-button onClick={retryBootstrap}>Try again</s-button>
            </s-stack>
          ) : null}
        </s-section>
      </ShellPage>
    );
  }

  const justSavedMessaging =
    new URLSearchParams(location.search).get('setup') === 'messaging_saved';

  return (
    <SetupOverview
      data={data}
      // Once the shell gives up polling it shows its own banner instead.
      openDataRequests={data?.openDataRequests ?? 0}
      storePending={Boolean(bootstrapData?.pending) && !bootstrapError}
      billingApproved={bootstrapData?.billingApproved}
      whatsapp={bootstrapData?.whatsapp}
      productDraftLimit={bootstrapData?.productDraftLimit ?? null}
      merchantName={bootstrapData?.merchantName || ''}
      justSavedMessaging={justSavedMessaging}
      bulkDraft={bulkDraft}
    />
  );
}

function statusFor(done: boolean, isNext: boolean): SetupStepStatus {
  if (done) return 'done';
  if (isNext) return 'in_progress';
  return 'not_started';
}

function SetupOverview({
  data,
  billingApproved,
  whatsapp,
  merchantName,
  justSavedMessaging,
  storePending,
  openDataRequests,
  bulkDraft,
  productDraftLimit,
}: {
  data: ShopifyMerchantOverview;
  storePending?: boolean;
  openDataRequests: number;
  bulkDraft?: BulkDraftStatus | null;
  billingApproved?: boolean;
  whatsapp?: SetupWhatsApp;
  productDraftLimit: number | null;
  merchantName: string;
  justSavedMessaging?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const progress = getSetupProgress(data, billingApproved, whatsapp);
  const fetcher = useFetcher<{
    ok?: boolean;
    error?: string;
    intent?: string;
    externalOrderId?: string;
  }>();
  const firstProduct = data.products?.[0] ?? null;

  const productCountLabel = progress.productCount > 0 ? progress.productCount : 'your';
  // After the plan is approved Recete drafts the products and fills in the
  // welcome message itself (lib/autoSetup.server.ts); before that it says so.
  const draftingProducts = Boolean(bulkDraft?.running && bulkDraft.kind === 'draft');
  const productsAutomatic = draftingProducts || (!progress.hasBilling && !progress.hasProducts);
  const messagingAutomatic = !progress.hasBilling && !progress.hasMessagingConfigured;
  // How many products auto-setup drafts: the plan's cap once approved
  // (min of BULK_DRAFT_LIMIT and its product limit), else the most it drafts.
  const draftCount = productDraftLimit ?? BULK_DRAFT_LIMIT;
  // Auto-setup tried the products and found none to draft: most likely an
  // empty Shopify catalog. It tries again (at most every 10 minutes) when the
  // merchant next opens the app; there is no products/create webhook.
  const persona = data.settings?.personaSettings;
  const noShopifyProducts =
    progress.hasBilling &&
    !progress.hasProducts &&
    !draftingProducts &&
    Boolean(persona?.auto_setup_products_tried_at) &&
    !persona?.auto_setup_products_at;
  const productsDescription = draftingProducts
    ? `Recete is writing usage instructions for your products: ${bulkDraft!.finished} of ${bulkDraft!.total} done. You can link WhatsApp meanwhile.`
    : noShopifyProducts
      ? `Recete found no products to draft yet. Add your products in Shopify first; the next time you open Recete it checks again and writes instructions for your first ${draftCount}.`
      : productsAutomatic
        ? // Only before a plan is approved: the count depends on the plan.
          `Recete writes usage instructions for your first products (up to ${draftCount}, depending on your plan) once you pick a plan. You can review and edit them on the Products page.`
        : progress.hasProducts
          ? `Usage instructions for ${productCountLabel} products, so Recete can answer customer questions. You can review and edit them on the Products page.`
          : `Add usage instructions for ${productCountLabel} products so Recete can answer customer questions.`;
  const messagingDescription = messagingAutomatic
    ? "Recete uses your store's name and language once you pick a plan, and the welcome message lists the usage notes of what the customer ordered. You can change it any time."
    : progress.hasMessagingConfigured
      ? 'Bot name, language and the message customers receive after delivery. You can change them any time.'
      : 'Pick a bot name, language, and the message customers receive after delivery.';

  const requiredSteps: SetupStep[] = [
    {
      id: 'billing',
      title: REQUIRED_STEP_INFO.billing.title,
      description: `Choose a plan, from ${STARTING_PRICE}, and approve billing in Shopify.`,
      to: REQUIRED_STEP_INFO.billing.path,
      icon: 'cart' as const,
      status: statusFor(progress.hasBilling, progress.nextStep === 'billing'),
      estimateMinutes: STEP_ESTIMATES.billing,
    },
    // Only while connecting a number is available; see getSetupProgress.
    ...(progress.whatsappRequired
      ? [
          {
            id: 'whatsapp' as const,
            title: REQUIRED_STEP_INFO.whatsapp.title,
            description: progress.whatsappUnknown
              ? "We couldn't check your WhatsApp connection just now. Open the step to see its status, or reload this page."
              : "Link your store's own WhatsApp number by scanning a QR code, like WhatsApp Web. Customer messages are sent from it.",
            to: REQUIRED_STEP_INFO.whatsapp.path,
            icon: 'chat' as const,
            status: statusFor(progress.hasWhatsApp, progress.nextStep === 'whatsapp'),
            estimateMinutes: STEP_ESTIMATES.whatsapp,
          },
        ]
      : []),
    {
      id: 'products',
      title: REQUIRED_STEP_INFO.products.title,
      description: productsDescription,
      to: REQUIRED_STEP_INFO.products.path,
      icon: 'catalog-product' as const,
      externalAction: noShopifyProducts
        ? { label: 'Add products in Shopify', href: 'shopify://admin/products/new' }
        : undefined,
      status: statusFor(progress.hasProducts, progress.nextStep === 'products'),
      estimateMinutes: productsAutomatic ? 0 : STEP_ESTIMATES.products,
      automatic: productsAutomatic,
    },
    {
      id: 'messaging',
      title: REQUIRED_STEP_INFO.messaging.title,
      description: messagingDescription,
      to: REQUIRED_STEP_INFO.messaging.path,
      icon: 'settings' as const,
      status: statusFor(progress.hasMessagingConfigured, progress.nextStep === 'messaging'),
      estimateMinutes: messagingAutomatic ? 0 : STEP_ESTIMATES.messaging,
      automatic: messagingAutomatic,
    },
  ];

  const optionalSteps: SetupStep[] = [
    {
      id: 'orders',
      title: 'Run a test order',
      description: 'Create and fulfill a Shopify test order to verify the live flow.',
      to: '/app/integrations#orders-flow',
      icon: 'connect' as const,
      status: statusFor(
        progress.hasOrders,
        progress.nextOptionalStep === 'orders' && progress.setupComplete
      ),
      estimateMinutes: STEP_ESTIMATES.orders,
    },
  ];

  const setupComplete = progress.setupComplete;
  const completedRequired = progress.completedCount;

  // Time-left estimate: only counts incomplete REQUIRED steps.
  const minutesLeft = requiredSteps
    .filter((step) => step.status !== 'done')
    .reduce((total, step) => total + step.estimateMinutes, 0);

  const nextRequiredStep = requiredSteps.find((step) => step.status !== 'done') ?? null;

  // Back from the welcome-message step: a toast for a saved step, the banner
  // below for setup completion, and that moment is when we ask for a review.
  useActionToast(
    justSavedMessaging && !setupComplete
      ? nextRequiredStep
        ? `Welcome message saved. Next: ${nextRequiredStep.title.toLowerCase()}.`
        : 'Welcome message saved.'
      : null,
    justSavedMessaging ? location.key : null
  );
  useReviewRequest(Boolean(justSavedMessaging && setupComplete));

  const personalizedHeading = merchantName.trim()
    ? `Let's get Recete ready, ${merchantName.trim().split(/\s+/)[0]}`
    : "Let's get Recete ready";

  return (
    <ShellPage
      title={progress.planEnded ? 'Your plan has ended' : setupComplete ? 'Recete is ready' : 'Welcome to Recete'}
      subtitle={
        progress.planEnded
          ? 'Choose a plan to start messaging your customers again.'
          : setupComplete
          ? 'Setup is complete. You can now run daily operations.'
          : 'A few minutes to start helping customers after delivery.'
      }
      // During setup the progress card's "Continue: <step>" is the one call to
      // action; a header button to the same place only doubled it.
      primaryAction={
        setupComplete ? { content: 'Open dashboard', url: '/app/dashboard' } : undefined
      }
    >
      {/* A fresh install can open before the platform has finished creating the
          store's records. The page below is all zeros until then, so say why. */}
      {storePending ? (
        <s-banner tone="info" heading="Preparing your store">
          <s-paragraph>
            Recete is still setting up your store. This usually takes a few seconds, and this page
            updates by itself.
          </s-paragraph>
        </s-banner>
      ) : null}

      {openDataRequests > 0 ? (
        <s-banner tone="warning" heading="A customer asked for their data">
          <s-paragraph>
            Download the file in Settings and send it to the customer within 30 days of the request.
          </s-paragraph>
          <s-button slot="secondary-actions" onClick={() => navigate('/app/settings')}>
            Open Settings
          </s-button>
        </s-banner>
      ) : null}

      {/* ── Save feedback, after returning from the welcome-message step ── */}
      {/* Only promise WhatsApp messages when a number is linked: setup can be
          complete without one while connecting is not available. */}
      {justSavedMessaging && setupComplete ? (
        <s-banner tone="success">
          <s-paragraph>
            <s-text type="strong">
              {progress.hasWhatsApp
                ? 'Setup complete. Customers who agree to WhatsApp messages now get one after delivery. Collect their agreement on your Thank you page, below.'
                : 'Setup complete. Customers who agree to WhatsApp messages get one after delivery, once a WhatsApp number is connected.'}
            </s-text>
          </s-paragraph>
        </s-banner>
      ) : null}

      {/* Until the required steps are done this is Shopify's Setup guide pattern
          (App Home composition); afterwards the live summary card. */}
      {progress.planEnded ? (
        <SectionCard
          title="Pick up where you left off"
          subtitle="Your products, settings and conversations are still here."
          badge={<s-badge tone="warning">No active plan</s-badge>}
        >
          <s-stack gap="base">
            <s-paragraph>
              Recete has stopped sending guides and answering customers. It starts again as soon as
              you approve a plan.
            </s-paragraph>
            <s-stack direction="inline">
              <s-button variant="primary" onClick={() => navigate('/app/billing')}>
                Choose a plan
              </s-button>
            </s-stack>
          </s-stack>
        </SectionCard>
      ) : setupComplete ? (
        <SectionCard
          title={progress.hasWhatsApp ? 'Recete is live' : 'Setup complete'}
          subtitle={
            progress.hasWhatsApp
              ? 'Ready to send your first customer message.'
              : 'Connect a WhatsApp number to start messaging customers.'
          }
          badge={
            progress.hasWhatsApp ? (
              <s-badge tone="success">Ready to go live</s-badge>
            ) : (
              <s-badge tone="warning">No WhatsApp number</s-badge>
            )
          }
        >
          <s-stack direction="inline" gap="small-200">
            <s-button variant="primary" icon="view" onClick={() => navigate('/app/dashboard')}>
              Open dashboard
            </s-button>
            <s-button onClick={() => navigate('/app/setup/messaging')}>
              Preview welcome message
            </s-button>
          </s-stack>
        </SectionCard>
      ) : (
        <SetupGuide
          heading={personalizedHeading}
          steps={requiredSteps}
          completed={completedRequired}
          minutesLeft={minutesLeft}
        />
      )}

      {/* Before the plan: what Recete writes for this store's own products, and
          answers to the merchant's test questions (metered by the API). The
          static example is the fallback when there is nothing to draft from. */}
      {!progress.hasBilling && !progress.planEnded ? <PreviewCard fallback={<HowItWorksCard />} /> : null}

      {/* Once WhatsApp is linked a store can try the real message at any point
          of setup; the optional "Run a test order" step covers it otherwise. */}
      {whatsapp?.connected && !(setupComplete && !progress.hasOrders) ? (
        <TestWhatsAppCard fetcher={fetcher} firstProduct={firstProduct} whatsappConnected />
      ) : null}

      {/* Without opt-ins nobody gets a message, so this is not one of the optional steps. */}
      {setupComplete ? <WhatsAppOptInCard /> : null}

      {/* ── Optional steps: only once the required ones are done. Shown earlier,
          their green "All done" read as if setup were finished. ── */}
      {setupComplete ? (
        <SectionCard
          title="Polish your setup"
          subtitle="Optional. You can run Recete fully without these, but they make the experience better."
          badge={
            <s-badge tone={progress.postLaunchComplete ? 'success' : 'info'}>
              {progress.postLaunchComplete ? 'All done' : 'Optional'}
            </s-badge>
          }
        >
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(280px, 1fr))" gap="base">
            {optionalSteps.map((step) => (
              <OptionalStepCard
                key={step.id}
                step={step}
                fetcher={fetcher}
                firstProduct={step.id === 'orders' ? firstProduct : undefined}
                whatsappConnected={Boolean(whatsapp?.connected)}
              />
            ))}
          </s-grid>
        </SectionCard>
      ) : null}
    </ShellPage>
  );
}

/** Spoken state of a setup step, for the row's accessible label. */
function stepStateLabel(step: SetupStep, isNext: boolean) {
  if (step.status === 'done') return 'completed';
  if (step.automatic && !step.externalAction) return 'Recete does this for you';
  return isNext ? 'next step, not completed' : 'not completed';
}

/**
 * Shopify's Setup guide composition (App Home patterns): progress, then one
 * collapsible row per required step. Status comes from the store's data, not a
 * checkbox the merchant ticks, so each row shows a status icon instead.
 */
function SetupGuide({
  heading,
  steps,
  completed,
  minutesLeft,
}: {
  heading: string;
  steps: SetupStep[];
  completed: number;
  minutesLeft: number;
}) {
  const navigate = useNavigate();
  // The next step the merchant has to do; Recete's own steps are skipped.
  const nextId = steps.find((step) => step.status !== 'done' && !step.automatic)?.id ?? null;
  const [guideOpen, setGuideOpen] = useState(true);
  const [openStep, setOpenStep] = useState<SetupStepKey | null>(nextId);

  return (
    <s-section>
      <s-grid gap="base">
        <s-grid gap="small-200">
          <s-grid gridTemplateColumns="1fr auto" gap="small-300" alignItems="center">
            <s-heading>{heading}</s-heading>
            <s-button
              accessibilityLabel={guideOpen ? 'Collapse setup guide' : 'Expand setup guide'}
              aria-expanded={guideOpen ? 'true' : 'false'}
              variant="tertiary"
              tone="neutral"
              icon={guideOpen ? 'chevron-up' : 'chevron-down'}
              onClick={() => setGuideOpen((value) => !value)}
            />
          </s-grid>
          <s-paragraph>
            Pick a plan and link WhatsApp. Recete prepares your products and welcome message by
            itself.
          </s-paragraph>
          <s-paragraph color="subdued">
            {`${completed} out of ${steps.length} steps completed · ~${minutesLeft} min left`}
          </s-paragraph>
          <s-progress value={completed} max={steps.length} accessibilityLabel="Setup progress" />
        </s-grid>

        <s-box
          borderRadius="base"
          border="base"
          background="base"
          display={guideOpen ? 'auto' : 'none'}
        >
          {steps.map((step, index) => {
            const done = step.status === 'done';
            const expanded = openStep === step.id;
            const toggle = () => setOpenStep(expanded ? null : step.id);
            return (
              <s-box key={step.id}>
                {index > 0 ? <s-divider /> : null}
                {/* One control per row. Its label carries the step's state (the
                    icon alone is invisible to screen readers) and whether the
                    details are open; aria-expanded is set as well. */}
                <s-clickable
                  onClick={toggle}
                  padding="small"
                  accessibilityLabel={`${step.title}, ${stepStateLabel(step, step.id === nextId)}. ${
                    expanded ? 'Hide details' : 'Show details'
                  }`}
                  aria-expanded={expanded ? 'true' : 'false'}
                >
                  <s-grid gridTemplateColumns="auto 1fr auto" gap="base" alignItems="center">
                    <s-icon
                      type={done ? 'check-circle-filled' : 'circle-dashed'}
                      tone={done ? 'success' : 'auto'}
                    />
                    <s-text type={step.id === nextId ? 'strong' : 'generic'}>{step.title}</s-text>
                    <s-icon type={expanded ? 'chevron-up' : 'chevron-down'} />
                  </s-grid>
                </s-clickable>
                <s-box
                  padding="small"
                  paddingBlockStart="none"
                  display={expanded ? 'auto' : 'none'}
                >
                  <s-box padding="base" background="subdued" borderRadius="base">
                    <s-grid gap="small-300">
                      <s-paragraph>{step.description}</s-paragraph>
                      <s-paragraph color="subdued">
                        {done
                          ? 'Done'
                          : step.automatic && !step.externalAction
                            ? 'Recete does this for you'
                            : `About ${step.estimateMinutes} min`}
                      </s-paragraph>
                      {done && (step.id === 'messaging' || step.id === 'products') ? (
                        <s-stack direction="inline">
                          <s-button onClick={() => navigate(step.to)}>Review</s-button>
                        </s-stack>
                      ) : !done && step.externalAction ? (
                        <s-stack direction="inline">
                          <s-button variant="primary" href={step.externalAction.href} target="_top">
                            {step.externalAction.label}
                          </s-button>
                        </s-stack>
                      ) : done || step.automatic ? null : (
                        <s-stack direction="inline">
                          <s-button
                            variant={step.id === nextId ? 'primary' : 'secondary'}
                            onClick={() => navigate(step.to)}
                          >
                            {step.id === nextId ? 'Start' : 'Open'}
                          </s-button>
                        </s-stack>
                      )}
                    </s-grid>
                  </s-box>
                </s-box>
              </s-box>
            );
          })}
        </s-box>
      </s-grid>
    </s-section>
  );
}

/**
 * What Recete does, before the merchant pays: a static example of the
 * WhatsApp exchange a customer has after delivery.
 */
const EXAMPLE_EXCHANGE: ReadonlyArray<{ from: 'recete' | 'customer'; label: string; text: string }> = [
  {
    from: 'recete',
    label: 'Recete · after delivery',
    text: 'Hi Emma, your Vitamin C Serum has arrived! Tip: use 2–3 drops on dry skin in the morning, before sunscreen.',
  },
  { from: 'customer', label: 'Customer', text: 'Can I use it with my retinol cream?' },
  {
    from: 'recete',
    label: 'Recete',
    text: 'Yes, just not at the same time: the serum in the morning, retinol at night. Together they can irritate the skin.',
  },
];

function HowItWorksCard() {
  return (
    <SectionCard
      title="How Recete works"
      subtitle="After delivery, Recete messages your customer on WhatsApp with how to use what they bought, then answers their questions from your product instructions."
    >
      <s-stack gap="small-200">
        {EXAMPLE_EXCHANGE.map((message) => (
          <s-grid
            key={message.text}
            gridTemplateColumns={message.from === 'customer' ? '1fr 4fr' : '4fr 1fr'}
          >
            {message.from === 'customer' ? <s-box /> : null}
            <s-box
              padding="small"
              borderRadius="base"
              border={message.from === 'customer' ? 'base' : 'none'}
              background={message.from === 'customer' ? 'base' : 'subdued'}
            >
              <s-stack gap="small-300">
                <s-text color="subdued">{message.label}</s-text>
                <s-text>{message.text}</s-text>
              </s-stack>
            </s-box>
          </s-grid>
        ))}
      </s-stack>
      <s-paragraph color="subdued">
        {`Plans start at ${STARTING_PRICE}. Pick one to turn this on for your store.`}
      </s-paragraph>
    </SectionCard>
  );
}

type TestOrderFetcher = ReturnType<
  typeof useFetcher<{ ok?: boolean; error?: string; intent?: string; externalOrderId?: string }>
>;

/**
 * Simulates a delivered order for a phone number, so the store sees the exact
 * welcome message a customer gets, from its own linked number, and can reply to
 * try the assistant.
 */
function TestWhatsAppForm({
  fetcher,
  firstProduct,
  whatsappConnected,
}: {
  fetcher: TestOrderFetcher;
  firstProduct?: { id: string; name: string; external_id?: string | null } | null;
  whatsappConnected?: boolean;
}) {
  // Empty on purpose: the store's own linked number would land in WhatsApp's
  // "message yourself" chat, where a reply is not a customer message.
  const [phone, setPhone] = useState('');
  const testOrderResult = fetcher.data?.intent === 'runTestOrder' ? fetcher.data : null;
  const testOrderBusy = fetcher.state !== 'idle';
  useActionToast(
    testOrderResult?.ok
      ? 'Test order sent. The message should arrive on that phone within a minute or two.'
      : null,
    fetcher.data,
    { duration: 6000 }
  );

  return (
    <s-stack gap="small-200">
      {whatsappConnected ? (
        <>
          <OwnerTestMessage productId={firstProduct?.id} />
          <s-divider />
          <s-heading>Try it as a customer</s-heading>
        </>
      ) : null}
      <s-paragraph color="subdued">
        Enter a phone number other than your linked WhatsApp. It gets the message a customer
        receives after delivery, sent from your number. Reply to it to see Recete answer.
      </s-paragraph>
      {testOrderResult?.error ? (
        <s-banner tone="critical">
          <s-paragraph>{testOrderResult.error}</s-paragraph>
        </s-banner>
      ) : null}
      <fetcher.Form method="post">
        <s-stack gap="small-200">
          <input type="hidden" name="intent" value="runTestOrder" />
          <input
            type="hidden"
            name="product_id"
            value={firstProduct?.external_id || firstProduct?.id || ''}
          />
          <input type="hidden" name="product_name" value={firstProduct?.name || 'Test Product'} />
          {/* Polaris 1.1 has no phone field, and s-text-field's types don't
              allow autocomplete="tel"; the format hint carries the guidance. */}
          <s-text-field
            label="Test phone number"
            name="phone"
            value={phone}
            onInput={(event) => setPhone(event.currentTarget.value)}
            placeholder="+90 555 000 0000"
            details="Use international format with country code, e.g. +1 555 000 1234 or +44 7911 123456."
          />
          <s-stack direction="inline">
            <s-button
              type="submit"
              variant="primary"
              icon="connect"
              loading={testOrderBusy}
              disabled={!phone.trim()}
            >
              Send test WhatsApp
            </s-button>
          </s-stack>
        </s-stack>
      </fetcher.Form>
    </s-stack>
  );
}

/** Stand-alone card on Overview once WhatsApp is linked. */
function TestWhatsAppCard({
  fetcher,
  firstProduct,
  whatsappConnected,
}: {
  fetcher: TestOrderFetcher;
  firstProduct?: { id: string; name: string; external_id?: string | null } | null;
  whatsappConnected?: boolean;
}) {
  return (
    <SectionCard title="Send a test message">
      <TestWhatsAppForm fetcher={fetcher} firstProduct={firstProduct} whatsappConnected={whatsappConnected} />
    </SectionCard>
  );
}

function OptionalStepCard({
  step,
  fetcher,
  firstProduct,
  whatsappConnected,
}: {
  step: SetupStep;
  fetcher: ReturnType<
    typeof useFetcher<{ ok?: boolean; error?: string; intent?: string; externalOrderId?: string }>
  >;
  firstProduct?: { id: string; name: string; external_id?: string | null } | null;
  whatsappConnected?: boolean;
}) {
  const navigate = useNavigate();
  const done = step.status === 'done';

  // A bordered tile inside the parent section (a nested s-section draws no card).
  if (step.id === 'orders' && !done) {
    return (
      <s-box padding="base" border="base" borderRadius="base">
        <s-stack gap="small-200">
          <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
            <s-heading>{step.title}</s-heading>
            <s-badge tone="info">Optional</s-badge>
          </s-grid>
          <TestWhatsAppForm
            fetcher={fetcher}
            firstProduct={firstProduct}
            whatsappConnected={whatsappConnected}
          />
        </s-stack>
      </s-box>
    );
  }

  return (
    <s-box padding="base" border="base" borderRadius="base" background={done ? 'subdued' : 'base'}>
      <s-stack gap="small-200">
        <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
          <s-heading>{step.title}</s-heading>
          <s-badge tone={done ? 'success' : 'info'}>{done ? 'Done' : 'Optional'}</s-badge>
        </s-grid>
        <s-paragraph color="subdued">{step.description}</s-paragraph>
        <s-stack direction="inline">
          <s-button
            variant="tertiary"
            icon={step.icon}
            disabled={done}
            onClick={() => navigate(step.to)}
          >
            Open step
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}

/**
 * Recete only messages customers who opted in to WhatsApp. The Thank you page
 * block (extensions/whatsapp-optin) is where most of them can say yes; its
 * placement lives in the checkout editor, which this opens. Not tracked as a
 * step: the app can't see where the merchant placed the block.
 */
function WhatsAppOptInCard() {
  return (
    <SectionCard title="Collect WhatsApp opt-ins">
      <s-stack gap="small-200">
        <s-paragraph>
          Recete only messages customers who agreed to WhatsApp messages. E-mail or SMS marketing
          consent does not count. Add the WhatsApp opt-in block to your Thank you page so customers
          can say yes right after they order. If nobody opts in, no messages are sent.
        </s-paragraph>
        <s-stack direction="inline">
          <s-button
            variant="tertiary"
            icon="external"
            href="shopify://admin/settings/checkout/editor?page=thank-you&context=apps"
            target="_top"
          >
            Open checkout editor
          </s-button>
        </s-stack>
      </s-stack>
    </SectionCard>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
