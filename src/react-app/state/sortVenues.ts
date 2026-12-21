import type { AvailableVenue } from "../../contracts/api";
import { compareAvailableVenues } from "../../contracts/venue-order";

const EARTH_RADIUS_METRES = 6_371_000;

export function haversineMetres(
  [fromLat, fromLng]: [number, number],
  [toLat, toLng]: [number, number],
): number {
  const radians = Math.PI / 180;
  const latitudeDelta = (toLat - fromLat) * radians;
  const longitudeDelta = (toLng - fromLng) * radians;
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(fromLat * radians) *
      Math.cos(toLat * radians) *
      Math.sin(longitudeDelta / 2) ** 2;
  return EARTH_RADIUS_METRES * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function sortVenues(
  venues: readonly AvailableVenue[],
  coordinates?: [number, number],
): AvailableVenue[] {
  return [...venues].sort((left, right) => {
    if (coordinates) {
      const byDistance =
        haversineMetres(coordinates, [left.lat, left.lng]) -
        haversineMetres(coordinates, [right.lat, right.lng]);
      if (byDistance !== 0) return byDistance;
    }
    return compareAvailableVenues(left, right);
  });
}
