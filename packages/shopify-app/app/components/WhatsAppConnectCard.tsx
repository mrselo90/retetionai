/**
 * Link the store's own WhatsApp number by QR code, inside the Shopify admin.
 * Talks to the /app/whatsapp resource route: polls its loader while a QR is
 * showing, posts connect / disconnect to its action.
 */

import { useEffect, useRef, useState } from 'react';
import { useFetcher, useOutletContext } from 'react-router';
import { useAppBridge } from '@shopify/app-bridge-react';
import type { WhatsAppConnectionStatus } from '../platform.server';
import type { AppBootstrapContext } from '../routes/app';

type LoaderResult = { ok: true; status: WhatsAppConnectionStatus } | { ok: false; error: string };
type ActionResult =
  | { ok: true; intent: string; status: WhatsAppConnectionStatus }
  | { ok: false; intent: string; error: string };

const POLL_MS = 2000;
// Failed status polls in a row before the QR is hidden as stale and the card
// offers to start over: a code that stopped refreshing can't be scanned.
const POLL_FAILURES_BEFORE_RESTART = 3;
const UNLINK_MODAL_ID = 'whatsapp-unlink-modal';

const ERROR_TEXT: Record<string, string> = {
  qr_timeout: 'The code expired before it was scanned. Start again when your phone is at hand.',
  pair_refused:
    'WhatsApp refused to link a new device. Check that fewer than four devices are linked, wait a few minutes, and try again.',
  number_taken: 'This number is already linked to another store.',
  stream_replaced: 'The session was opened somewhere else. Link again to continue.',
  client_outdated:
    'WhatsApp needs a newer connection version. We have been notified; please try again later.',
  unreachable: 'We lost the connection to WhatsApp. Link again to continue.',
};

function errorText(status: WhatsAppConnectionStatus): string | null {
  if (status.status === 'connected' || status.status === 'qr' || status.status === 'connecting') {
    return null;
  }
  if (status.lastError) {
    return ERROR_TEXT[status.lastError] ?? 'The last connection attempt failed. Try again.';
  }
  if (status.status === 'logged_out') {
    return 'The number was unlinked from the phone. Link it again to continue.';
  }
  return null;
}

