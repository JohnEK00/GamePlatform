import { isApiError } from "../api/client";
import { NotFoundPage } from "../pages/NotFoundPage";
import { ErrorState, Spinner } from "./common";

/**
 * F034: a whole-page load failure. A 404 shows the not-found page for `what` ("game", "player", "post", ...);
 * anything else shows the error state (h2, directly under the page) with Try again.
 */
export function PageError({ error, onRetry, what, className }: { error: unknown; onRetry?: () => void; what?: string; className?: string }) {
  if (isApiError(error) && error.status === 404) return <NotFoundPage what={what} />;
  return (
    <div className={"pf-container pf-page" + (className ? " " + className : "")}>
      <ErrorState error={error} onRetry={onRetry} headingLevel={2} />
    </div>
  );
}

/** F034: a centred page-level spinner. */
export function PageLoading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="pf-center pf-pad" aria-busy="true">
      <Spinner size={28} label={label} />
    </div>
  );
}
