from .models import ClassMeeting, OccupancyBlock, OccupancySource
from .venues import VenueIndex


def unique_classes(rows: list[ClassMeeting]) -> list[ClassMeeting]:
    return list({row.fingerprint: row for row in rows}.values())


def build_occupancy(
    rows: list[ClassMeeting], venue_index: VenueIndex
) -> tuple[list[OccupancyBlock], list[OccupancySource], tuple[str, ...]]:
    blocks: dict[str, OccupancyBlock] = {}
    sources: dict[tuple[str, str], OccupancySource] = {}
    unmatched: set[str] = set()
    for row in rows:
        venue_id = venue_index.resolve(row.venue_code)
        if venue_id is None:
            unmatched.add(row.venue_code)
            continue
        block = OccupancyBlock(venue_id, row.day, row.start_minute, row.end_minute, row.week_mask)
        blocks[block.fingerprint] = block
        source = OccupancySource(block.fingerprint, row.fingerprint)
        sources[(source.occupancy_fingerprint, source.class_fingerprint)] = source
    return list(blocks.values()), list(sources.values()), tuple(sorted(unmatched))
