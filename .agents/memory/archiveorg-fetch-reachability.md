---
name: Archive.org fetch reachability
description: Distinguishes a missing Wayback capture from backend network reachability failures.
---

The API runtime may be able to reach `archive.org` metadata endpoints while timing out when connecting to `web.archive.org`, even when the same archive URL works in a user's browser. A Wayback availability response can confirm the snapshot exists, but it does not mean the file-serving host is reachable from the API process.

**Why:** The failure can occur before an HTTP response, so changing archive paths, headers, or extraction logic will not resolve a server egress timeout.

**How to apply:** Probe `web.archive.org` from the API runtime and inspect the connection error before changing URL parsing or RAR extraction.
