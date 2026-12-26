"""Settings schema: the single source for keys, types, ranges and defaults.

The page receives this list in GET /api/state, so the page never keeps its own copy.
"""

import math

SCHEMA_VERSION = 1
MAX_DEVICE_ID_LENGTH = 256
EFFECTS = ("stipple", "risograph", "cyanotype", "thermal")
EFFECT_AREAS = ("window", "full")


def _bool(default):
    return {"type": "bool", "default": default}


def _number(lo, hi, step, default):
    return {"type": "number", "min": lo, "max": hi, "step": step, "default": default}


def _color(default):
    return {"type": "color3", "min": 0, "max": 1, "step": 0.01, "default": list(default)}


# Order here is the order sent to the page.
SETTINGS = {
    "cameraDeviceId": {"type": "device", "default": None},
    "mirror": _bool(True),
    "showHud": _bool(False),
    "showMesh": _bool(False),
    "handLines": _bool(True),
    "effectArea": {"type": "enum", "options": list(EFFECT_AREAS), "default": "window"},
    "faceTracking": _bool(True),
    "faceDetail": _number(0, 1, 0.01, 0.5),
    "audioReactive": _bool(False),
    "audioReactivity": _number(0, 1, 0.01, 0.5),
    "currentEffect": {"type": "enum", "options": list(EFFECTS), "default": "stipple"},
    "dotSize": _number(2, 24, 1, 4),
    "density": _number(0.1, 1.5, 0.01, 0.85),
    "inkColor": _color((0, 0, 0)),
    "paperColor": _color((1, 1, 1)),
    "ink1Color": _color((0.95, 0.2, 0.4)),
    "ink2Color": _color((0.1, 0.1, 0.4)),
    "angleOffset": _number(-90, 90, 1, 0),
    "exposure": _number(0.2, 3, 0.01, 1.2),
    "contrast": _number(0, 2, 0.01, 0.6),
    "vignetteStrength": _number(0, 1, 0.01, 0.3),
    "grainAmount": _number(0, 1, 0.01, 0.5),
    "toneColor": _color((0.2, 0.4, 0.7)),
}


class ValidationError(ValueError):
    """Raised with a message that is safe to show to the page."""


def defaults():
    out = {}
    for key, spec in SETTINGS.items():
        value = spec["default"]
        out[key] = list(value) if isinstance(value, tuple) else value
    return out


def schema_list():
    """The schema as sent to the page: a list of dicts with key, type and limits."""
    out = []
    for key, spec in SETTINGS.items():
        item = {"key": key, "type": spec["type"]}
        for field in ("min", "max", "step", "default", "options"):
            if field in spec:
                value = spec[field]
                item[field] = list(value) if isinstance(value, tuple) else value
        if spec["type"] == "color3":
            item["default"] = list(spec["default"])
        out.append(item)
    return out


def upgrade_stored(data):
    """Fill settings added after a value was saved with their defaults.

    Only missing known keys are added. Values already stored are left as they are and
    still go through validate_settings. Unknown keys are not touched here.
    """
    if not isinstance(data, dict):
        raise ValidationError("settings must be an object")
    out = dict(data)
    for key, value in defaults().items():
        if key not in out:
            out[key] = value
    return out


def _check_number(key, value, lo, hi):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError(f"{key} must be a number")
    if not math.isfinite(value):
        raise ValidationError(f"{key} must be finite")
    if value < lo or value > hi:
        raise ValidationError(f"{key} must be between {lo} and {hi}")
    return value


def validate_settings(data):
    """Return a clean copy of a complete settings object, or raise ValidationError."""
    if not isinstance(data, dict):
        raise ValidationError("settings must be an object")
    unknown = sorted(set(data) - set(SETTINGS))
    if unknown:
        raise ValidationError(f"unknown setting: {unknown[0]}")
    missing = sorted(set(SETTINGS) - set(data))
    if missing:
        raise ValidationError(f"missing setting: {missing[0]}")

    clean = {}
    for key, spec in SETTINGS.items():
        value = data[key]
        kind = spec["type"]
        if kind == "bool":
            if not isinstance(value, bool):
                raise ValidationError(f"{key} must be true or false")
            clean[key] = value
        elif kind == "number":
            clean[key] = float(_check_number(key, value, spec["min"], spec["max"]))
        elif kind == "enum":
            if not isinstance(value, str) or value not in spec["options"]:
                raise ValidationError(f"{key} must be one of {', '.join(spec['options'])}")
            clean[key] = value
        elif kind == "device":
            if value is None:
                clean[key] = None
            elif isinstance(value, str) and len(value) <= MAX_DEVICE_ID_LENGTH:
                clean[key] = value
            else:
                raise ValidationError(f"{key} must be null or a string of at most {MAX_DEVICE_ID_LENGTH} characters")
        elif kind == "color3":
            if not isinstance(value, list) or len(value) != 3:
                raise ValidationError(f"{key} must be a list of three numbers")
            clean[key] = [float(_check_number(key, v, 0, 1)) for v in value]
        else:  # pragma: no cover - the schema table above is fixed
            raise ValidationError(f"{key} has an unknown type")
    return clean
