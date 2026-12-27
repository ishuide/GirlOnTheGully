"use client";

import { useAuth } from "./AuthContext";

export default function LeaderboardPanel({ leaderboard, loading }) {
  const { user } = useAuth();
  const rows = Array.isArray(leaderboard) ? leaderboard : [];

  return (
    <section className="card" aria-label="Match Prediction Leaderboard">
      <div className="card-header">
        <h2 className="card-title">Gully Champions</h2>
        <span className="badge badge-amber">{rows.length} Fans</span>
      </div>

      {loading ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
          <div className="skeleton" style={{ height: "2.3rem" }} />
          <div className="skeleton" style={{ height: "2.3rem" }} />
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-state">
          No predictions scored yet — lock a pick on the next open over to top the dugout!
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="lb-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Fan</th>
                <th scope="col">Exact (10)</th>
                <th scope="col">Adj (3)</th>
                <th scope="col" style={{ textAlign: "right" }}>
                  Pts
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((entry) => {
                const isMe = user?.id && entry.user_id === user.id;
                return (
                  <tr key={entry.user_id} className={isMe ? "lb-row-me" : ""}>
                    <td className="mono" style={{ fontWeight: 700 }}>
                      {entry.rank === 1
                        ? "🥇 1"
                        : entry.rank === 2
                        ? "🥈 2"
                        : entry.rank === 3
                        ? "🥉 3"
                        : entry.rank}
                    </td>
                    <td>
                      <span style={{ fontWeight: 600 }}>{entry.name}</span>
                      {isMe && (
                        <span
                          className="badge badge-amber"
                          style={{ marginLeft: "0.4rem", padding: "0.05rem 0.4rem", fontSize: "0.62rem" }}
                        >
                          YOU
                        </span>
                      )}
                    </td>
                    <td className="mono">{entry.exact_hits}</td>
                    <td className="mono">{entry.adjacent_hits}</td>
                    <td
                      className="tabular-nums"
                      style={{
                        textAlign: "right",
                        fontWeight: 700,
                        color: "var(--forest)",
                      }}
                    >
                      {entry.total_points}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
