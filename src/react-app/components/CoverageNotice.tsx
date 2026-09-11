import type { ApiMeta } from "../../contracts/api";
export function CoverageNotice({ meta }: { meta?: ApiMeta }) {
  return (
    <aside className="coverage-notice">
      <strong>Class timetable only · Access not guaranteed</strong>
      <span>
        Source updated:{" "}
        {meta ? (
          <time dateTime={meta.sourceTimestamp}>
            {new Intl.DateTimeFormat("en-SG", {
              timeZone: "Asia/Singapore",
              dateStyle: "medium",
              timeStyle: "short",
            }).format(new Date(meta.sourceTimestamp))}{" "}
            SGT
          </time>
        ) : (
          "unavailable"
        )}
      </span>
    </aside>
  );
}
