"use client";

export default function InningsSummaryBanner({ summaries, onDismiss }) {
  if (!Array.isArray(summaries) || summaries.length === 0) {
    return null;
  }

  const latest = summaries[0];

  return (
    <section
      className="card"
      aria-label="AI Grounded Innings Summary"
      style={{
        marginBottom: "1rem",
        borderColor: "var(--emerald-border)",
        background:
          "radial-gradient(circle at 95% 10%, rgba(16, 185, 129, 0.16), transparent 50%), var(--bg-card)",
      }}
    >
      <div className="card-header" style={{ marginBottom: "0.55rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
          <span className="badge badge-live">Innings {latest.innings} Wrap</span>
          <h2 className="card-title">
            {latest.batting_team} {latest.total_runs}/{latest.wickets} ({latest.overs} ov)
          </h2>
        </div>
        {onDismiss && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onDismiss}
            aria-label="Dismiss innings summary"
          >
            Dismiss
          </button>
        )}
      </div>

      <ul style={{ margin: 0, paddingLeft: "1.2rem", color: "var(--text-secondary)", fontSize: "0.88rem" }}>
        {(latest.highlights || []).map((line, idx) => (
          <li key={idx} style={{ marginBottom: "0.25rem" }}>
            {line}
          </li>
        ))}
      </ul>
    </section>
  );
}
