import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { StatusResponse, VenueDetailResponse } from "../../contracts/api";
import { ApiClientError, getStatus, getVenue } from "../api/client";
import { CoverageNotice } from "../components/CoverageNotice";
import { ErrorState } from "../components/ErrorState";
import { minuteLabel, WeeklyTimetable } from "../components/WeeklyTimetable";
import "../styles/venue.css";
export function VenuePage({ from }: { from?: string }) {
  const { venueId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const [clock, setClock] = useState(() => new Date());
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(clock);
  const [retry, setRetry] = useState(0);
  const [statusResult, setStatusResult] = useState<{
    key: string;
    data?: StatusResponse;
    error?: unknown;
  }>();
  const [result, setResult] = useState<{
    key: string;
    data?: VenueDetailResponse;
    error?: unknown;
  }>();
  const [todayResult, setTodayResult] = useState<{
    key: string;
    data?: VenueDetailResponse;
  }>();
  const [copyState, setCopyState] = useState<{
    venueId: string;
    message: string;
  }>();
  const statusKey = `${date}|${retry}`;
  const currentStatus =
    statusResult?.key === statusKey ? statusResult : undefined;
  const status = currentStatus?.data;
  const requested = params.get("week");
  const invalidWeek =
    requested !== null && !/^(?:[1-9]|1[0-3])$/.test(requested);
  const week =
    requested !== null && !invalidWeek
      ? Number(requested)
      : status?.teachingWeek;
  // The API combines metadata and schedule. Week 1 is only a metadata transport
  // when current coverage is unknown; it is never presented as the current week.
  const fetchWeek = week ?? (currentStatus ? 1 : undefined);
  const requestKey = `${venueId}|${fetchWeek}|${retry}`;
  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    getStatus(date, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setStatusResult({ key: statusKey, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setStatusResult({ key: statusKey, error });
      });
    return () => controller.abort();
  }, [date, statusKey]);
  const todayKey = `${venueId}|${status?.teachingWeek}|${statusKey}`;
  const needsCurrentWeek =
    status?.coverageStatus === "supported" &&
    status.teachingWeek != null &&
    fetchWeek !== status.teachingWeek;
  useEffect(() => {
    const controller = new AbortController();
    if (needsCurrentWeek && status?.teachingWeek != null) {
      getVenue(venueId, status.teachingWeek, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted)
            setTodayResult({ key: todayKey, data });
        })
        .catch(() => {
          if (!controller.signal.aborted) setTodayResult({ key: todayKey });
        });
    }
    return () => controller.abort();
  }, [venueId, status?.teachingWeek, needsCurrentWeek, todayKey]);
  useEffect(() => {
    const controller = new AbortController();
    if (fetchWeek != null)
      getVenue(venueId, fetchWeek, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setResult({ key: requestKey, data });
        })
        .catch((error) => {
          if (!controller.signal.aborted) setResult({ key: requestKey, error });
        });
    return () => controller.abort();
  }, [venueId, fetchWeek, requestKey]);
  const current = result?.key === requestKey ? result : undefined;
  const data = current?.data;
  const venue = data?.venue;
  const supported =
    status?.coverageStatus === "supported" && status.teachingWeek != null;
  const timeParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Singapore",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(clock)
    .split(":")
    .map(Number);
  const minute = timeParts[0] * 60 + timeParts[1];
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Singapore",
    weekday: "short",
  })
    .format(clock)
    .toUpperCase();
  const todayData = needsCurrentWeek
    ? todayResult?.key === todayKey
      ? todayResult.data
      : undefined
    : data;
  const today = todayData?.schedule.find((day) => day.day === weekday);
  const currentStatusKnown =
    !invalidWeek &&
    supported &&
    todayData?.week === status.teachingWeek &&
    today !== undefined;
  const occupied = today?.blocks.some(
    (block) => block.startMinute <= minute && minute < block.endMinute,
  );
  const nextStart = Math.min(
    ...(today?.blocks
      .filter((block) => block.startMinute > minute)
      .map((block) => block.startMinute) ?? []),
  );
  const missing =
    current?.error instanceof ApiClientError && current.error.status === 404;
  const codes = venue ? [...venue.timetableCodes].sort().join(", ") : "";
  return (
    <section className="venue-detail" aria-label="Room details">
      <Link className="back-link" to={from ?? "/rooms"}>
        {from ? "Back to results" : "Back to room directory"}
      </Link>
      <CoverageNotice meta={data?.meta ?? status?.meta} />
      <h1>{venue?.title ?? "Room details"}</h1>
      {venue && (
        <>
          <p className="venue-codes">
            {[...venue.timetableCodes].sort().join(" · ")}
          </p>
          <p className="room-metadata">
            {venue.buildingName || "Building unknown"} ·{" "}
            {venue.floorName || "Floor unknown"}
          </p>
          <div className="venue-actions">
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(codes);
                  setCopyState({ venueId, message: "Room codes copied." });
                } catch {
                  setCopyState({
                    venueId,
                    message:
                      "Unable to copy. Select the room codes above to copy manually.",
                  });
                }
              }}
            >
              Copy room codes
            </button>
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${venue.lat},${venue.lng}`}
              target="_blank"
              rel="noreferrer"
            >
              Directions
            </a>
          </div>
          {copyState?.venueId === venueId && (
            <p role="status">{copyState.message}</p>
          )}
          <p className="current-room-status">
            {currentStatusKnown
              ? occupied
                ? "Class scheduled now"
                : Number.isFinite(nextStart)
                  ? `No class scheduled until ${minuteLabel(nextStart)}`
                  : "No later class found today"
              : "Current room status unavailable for this view."}
          </p>
          {needsCurrentWeek &&
            todayResult?.key === todayKey &&
            !todayResult.data && (
              <button type="button" onClick={() => setRetry((x) => x + 1)}>
                Retry current room status
              </button>
            )}
        </>
      )}
      {missing ? (
        <p role="alert">Room not found.</p>
      ) : current?.error ? (
        <div role="alert">
          <ErrorState error={current.error} />
          <button type="button" onClick={() => setRetry((x) => x + 1)}>
            Try again
          </button>
        </div>
      ) : !currentStatus ? (
        <p role="status">Loading timetable coverage…</p>
      ) : currentStatus.error ? (
        <div role="alert">
          <p>Current teaching week unavailable.</p>
          <ErrorState error={currentStatus.error} />
          <button type="button" onClick={() => setRetry((x) => x + 1)}>
            Try again
          </button>
        </div>
      ) : invalidWeek ? (
        <div role="alert">
          <p>Invalid teaching week. Choose a week from 1 to 13.</p>
          <button
            type="button"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete("week");
              setParams(next);
            }}
          >
            Use current teaching week
          </button>
        </div>
      ) : !supported ? (
        <p role="status">
          Timetable coverage unavailable for the current date.
        </p>
      ) : (
        <>
          <label className="week-selector">
            Teaching week
            <select
              value={week ?? ""}
              onChange={(e) => {
                const next = new URLSearchParams(params);
                next.set("week", e.target.value);
                setParams(next);
              }}
            >
              {Array.from({ length: 13 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  Week {i + 1}
                </option>
              ))}
            </select>
          </label>
          {!data ? (
            <p role="status">Loading weekly timetable…</p>
          ) : (
            <>
              <h2>Weekly timetable</h2>
              <p>
                Shaded blocks show scheduled classes. Select a block for its
                contributing courses.
              </p>
              <WeeklyTimetable
                key={`${venueId}-${week}`}
                schedule={data.schedule}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}
