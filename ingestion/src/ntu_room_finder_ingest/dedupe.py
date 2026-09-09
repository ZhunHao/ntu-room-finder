from .models import ClassMeeting


def unique_classes(rows: list[ClassMeeting]) -> list[ClassMeeting]:
    return list({row.fingerprint: row for row in rows}.values())
