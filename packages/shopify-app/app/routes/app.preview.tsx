import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';

import { authenticateEmbeddedAdmin } from '../lib/embeddedAuth.server';
import {
  answerPreviewQuestion,
  generatePreview,
  loadPreview,
  sendTestMessageToOwner,
} from '../lib/preview.server';
import { extractPlatformErrorMessage } from '../platform.server';

/**
 * The home page's preview card and test message (lib/preview.server.ts).
 * A resource route: the home page loads and posts to it with fetchers.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticateEmbeddedAdmin(request);
  try {
    return { ok: true, preview: await loadPreview(request) };
  } catch (error) {
    return {
      ok: false,
      error: await extractPlatformErrorMessage(error, 'Could not load the preview.'),
    };
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticateEmbeddedAdmin(request);
  const formData = await request.formData();
  const intent = String(formData.get('intent') || '');

  switch (intent) {
    case 'previewGenerate':
      return generatePreview(request, session.shop);
    case 'previewAsk':
      return answerPreviewQuestion(
        request,
        String(formData.get('product_id') || ''),
        String(formData.get('question') || '')
      );
    case 'sendOwnerTest':
      return sendTestMessageToOwner(request, String(formData.get('product_id') || '') || null);
    default:
      return Response.json({ ok: false, intent, error: 'Unknown intent' }, { status: 400 });
  }
};
