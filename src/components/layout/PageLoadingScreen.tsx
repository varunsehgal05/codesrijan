export function PageLoadingScreen() {
  return (
    <main
      className="flex min-h-[65vh] flex-col items-center justify-center bg-background px-6 py-16 text-center"
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-testid="page-loading-screen"
    >
      <span
        className="mb-5 inline-flex h-14 w-14 animate-spin items-center justify-center rounded-full border-4 border-ink-black border-t-electric-blue"
        aria-hidden="true"
      />
      <h1 className="font-display-md text-xl font-bold uppercase tracking-wide text-ink-black">
        Loading CodeSrijan
      </h1>
      <p className="mt-2 max-w-sm font-body-md text-zinc-600">
        Preparing this page. A slow connection may take a little longer.
      </p>
    </main>
  );
}
