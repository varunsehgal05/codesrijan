import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { PageLoadingScreen } from "./components/layout/PageLoadingScreen";

export const getRouter = () => {
  const queryClient = new QueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    defaultPendingComponent: PageLoadingScreen,
    defaultPendingMs: 300,
    defaultPendingMinMs: 400,
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
