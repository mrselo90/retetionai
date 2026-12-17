import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useFetcher, useNavigate } from 'react-router';

import { SectionCard } from './shell-ui';
import {
  PREVIEW_PRODUCT_COUNT,
  PREVIEW_QUESTION_MAX,
  type PreviewActionResult,
} from '../lib/preview';
import type { PreviewState } from '../platform.server';
import { STARTING_PRICE } from '../lib/planTiers';
import { useActionToast } from '../lib/appBridge';

type LoadResult = { ok: true; preview: PreviewState } | { ok: false; error: string };

function fieldValue(event: Event) {
  return (event.currentTarget as HTMLInputElement).value;
}

/** A line with **bold** parts, as the WhatsApp message marks product names. */
function FormattedLine({ line }: { line: string }) {
  const parts = line.split(/\*\*(.+?)\*\*/g);
  return (
    <s-paragraph>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <s-text key={i} type="strong">
            {part}
          </s-text>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        )
      )}
    </s-paragraph>
  );
}

/**
 * One WhatsApp-style message: Recete's on the left, the customer's on the
 * right. The label says who sent it, so the layout is not the only cue.
 */
export function MessageBubble({
  from,
  label,
  text,
}: {
  from: 'recete' | 'customer';
  label: string;
  text: string;
}) {
  const lines = text.split('\n').filter((line) => line.trim());
  return (
    <s-grid gridTemplateColumns={from === 'customer' ? '1fr 4fr' : '4fr 1fr'}>
      {from === 'customer' ? <s-box /> : null}
      <s-box
        padding="small"
        borderRadius="base"
        border={from === 'customer' ? 'base' : 'none'}
        background={from === 'customer' ? 'base' : 'subdued'}
      >
        <s-stack gap="small-300">
          <s-text color="subdued">{label}</s-text>
          {lines.map((line, i) => (
            <FormattedLine key={i} line={line} />
          ))}
        </s-stack>
      </s-box>
    </s-grid>
  );
}

function previewUsageTotal(state: PreviewState): number {
  return (state.usage.draftsUsed ?? 0) + (state.usage.questionsUsed ?? 0) + (state.testMessages?.sentToday ?? 0);
}

/** The most recent of several preview snapshots (see PreviewCard). */
export function newestPreview(candidates: Array<PreviewState | null | undefined>): PreviewState | null {
  let best: PreviewState | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!best || previewUsageTotal(candidate) > previewUsageTotal(best)) best = candidate;
  }
  return best;
}

/**
 * Before a plan: the message Recete would send for a few of the store's own
 * products, and answers to questions the merchant asks like a customer. The
 * API meters both (3 products, 5 questions, lifetime).
 */
