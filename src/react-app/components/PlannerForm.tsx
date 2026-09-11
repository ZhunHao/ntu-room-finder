import { type ReactNode } from "react";
import type { FinderQuery } from "../state/finderQuery";

export function validFinderQuery(query: FinderQuery) {
  if (
    !Number.isSafeInteger(query.duration) ||
    query.duration <= 0 ||
    query.duration > 1440 ||
    query.duration % 10 !== 0
  )
    return false;
  if (query.mode === "now") return true;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(query.date) ||
    !/^([01]\d|2[0-3]):[0-5]0$/.test(query.start)
  )
    return false;
  const date = new Date(query.date + "T00:00:00Z");
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== query.date
  )
    return false;
  const [hour, minute] = query.start.split(":").map(Number);
  return hour * 60 + minute + query.duration <= 1440;
}
export function PlannerForm({
  query,
  onChange,
  children,
}: {
  query: FinderQuery;
  onChange: (q: FinderQuery) => void;
  children: ReactNode;
}) {
  const mode = query.mode;
  const date = query.mode === "plan" ? query.date : "";
  const start = query.mode === "plan" ? query.start : "";
  const duration = Number.isFinite(query.duration)
    ? String(query.duration)
    : "";
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        const next: FinderQuery =
          mode === "now"
            ? { ...query, mode, duration: Number(duration) }
            : { ...query, mode, date, start, duration: Number(duration) };
        if (!validFinderQuery(next)) {
          return;
        }
        onChange(next);
      }}
    >
      <div className="mode-switch">
        <button
          type="button"
          aria-pressed={mode === "now"}
          onClick={() => {
            onChange({ ...query, mode: "now" });
          }}
        >
          right now
        </button>
        <button
          type="button"
          aria-pressed={mode === "plan"}
          onClick={() => onChange({ ...query, mode: "plan", date, start })}
        >
          plan ahead
        </button>
      </div>
      <div className="plan-fields">
        {mode === "plan" && (
          <>
            <label>
              Date
              <input
                required
                type="date"
                value={date}
                onChange={(e) =>
                  onChange({
                    ...query,
                    mode: "plan",
                    date: e.target.value,
                    start,
                  })
                }
              />
            </label>
            <label>
              Start time
              <input
                required
                type="time"
                step="600"
                value={start}
                onChange={(e) =>
                  onChange({
                    ...query,
                    mode: "plan",
                    date,
                    start: e.target.value,
                  })
                }
              />
            </label>
          </>
        )}
        <label>
          Duration (minutes)
          <input
            required
            type="number"
            min="10"
            max="1440"
            step="10"
            value={duration}
            onChange={(e) =>
              onChange({
                ...query,
                duration: e.target.value === "" ? NaN : Number(e.target.value),
              })
            }
          />
        </label>
      </div>
      {children}
      <button className="find-button" type="submit">
        Find the gaps
      </button>
    </form>
  );
}
