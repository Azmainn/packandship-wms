/**
 * Retry on an error page: loads the page again. Next's `reset` only re-renders the
 * client tree, so a failed server render (the layout's `/me`) would never be fetched
 * again.
 */
export function reloadPage() {
  window.location.reload();
}
