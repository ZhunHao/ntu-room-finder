import csv
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path

from .normalize import normalize_code


@dataclass(frozen=True, slots=True)
class Alias:
    timetable_venue: str
    venue_id: str
    status: str
    notes: str = ""


@dataclass(frozen=True, slots=True)
class Venue:
    venue_id: str
    title: str = ""
    identifier: str = ""
    building_name: str = ""
    floor_name: str = ""
    lat: float = 0.0
    lng: float = 0.0
    venue_type: str = ""
    source_type_names: str = ""
    description: str = ""
    review_status: str = ""
    review_notes: str = ""
    timetable_venue: str = ""


@dataclass(frozen=True, slots=True)
class ResolvedAlias:
    timetable_code: str
    venue_id: str
    match_method: str
    confirmation_note: str


@dataclass(frozen=True, slots=True)
class VenueIndex:
    _confirmed: dict[str, Alias]
    _automatic: dict[str, tuple[str, str]]

    def __init__(
        self,
        aliases: Iterable[Alias] | Iterable[Venue] = (),
        venues: Iterable[Venue] | Mapping[str, Venue] = (),
    ) -> None:
        alias_list: list[Alias] = []
        venue_list: list[Venue] = []

        if isinstance(venues, Mapping):
            venue_list.extend(venues.values())
        else:
            venue_list.extend(venues)

        for item in aliases:
            if isinstance(item, Venue):
                venue_list.append(item)
            elif isinstance(item, Alias):
                alias_list.append(item)
            else:
                raise TypeError(f"expected Alias or Venue, got {type(item)}")

        confirmed: dict[str, Alias] = {}
        for alias in alias_list:
            if alias.status != "confirmed":
                continue
            norm_code = normalize_code(alias.timetable_venue)
            if not norm_code:
                continue
            if norm_code in confirmed:
                if confirmed[norm_code].venue_id != alias.venue_id:
                    raise ValueError(f"alias collision: {norm_code}")
            else:
                confirmed[norm_code] = alias

        automatic: dict[str, tuple[str, str]] = {}
        for venue in venue_list:
            for field_name, field_val in (
                ("identifier", venue.identifier),
                ("timetable_venue", venue.timetable_venue),
            ):
                if not field_val:
                    continue
                norm_key = normalize_code(field_val)
                if not norm_key:
                    continue
                if norm_key in automatic:
                    existing_venue_id, _ = automatic[norm_key]
                    if existing_venue_id != venue.venue_id:
                        raise ValueError(f"automatic alias collision: {norm_key}")
                else:
                    automatic[norm_key] = (venue.venue_id, field_name)

        for norm_key, (auto_venue_id, _) in automatic.items():
            if norm_key in confirmed and confirmed[norm_key].venue_id != auto_venue_id:
                raise ValueError(f"alias disagreement: {norm_key}")

        object.__setattr__(self, "_confirmed", confirmed)
        object.__setattr__(self, "_automatic", automatic)

    def resolution_details(self, code: str) -> ResolvedAlias | None:
        norm_code = normalize_code(code)
        if not norm_code:
            return None
        if norm_code in self._confirmed:
            alias = self._confirmed[norm_code]
            note = alias.notes or "confirmed alias"
            return ResolvedAlias(
                timetable_code=norm_code,
                venue_id=alias.venue_id,
                match_method="confirmed",
                confirmation_note=note,
            )
        if norm_code in self._automatic:
            venue_id, matched_field = self._automatic[norm_code]
            return ResolvedAlias(
                timetable_code=norm_code,
                venue_id=venue_id,
                match_method="automatic_exact",
                confirmation_note=f"matched {matched_field}",
            )
        return None

    def resolve(self, code: str) -> str | None:
        details = self.resolution_details(code)
        return details.venue_id if details else None

    def resolved_aliases(self, codes: Iterable[str]) -> list[ResolvedAlias]:
        results: dict[str, ResolvedAlias] = {}
        for code in sorted(codes):
            details = self.resolution_details(code)
            if details is not None and details.timetable_code not in results:
                results[details.timetable_code] = details
        return list(results.values())


def load_venues(path: Path | str) -> dict[str, Venue]:
    venues: dict[str, Venue] = {}
    with Path(path).open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            venue = Venue(
                venue_id=row["venue_id"],
                title=row.get("title", ""),
                identifier=row.get("identifier", ""),
                building_name=row.get("building_name", ""),
                floor_name=row.get("floor_name", ""),
                lat=float(row["lat"]) if row.get("lat") else 0.0,
                lng=float(row["lng"]) if row.get("lng") else 0.0,
                venue_type=row.get("venue_type", ""),
                source_type_names=row.get("source_type_names", ""),
                description=row.get("description", ""),
                review_status=row.get("review_status", ""),
                review_notes=row.get("review_notes", ""),
                timetable_venue=row.get("timetable_venue", ""),
            )
            venues[venue.venue_id] = venue
    return venues


def load_aliases(path: Path | str) -> list[Alias]:
    path_obj = Path(path)
    if not path_obj.exists():
        return []
    aliases: list[Alias] = []
    with path_obj.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            aliases.append(
                Alias(
                    timetable_venue=row["timetable_venue"],
                    venue_id=row["venue_id"],
                    status=row["status"],
                    notes=row.get("notes", ""),
                )
            )
    return aliases


def suggest_aliases(
    unmatched_codes: Iterable[str],
    venues: Iterable[Venue] | Mapping[str, Venue],
    output_path: Path | str | None = None,
) -> list[dict[str, str]]:
    venue_list: list[Venue] = list(venues.values()) if isinstance(venues, Mapping) else list(venues)
    suggestions: list[dict[str, str]] = []

    for raw_code in sorted(set(unmatched_codes)):
        norm_code = normalize_code(raw_code)
        if not norm_code:
            continue
        code_tokens = set(re.findall(r"[A-Z0-9]+", norm_code))
        best_venue: Venue | None = None
        best_score = 0.0

        for venue in venue_list:
            score = 0.0
            venue_id_norm = normalize_code(venue.identifier)
            if venue_id_norm and venue_id_norm == norm_code:
                score = 1.0
            else:
                text_to_search = f"{venue.title} {venue.identifier} {venue.building_name}".upper()
                v_tokens = set(re.findall(r"[A-Z0-9]+", text_to_search))
                if code_tokens and v_tokens:
                    overlap = len(code_tokens & v_tokens)
                    score = overlap / len(code_tokens)
                    if norm_code in normalize_code(venue.title):
                        score += 0.2

            if score > best_score:
                best_score = score
                best_venue = venue

        if best_venue is not None and best_score > 0.0:
            notes = f"score={best_score:.2f}; title={best_venue.title}; identifier={best_venue.identifier}"
            suggestions.append(
                {
                    "timetable_venue": raw_code,
                    "venue_id": best_venue.venue_id,
                    "status": "suggested",
                    "notes": notes,
                }
            )

    if output_path is not None:
        target = Path(output_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(
                f, fieldnames=["timetable_venue", "venue_id", "status", "notes"]
            )
            writer.writeheader()
            writer.writerows(suggestions)

    return suggestions
