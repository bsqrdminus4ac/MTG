import type { LogEntry } from "../useGame";

export function RecentEvents({ log }: { readonly log: readonly LogEntry[] }) {
  let latestAnswerIndex = -1;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i]?.kind === "answer") {
      latestAnswerIndex = i;
      break;
    }
  }
  const events = latestAnswerIndex < 0 ? [] : log.slice(latestAnswerIndex + 1).filter((entry) => entry.kind === "event");

  return (
    events.length > 0 &&
    <section className="panel" aria-label="Events since last decision">
      <h2>New Events</h2>
      
        <ol className="log">
          {events.map((entry) => (
            <li key={entry.n} className="log-event">
              <span className="n">{entry.n}</span>
              <span>{entry.text}</span>
            </li>
          ))}
        </ol>
    </section>
  );
}
