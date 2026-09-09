from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ClassMeeting:
    course_code: str
    index: str
    class_type: str
    group: str
    day: str
    start_minute: int
    end_minute: int
    venue_code: str
    week_mask: int
    remark: str
    warning: str | None = None

    @property
    def fingerprint(self) -> str:
        values = (
            self.course_code,
            self.index,
            self.class_type,
            self.group,
            self.day,
            str(self.start_minute),
            str(self.end_minute),
            self.venue_code,
            str(self.week_mask),
        )
        return "|".join(values)


@dataclass(frozen=True, slots=True)
class OccupancyBlock:
    venue_id: str
    day: str
    start_minute: int
    end_minute: int
    week_mask: int

    @property
    def fingerprint(self) -> str:
        return "|".join(
            (
                self.venue_id,
                self.day,
                str(self.start_minute),
                str(self.end_minute),
                str(self.week_mask),
            )
        )


@dataclass(frozen=True, slots=True)
class OccupancySource:
    occupancy_fingerprint: str
    class_fingerprint: str
