export type CoverageStatus = "supported" | "unsupported";

export type VenueType = "lecture_theatre" | "seminar_room" | "tutorial_room";

export type ApiMeta = {
  datasetId: string;
  acadsem: string;
  sourceTimestamp: string;
  basis: "class_timetable";
};

export type VenueSummary = {
  venueId: string;
  timetableCodes: string[];
  title: string;
  buildingName: string | null;
  floorName: string | null;
  lat: number;
  lng: number;
  venueType: VenueType;
};

export type AvailableVenue = VenueSummary & {
  nextBookingMinute: number | null;
  remainingMinutes: number | null;
};
