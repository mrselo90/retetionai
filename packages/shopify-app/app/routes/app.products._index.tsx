import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from 'react-router';
import {
  Form,
  redirect,
  useActionData,
  useLoaderData,
  useNavigate,
  useFetcher,
  useNavigation,
  useRevalidator,
  useSearchParams,
  useSubmit,
} from 'react-router';
import { useEffect, useRef, useState } from 'react';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { useAppBridge } from '@shopify/app-bridge-react';
import { AppPage } from '../components/shell-ui';
import { shellSetupProgress, useAppBootstrapData } from './app';
import { useActionToast } from '../lib/appBridge';
import { handleProductAction } from '../lib/productActions.server';
import { loadProductWorkspace } from '../lib/productWorkspace.server';
import {
  BULK_DRAFT_LIMIT,
  describeBulkJob,
  PRODUCT_TABS,
  PRODUCT_TAB_LABELS,
  buildWorkspaceRows,
  countWorkspaceRows,
  getJourneyMeta,
  getLifecyclePresentation,
  paginateRows,
  parseProductTab,
  searchWorkspaceRows,
  type ProductTab,
} from '../lib/productWorkspace';

/**
 * Products list on Shopify's Index table pattern: filter tabs with counts,
 * search, bulk selection and paging, all computed on the server from the full
 * catalog (lib/productCatalog.server.ts) so counts cover every product, not
 * one page. A product opens on its own route, /app/products/:productId.
 *
 * Everything is Polaris web components: React 19 drives the controlled
 * s-search-field and s-checkbox fields. Paging uses buttons so the page number
 * stays in the URL.
 */

const PAGE_SIZE = 25;
const MANUAL_SOURCE_MODAL_ID = 'manual-source-modal';

