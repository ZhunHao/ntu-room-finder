import { ApiClientError } from "../api/client";
export const invalidSearch =
  "Invalid search. Check the date, time, duration and filters.";
export function ErrorState({ error }: { error: unknown }) {
  return (
    <p role="alert">
      {error instanceof ApiClientError
        ? error.status === 503
          ? "Timetable data unavailable"
          : error.status === 400
            ? invalidSearch
            : "Unable to load timetable data. Please try again."
        : "Unable to connect. Please try again."}
    </p>
  );
}
