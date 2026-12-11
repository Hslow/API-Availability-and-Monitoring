/** FR9: shown when the latest poll failed but we still display older data. */
interface Props { lastUpdated: Date | null; error: string | null }

export function StaleBanner({ lastUpdated, error }: Props) {
  if (!error) return null;
  return (
    <div className="banner" role="alert">
      <strong>{lastUpdated ? "Showing last known data." : "Cannot reach the backend."}</strong>{" "}
      {lastUpdated && <>Last successful update: {lastUpdated.toLocaleTimeString()}. </>}
      <span className="muted">({error})</span>
    </div>
  );
}
