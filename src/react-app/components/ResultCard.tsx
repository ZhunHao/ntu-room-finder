import { Link } from "react-router-dom";
import type { AvailableVenue } from "../../contracts/api";
export function localFinderPath(value: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (
      /^[/?]/.test(value) &&
      (value === "/" || value.startsWith("/?")) &&
      !/[\\\r\n]/.test(decoded) &&
      !decoded.startsWith("//")
    )
      return value;
  } catch {}
  return "/";
}
export function ResultCard({
  venue,
  from,
  distance,
}: {
  venue: AvailableVenue;
  from: string;
  distance?: number;
}) {
  const next = venue.nextBookingMinute;
  return (
    <article className="result-card">
      <h3>
        <Link
          to={`/rooms/${encodeURIComponent(venue.venueId)}?from=${encodeURIComponent(localFinderPath(from))}`}
        >
          {venue.title}
        </Link>
      </h3>
      <p className="venue-codes">
        {[...venue.timetableCodes].sort().join(" · ")}
      </p>
      <p>
        {venue.buildingName || "Building unknown"} ·{" "}
        {venue.floorName || "Floor unknown"}
      </p>
      {distance !== undefined && <p>{Math.round(distance)} m approx.</p>}
      <strong className="result-status">
        {next === null
          ? "No later class found today"
          : `No class scheduled until ${String(Math.floor(next / 60)).padStart(2, "0")}:${String(next % 60).padStart(2, "0")}`}
      </strong>
    </article>
  );
}
