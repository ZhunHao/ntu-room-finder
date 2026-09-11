export type FinderQuery = {
  duration: number;
  buildings: string[];
  // Preserve unrecognized URL filters so the API rejects them instead of widening the search.
  types: string[];
} & ({ mode: "now" } | { mode: "plan"; date: string; start: string });

export function parseFinderQuery(params: URLSearchParams): FinderQuery {
  const rawDuration = params.get("duration");
  const ambiguous = ["mode", "duration", "date", "start"].some(
    (key) => params.getAll(key).length > 1,
  );
  const duration = ambiguous
    ? NaN
    : rawDuration === null
      ? 30
      : /^[1-9]\d*$/.test(rawDuration)
        ? Number(rawDuration)
        : NaN;
  const common = {
    duration,
    buildings: params.getAll("building"),
    types: params.getAll("type"),
  };
  const date = params.get("date");
  const start = params.get("start");
  return params.get("mode") === "plan" && date !== null && start !== null
    ? { mode: "plan", date, start, ...common }
    : { mode: "now", ...common };
}

export function serializeFinderQuery(query: FinderQuery): URLSearchParams {
  const params = new URLSearchParams({
    mode: query.mode,
    duration: String(query.duration),
  });
  if (query.mode === "plan") {
    params.set("date", query.date);
    params.set("start", query.start);
  }
  for (const building of query.buildings) params.append("building", building);
  for (const type of query.types) params.append("type", type);
  return params;
}
