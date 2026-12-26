"""Named crash points for tests.

Setting WXLL_FAULT_POINT to one of the names below makes the process exit with
code 86 (os._exit, no cleanup) when execution reaches that point. Production
runs never set the variable, so the check costs one dictionary lookup.
"""

import os

FAULT_EXIT_CODE = 86

POINTS = (
    "settings.before_commit",
    "settings.after_commit",
    "preset.before_commit",
    "apply.before_commit",
    "vendor.after_temp_write",
    "vendor.before_rename",
)


def hit(point):
    if point not in POINTS:
        raise ValueError(f"unknown fault point {point}")
    if os.environ.get("WXLL_FAULT_POINT") == point:
        os._exit(FAULT_EXIT_CODE)
