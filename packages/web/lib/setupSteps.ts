/**
 * The web dashboard's three setup steps, computed from /api/merchants/me/stats.
 *
 * Shared by the Dashboard home (the Getting Started card) and the sidebar's
 * "next step" card, so both always agree on what is done and where to go next.
 * Titles and descriptions live in messages under Dashboard.home.setup.steps.
 */

export type SetupStepId = 'connectShopify' | 'addProduct' | 'linkWhatsApp';

export type SetupStats = {
  kpis?: { totalProducts?: number };
  whatsappConnected?: boolean;
  alerts?: Array<{ type: string }>;
};

export type SetupStep = {
  id: SetupStepId;
  completed: boolean;
  actionUrl: '/dashboard/integrations' | '/dashboard/products' | '/dashboard/settings';
};

export function computeSetupSteps(stats: SetupStats): SetupStep[] {
  const alerts = stats.alerts ?? [];
  const hasIntegrationIssue = alerts.some(
    (a) => a.type === 'no_integration' || a.type === 'integration_error'
  );
  const hasProducts = (stats.kpis?.totalProducts ?? 0) > 0;

  return [
    { id: 'connectShopify', completed: !hasIntegrationIssue, actionUrl: '/dashboard/integrations' },
    { id: 'addProduct', completed: hasProducts, actionUrl: '/dashboard/products' },
    {
      id: 'linkWhatsApp',
      // The linked number itself: old conversations do not mean one is linked now.
      completed: stats.whatsappConnected === true,
      actionUrl: '/dashboard/integrations',
    },
  ];
}
