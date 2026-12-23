import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from 'react-router';
import { Form, useActionData, useFetcher, useLoaderData, useNavigation, useSubmit } from 'react-router';
import { SaveBar } from '@shopify/app-bridge-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { authenticateEmbeddedAdmin } from '../lib/embeddedAuth.server';
import { shellSetupProgress, useAppBootstrapData } from './app';
import { PlanGate } from '../components/PlanGate';
import { WelcomePreviewText } from '../components/WelcomePreviewText';
import {
  deleteMerchantDataFromAdminPanel,
  downloadCustomerDataExport,
  fetchCustomerDataExports,
  fetchMerchantGuardrails,
  fetchMerchantMultiLangSettings,
  fetchMerchantOverviewFromRequest,
  fetchMerchantSettings,
  fetchWelcomePreview,
  settle,
  updateMerchantGuardrails,
  type CustomerDataExport,
  type MerchantGuardrail,
  type MerchantSettingsRecord,
  type ShopifyMerchantOverview,
} from '../platform.server';
import { AppPage, SectionCard, StatusBadge } from '../components/shell-ui';
import { getPlanSnapshotByDomain, releaseRecipeProducts } from '../services/planService.server';
import { GROWTH_MONTHLY_PLAN } from '../services/planDefinitions';
import { persistMessagingSetup } from '../lib/persistMessagingSetup';
import { useActionToast } from '../lib/appBridge';

function getStoreHandle(shop: string) {
  return shop.replace(/\.myshopify\.com$/i, '');
}

function getManagedPricingUrl(shop: string) {
  const storeHandle = getStoreHandle(shop);
  const appHandle = process.env.SHOPIFY_MANAGED_PRICING_APP_HANDLE?.trim() || 'blackeagle';
  return `https://admin.shopify.com/store/${storeHandle}/charges/${appHandle}/pricing_plans`;
}

type ActionResult = {
  ok: boolean;
  intent?: string;
  message?: string;
  error?: string;
};

const MERCHANT_RESET_CONFIRM_PHRASE = 'DELETE ALL MERCHANT DATA';

type GuardrailDraft = {
  name: string;
  apply_to: 'user_message' | 'ai_response' | 'both';
  match_type: 'keywords' | 'phrase';
  value: string;
  action: 'block' | 'escalate';
  suggested_response: string;
};

type CoreSettingsFormState = {
  bot_name: string;
  tone: 'friendly' | 'professional' | 'casual' | 'formal';
  response_length: 'short' | 'medium' | 'long';
  notification_phone: string;
  whatsapp_welcome_template: string;
  enabled_langs: string;
  emoji: boolean;
  ai_vision_enabled: boolean;
  message_send_mode: 'always' | 'all_products_required';
};

const SERVICE_LANGUAGE_OPTIONS = [
  { label: 'English', value: 'en' },
  { label: 'Turkish', value: 'tr' },
  { label: 'Hungarian', value: 'hu' },
  { label: 'German', value: 'de' },
  { label: 'Greek', value: 'el' },
] as const;

function parseLanguageList(value: string) {
  return Array.from(
    new Set(
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
    )
  );
}

function serializeLanguageList(values: string[]) {
  return Array.from(new Set(values.map((entry) => entry.trim()).filter(Boolean))).join(', ');
}

const WELCOME_TEMPLATE_TOKENS = [
  {
    label: 'First name',
    token: '{{customer_first_name}}',
    help: "Adds the buyer's first name.",
  },
  {
    label: 'Order number',
    token: '{{order_number}}',
    help: 'Adds the order number from Shopify.',
  },
  {
    label: 'Product names',
    token: '{{product_names}}',
    help: 'Adds product names in a natural sentence.',
  },
  {
    label: 'Product count',
    token: '{{product_count}}',
    help: 'Adds how many products were in the order.',
  },
  {
    label: 'Bot name',
    token: '{{bot_name}}',
    help: 'Adds the bot name set above.',
  },
] as const;

function normalizeCoreFormState(
  state: CoreSettingsFormState,
  planType: 'STARTER' | 'GROWTH' | 'PRO'
): CoreSettingsFormState {
  const enabledLangs = parseLanguageList(state.enabled_langs);

  return {
    ...state,
    bot_name: state.bot_name.trim(),
    notification_phone: state.notification_phone.trim(),
    whatsapp_welcome_template: state.whatsapp_welcome_template.trim(),
    enabled_langs: serializeLanguageList(enabledLangs.length > 0 ? enabledLangs : ['en']),
    ai_vision_enabled: planType === 'STARTER' ? false : state.ai_vision_enabled,
    message_send_mode: state.message_send_mode || 'always',
  };
}

/** The current value of an s-* field, read from its input/change event. */
function fieldValue(event: Event) {
  return (event.currentTarget as HTMLInputElement).value;
}

/** The checked state of an s-checkbox, read from its change event. */
function fieldChecked(event: Event) {
  return (event.currentTarget as HTMLInputElement).checked;
}

