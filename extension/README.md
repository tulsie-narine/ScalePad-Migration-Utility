# ScalePad Migration Utility: extension folder

This is the folder you load into Chrome.

1. Go to `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `extension` folder.
3. Pin **ScalePad Migration Utility** and click its icon to open the side panel.

See the main [README](../README.md) for setup, how-to guides for every source and utility, and troubleshooting.

## Support reports

Users can open **Help → Report a problem**, use the action on a failed or partial run, or report an item from **Migration issues**. They enter a short description, review the sanitized report, and click **Send report**. The JSON includes persisted migration notes/issues, recent activity, run counters/status, ScalePad connection state, and a per-source permission snapshot showing required/optional origins, granted state, and whether the active tab matches the source. Diagnostic details are included by default; identifiable record names are opt-in. **Download diagnostic file** remains available if delivery fails.

The extension sends reports through the Cloudflare Worker endpoint configured in `src/background.js`. The Mailgun API key is held only as a Cloudflare secret; it is not part of the extension or this repository. The deployable Worker source is `relay/diagnostic-report-worker.js`. Report storage and secure links are intentionally not part of this first version.
