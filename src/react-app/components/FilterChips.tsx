import type { BuildingSummary } from "../../contracts/api";
import type { FinderQuery } from "../state/finderQuery";
const types = [
  ["tutorial_room", "Tutorial rooms"],
  ["seminar_room", "Seminar rooms"],
  ["lecture_theatre", "Lecture theatres"],
] as const;
export function FilterChips({
  query,
  buildings,
  onChange,
}: {
  query: FinderQuery;
  buildings: BuildingSummary[];
  onChange: (q: FinderQuery) => void;
}) {
  function toggle(key: "buildings" | "types", value: string) {
    onChange({
      ...query,
      [key]: query[key].includes(value)
        ? query[key].filter((x) => x !== value)
        : [...query[key], value],
    });
  }
  return (
    <div className="filter-block">
      <fieldset>
        <legend>Room type</legend>
        <div className="chips">
          {types.map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={query.types.includes(value)}
              onClick={() => toggle("types", value)}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Building</legend>
        <div
          className="chips building-chips"
          tabIndex={0}
          aria-label="Building options"
        >
          {buildings
            .filter((b) => b.name.trim())
            .map((b) => (
              <button
                type="button"
                key={b.name}
                aria-pressed={query.buildings.includes(b.name)}
                onClick={() => toggle("buildings", b.name)}
              >
                {b.name} ({b.venueCount})
              </button>
            ))}
        </div>
      </fieldset>
    </div>
  );
}
