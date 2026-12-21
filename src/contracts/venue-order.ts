import type { AvailableVenue } from "./api";

// UTF-16 code unit order, so the result does not depend on a runtime's locale.
function compareText(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? -1 : 1;
}

function compareGap(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return right - left;
}

/**
 * The order of search results, shared by the API and the browser: rooms free
 * for the rest of the day first, then the longest free time, then building
 * (unknown last), title and venue id.
 */
export function compareAvailableVenues(
  left: AvailableVenue,
  right: AvailableVenue,
): number {
  return (
    compareGap(left.remainingMinutes, right.remainingMinutes) ||
    compareText(left.buildingName, right.buildingName) ||
    compareText(left.title, right.title) ||
    compareText(left.venueId, right.venueId)
  );
}
