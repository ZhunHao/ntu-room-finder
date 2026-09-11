import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type {
  BuildingSummary,
  VenueDirectoryResponse,
  VenueType,
} from "../../contracts/api";
import { getBuildings, getVenues } from "../api/client";
import { CoverageNotice } from "../components/CoverageNotice";
import "../styles/venue.css";
export function RoomDirectoryPage() {
  const [params, setParams] = useSearchParams();
  const key = params.toString();
  const [retry, setRetry] = useState(0);
  const [buildings, setBuildings] = useState<BuildingSummary[]>([]);
  const [buildingsFailed, setBuildingsFailed] = useState(false);
  const [result, setResult] = useState<{
    key: string;
    data?: VenueDirectoryResponse;
    error?: unknown;
  }>();
  const requestKey = `${key}|${retry}`;
  const rawPage = Number(params.get("page") ?? 1);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  useEffect(() => {
    const controller = new AbortController();
    getBuildings(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setBuildings(data.buildings.filter((b) => b.name.trim()));
      })
      .catch(() => {
        if (!controller.signal.aborted) setBuildingsFailed(true);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const p = new URLSearchParams(key);
    getVenues(
      {
        q: p.get("q") || undefined,
        building: p.get("building") || undefined,
        type: (p.get("type") || undefined) as VenueType | undefined,
        page,
        pageSize: 24,
      },
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, error });
      });
    return () => controller.abort();
  }, [key, page, requestKey]);
  const current = result?.key === requestKey ? result : undefined;
  const data = current?.data;
  function change(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    if (name !== "page") next.delete("page");
    setParams(next);
  }
  return (
    <section className="room-directory">
      <h1>Room directory</h1>
      <p>
        Browse rooms mapped to the class timetable. Open a room to view its
        weekly schedule.
      </p>
      <CoverageNotice meta={data?.meta} />
      <div className="directory-filters">
        <label>
          Search rooms
          <input
            type="search"
            value={params.get("q") ?? ""}
            onChange={(e) => change("q", e.target.value)}
            placeholder="Room code or name"
          />
        </label>
        <label>
          Building
          <select
            value={params.get("building") ?? ""}
            onChange={(e) => change("building", e.target.value)}
          >
            <option value="">All buildings</option>
            {buildings.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Room type
          <select
            value={params.get("type") ?? ""}
            onChange={(e) => change("type", e.target.value)}
          >
            <option value="">All room types</option>
            <option value="lecture_theatre">Lecture theatre</option>
            <option value="seminar_room">Seminar room</option>
            <option value="tutorial_room">Tutorial room</option>
          </select>
        </label>
      </div>
      {buildingsFailed && <p>Building filters unavailable.</p>}
      {!current ? (
        <p role="status">Loading room directory…</p>
      ) : current.error ? (
        <div role="alert">
          <p>Unable to load the room directory.</p>
          <button type="button" onClick={() => setRetry((x) => x + 1)}>
            Try again
          </button>
        </div>
      ) : (
        <>
          <p className="room-metadata">
            {data?.pagination.total ?? 0} mapped rooms
          </p>
          <div className="directory-grid">
            {data?.venues.map((venue) => (
              <article className="directory-card" key={venue.venueId}>
                <h2 className="venue-codes">
                  <Link to={`/rooms/${encodeURIComponent(venue.venueId)}`}>
                    {[...venue.timetableCodes].sort().join(" · ")}
                  </Link>
                </h2>
                <p>{venue.title}</p>
                <p className="room-metadata">
                  {venue.buildingName || "Building unknown"} ·{" "}
                  {venue.floorName || "Floor unknown"}
                </p>
                <span>View weekly timetable →</span>
              </article>
            ))}
          </div>
          {data?.venues.length === 0 && (
            <p>No matching rooms. Try another search or filter.</p>
          )}
          <nav className="directory-pagination" aria-label="Directory pages">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => change("page", String(page - 1))}
            >
              Previous page
            </button>
            <span className="room-metadata">
              Page {page} of{" "}
              {Math.max(
                1,
                Math.ceil(
                  (data?.pagination.total ?? 0) /
                    (data?.pagination.pageSize ?? 24),
                ),
              )}
            </span>
            <button
              type="button"
              disabled={
                page * (data?.pagination.pageSize ?? 24) >=
                (data?.pagination.total ?? 0)
              }
              onClick={() => change("page", String(page + 1))}
            >
              Next page
            </button>
          </nav>
        </>
      )}
    </section>
  );
}
