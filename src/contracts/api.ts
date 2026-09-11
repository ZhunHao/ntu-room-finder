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

export type BuildingSummary = {
  name: string;
  venueCount: number;
};

export type VenueDirectoryPagination = {
  page: number;
  pageSize: number;
  total: number;
};

export type CourseReference = {
  courseCode: string;
  classIndex: string;
  classType: string;
  classGroup: string;
  timetableCode: string;
  originalRemark: string;
  startMinute: number;
  endMinute: number;
};

export type VenueScheduleBlock = {
  occupancyFingerprint: string;
  startMinute: number;
  endMinute: number;
  courseRefs: CourseReference[];
};

export type VenueScheduleDay = {
  day: "MON" | "TUE" | "WED" | "THU" | "FRI" | "SAT";
  blocks: VenueScheduleBlock[];
};

export type BuildingsResponse = {
  meta: ApiMeta;
  buildings: BuildingSummary[];
};

export type VenueDirectoryResponse = {
  meta: ApiMeta;
  pagination: VenueDirectoryPagination;
  venues: VenueSummary[];
};

export type VenueDetailResponse = {
  meta: ApiMeta;
  week: number;
  venue: VenueSummary;
  schedule: VenueScheduleDay[];
};

export type StatusResponse = {
  meta: ApiMeta;
  date: string;
  weekday: string;
  teachingWeek: number | null;
  periodType: string;
  coverageStatus: CoverageStatus;
};

export type AvailableVenuesResponse = {
  meta: ApiMeta;
  date: string;
  start: string;
  duration: number;
  coverageStatus: CoverageStatus;
  venues: AvailableVenue[];
};