export function WhatsAppConnectCard({ initial }: { initial: WhatsAppConnectionStatus | null }) {
  const poller = useFetcher<LoaderResult>();
  const actor = useFetcher<ActionResult>();
  const [status, setStatus] = useState<WhatsAppConnectionStatus | null>(initial);
  const shopify = useAppBridge();
  // The shell's setup progress and WhatsApp banner come from /app/bootstrap;
  // reload it once the number links so they update without a page refresh.
  // Optional: the card may render outside the /app outlet (tests).
  const retryBootstrap = useOutletContext<AppBootstrapContext | undefined>()?.retryBootstrap;
  const retryBootstrapRef = useRef(retryBootstrap);
  useEffect(() => {
    retryBootstrapRef.current = retryBootstrap;
  });
  const pairingRef = useRef(false);
  // Set while the unlink confirmation's request is in flight, so the modal
  // closes only once that request succeeds.
  const unlinkingRef = useRef(false);

  // The page loader revalidates after navigation and focus; take its answer.
  // Poll and connect/disconnect results update it too. Each source is applied
  // during render when it changes, latest change wins.
  const [seenInitial, setSeenInitial] = useState(initial);
  if (initial !== seenInitial) {
    setSeenInitial(initial);
    if (initial) setStatus(initial);
  }
  const [seenPoll, setSeenPoll] = useState(poller.data);
  // Failed polls used to be dropped silently, leaving an old QR on screen.
  const [pollFailures, setPollFailures] = useState(0);
  const [pollError, setPollError] = useState<string | null>(null);
  if (poller.data !== seenPoll) {
    setSeenPoll(poller.data);
    if (poller.data?.ok) {
      setStatus(poller.data.status);
      setPollFailures(0);
      setPollError(null);
    } else if (poller.data) {
      setPollFailures((count) => count + 1);
      setPollError(poller.data.error);
    }
  }
  const [seenAction, setSeenAction] = useState(actor.data);
  if (actor.data !== seenAction) {
    setSeenAction(actor.data);
    if (actor.data?.ok) {
      setStatus(actor.data.status);
      // A fresh connect or disconnect starts the poll count over.
      setPollFailures(0);
      setPollError(null);
    }
  }
  useEffect(() => {
    if (!unlinkingRef.current || actor.state !== 'idle' || !actor.data) return;
    unlinkingRef.current = false;
    // On failure the modal stays open and shows the error so the merchant can retry.
    if (actor.data.ok) void shopify.modal.hide(UNLINK_MODAL_ID);
  }, [actor.state, actor.data, shopify]);

  const pairing = status?.status === 'qr' || status?.status === 'connecting';
  const pollStalled = pairing && pollFailures >= POLL_FAILURES_BEFORE_RESTART;

  // The interval outlives the render that created it, so it reads the fetcher
  // through a ref; the closure's poller.state stayed "idle" forever.
  const pollerRef = useRef(poller);
  useEffect(() => {
    pollerRef.current = poller;
  });
  useEffect(() => {
    if (!pairing) return;
    const timer = window.setInterval(() => {
      if (pollerRef.current.state === 'idle') pollerRef.current.load('/app/whatsapp');
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [pairing]);

  const prevStatusRef = useRef(status?.status);
  useEffect(() => {
    const previous = prevStatusRef.current;
    prevStatusRef.current = status?.status;
    if (status?.status !== 'connected' || previous === 'connected') return;
    // Linked (or relinked) while this card was open: refresh the shell.
    retryBootstrapRef.current?.();
    if (pairingRef.current) {
      pairingRef.current = false;
      // Not "Recete will now message your customers": the plan, products or
      // welcome message may still be missing.
      shopify.toast.show('WhatsApp linked.', { duration: 6000 });
    }
  }, [status?.status, shopify]);

  if (!status) {
    return (
      <s-section>
        <s-paragraph color="subdued">
          We couldn&apos;t load your WhatsApp connection. Refresh the page to try again.
        </s-paragraph>
      </s-section>
    );
  }

  const busy = actor.state !== 'idle';
  const submit = (intent: 'connect' | 'disconnect') => {
    pairingRef.current = intent === 'connect';
    actor.submit({ intent }, { method: 'post', action: '/app/whatsapp' });
  };
  const connected = status.status === 'connected';
  const problem = errorText(status);
  const actionError = actor.data && !actor.data.ok ? actor.data.error : null;
  const unlinkError = actor.data?.intent === 'disconnect' ? actionError : null;

  // Account connection composition: the service, its status, a short
  // description and the one Connect / Disconnect action.
  return (
    <s-section>
      <s-stack gap="base">
        <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
          <s-stack gap="small-300">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-heading>WhatsApp</s-heading>
              {connected ? <s-badge tone="success">Connected</s-badge> : null}
              {status.status === 'qr' ? <s-badge tone="warning">Waiting for scan</s-badge> : null}
              {status.status === 'connecting' && status.phone ? (
                <s-badge tone="warning">Reconnecting</s-badge>
              ) : null}
              {!status.available ? <s-badge>Not available yet</s-badge> : null}
            </s-stack>
            <s-paragraph color="subdued">
              {connected
                ? `Messages go from ${status.phone ?? 'your linked number'}.`
                : status.available
                  ? "Link your store's own WhatsApp number by scanning a QR code, the way you link WhatsApp Web. Customers get messages from the number they already know."
                  : 'Linking a WhatsApp number is not available yet. Until then Recete cannot send WhatsApp messages.'}
            </s-paragraph>
          </s-stack>
          {connected ? (
            <s-button commandFor={UNLINK_MODAL_ID} command="--show" loading={busy || undefined}>
              Unlink
            </s-button>
          ) : pairing ? (
            <s-button
              variant="tertiary"
              onClick={() => submit('disconnect')}
              loading={busy || undefined}
            >
              Cancel
            </s-button>
          ) : status.available ? (
            <s-button
              variant="primary"
              onClick={() => submit('connect')}
              loading={busy || undefined}
            >
              Link WhatsApp
            </s-button>
          ) : null}
        </s-grid>

        {actionError ? <s-banner tone="critical">{actionError}</s-banner> : null}
        {problem ? <s-banner tone="warning">{problem}</s-banner> : null}
        {pairing && pollError ? (
          <s-banner
            tone={pollStalled ? 'critical' : 'warning'}
            heading={pollStalled ? 'The code stopped refreshing' : "Couldn't refresh the code"}
          >
            <s-paragraph>
              {pollStalled
                ? `${pollError} Start again to get a new code.`
                : `${pollError} Trying again…`}
            </s-paragraph>
            {pollStalled ? (
              <s-button
                slot="secondary-actions"
                loading={busy || undefined}
                onClick={() => submit('connect')}
              >
                Start again
              </s-button>
            ) : null}
          </s-banner>
        ) : null}

        {pairing && !pollStalled ? (
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-box
              background="base"
              borderRadius="base"
              border="base"
              padding="small"
              minInlineSize="224px"
              minBlockSize="224px"
            >
              {status.qr ? (
                <s-box inlineSize="208px" blockSize="208px">
                  <s-image src={status.qr} alt="WhatsApp link QR code" aspectRatio="1/1" />
                </s-box>
              ) : (
                <s-grid
                  justifyItems="center"
                  alignItems="center"
                  inlineSize="208px"
                  blockSize="208px"
                >
                  <s-paragraph color="subdued">Starting the connection…</s-paragraph>
                </s-grid>
              )}
            </s-box>
            <s-stack gap="small-300">
              <s-text type="strong">Scan with the phone that has this number</s-text>
              <s-paragraph color="subdued">
                Open WhatsApp → Settings → Linked devices → Link a device, then point the camera at
                this code. It refreshes on its own.
              </s-paragraph>
            </s-stack>
          </s-stack>
        ) : null}

        {!connected && status.available ? (
          <s-paragraph color="subdued">
            <s-text type="strong">Before you link:</s-text> this links your number as a device, like
            WhatsApp Web. It is not WhatsApp&apos;s official Business API, and WhatsApp can restrict
            numbers that send automated messages. Use a number that belongs to your store, not a
            personal one. Recete paces messages, caps how many first messages a new link sends per
            day, and only messages customers who opted in.
          </s-paragraph>
        ) : null}
      </s-stack>
      <s-modal id={UNLINK_MODAL_ID} heading="Unlink this WhatsApp number?">
        <s-stack gap="small">
          <s-paragraph>
            Recete will stop sending and receiving WhatsApp messages for your store. You can link a
            number again at any time.
          </s-paragraph>
          {unlinkError ? <s-banner tone="critical">{unlinkError}</s-banner> : null}
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          tone="critical"
          loading={busy || undefined}
          onClick={() => {
            if (busy) return;
            unlinkingRef.current = true;
            submit('disconnect');
          }}
        >
          Unlink
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor={UNLINK_MODAL_ID}
          command="--hide"
          disabled={busy || undefined}
        >
          Keep linked
        </s-button>
      </s-modal>
    </s-section>
  );
}