export function PreviewCard({ fallback }: { fallback: ReactNode }) {
  const navigate = useNavigate();
  const loader = useFetcher<LoadResult>();
  const generator = useFetcher<PreviewActionResult>();
  const asker = useFetcher<PreviewActionResult>();
  const autoStarted = useRef(false);
  const [selectedId, setSelectedId] = useState('');
  const [question, setQuestion] = useState('');
  const [exchanges, setExchanges] = useState<
    Array<{ productId: string; question: string; answer: string }>
  >([]);

  useEffect(() => {
    if (loader.state === 'idle' && !loader.data) loader.load('/app/preview');
    // Once, on mount.
  }, []);

  // The newest preview state of the load and the two actions. Each action
  // spends allowance, so the snapshot with the most usage is the newest; on a
  // tie the first listed (the load) is used. A refunded failure can make an
  // older snapshot look newest, which at worst shows one count too many.
  const loaded = loader.data && loader.data.ok ? loader.data.preview : null;
  const preview: PreviewState | null = newestPreview([
    loaded,
    generator.data?.preview ?? null,
    asker.data?.preview ?? null,
  ]);

  const generating = generator.state !== 'idle';
  const drafts = preview?.drafts ?? [];
  const canDraftMore = Boolean(
    preview && preview.usage.draftsLeft > 0 && drafts.length < PREVIEW_PRODUCT_COUNT
  );

  // A store opening the app sees its own products without a click; once only,
  // and only before anything was drafted, so a reload never spends twice.
  useEffect(() => {
    if (autoStarted.current || !loaded) return;
    if (
      loaded.drafts.length === 0 &&
      loaded.usage.draftsUsed === 0 &&
      loaded.usage.draftsLeft > 0
    ) {
      autoStarted.current = true;
      generator.submit({ intent: 'previewGenerate' }, { method: 'post', action: '/app/preview' });
    }
  }, [loaded]);

  const selected = drafts.find((d) => d.productId === selectedId) ?? drafts[0] ?? null;

  // Keep the exchange shown once the answer arrives. Recorded while rendering
  // when the result changes (React's "adjust state on a prop change" pattern),
  // not in an effect, which would render twice.
  const askResult = asker.data;
  const [recordedAnswer, setRecordedAnswer] = useState<unknown>(null);
  if (askResult && askResult !== recordedAnswer) {
    setRecordedAnswer(askResult);
    if (askResult.ok && askResult.answer && askResult.question && askResult.productId) {
      setExchanges((list) => [
        ...list,
        {
          productId: askResult.productId!,
          question: askResult.question!,
          answer: askResult.answer!,
        },
      ]);
      setQuestion('');
    }
  }

  useActionToast(
    generator.data?.ok && (generator.data.preview?.drafts.length ?? 0) > 0
      ? 'Saved to your Products page. You can edit them there.'
      : null,
    generator.data
  );

  const loadError = loader.data && !loader.data.ok ? loader.data.error : null;
  const generateError = generator.data && !generator.data.ok ? generator.data : null;
  const askError = asker.data && !asker.data.ok ? asker.data : null;
  const asking = asker.state !== 'idle';
  const questionsLeft = preview?.usage.questionsLeft ?? 0;
  const limitReached = Boolean(
    (askError && 'limitReached' in askError && askError.limitReached) ||
    (preview && questionsLeft === 0)
  );
  const pickPlan = (
    <s-button variant="primary" onClick={() => navigate('/app/billing')}>
      Pick a plan
    </s-button>
  );

  // Nothing to show yet: the store has no products, or the preview could not load.
  if (loadError || (preview && drafts.length === 0 && !generating && !canDraftMore)) {
    return <>{fallback}</>;
  }

  return (
    <>
      <SectionCard
        title="See what your customers will get"
        subtitle="Recete wrote these from your own product descriptions. This is the WhatsApp message a buyer gets after delivery."
        badge={<s-badge tone="info">Preview</s-badge>}
      >
        {!preview || (generating && drafts.length === 0) ? (
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-spinner size="base" accessibilityLabel="Writing the preview" />
            <s-paragraph color="subdued">
              {preview
                ? `Writing messages for up to ${PREVIEW_PRODUCT_COUNT} of your products. This takes a few seconds.`
                : 'Loading the preview…'}
            </s-paragraph>
          </s-stack>
        ) : null}

        {generateError ? (
          <s-banner
            tone={
              'limitReached' in generateError && generateError.limitReached ? 'info' : 'critical'
            }
          >
            <s-paragraph>{generateError.error}</s-paragraph>
          </s-banner>
        ) : null}

        {preview && drafts.length === 0 && !generating && canDraftMore ? (
          <s-stack direction="inline">
            <s-button
              variant="primary"
              onClick={() =>
                generator.submit(
                  { intent: 'previewGenerate' },
                  { method: 'post', action: '/app/preview' }
                )
              }
            >
              Write the preview
            </s-button>
          </s-stack>
        ) : null}

        {selected ? (
          <s-stack gap="base">
            {drafts.length > 1 ? (
              <s-select
                label="Product"
                value={selected.productId}
                onChange={(event) => setSelectedId(fieldValue(event))}
              >
                {drafts.map((d) => (
                  <s-option key={d.productId} value={d.productId}>
                    {d.name}
                  </s-option>
                ))}
              </s-select>
            ) : null}

            <s-stack gap="small-200">
              <MessageBubble
                from="recete"
                label={`Recete · after delivery of ${selected.name}`}
                text={selected.message}
              />
              {exchanges
                .filter((x) => x.productId === selected.productId)
                .map((x, i) => (
                  <Fragment key={i}>
                    <MessageBubble from="customer" label="You, as a customer" text={x.question} />
                    <MessageBubble from="recete" label="Recete" text={x.answer} />
                  </Fragment>
                ))}
            </s-stack>

            {/* Ask like a customer. */}
            <s-stack gap="small-200">
              <s-heading>Ask a question like a customer</s-heading>
              {limitReached ? (
                <s-banner tone="info" heading="You have used the preview questions">
                  <s-stack gap="small-200">
                    <s-paragraph>Pick a plan to keep going.</s-paragraph>
                    <s-stack direction="inline">{pickPlan}</s-stack>
                  </s-stack>
                </s-banner>
              ) : (
                <asker.Form method="post" action="/app/preview">
                  <s-stack gap="small-200">
                    <input type="hidden" name="intent" value="previewAsk" />
                    <input type="hidden" name="product_id" value={selected.productId} />
                    <s-text-field
                      label={`Question about ${selected.name}`}
                      name="question"
                      value={question}
                      maxLength={PREVIEW_QUESTION_MAX}
                      onInput={(event) => setQuestion(fieldValue(event))}
                      placeholder="How often should I use it?"
                      details={`Answered from the instructions above. ${questionsLeft} of ${preview?.usage.questionsLimit ?? 5} preview questions left.`}
                      autocomplete="off"
                    />
                    {askError && !('limitReached' in askError && askError.limitReached) ? (
                      <s-banner tone="critical">
                        <s-paragraph>{askError.error}</s-paragraph>
                      </s-banner>
                    ) : null}
                    <s-stack direction="inline">
                      <s-button
                        type="submit"
                        icon="chat"
                        loading={asking}
                        disabled={!question.trim()}
                      >
                        Ask
                      </s-button>
                    </s-stack>
                  </s-stack>
                </asker.Form>
              )}
            </s-stack>

            {preview?.welcome && drafts.length > 1 ? (
              <s-stack gap="small-200">
                <s-heading>If a customer orders all of them</s-heading>
                <MessageBubble
                  from="recete"
                  label="Recete · after delivery"
                  text={preview.welcome}
                />
              </s-stack>
            ) : null}

            <s-paragraph color="subdued">
              {`These instructions are saved to your Products page, where you can edit them. Nothing is sent to customers until you pick a plan (from ${STARTING_PRICE}) and link your WhatsApp number.`}
            </s-paragraph>
            <s-stack direction="inline">{pickPlan}</s-stack>
          </s-stack>
        ) : null}
      </SectionCard>
      {/* Nothing drafted (no usable products, or the model failed): the example. */}
      {generateError && drafts.length === 0 ? fallback : null}
    </>
  );
}

