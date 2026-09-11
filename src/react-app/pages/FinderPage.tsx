import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import type {
  AvailableVenuesResponse,
  BuildingSummary,
  StatusResponse,
} from "../../contracts/api";
import { getAvailableVenues, getBuildings, getStatus } from "../api/client";
import { parseFinderQuery, serializeFinderQuery } from "../state/finderQuery";
import { CoverageNotice } from "../components/CoverageNotice";
import { FilterChips } from "../components/FilterChips";
import { PlannerForm, validFinderQuery } from "../components/PlannerForm";
import { ResultCard } from "../components/ResultCard";
import { EmptyState } from "../components/EmptyState";
import { ErrorState, invalidSearch } from "../components/ErrorState";
import { useApproximateLocation } from "../hooks/useApproximateLocation";
import { haversineMetres, sortVenues } from "../state/sortVenues";
import "../styles/finder.css";
export function FinderPage({
  finderPath,
  detail,
  onQueryChange,
}: {
  finderPath?: string;
  detail?: ReactNode;
  onQueryChange?: (params: URLSearchParams) => void;
} = {}) {
  const [routeParams, setRouteParams] = useSearchParams();
  const params = finderPath
    ? new URLSearchParams(finderPath.split("?")[1] ?? "")
    : routeParams;
  const setParams = onQueryChange ?? setRouteParams;
  const location = useLocation();
  const key = params.toString();
  const query = parseFinderQuery(params);
  const valid =
    validFinderQuery(query) &&
    !(params.get("mode") === "plan" && query.mode !== "plan") &&
    (!params.has("mode") || ["now", "plan"].includes(params.get("mode")!));
  const [result, setResult] = useState<{
    key: string;
    data?: AvailableVenuesResponse;
    error?: unknown;
  }>();
  const [retry, setRetry] = useState(0);
  const [buildingsFailed, setBuildingsFailed] = useState(false);
  const [buildings, setBuildings] = useState<BuildingSummary[]>([]);
  const [status, setStatus] = useState<StatusResponse>();
  const [clock, setClock] = useState(() => new Date());
  const approximateLocation = useApproximateLocation();
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(clock);
  const requestKey = `${key}|${retry}|${query.mode === "now" ? Math.floor(clock.getTime() / 60000) : "plan"}`;
  const statusDate = query.mode === "plan" ? query.date : date;
  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    getBuildings(controller.signal)
      .then((x) => {
        if (!controller.signal.aborted)
          setBuildings(x.buildings.filter((building) => building.name.trim()));
      })
      .catch(() => {
        if (!controller.signal.aborted) setBuildingsFailed(true);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setStatus(undefined);
    if (valid)
      getStatus(statusDate, controller.signal)
        .then((x) => {
          if (!controller.signal.aborted) setStatus(x);
        })
        .catch(() => {});
    return () => controller.abort();
  }, [statusDate, valid]);
  useEffect(() => {
    const controller = new AbortController();
    if (valid)
      getAvailableVenues(
        parseFinderQuery(new URLSearchParams(key)),
        controller.signal,
      )
        .then((data) => {
          if (!controller.signal.aborted) setResult({ key: requestKey, data });
        })
        .catch((error) => {
          if (!controller.signal.aborted) setResult({ key: requestKey, error });
        });
    return () => controller.abort();
  }, [key, requestKey, valid]);
  const current = result?.key === requestKey ? result : undefined;
  const data = current?.data;
  const sortedVenues = sortVenues(
    data?.venues ?? [],
    approximateLocation.coordinates,
  );
  return (
    <div className="finder-page">
      <header className="finder-dateline">
        <h1>Find a room</h1>
        <p>
          {new Intl.DateTimeFormat("en-SG", {
            timeZone: "Asia/Singapore",
            dateStyle: "medium",
            timeStyle: "short",
          }).format(clock)}{" "}
          SGT
        </p>
        <p>
          {status?.teachingWeek != null
            ? `Teaching week ${status.teachingWeek}`
            : "Teaching week unavailable"}
        </p>
      </header>
      <CoverageNotice meta={data?.meta} />
      <div className={`workspace${detail ? " workspace-with-detail" : ""}`}>
        <section className="finder-controls">
          <PlannerForm
            query={query}
            onChange={(q) => setParams(serializeFinderQuery(q))}
          >
            <div className="location-controls">
              <button
                type="button"
                onClick={approximateLocation.request}
                disabled={approximateLocation.state === "requesting"}
              >
                {approximateLocation.state === "requesting"
                  ? "Getting location…"
                  : "Use my location"}
              </button>
              <p>Approximate distance only. Location stays in this browser.</p>
              {approximateLocation.state === "denied" && (
                <p role="status">
                  Location permission was denied. Showing rooms by remaining
                  gap.
                </p>
              )}
              {approximateLocation.state === "unavailable" && (
                <p role="status">
                  Location is unavailable. Showing rooms by remaining gap.
                </p>
              )}
            </div>
            <FilterChips
              query={query}
              buildings={buildings}
              onChange={(q) => setParams(serializeFinderQuery(q))}
            />
          </PlannerForm>
          {buildingsFailed && <p>Building filters unavailable.</p>}
        </section>
        <section className="results-region" aria-label="Room results">
          <h2>Rooms with no scheduled class</h2>
          {valid && data?.coverageStatus === "supported" && (
            <p className="result-count">
              {data.venues.length} rooms matching your search
            </p>
          )}
          {!valid ? (
            <p role="alert">{invalidSearch}</p>
          ) : !current ? (
            <p role="status">Loading timetable…</p>
          ) : current.error ? (
            <>
              <ErrorState error={current.error} />
              <button type="button" onClick={() => setRetry((x) => x + 1)}>
                Try again
              </button>
            </>
          ) : data?.coverageStatus === "unsupported" ? (
            <p role="status">Timetable coverage unavailable for this date.</p>
          ) : data?.venues.length === 0 ? (
            <EmptyState />
          ) : (
            sortedVenues.map((venue) => (
              <ResultCard
                key={venue.venueId}
                venue={venue}
                from={finderPath ?? location.pathname + location.search}
                distance={
                  approximateLocation.coordinates
                    ? haversineMetres(approximateLocation.coordinates, [
                        venue.lat,
                        venue.lng,
                      ])
                    : undefined
                }
              />
            ))
          )}
        </section>
        {detail}
      </div>
    </div>
  );
}
