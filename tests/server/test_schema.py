"""Settings validation: exact types, ranges, unknown keys, and the schema list sent to the page."""

import math

import pytest

from server.schema import SETTINGS, ValidationError, defaults, schema_list, validate_settings


def test_defaults_are_valid_and_match_the_plan():
    clean = validate_settings(defaults())
    assert clean["currentEffect"] == "stipple"
    assert clean["faceDetail"] == 0.5
    assert clean["cameraDeviceId"] is None
    assert clean["inkColor"] == [0, 0, 0]
    assert clean["paperColor"] == [1, 1, 1]
    assert clean["ink1Color"] == [0.95, 0.2, 0.4]
    assert clean["ink2Color"] == [0.1, 0.1, 0.4]
    assert clean["toneColor"] == [0.2, 0.4, 0.7]
    assert clean["dotSize"] == 4.0


def test_schema_list_covers_every_key_with_limits():
    items = {item["key"]: item for item in schema_list()}
    assert set(items) == set(SETTINGS)
    assert items["dotSize"]["min"] == 2 and items["dotSize"]["max"] == 24
    assert items["density"]["min"] == 0.1 and items["density"]["max"] == 1.5
    assert items["angleOffset"]["min"] == -90 and items["angleOffset"]["max"] == 90
    assert items["exposure"]["min"] == 0.2 and items["exposure"]["max"] == 3
    assert items["contrast"]["min"] == 0 and items["contrast"]["max"] == 2
    assert items["mirror"]["type"] == "bool"


@pytest.mark.parametrize(
    "key,value",
    [
        ("mirror", 1),
        ("mirror", "true"),
        ("faceDetail", True),
        ("faceDetail", "0.5"),
        ("faceDetail", math.nan),
        ("faceDetail", -0.01),
        ("dotSize", 1.9),
        ("dotSize", 24.5),
        ("currentEffect", "Stipple"),
        ("currentEffect", None),
        ("inkColor", [0, 0, 1.01]),
        ("inkColor", (0, 0, 0)),
        ("cameraDeviceId", "x" * 257),
        ("cameraDeviceId", 0),
    ],
)
def test_bad_values_are_refused(key, value):
    data = defaults()
    data[key] = value
    with pytest.raises(ValidationError):
        validate_settings(data)


def test_unknown_and_missing_keys_are_refused():
    data = defaults()
    data["extra"] = 1
    with pytest.raises(ValidationError):
        validate_settings(data)
    data = defaults()
    del data["grainAmount"]
    with pytest.raises(ValidationError):
        validate_settings(data)
