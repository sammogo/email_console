/** Shows that something is loading, or offers to try again after a failure. */
export function Waiting({ failed, retry }: { failed: boolean; retry: () => void }) {
  if (!failed) return <p role="status">Loading…</p>;
  return (
    <>
      <p role="alert">
        The Email Console could not be reached. Check your internet connection and try again.
      </p>
      <button type="button" onClick={retry}>
        Try again
      </button>
    </>
  );
}
