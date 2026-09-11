import { useId, useRef, useState } from "react";
import type { VenueScheduleBlock, VenueScheduleDay } from "../../contracts/api";
export const timetableDays = [
  "MON",
  "TUE",
  "WED",
  "THU",
  "FRI",
  "SAT",
] as const;
export function minuteLabel(minute: number) {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}
export function WeeklyTimetable({
  schedule,
}: {
  schedule: VenueScheduleDay[];
}) {
  const [day, setDay] = useState<(typeof timetableDays)[number]>("MON");
  const [selected, setSelected] = useState<{
    day: string;
    block: VenueScheduleBlock;
  }>();
  const id = useId();
  const origin = useRef<HTMLButtonElement | null>(null);
  function chooseDay(nextDay: (typeof timetableDays)[number]) {
    setSelected(undefined);
    origin.current = null;
    setDay(nextDay);
  }
  return (
    <div className="timetable-container">
      <div
        className="weekday-tabs"
        role="tablist"
        aria-label="Timetable weekday"
      >
        {timetableDays.map((d, i) => (
          <button
            key={d}
            id={`${id}-tab-${d}`}
            role="tab"
            aria-selected={d === day}
            aria-controls={`${id}-day-${d}`}
            tabIndex={d === day ? 0 : -1}
            onClick={() => chooseDay(d)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (i + 1) % 6
                  : event.key === "ArrowLeft"
                    ? (i + 5) % 6
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? 5
                        : null;
              if (next !== null) {
                event.preventDefault();
                chooseDay(timetableDays[next]);
                document
                  .getElementById(`${id}-tab-${timetableDays[next]}`)
                  ?.focus();
              }
            }}
          >
            {d}
          </button>
        ))}
      </div>
      <div className="weekly-timetable">
        {timetableDays.map((d) => {
          const blocks = schedule.find((x) => x.day === d)?.blocks ?? [];
          return (
            <section
              key={d}
              id={`${id}-day-${d}`}
              className={`timetable-day${d === day ? " selected-day" : ""}`}
              role="tabpanel"
              aria-labelledby={`${id}-tab-${d}`}
              tabIndex={0}
            >
              <h3>{d}</h3>
              <div className="day-blocks">
                {blocks.map((block) => (
                  <button
                    key={block.occupancyFingerprint}
                    type="button"
                    className="scheduled-block"
                    aria-expanded={
                      selected?.day === d &&
                      selected.block.occupancyFingerprint ===
                        block.occupancyFingerprint
                    }
                    aria-controls={`${id}-classes`}
                    onClick={(event) => {
                      origin.current = event.currentTarget;
                      setSelected(
                        selected?.day === d &&
                          selected.block.occupancyFingerprint ===
                            block.occupancyFingerprint
                          ? undefined
                          : { day: d, block },
                      );
                    }}
                  >
                    Class scheduled{" "}
                    <span>
                      {minuteLabel(block.startMinute)}–
                      {minuteLabel(block.endMinute)}
                    </span>
                  </button>
                ))}
              </div>
              {blocks.length === 0 && (
                <p className="day-empty">No classes in this day's timetable.</p>
              )}
            </section>
          );
        })}
      </div>
      <div id={`${id}-classes`} aria-live="polite">
        {selected && (
          <section className="class-disclosure">
            <h3>
              {selected.day} · {minuteLabel(selected.block.startMinute)}–
              {minuteLabel(selected.block.endMinute)}
            </h3>
            <p>Contributing timetable classes</p>
            <ul>
              {selected.block.courseRefs.map((ref, i) => (
                <li key={`${ref.classIndex}-${i}`}>
                  <strong>{ref.courseCode}</strong> · {ref.classType} · Group{" "}
                  {ref.classGroup}
                  <br />
                  {ref.timetableCode} · Index {ref.classIndex}
                  <br />
                  Source interval {minuteLabel(ref.startMinute)}–
                  {minuteLabel(ref.endMinute)}
                  {ref.originalRemark && <p>{ref.originalRemark}</p>}
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => {
                setSelected(undefined);
                origin.current?.focus();
              }}
            >
              Close class details
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
