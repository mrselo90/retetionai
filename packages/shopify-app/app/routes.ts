import { flatRoutes } from "@react-router/fs-routes";

// Test files must never become routes: a *.test.ts under app/routes was bundled
// into the server build and its vi.mock() crashed the app on start (2026-12-17).
export default flatRoutes({ ignoredRouteFiles: ["**/*.test.*", "**/*.spec.*"] });