function appendWelcomeTemplateToken(template: string, token: string) {
  if (!template.trim()) return token;
  const needsSpacer = /[\s\n]$/.test(template);
  return `${template}${needsSpacer ? '' : ' '}${token}`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticateEmbeddedAdmin(request);
  const [
    overviewResult,
    merchantSettingsResult,
    multiLangResult,
    guardrailsResult,
    dataExportsResult,
    welcomePreview,
    plan,
  ] = await Promise.all([
    settle<ShopifyMerchantOverview>(fetchMerchantOverviewFromRequest(request), {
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
    }),
    settle<MerchantSettingsRecord>(fetchMerchantSettings(request), {
      merchant: { id: '', name: '' },
    }),
    settle(fetchMerchantMultiLangSettings(request), {
      settings: {
        shop_id: '',
        default_source_lang: 'en',
        enabled_langs: ['en'],
        multi_lang_rag_enabled: true,
      },
    }),
    settle(fetchMerchantGuardrails(request), {
      system_guardrails: [],
      custom_guardrails: [],
    }),
    settle<CustomerDataExport[]>(fetchCustomerDataExports(request), []),
    fetchWelcomePreview(request).catch(() => null),
    getPlanSnapshotByDomain(session.shop),
  ]);

  // Any of these failing used to silently pre-fill the form with blank
  // defaults, indistinguishable from a merchant who genuinely has nothing
  // configured yet. If they don't notice and hit Save, the write path has no
  // separate safeguard and would push those blanks over real settings. The
  // page warns and keeps Save and "Add guardrail" disabled until a reload works.
  const dataUnavailable = [
    overviewResult,
    merchantSettingsResult,
    multiLangResult,
    guardrailsResult,
  ].some((result) => !result.ok);

  return {
    overview: overviewResult.value,
    merchant: merchantSettingsResult.value.merchant,
    managedPricingUrl: getManagedPricingUrl(session.shop),
    multiLang: multiLangResult.value.settings,
    guardrails: guardrailsResult.value,
    dataExports: dataExportsResult.value,
    welcomePreview,
    plan,
    dataUnavailable,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticateEmbeddedAdmin(request);
  const formData = await request.formData();
  const intent = String(formData.get('intent') || '').trim();

  try {
    if (intent === 'download-data-export') {
      const id = String(formData.get('export_id') || '').trim();
      return { ok: true, intent, dataExport: { id, file: await downloadCustomerDataExport(request, id) } };
    }

    if (intent === 'save-core') {
      const notificationPhone = String(formData.get('notification_phone') || '').trim();
      // Without a country code the alert would go to a Turkish number.
      if (notificationPhone && !/^(\+|00)/.test(notificationPhone)) {
        return {
          ok: false,
          intent,
          error: 'Start the notification phone with its country code, e.g. +44 7911 123456.',
        } satisfies ActionResult;
      }
      const enabledLangs = parseLanguageList(String(formData.get('enabled_langs') || '')).filter(
        Boolean
      );

      const result = await persistMessagingSetup(request, session.shop, {
        // Empty, not null: null means "leave unchanged", so a cleared field came back.
        botName: String(formData.get('bot_name') || '').trim(),
        tone:
          (String(formData.get('tone') || '').trim() as
            | 'friendly'
            | 'professional'
            | 'casual'
            | 'formal') || null,
        responseLength:
          (String(formData.get('response_length') || '').trim() as 'short' | 'medium' | 'long') ||
          null,
        emoji: formData.get('emoji') === 'on',
        aiVisionEnabled: formData.get('ai_vision_enabled') === 'on',
        notificationPhone: notificationPhone || null,
        welcomeTemplate: String(formData.get('whatsapp_welcome_template') || '').trim(),
        messageSendMode:
          String(formData.get('message_send_mode') || 'always').trim() === 'all_products_required'
            ? 'all_products_required'
            : 'always',
        enabledLangs: enabledLangs.length > 0 ? enabledLangs : ['en'],
      });

      return { ok: result.ok, intent, message: result.message } satisfies ActionResult;
    }

    if (intent === 'save-guardrails') {
      const name = String(formData.get('guardrail_name') || '').trim();
      const value = String(formData.get('guardrail_value') || '').trim();

      if (!name || !value) {
        return {
          ok: false,
          intent,
          error: 'Guardrail name and matching value are required.',
        } satisfies ActionResult;
      }

      const newGuardrail: MerchantGuardrail = {
        id: `custom-${Date.now()}`,
        name,
        apply_to: String(
          formData.get('guardrail_apply_to') || 'both'
        ) as GuardrailDraft['apply_to'],
        match_type: String(
          formData.get('guardrail_match_type') || 'keywords'
        ) as GuardrailDraft['match_type'],
        value:
          String(formData.get('guardrail_match_type') || 'keywords') === 'phrase'
            ? value
            : value
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean),
        action: String(formData.get('guardrail_action') || 'block') as GuardrailDraft['action'],
        suggested_response:
          String(formData.get('guardrail_suggested_response') || '').trim() || undefined,
      };

      // The list is replaced as a whole, so read the stored rules here rather
      // than trusting a copy posted by the page: a page that failed to load
      // them posted an empty list and wiped every existing rule. If they can't
      // be read, nothing is written.
      const current = await fetchMerchantGuardrails(request);
      const existing = Array.isArray(current?.custom_guardrails) ? current.custom_guardrails : null;
      if (!existing) {
        return {
          ok: false,
          intent,
          error: "Couldn't load your current guardrails. Refresh and try again.",
        } satisfies ActionResult;
      }
      await updateMerchantGuardrails(request, [...existing, newGuardrail]);
      return { ok: true, intent, message: 'Custom guardrail added.' } satisfies ActionResult;
    }

    if (intent === 'delete-guardrail') {
      const id = String(formData.get('guardrail_id') || '').trim();
      // Read the stored list for the same reason as above.
      const current = await fetchMerchantGuardrails(request);
      if (!Array.isArray(current?.custom_guardrails)) {
        return {
          ok: false,
          intent,
          error: "Couldn't load your current guardrails. Refresh and try again.",
        } satisfies ActionResult;
      }
      await updateMerchantGuardrails(
        request,
        current.custom_guardrails.filter((rule) => rule.id !== id)
      );
      return { ok: true, intent, message: 'Custom guardrail removed.' } satisfies ActionResult;
    }

    if (intent === 'wipe-merchant-data') {
      const confirmationText = String(formData.get('wipe_confirmation') || '').trim();
      if (confirmationText !== MERCHANT_RESET_CONFIRM_PHRASE) {
        return {
          ok: false,
          intent,
          error: `Type exactly "${MERCHANT_RESET_CONFIRM_PHRASE}" to confirm.`,
        } satisfies ActionResult;
      }

      const result = await deleteMerchantDataFromAdminPanel(session.shop);
      await releaseRecipeProducts(session.shop, 'all');
      return {
        ok: true,
        intent,
        message:
          result?.message ||
          "Your store's data has been deleted from Recete. Your account stays, so you can set up again.",
      } satisfies ActionResult;
    }

    return { ok: false, intent, error: 'Unknown settings action.' } satisfies ActionResult;
  } catch (error) {
    let errorMessage = 'Settings action failed.';
    if (error instanceof Error) {
      errorMessage = error.message;
    } else if (error instanceof Response) {
      try {
        const body = (await error.clone().json()) as { error?: string; message?: string };
        errorMessage = body?.error || body?.message || `Request failed (${error.status})`;
      } catch {
        errorMessage = `Request failed (${error.status})`;
      }
    }
    return {
      ok: false,
      intent,
      error: errorMessage,
    } satisfies ActionResult;
  }
};