const BADGE_TONE = { attention: 'warning', info: 'info', success: 'success', critical: 'critical' } as const;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  // The product used to open in place behind ?product=; it has its own route now.
  const legacyProductId = url.searchParams.get('product');
  if (legacyProductId) {
    url.searchParams.delete('product');
    throw redirect(`/app/products/${encodeURIComponent(legacyProductId)}${url.search}`);
  }

  const workspace = await loadProductWorkspace(request);
  const rows = buildWorkspaceRows(
    workspace.catalogProducts,
    workspace.merchantProducts,
    workspace.instructions,
    workspace.productFacts,
    workspace.serviceLanguages,
    workspace.multiLangEnabled
  );

  const tab = parseProductTab(url.searchParams.get('tab'));
  const query = (url.searchParams.get('q') || '').slice(0, 200);
  const searched = searchWorkspaceRows(rows, query);
  const filtered = tab === 'all' ? searched : searched.filter((row) => row.state === tab);
  const page = paginateRows(filtered, Number(url.searchParams.get('page') || 1), PAGE_SIZE);

  return {
    tab,
    query,
    tabCounts: countWorkspaceRows(searched),
    totals: countWorkspaceRows(rows),
    // "Draft all with AI" and bulk drafting only touch products with no guidance:
    // drafting over existing instructions would replace what the merchant wrote.
    needsGuidanceIds: rows
      .filter((row) => !row.instruction?.usage_instructions?.trim())
      .map((row) => row.shopify.id),
    page: page.page,
    pageCount: page.pageCount,
    hasPrevious: page.hasPrevious,
    hasNext: page.hasNext,
    filteredCount: filtered.length,
    items: page.items.map((row) => {
      const lifecycle = getLifecyclePresentation(row);
      return {
        id: row.shopify.id,
        title: row.shopify.title,
        imageUrl: row.shopify.featuredImageUrl || null,
        vendor: row.shopify.vendor || null,
        hasGuidance: row.hasGuidance,
        statusLabel: lifecycle.label,
        statusTone: BADGE_TONE[lifecycle.tone],
        message: lifecycle.message,
        nextActionLabel: getJourneyMeta(row).nextActionLabel,
      };
    }),
    catalogTruncated: workspace.catalogTruncated,
    catalogLimit: workspace.catalogLimit,
    dataUnavailable: workspace.dataUnavailable,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => handleProductAction(request);

export default function ProductsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const navigate = useNavigate();
  const submit = useSubmit();
  const shopify = useAppBridge();
  const [searchParams, setSearchParams] = useSearchParams();
  const { bootstrapData: shellBootstrap, bulkDraft, refreshBulkDraft } = useAppBootstrapData();
  const revalidator = useRevalidator();
  const dismissFetcher = useFetcher();
  useActionToast(actionData?.ok && actionData.message ? actionData.message : null, actionData, {
    isError: actionData?.stepOutcomes?.some((outcome) => outcome.status === 'error'),
  });

  const [searchInput, setSearchInput] = useState(data.query);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [manualSourceDraft, setManualSourceDraft] = useState({ name: '', url: '', enrichmentUrl: '' });

  const busy = navigation.state === 'submitting';
  const currentIntent = String(navigation.formData?.get('intent') || '');
  const isStartingBulkDraft = busy && currentIntent === 'bulk-draft';
  const bulkDraftRunning = Boolean(bulkDraft?.running);
  const bulkJobText = bulkDraft ? describeBulkJob(bulkDraft) : null;
  // Rows the running job has not finished yet, per job kind.
  const draftingIds = new Set(bulkDraft?.running && bulkDraft.kind === 'draft' ? bulkDraft.inProgressIds : []);
  const updatingIds = new Set(bulkDraft?.running && bulkDraft.kind === 'prepare' ? bulkDraft.inProgressIds : []);
  const isBulkPreparing = busy && currentIntent === 'bulk-prepare';

  function updateView(next: { tab?: ProductTab; q?: string; page?: number }) {
    const params = new URLSearchParams(searchParams);
    if (next.tab !== undefined) params.set('tab', next.tab);
    if (next.q !== undefined) params.set('q', next.q);
    // A new tab or search starts on page 1; paging keeps both.
    params.set('page', String(next.page ?? 1));
    if (params.get('tab') === 'all') params.delete('tab');
    if (!params.get('q')) params.delete('q');
    if (params.get('page') === '1') params.delete('page');
    setSearchParams(params, { replace: true, preventScrollReset: true });
  }

  // Search as the merchant types, once they pause.
  useEffect(() => {
    if (searchInput === data.query) return;
    const timer = window.setTimeout(() => updateView({ q: searchInput.trim() }), 300);
    return () => window.clearTimeout(timer);
    // updateView reads the current URL; the input and loaded query are what change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput, data.query]);

  // Apply each new action result once, during render: clear the selection
  // after a bulk run, empty the manual-source form after it was created.
  const [handledAction, setHandledAction] = useState(actionData);
  if (actionData !== handledAction) {
    setHandledAction(actionData);
    if (actionData?.ok) {
      if (actionData.intent === 'bulk-draft' || actionData.intent === 'bulk-prepare') setSelectedIds([]);
      if (actionData.intent === 'bulk-draft' || actionData.intent === 'bulk-prepare') refreshBulkDraft();
      if (actionData.intent === 'create') setManualSourceDraft({ name: '', url: '', enrichmentUrl: '' });
    }
  }

  // Drafts land in the background: reload the rows as they do (at most every
  // 8s while running) and once more when the job finishes.
  const rowsRefreshed = useRef({ finished: 0, at: 0 });
  const wasRunning = useRef(false);
  useEffect(() => {
    if (!bulkDraft) return;
    const justFinished = wasRunning.current && !bulkDraft.running;
    wasRunning.current = bulkDraft.running;
    const last = rowsRefreshed.current;
    const progressed = bulkDraft.running && bulkDraft.finished > last.finished && Date.now() - last.at > 8_000;
    if ((justFinished || progressed) && revalidator.state === 'idle') {
      rowsRefreshed.current = { finished: bulkDraft.finished, at: Date.now() };
      revalidator.revalidate();
    }
  }, [bulkDraft, revalidator]);

  function dismissBulkDraftResult(jobId: string) {
    dismissFetcher.submit({ intent: 'bulk-draft-dismiss', jobId }, { method: 'post' });
  }
  useEffect(() => {
    if (dismissFetcher.state === 'idle' && dismissFetcher.data) refreshBulkDraft();
  }, [dismissFetcher.state, dismissFetcher.data, refreshBulkDraft]);

  // Closing the modal is an App Bridge call, so it stays an effect.
  useEffect(() => {
    if (actionData?.ok && actionData.intent === 'create') shopify.modal.hide(MANUAL_SOURCE_MODAL_ID);
  }, [actionData, shopify]);

  const pageIds = data.items.map((item) => item.id);
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));
  const someOnPageSelected = pageIds.some((id) => selectedIds.includes(id));
  const selectedNeedingGuidance = selectedIds.filter((id) => data.needsGuidanceIds.includes(id));

  function toggleRow(id: string, checked: boolean) {
    setSelectedIds((current) =>
      checked ? (current.includes(id) ? current : [...current, id]) : current.filter((value) => value !== id)
    );
  }

  function togglePage(checked: boolean) {
    setSelectedIds((current) =>
      checked
        ? [...current, ...pageIds.filter((id) => !current.includes(id))]
        : current.filter((id) => !pageIds.includes(id))
    );
  }

  function submitBulk(intent: 'bulk-draft' | 'bulk-prepare', ids: string[]) {
    if (!ids.length) return;
    const formData = new FormData();
    formData.set('intent', intent);
    formData.set('shopifyProductIds', ids.join(','));
    submit(formData, { method: 'post' });
  }

  const needsAction = data.totals.needs_setup + data.totals.needs_ai_answers;
  const allReady = data.totals.all > 0 && data.totals.ready === data.totals.all;
  // An empty Shopify catalog: nothing here can be set up until products exist there.
  const noProducts = data.totals.all === 0 && !data.dataUnavailable;
  // AI drafting answers 402 until the plan is approved; say so instead.
  const aiLocked = shellBootstrap?.billingApproved === false;
  const setupComplete = Boolean(
    shellBootstrap?.overview && shellSetupProgress(shellBootstrap.overview, shellBootstrap).setupComplete
  );

  return (
    <AppPage
      heading="Products"
      subtitle={
        noProducts
          ? 'No products in your Shopify store yet.'
          : needsAction > 0
            ? `${needsAction} product${needsAction === 1 ? '' : 's'} need action · ${data.totals.ready} of ${data.totals.all} ready`
            : `All ${data.totals.all} products are ready.`
      }
      primaryAction={
        bulkDraftRunning && bulkJobText
          ? {
              content: bulkJobText.progressLabel,
              onAction: () => undefined,
              loading: true,
              disabled: true,
            }
          : data.needsGuidanceIds.length > 0
            ? {
                content: `Draft all with AI (${Math.min(data.needsGuidanceIds.length, BULK_DRAFT_LIMIT)})`,
                onAction: () => submitBulk('bulk-draft', data.needsGuidanceIds),
                loading: isStartingBulkDraft || undefined,
                disabled: busy || aiLocked || undefined,
              }
            : undefined
      }
      secondaryActions={[{ content: 'Add manual source', onAction: () => shopify.modal.show(MANUAL_SOURCE_MODAL_ID) }]}
    >
      {aiLocked && !noProducts ? (
        <s-banner tone="info" heading="Pick a plan to draft with AI">
          <s-paragraph>
            AI drafts and answers start once your plan is approved. You can write instructions
            yourself meanwhile.
          </s-paragraph>
          <s-button slot="secondary-actions" onClick={() => navigate('/app/billing')}>
            Pick a plan
          </s-button>
        </s-banner>
      ) : null}

      {data.catalogTruncated ? (
        <s-banner tone="warning" heading="Showing your first products only">
          <s-paragraph>
            {`Recete loads up to ${data.catalogLimit.toLocaleString('en')} products from Shopify. Products beyond that are not listed here yet.`}
          </s-paragraph>
        </s-banner>
      ) : null}

      {data.dataUnavailable ? (
        <s-banner tone="warning" heading="Couldn't reach Recete">
          <s-paragraph>
            Some product data below may be stale or missing — we couldn&apos;t load current data.
            Refresh in a moment.
          </s-paragraph>
        </s-banner>
      ) : null}

      {bulkDraft?.running && bulkJobText ? (
        <s-banner tone="info" heading={bulkJobText.runningHeading}>
          <s-paragraph>{bulkJobText.runningBody}</s-paragraph>
        </s-banner>
      ) : bulkDraft && bulkJobText ? (
        <s-banner
          tone={bulkDraft.saved ? (bulkDraft.failed.length || bulkDraft.skipped ? 'warning' : 'success') : 'critical'}
          heading={bulkJobText.doneHeading}
        >
          <s-paragraph>{bulkJobText.doneBody}</s-paragraph>
          {bulkJobText.failedLine ? <s-paragraph>{bulkJobText.failedLine}</s-paragraph> : null}
          {bulkJobText.skippedLine ? <s-paragraph>{bulkJobText.skippedLine}</s-paragraph> : null}
          <s-button
            slot="secondary-actions"
            loading={dismissFetcher.state !== 'idle' || undefined}
            onClick={() => dismissBulkDraftResult(bulkDraft.jobId)}
          >
            Dismiss
          </s-button>
        </s-banner>
      ) : null}

      {actionData && !actionData.ok && actionData.error ? (
        <s-banner tone="critical" heading="Product action failed">
          <s-paragraph>{actionData.error}</s-paragraph>
        </s-banner>
      ) : null}

      {allReady ? (
        <s-banner tone="success" heading="You're all set">
          <s-paragraph>
            All products are ready. Recete can now answer customer questions after delivery.
          </s-paragraph>
          {setupComplete ? (
            <>
              <s-button slot="secondary-actions" onClick={() => navigate('/app/dashboard')}>
                Go to dashboard
              </s-button>
              <s-button slot="secondary-actions" onClick={() => navigate('/app/conversations')}>
                View conversations
              </s-button>
            </>
          ) : null}
        </s-banner>
      ) : null}

      <s-section padding="none" accessibilityLabel="Products">
        {noProducts ? null : (
          <s-grid gap="small-300" padding="base">
            {/* Filter tabs: counts follow the current search. */}
            <s-stack direction="inline" gap="small-200">
              {PRODUCT_TABS.map((tab) => (
                <s-button
                  key={tab}
                  variant={data.tab === tab ? 'secondary' : 'tertiary'}
                  accessibilityLabel={`${PRODUCT_TAB_LABELS[tab]}: ${data.tabCounts[tab]} products`}
                  onClick={() => updateView({ tab })}
                >
                  {`${PRODUCT_TAB_LABELS[tab]} (${data.tabCounts[tab]})`}
                </s-button>
              ))}
            </s-stack>
            <s-search-field
              label="Search products"
              labelAccessibilityVisibility="exclusive"
              autocomplete="off"
              placeholder="Search by product title, handle, or vendor"
              value={searchInput}
              onInput={(event) => setSearchInput(event.currentTarget.value)}
            />
            {selectedIds.length > 0 ? (
              <s-box padding="small" background="subdued" borderRadius="base">
                <s-grid gridTemplateColumns="1fr auto" gap="small-300" alignItems="center">
                  <s-text>{`${selectedIds.length} selected`}</s-text>
                  <s-stack direction="inline" gap="small-200">
                    <s-button
                      disabled={!selectedNeedingGuidance.length || busy || bulkDraftRunning || aiLocked || undefined}
                      loading={isStartingBulkDraft || undefined}
                      accessibilityLabel="Draft instructions with AI for selected products without instructions"
                      onClick={() => submitBulk('bulk-draft', selectedNeedingGuidance)}
                    >
                      {`Draft with AI (${selectedNeedingGuidance.length})`}
                    </s-button>
                    <s-button
                      disabled={busy || bulkDraftRunning || aiLocked || undefined}
                      loading={isBulkPreparing || undefined}
                      onClick={() => submitBulk('bulk-prepare', selectedIds)}
                    >
                      Update AI
                    </s-button>
                    <s-button variant="tertiary" onClick={() => setSelectedIds([])}>
                      Clear
                    </s-button>
                  </s-stack>
                </s-grid>
              </s-box>
            ) : null}
          </s-grid>
        )}

        {noProducts ? (
          <s-grid gap="small-200" padding="large" justifyItems="center">
            <s-heading>Add your products in Shopify first</s-heading>
            <s-paragraph color="subdued">
              Recete writes usage instructions for the products in your Shopify store. Once you add
              some, they show up here.
            </s-paragraph>
            <s-button variant="primary" href="shopify://admin/products/new" target="_top">
              Add a product in Shopify
            </s-button>
          </s-grid>
        ) : data.items.length === 0 ? (
          <s-grid gap="small-200" padding="large" justifyItems="center">
            <s-heading>No products match this view</s-heading>
            <s-paragraph color="subdued">Try a different tab or search term.</s-paragraph>
          </s-grid>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-checkbox
                    accessibilityLabel="Select all products on this page"
                    checked={allOnPageSelected}
                    indeterminate={!allOnPageSelected && someOnPageSelected}
                    onChange={(event) => togglePage(event.currentTarget.checked)}
                  />
                  <s-text>Product</s-text>
                </s-stack>
              </s-table-header>
              <s-table-header listSlot="secondary">Status</s-table-header>
              <s-table-header listSlot="labeled">Instructions</s-table-header>
              <s-table-header listSlot="inline">Action</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.items.map((item) => (
                <s-table-row key={item.id}>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-300" alignItems="center">
                      <s-checkbox
                        accessibilityLabel={`Select ${item.title}`}
                        checked={selectedIds.includes(item.id)}
                        onChange={(event) => toggleRow(item.id, event.currentTarget.checked)}
                      />
                      <s-thumbnail src={item.imageUrl || undefined} alt={item.title} size="small" />
                      <s-stack gap="none">
                        <s-link
                          href={`/app/products/${item.id}`}
                          onClick={(event) => {
                            event.preventDefault();
                            navigate(`/app/products/${item.id}`);
                          }}
                        >
                          {item.title}
                        </s-link>
                        <s-text color="subdued">{item.message}</s-text>
                      </s-stack>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>
                    {updatingIds.has(item.id) ? (
                      <s-badge tone="info">{bulkJobText?.rowBadge}</s-badge>
                    ) : (
                      <s-badge tone={item.statusTone}>{item.statusLabel}</s-badge>
                    )}
                  </s-table-cell>
                  <s-table-cell>
                    {item.hasGuidance ? (
                      <s-badge tone="success">Added</s-badge>
                    ) : draftingIds.has(item.id) ? (
                      <s-badge tone="info">{bulkJobText?.rowBadge}</s-badge>
                    ) : (
                      <s-badge tone="warning">Missing</s-badge>
                    )}
                  </s-table-cell>
                  <s-table-cell>
                    <s-button onClick={() => navigate(`/app/products/${item.id}`)}>
                      {item.nextActionLabel}
                    </s-button>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}

        {data.pageCount > 1 ? (
          <s-grid gridTemplateColumns="1fr auto" gap="small-300" padding="base" alignItems="center">
            <s-text color="subdued">
              {`Page ${data.page} of ${data.pageCount} · ${data.filteredCount} products`}
            </s-text>
            <s-stack direction="inline" gap="small-200">
              <s-button
                icon="chevron-left"
                accessibilityLabel="Previous page"
                disabled={!data.hasPrevious || undefined}
                onClick={() => updateView({ page: data.page - 1 })}
              />
              <s-button
                icon="chevron-right"
                accessibilityLabel="Next page"
                disabled={!data.hasNext || undefined}
                onClick={() => updateView({ page: data.page + 1 })}
              />
            </s-stack>
          </s-grid>
        ) : null}
      </s-section>

      <s-modal id={MANUAL_SOURCE_MODAL_ID} heading="Add manual source">
        <s-stack gap="base">
          <s-banner tone="info">
            <s-paragraph>
              Use this only when a product does not exist in Shopify and still needs response
              content.
            </s-paragraph>
          </s-banner>
          <Form method="post" id="manual-source-form">
            <input type="hidden" name="intent" value="create" />
            <s-stack gap="base">
              <s-text-field
                label="Product name"
                name="name"
                value={manualSourceDraft.name}
                onInput={(event) => {
                  const value = event.currentTarget.value;
                  setManualSourceDraft((current) => ({ ...current, name: value }));
                }}
                autocomplete="off"
                placeholder="Hydrating cleanser"
              />
              <s-text-field
                label="Product URL"
                name="url"
                value={manualSourceDraft.url}
                onInput={(event) => {
                  const value = event.currentTarget.value;
                  setManualSourceDraft((current) => ({ ...current, url: value }));
                }}
                autocomplete="off"
                placeholder="https://example.com/products/hydrating-cleanser"
              />
              <s-text-field
                label="Extra source URL"
                name="enrichmentUrl"
                value={manualSourceDraft.enrichmentUrl}
                onInput={(event) => {
                  const value = event.currentTarget.value;
                  setManualSourceDraft((current) => ({ ...current, enrichmentUrl: value }));
                }}
                autocomplete="off"
                details="Optional second source to add more context right after creation."
                placeholder="https://example.com/blog/how-to-use-product"
              />
            </s-stack>
          </Form>
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={busy}
          disabled={busy}
          onClick={() => {
            const form = document.getElementById('manual-source-form') as HTMLFormElement | null;
            if (form) form.requestSubmit();
          }}
        >
          Create manual source
        </s-button>
        <s-button
          slot="secondary-actions"
          disabled={busy}
          onClick={() => shopify.modal.hide(MANUAL_SOURCE_MODAL_ID)}
        >
          Cancel
        </s-button>
      </s-modal>
    </AppPage>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