/**
 * After WhatsApp is linked: the welcome message for one product, sent to the
 * store's own number, so the merchant sees it on their phone. 3 a day.
 */
export function OwnerTestMessage({ productId }: { productId?: string | null }) {
  const fetcher = useFetcher<PreviewActionResult>();
  const busy = fetcher.state !== 'idle';
  const result = fetcher.data?.intent === 'sendOwnerTest' ? fetcher.data : null;
  useActionToast(
    result?.ok
      ? `Test message sent to your linked WhatsApp number${result.productName ? ` for ${result.productName}` : ''}. Open your "message yourself" chat to see it.`
      : null,
    result,
    { duration: 6000 }
  );

  return (
    <s-stack gap="small-200">
      <s-paragraph color="subdued">
        Sends the message a customer gets after delivery to your own linked WhatsApp number, so you
        can see it on your phone. It lands in your chat with yourself, where replies are not
        answered. Up to 3 a day.
      </s-paragraph>
      {result && !result.ok ? (
        <s-banner tone="critical">
          <s-paragraph>{result.error}</s-paragraph>
        </s-banner>
      ) : null}
      <fetcher.Form method="post" action="/app/preview">
        <input type="hidden" name="intent" value="sendOwnerTest" />
        <input type="hidden" name="product_id" value={productId || ''} />
        <s-stack direction="inline">
          <s-button type="submit" variant="primary" icon="chat" loading={busy}>
            Send me a test message
          </s-button>
        </s-stack>
      </fetcher.Form>
    </s-stack>
  );
}