const EMPTY_GUARDRAIL_DRAFT: GuardrailDraft = {
  name: '',
  apply_to: 'both',
  match_type: 'keywords',
  value: '',
  action: 'block',
  suggested_response: '',
};

export default function SettingsPage() {
  const { bootstrapData: shellBootstrap } = useAppBootstrapData();
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const submit = useSubmit();
  const formRef = useRef<HTMLFormElement>(null);
  const persona = data.merchant.persona_settings || {};
  const busy = navigation.state !== 'idle';

  const [formState, setFormState] = useState<CoreSettingsFormState>({
    bot_name: persona.bot_name || '',
    tone: persona.tone || 'friendly',
    response_length: persona.response_length || 'medium',
    notification_phone: data.merchant.notification_phone || '',
    whatsapp_welcome_template: persona.whatsapp_welcome_template || '',
    enabled_langs: serializeLanguageList(data.multiLang.enabled_langs || ['en']),
    emoji: persona.emoji !== false,
    ai_vision_enabled: Boolean(persona.ai_vision_enabled),
    message_send_mode:
      (persona.message_send_mode as 'always' | 'all_products_required') || 'always',
  });
  const [guardrailDraft, setGuardrailDraft] = useState<GuardrailDraft>(EMPTY_GUARDRAIL_DRAFT);
  // The rule whose Remove was clicked once; the second click removes it.
  const [removingRule, setRemovingRule] = useState<string | null>(null);
  const [wipeConfirmation, setWipeConfirmation] = useState('');
  // Collapsed by default: a store adjusting a setting should not scroll past
  // an irreversible delete form to get there.
  const [showDataDeletion, setShowDataDeletion] = useState(false);

  const loaderState = useMemo(
    () =>
      normalizeCoreFormState(
        {
          bot_name: persona.bot_name || '',
          tone: persona.tone || 'friendly',
          response_length: persona.response_length || 'medium',
          notification_phone: data.merchant.notification_phone || '',
          whatsapp_welcome_template: persona.whatsapp_welcome_template || '',
          enabled_langs: serializeLanguageList(data.multiLang.enabled_langs || ['en']),
          emoji: persona.emoji !== false,
          ai_vision_enabled: Boolean(persona.ai_vision_enabled),
          message_send_mode:
            (persona.message_send_mode as 'always' | 'all_products_required') || 'always',
        },
        data.plan.planType
      ),
    [
      data.merchant.notification_phone,
      data.multiLang.enabled_langs,
      data.plan.planType,
      persona.ai_vision_enabled,
      persona.bot_name,
      persona.emoji,
      persona.message_send_mode,
      persona.response_length,
      persona.tone,
      persona.whatsapp_welcome_template,
    ]
  );
  const loaderStateJson = useMemo(() => JSON.stringify(loaderState), [loaderState]);
  const [savedCoreStateJson, setSavedCoreStateJson] = useState(loaderStateJson);
  const dirty = savedCoreStateJson !== JSON.stringify(formState);
  const selectedServiceLanguages = parseLanguageList(formState.enabled_langs);
  const enabledLanguageCount = selectedServiceLanguages.length;
  const onStarter = data.plan.planType === 'STARTER';
  const aiVisionEnabled = !onStarter && formState.ai_vision_enabled;
  const guardrailNameMissing = !guardrailDraft.name.trim();
  const guardrailValueMissing = !guardrailDraft.value.trim();
  const guardrailDraftIncomplete = guardrailNameMissing || guardrailValueMissing;
  const setupProgress = shellSetupProgress(data.overview, shellBootstrap);
  const setupBlocker = !setupProgress.hasBilling
    ? {
        title: 'Choose a plan before launch',
        body: 'You can finish settings now, but the shop still needs an active Shopify plan before launch.',
        tone: 'warning' as const,
      }
    : !setupProgress.hasProducts
      ? {
          title: 'Products still need setup',
          body: 'These settings work best after products are prepared in the Products page.',
          tone: 'info' as const,
        }
      : null;

  // After a failed load the form holds blanks, not the store's settings, and
  // saving would write them over the real ones.
  const saveBlocked = data.dataUnavailable;

  const saveCoreSettings = () => {
    if (saveBlocked) return;
    if (formRef.current) submit(formRef.current);
  };

  const discardCoreSettings = () => {
    setFormState(JSON.parse(savedCoreStateJson));
  };

  const showCoreSuccess = actionData?.ok && actionData.intent === 'save-core' && actionData.message;
  const showCoreError = !actionData?.ok && actionData?.intent === 'save-core' && actionData.error;
  const showGuardrailError =
    !actionData?.ok && actionData?.intent === 'save-guardrails' && actionData.error;
  const showWipeError =
    !actionData?.ok && actionData?.intent === 'wipe-merchant-data' && actionData.error;
  // Confirmations go to an admin toast; a Banner stays only for errors.
  const toastMessage =
    actionData?.ok && actionData.message
      ? actionData.intent === 'save-core'
        ? 'Settings saved'
        : actionData.intent === 'save-guardrails'
          ? actionData.message || 'Custom guardrail added.'
          : actionData.message
      : null;
  useActionToast(toastMessage, actionData, {
    duration: actionData?.intent === 'wipe-merchant-data' ? 8000 : undefined,
  });
  const toggleServiceLanguage = (lang: string, checked: boolean) => {
    const next = checked
      ? [...selectedServiceLanguages, lang]
      : selectedServiceLanguages.filter((value) => value !== lang);
    setFormState((current) => ({
      ...current,
      enabled_langs: serializeLanguageList(next),
    }));
  };

  // Mark the form clean once per successful save. This used to depend on
  // showCoreSuccess, the message string, which is identical on every save: the
  // second save in a visit never re-ran it, so the Save bar stayed open and
  // blocked leaving the page.
  const handledSaveRef = useRef<unknown>(null);
  useEffect(() => {
    if (!showCoreSuccess || handledSaveRef.current === actionData) return;
    handledSaveRef.current = actionData;
    setFormState((current) => {
      const normalized = normalizeCoreFormState(current, data.plan.planType);
      setSavedCoreStateJson(JSON.stringify(normalized));
      return normalized;
    });
  }, [actionData, data.plan.planType, showCoreSuccess]);

  // Empty the rule form once per added rule; left filled, a second click on
  // "Add guardrail" added the same rule again.
  const handledGuardrailRef = useRef<unknown>(null);
  useEffect(() => {
    if (!actionData?.ok || actionData.intent !== 'save-guardrails') return;
    if (handledGuardrailRef.current === actionData) return;
    handledGuardrailRef.current = actionData;
    setGuardrailDraft(EMPTY_GUARDRAIL_DRAFT);
  }, [actionData]);

  // While the form is clean, follow the loader (revalidation after a save or
  // elsewhere). Adjusted during render; it settles in one pass because the
  // form then equals the saved state again.
  if (!dirty && savedCoreStateJson !== loaderStateJson) {
    setSavedCoreStateJson(loaderStateJson);
    setFormState(loaderState);
  }

  if (navigation.state === 'loading') {
    return (
      <AppPage
        heading="Settings"
        subtitle="Adjust bot behavior, welcome messaging, languages, and safety rules."
      >
        <s-section>
          <s-stack alignItems="center" padding="large">
            <s-spinner accessibilityLabel="Loading settings" size="large" />
          </s-stack>
        </s-section>
      </AppPage>
    );
  }

  return (
    <AppPage
      heading="Settings"
      subtitle="Adjust bot behavior, welcome messaging, languages, and safety rules."
    >
      {/* Shopify's own save bar in the admin frame, not one drawn inside the
          app: it is what merchants know from every other admin page, and it
          warns them before they navigate away with unsaved changes. */}
      <SaveBar id="settings-save-bar" open={dirty}>
        <button
          variant="primary"
          onClick={saveCoreSettings}
          loading={busy ? '' : undefined}
          disabled={saveBlocked}
        >
          Save
        </button>
        <button onClick={discardCoreSettings} disabled={busy}>
          Discard
        </button>
      </SaveBar>

      {busy ? <s-spinner accessibilityLabel="Saving" size="base" /> : null}

      {data.dataUnavailable ? (
        <s-banner tone="warning" heading="Couldn't reach Recete">
          <s-paragraph>
            Some fields below may be blank even if you&apos;ve already configured them, because we
            couldn&apos;t load your current settings. Saving is turned off until they load; refresh
            the page to try again.
          </s-paragraph>
        </s-banner>
      ) : null}

      {setupBlocker ? (
        <s-banner tone={setupBlocker.tone} heading={setupBlocker.title}>
          <s-paragraph>{setupBlocker.body}</s-paragraph>
        </s-banner>
      ) : null}

      {showCoreError ? (
        <s-banner tone="critical" heading="Could not save core settings">
          <s-paragraph>{actionData?.error || 'Settings action failed.'}</s-paragraph>
        </s-banner>
      ) : null}

      {showGuardrailError ? (
        <s-banner tone="critical" heading="Could not update guardrails">
          <s-paragraph>{actionData?.error || 'Settings action failed.'}</s-paragraph>
        </s-banner>
      ) : null}

      {showWipeError ? (
        <s-banner tone="critical" heading="Could not delete store data">
          <s-paragraph>{actionData?.error}</s-paragraph>
        </s-banner>
      ) : null}

      {actionData?.error &&
      !['save-core', 'save-guardrails', 'wipe-merchant-data'].includes(
        actionData.intent || ''
      ) ? (
        <s-banner tone="critical">
          <s-paragraph>{actionData.error}</s-paragraph>
        </s-banner>
      ) : null}

      <s-section>
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="base">
          <SettingsSummaryStat
            label="Bot name"
            value={formState.bot_name || 'Recete'}
            hint="Customer-facing assistant"
          />
          <SettingsSummaryStat
            label="Languages"
            value={enabledLanguageCount || 1}
            hint="Customer reply languages"
          />
          <SettingsSummaryStat
            label="Guardrails"
            value={data.guardrails.custom_guardrails.length}
            hint={
              data.guardrails.custom_guardrails.length > 0
                ? 'Custom rules added'
                : 'No custom rules yet'
            }
          />
        </s-grid>
      </s-section>

      <SectionCard
        id="core-settings"
        title="Bot behavior"
        subtitle="How your assistant introduces itself and talks to customers."
      >
        <Form method="post" ref={formRef}>
          <input type="hidden" name="intent" value="save-core" />
          <s-stack gap="base">
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(240px, 1fr))" gap="base">
              <s-text-field
                label="Bot name"
                name="bot_name"
                value={formState.bot_name}
                placeholder="Recete"
                details="Leave empty to use Recete."
                onInput={(event) => {
                  const value = fieldValue(event);
                  setFormState((current) => ({ ...current, bot_name: value }));
                }}
                autocomplete="off"
              />
              {/* No phone field in Polaris web components 1.1; a text field
                  keeps the free-form format the platform already accepts. */}
              <s-text-field
                label="Notification phone"
                name="notification_phone"
                details="Gets a WhatsApp message from your linked number when a customer needs a person. Include the country code."
                value={formState.notification_phone}
                onInput={(event) => {
                  const value = fieldValue(event);
                  setFormState((current) => ({ ...current, notification_phone: value }));
                }}
                autocomplete="off"
              />
              <s-select
                label="Tone"
                name="tone"
                value={formState.tone}
                onChange={(event) => {
                  const value = fieldValue(event) as CoreSettingsFormState['tone'];
                  setFormState((current) => ({ ...current, tone: value }));
                }}
              >
                <s-option value="friendly">Friendly</s-option>
                <s-option value="professional">Professional</s-option>
                <s-option value="casual">Casual</s-option>
                <s-option value="formal">Formal</s-option>
              </s-select>
              <s-select
                label="Response length"
                name="response_length"
                value={formState.response_length}
                onChange={(event) => {
                  const value = fieldValue(event) as CoreSettingsFormState['response_length'];
                  setFormState((current) => ({ ...current, response_length: value }));
                }}
              >
                <s-option value="short">Short</s-option>
                <s-option value="medium">Medium</s-option>
                <s-option value="long">Long</s-option>
              </s-select>
            </s-grid>
            <s-box>
              {/* The hidden input is what gets submitted: an unchecked box sends
                  nothing, and the action needs an explicit off. The checkbox has
                  no name so FormData never carries a second `emoji` key. */}
              <input type="hidden" name="emoji" value={formState.emoji ? 'on' : 'off'} />
              <s-checkbox
                label="Allow emoji in responses"
                checked={formState.emoji}
                onChange={(event) => {
                  const checked = fieldChecked(event);
                  setFormState((current) => ({ ...current, emoji: checked }));
                }}
              />
            </s-box>

            <s-box padding="base" background="subdued" borderRadius="base">
              <s-stack gap="base">
                <s-stack gap="small-300">
                  <s-heading>Customer reply languages</s-heading>
                  <s-paragraph color="subdued">
                    Choose the languages Recete can use when replying to customers. Recete will
                    detect source content language automatically.
                  </s-paragraph>
                </s-stack>
                <input type="hidden" name="enabled_langs" value={formState.enabled_langs} />
                <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="small">
                  {SERVICE_LANGUAGE_OPTIONS.map((option) => (
                    <s-checkbox
                      key={option.value}
                      label={option.label}
                      checked={selectedServiceLanguages.includes(option.value)}
                      onChange={(event) => toggleServiceLanguage(option.value, fieldChecked(event))}
                      disabled={
                        selectedServiceLanguages.length === 1 &&
                        selectedServiceLanguages.includes(option.value)
                      }
                    />
                  ))}
                </s-grid>
                <s-paragraph color="subdued">
                  When you add a new customer reply language, Recete must rebuild product knowledge
                  for that language before answers are fully ready.
                </s-paragraph>
              </s-stack>
            </s-box>

            <s-box padding="base" background="subdued" borderRadius="base">
              <s-stack gap="base">
                <s-stack gap="small-300">
                  <s-heading>Welcome message</s-heading>
                  <s-paragraph color="subdued">
                    Recete uses this as the default post-delivery message. Customer and order
                    details are inserted automatically.
                  </s-paragraph>
                </s-stack>
                <s-select
                  label="WhatsApp message send rule"
                  name="message_send_mode"
                  value={formState.message_send_mode}
                  onChange={(event) => {
                    const value = fieldValue(event) as CoreSettingsFormState['message_send_mode'];
                    setFormState((current) => ({ ...current, message_send_mode: value }));
                  }}
                  details="Always send: a welcome message is sent for every delivery, even if some products are not defined in Recete. All products defined: the message is only sent when every product in the order has usage instructions in Recete."
                >
                  <s-option value="always">Always send</s-option>
                  <s-option value="all_products_required">
                    Send only if all products are defined in Recete
                  </s-option>
                </s-select>
                <s-text-area
                  label="Welcome template body"
                  name="whatsapp_welcome_template"
                  value={formState.whatsapp_welcome_template}
                  onInput={(event) => {
                    const value = fieldValue(event);
                    setFormState((current) => ({ ...current, whatsapp_welcome_template: value }));
                  }}
                  autocomplete="off"
                  rows={6}
                  details="Leave empty to use Recete's built-in message. Supported placeholders are listed below."
                />
                <s-stack gap="small">
                  <s-text type="strong">Insert variables</s-text>
                  <s-stack direction="inline" gap="small-200">
                    {WELCOME_TEMPLATE_TOKENS.map((item) => (
                      <s-button
                        key={item.token}
                        onClick={() =>
                          setFormState((current) => ({
                            ...current,
                            whatsapp_welcome_template: appendWelcomeTemplateToken(
                              current.whatsapp_welcome_template,
                              item.token
                            ),
                          }))
                        }
                      >
                        {item.label}
                      </s-button>
                    ))}
                  </s-stack>
                  <s-stack gap="small-500">
                    {WELCOME_TEMPLATE_TOKENS.map((item) => (
                      <s-paragraph key={item.token} color="subdued">
                        <s-text type="strong">{item.token}</s-text> {item.help}
                      </s-paragraph>
                    ))}
                  </s-stack>
                </s-stack>
                <s-box padding="base" background="base" borderRadius="base">
                  <WelcomePreviewText
                    template={formState.whatsapp_welcome_template}
                    botName={formState.bot_name}
                    language={persona.default_language || selectedServiceLanguages[0] || 'en'}
                    welcome={data.welcomePreview}
                  />
                </s-box>
              </s-stack>
            </s-box>
            <PlanGate
              blocked={onStarter}
              requiredPlan="GROWTH"
              upgradePlan={GROWTH_MONTHLY_PLAN}
              upgradeUrl={data.managedPricingUrl}
              title="AI Vision"
              message="Photo analysis is part of the Growth plan. Upgrade to let customers send a photo of their product and get an answer about it."
            >
              <s-box padding="base" background="subdued" borderRadius="base">
                <s-stack gap="base">
                  <s-heading>AI Vision</s-heading>
                  <input
                    type="hidden"
                    name="ai_vision_enabled"
                    value={formState.ai_vision_enabled ? 'on' : 'off'}
                  />
                  {/* No name: the hidden input above is the submitted value. */}
                  <s-checkbox
                    label="Enable AI Vision for customer photos (Growth or Pro plan required)"
                    checked={formState.ai_vision_enabled}
                    onChange={(event) => {
                      const checked = fieldChecked(event);
                      setFormState((current) => ({ ...current, ai_vision_enabled: checked }));
                    }}
                    details="Customers can send a photo on WhatsApp (for example of a damaged item) and Recete answers about what it shows."
                  />
                  <s-paragraph color="subdued">
                    {aiVisionEnabled
                      ? 'AI Vision is enabled for this shop.'
                      : 'AI Vision is off for this shop. Turn it on when you want to allow customer photo analysis.'}
                  </s-paragraph>
                </s-stack>
              </s-box>
            </PlanGate>
          </s-stack>
        </Form>
      </SectionCard>

      <SectionCard
        id="guardrails"
        title="Safety rules"
        subtitle="Add only the rules you need. Too many make answers worse."
        badge={
          <StatusBadge status={data.guardrails.custom_guardrails.length > 0 ? 'active' : 'pending'}>
            {data.guardrails.custom_guardrails.length > 0 ? 'Configured' : 'Not configured'}
          </StatusBadge>
        }
      >
        <Form method="post">
          <input type="hidden" name="intent" value="save-guardrails" />
          <s-stack gap="base">
            <s-banner tone="info">
              <s-paragraph>
                Add a short internal name and at least one keyword or phrase before saving.
              </s-paragraph>
            </s-banner>
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(240px, 1fr))" gap="base">
              <s-text-field
                label="Guardrail name"
                name="guardrail_name"
                value={guardrailDraft.name}
                onInput={(event) => {
                  const value = fieldValue(event);
                  setGuardrailDraft((current) => ({ ...current, name: value }));
                }}
                autocomplete="off"
                required
                details="Required. Use a short internal label such as Refund abuse or VIP escalation."
                error={
                  showGuardrailError && guardrailNameMissing ? 'Enter a guardrail name.' : undefined
                }
              />
              <s-text-field
                label="Match keywords or phrase"
                name="guardrail_value"
                value={guardrailDraft.value}
                onInput={(event) => {
                  const value = fieldValue(event);
                  setGuardrailDraft((current) => ({ ...current, value }));
                }}
                autocomplete="off"
                required
                details="Required. Enter comma-separated keywords or one exact phrase."
                error={
                  showGuardrailError && guardrailValueMissing
                    ? 'Enter keywords or a phrase to match.'
                    : undefined
                }
              />
              <s-select
                label="Apply to"
                name="guardrail_apply_to"
                value={guardrailDraft.apply_to}
                onChange={(event) => {
                  const value = fieldValue(event) as GuardrailDraft['apply_to'];
                  setGuardrailDraft((current) => ({ ...current, apply_to: value }));
                }}
              >
                <s-option value="both">Both user and AI</s-option>
                <s-option value="user_message">User message</s-option>
                <s-option value="ai_response">AI response</s-option>
              </s-select>
              <s-select
                label="Match type"
                name="guardrail_match_type"
                value={guardrailDraft.match_type}
                details="Keywords: triggers if any listed word appears. Exact phrase: triggers only on the complete phrase."
                onChange={(event) => {
                  const value = fieldValue(event) as GuardrailDraft['match_type'];
                  setGuardrailDraft((current) => ({ ...current, match_type: value }));
                }}
              >
                <s-option value="keywords">Keywords (comma-separated words)</s-option>
                <s-option value="phrase">Exact phrase (full match)</s-option>
              </s-select>
              <s-select
                label="Action"
                name="guardrail_action"
                value={guardrailDraft.action}
                onChange={(event) => {
                  const value = fieldValue(event) as GuardrailDraft['action'];
                  setGuardrailDraft((current) => ({ ...current, action: value }));
                }}
              >
                <s-option value="block">Block answer</s-option>
                <s-option value="escalate">Escalate to human</s-option>
              </s-select>
            </s-grid>
            <s-text-area
              label="Suggested response"
              name="guardrail_suggested_response"
              value={guardrailDraft.suggested_response}
              onInput={(event) => {
                const value = fieldValue(event);
                setGuardrailDraft((current) => ({ ...current, suggested_response: value }));
              }}
              autocomplete="off"
              rows={4}
            />
            <s-stack direction="inline">
              <s-button
                type="submit"
                variant="primary"
                icon="lock"
                loading={busy}
                disabled={guardrailDraftIncomplete || saveBlocked || busy}
              >
                Add guardrail
              </s-button>
            </s-stack>
          </s-stack>
        </Form>

        <s-stack gap="small">
          {data.guardrails.system_guardrails.map((guardrail) => (
            <s-box key={guardrail.id} padding="base" border="base" borderRadius="base">
              <s-grid gridTemplateColumns="1fr auto" gap="small" alignItems="start">
                <s-stack gap="small-400">
                  <s-heading>{guardrail.name}</s-heading>
                  <s-paragraph color="subdued">{guardrail.description}</s-paragraph>
                </s-stack>
                <StatusBadge status="active">System</StatusBadge>
              </s-grid>
            </s-box>
          ))}
          {data.guardrails.custom_guardrails.map((guardrail) => (
            <s-box key={guardrail.id} padding="base" border="base" borderRadius="base">
              <s-grid gridTemplateColumns="1fr auto" gap="small" alignItems="start">
                <s-stack gap="small-400">
                  <s-heading>{guardrail.name}</s-heading>
                  <s-paragraph color="subdued">
                    {Array.isArray(guardrail.value) ? guardrail.value.join(', ') : guardrail.value}
                  </s-paragraph>
                </s-stack>
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <StatusBadge status={guardrail.action === 'block' ? 'failed' : 'pending'}>
                    {guardrail.action}
                  </StatusBadge>
                  <s-button
                    variant="tertiary"
                    tone="critical"
                    accessibilityLabel={`${removingRule === guardrail.id ? 'Confirm removing' : 'Remove'} ${guardrail.name}`}
                    disabled={busy || saveBlocked}
                    onClick={() => {
                      if (removingRule !== guardrail.id) {
                        setRemovingRule(guardrail.id);
                        return;
                      }
                      setRemovingRule(null);
                      submit(
                        { intent: 'delete-guardrail', guardrail_id: guardrail.id },
                        { method: 'post' }
                      );
                    }}
                  >
                    {removingRule === guardrail.id ? 'Confirm removal' : 'Remove'}
                  </s-button>
                </s-stack>
              </s-grid>
            </s-box>
          ))}
        </s-stack>
      </SectionCard>

      {data.dataExports.length > 0 ? <CustomerDataRequests exports={data.dataExports} /> : null}

      <SectionCard
        title="Delete store data"
        subtitle="Permanently remove your store's data from Recete. Rarely needed."
      >
        {!showDataDeletion ? (
          <s-stack direction="inline">
            <s-button variant="tertiary" tone="critical" onClick={() => setShowDataDeletion(true)}>
              Show data deletion
            </s-button>
          </s-stack>
        ) : (
          <s-stack gap="base">
            <s-banner tone="critical">
              <s-paragraph>
                This deletes your products, product knowledge, conversations, orders, customers,
                analytics, add-ons, settings, integrations and WhatsApp records from Recete. Your
                account itself stays. This cannot be undone.
              </s-paragraph>
            </s-banner>
            <Form method="post">
              <input type="hidden" name="intent" value="wipe-merchant-data" />
              <s-stack gap="base">
                <s-text-field
                  label={`Type "${MERCHANT_RESET_CONFIRM_PHRASE}" to confirm`}
                  name="wipe_confirmation"
                  value={wipeConfirmation}
                  onInput={(event) => setWipeConfirmation(fieldValue(event))}
                  autocomplete="off"
                  details="This protects against accidental data deletion."
                />
                <s-stack direction="inline">
                  <s-button
                    type="submit"
                    tone="critical"
                    variant="primary"
                    loading={busy}
                    disabled={wipeConfirmation.trim() !== MERCHANT_RESET_CONFIRM_PHRASE}
                  >
                    Delete all store data
                  </s-button>
                </s-stack>
              </s-stack>
            </Form>
          </s-stack>
        )}
      </SectionCard>
    </AppPage>
  );
}

