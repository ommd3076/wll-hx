# Local Verification Guide

`wxll.hx` ships with three independent test layers:

1. **Pure JS unit tests** (`61` tests):
   ```bash
   npm test
   ```
2. **Python server, store, crash-recovery, and vendor tests**:
   ```bash
   python3 scripts/fetch_vendor.py
   pytest -v tests/server
   ```
   Without `vendor/files/` populated locally, `test_state_has_schema_settings_presets_and_vendor` and `test_fetch_check_mode_reports_the_repo_state_without_network` report `missing` as expected.
3. **Kiosk tests** (Linux with `shellcheck` and `systemd-analyze` installed):
   ```bash
   bash -n kiosk/start.sh kiosk/install.sh
   pytest -v tests/kiosk
   ```

Note: Linux kiosk-ready (not hardware-tested on Raspberry Pi).
