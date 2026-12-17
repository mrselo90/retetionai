/**
 * Banner copy for a store whose WhatsApp line is not connected, by cause.
 * Kept out of app/routes: every file there is a route, so a helper's test file
 * beside it was bundled into the server build.
 */
export type WhatsAppBannerState = {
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