/** Customers who asked, through Shopify, for the data held about them. */
function CustomerDataRequests({ exports }: { exports: CustomerDataExport[] }) {
  const fetcher = useFetcher<{ ok: boolean; error?: string; dataExport?: { id: string; file: unknown } }>();
  const result = fetcher.data;

  useEffect(() => {
    if (!result?.dataExport) return;
    const { id, file } = result.dataExport;
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `customer-data-${id.slice(0, 8)}.json`;
    link.click();
    // Revoking at once can cancel the download.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, [result]);

  return (
    <SectionCard
      id="data-requests"
      title="Customer data requests"
      subtitle="These customers asked for the data held about them. Send each file to the customer within 30 days."
    >
      <s-stack gap="base">
        {result && !result.ok ? (
          <s-banner tone="critical">
            <s-paragraph>{result.error || 'Could not download the file.'}</s-paragraph>
          </s-banner>
        ) : null}
        {exports.map((item) => (
          <s-grid key={item.id} gridTemplateColumns="1fr auto" gap="base" alignItems="center">
            <s-text>
              Requested {new Date(item.requested_at).toISOString().slice(0, 10)}
              {item.status === 'downloaded' ? ' (downloaded)' : ''}
            </s-text>
            <s-button
              loading={fetcher.state !== 'idle' && fetcher.formData?.get('export_id') === item.id}
              onClick={() =>
                fetcher.submit({ intent: 'download-data-export', export_id: item.id }, { method: 'post' })
              }
            >
              Download
            </s-button>
          </s-grid>
        ))}
      </s-stack>
    </SectionCard>
  );
}

function SettingsSummaryStat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string | number;
  hint: string;
}) {
  return (
    <s-stack gap="small-400">
      <s-text color="subdued">{label}</s-text>
      <s-heading>{value}</s-heading>
      <s-text color="subdued">{hint}</s-text>
    </s-stack>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
