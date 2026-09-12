-- Keep the fail-closed availability check without scanning valid timetable rows.
-- Keep this predicate aligned with the invalid-block check in venues.ts.
CREATE INDEX idx_occupancy_invalid
  ON occupancy_blocks(dataset_id, venue_id)
  WHERE (
    typeof(day) != 'text'
    OR day NOT IN ('MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT')
    OR typeof(start_minute) != 'integer'
    OR start_minute < 0
    OR start_minute > 1439
    OR typeof(end_minute) != 'integer'
    OR end_minute < 1
    OR end_minute > 1440
    OR start_minute >= end_minute
    OR typeof(week_mask) != 'integer'
    OR week_mask < 1
    OR week_mask > 8191
  );
