PRAGMA foreign_keys = ON;

CREATE TABLE dataset_versions (
  dataset_id TEXT PRIMARY KEY,
  acadsem TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('candidate', 'active', 'failed', 'retained')),
  publication_attempt_id TEXT,
  source_timestamp TEXT NOT NULL,
  content_sha256 TEXT NOT NULL UNIQUE,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  activated_at TEXT
);

CREATE TABLE app_state (
  key TEXT PRIMARY KEY CHECK (key = 'active_dataset_id'),
  value TEXT REFERENCES dataset_versions(dataset_id)
);

INSERT INTO app_state (key, value) VALUES ('active_dataset_id', NULL);

CREATE TABLE calendar_days (
  dataset_id TEXT NOT NULL REFERENCES dataset_versions(dataset_id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  weekday TEXT NOT NULL,
  teaching_week INTEGER,
  period_type TEXT NOT NULL,
  coverage_status TEXT NOT NULL CHECK (coverage_status IN ('supported', 'unsupported')),
  PRIMARY KEY (dataset_id, date)
);

CREATE TABLE venues (
  dataset_id TEXT NOT NULL REFERENCES dataset_versions(dataset_id) ON DELETE CASCADE,
  venue_id TEXT NOT NULL,
  title TEXT NOT NULL,
  identifier TEXT,
  building_name TEXT,
  floor_name TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  venue_type TEXT NOT NULL,
  source_type_names TEXT NOT NULL,
  description TEXT,
  review_status TEXT NOT NULL,
  review_notes TEXT,
  PRIMARY KEY (dataset_id, venue_id)
);

CREATE TABLE venue_aliases (
  dataset_id TEXT NOT NULL,
  timetable_code TEXT NOT NULL,
  venue_id TEXT NOT NULL,
  match_method TEXT NOT NULL,
  confirmation_note TEXT NOT NULL,
  PRIMARY KEY (dataset_id, timetable_code),
  FOREIGN KEY (dataset_id, venue_id)
    REFERENCES venues(dataset_id, venue_id) ON DELETE CASCADE
);

CREATE TABLE class_meetings (
  dataset_id TEXT NOT NULL REFERENCES dataset_versions(dataset_id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  course_code TEXT NOT NULL,
  class_index TEXT NOT NULL,
  class_type TEXT NOT NULL,
  class_group TEXT NOT NULL,
  day TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute INTEGER NOT NULL,
  week_mask INTEGER NOT NULL,
  timetable_code TEXT NOT NULL,
  original_remark TEXT NOT NULL,
  warning TEXT,
  PRIMARY KEY (dataset_id, fingerprint)
);

CREATE TABLE occupancy_blocks (
  dataset_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  venue_id TEXT NOT NULL,
  day TEXT NOT NULL CHECK (day IN ('MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT')),
  start_minute INTEGER NOT NULL CHECK (
    typeof(start_minute) = 'integer' AND start_minute BETWEEN 0 AND 1439
  ),
  end_minute INTEGER NOT NULL CHECK (
    typeof(end_minute) = 'integer' AND end_minute BETWEEN 1 AND 1440
  ),
  week_mask INTEGER NOT NULL CHECK (
    typeof(week_mask) = 'integer' AND week_mask BETWEEN 1 AND 8191
  ),
  CHECK (start_minute < end_minute),
  PRIMARY KEY (dataset_id, fingerprint),
  FOREIGN KEY (dataset_id, venue_id)
    REFERENCES venues(dataset_id, venue_id) ON DELETE CASCADE
);

CREATE TABLE occupancy_sources (
  dataset_id TEXT NOT NULL,
  occupancy_fingerprint TEXT NOT NULL,
  class_fingerprint TEXT NOT NULL,
  PRIMARY KEY (dataset_id, occupancy_fingerprint, class_fingerprint),
  FOREIGN KEY (dataset_id, occupancy_fingerprint)
    REFERENCES occupancy_blocks(dataset_id, fingerprint) ON DELETE CASCADE,
  FOREIGN KEY (dataset_id, class_fingerprint)
    REFERENCES class_meetings(dataset_id, fingerprint) ON DELETE CASCADE
);

CREATE INDEX idx_calendar_date ON calendar_days(dataset_id, date);
CREATE INDEX idx_venue_alias ON venue_aliases(dataset_id, timetable_code);
CREATE INDEX idx_venue_alias_venue ON venue_aliases(dataset_id, venue_id);
CREATE INDEX idx_occupancy_lookup
  ON occupancy_blocks(dataset_id, venue_id, day, start_minute, end_minute);
CREATE INDEX idx_occupancy_source_class
  ON occupancy_sources(dataset_id, class_fingerprint);
