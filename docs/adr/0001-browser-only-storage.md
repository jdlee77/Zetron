# 1. Keep all log data in the browser

Date: 2026-12-09

## Status

Accepted

## Context

The analyzer imports BSC.log, SF.log and VF.log files from Zetron Nodes and lets people browse the radio traffic in them. A single day of logs from one Node is about 120 MB. The logs describe public-safety radio infrastructure (site names, network addresses, call activity).

Two places to keep imported data were considered:

- **A shared server database.** Everyone sees the same imported logs, but someone has to host, secure and maintain a server, and the logs leave the workstation.
- **The browser itself (IndexedDB).** The app is a set of static files; logs are processed and stored on the user's own machine and never uploaded.

## Decision

The app is a static, browser-only web app. Imported data is stored in the browser's IndexedDB, per browser profile. Sharing happens by exporting a View: a JSON file containing the filters and the matching data, which anyone can open in the app without the original logs.

Network-statistics lines (about 85% of each file) are dropped at import so a day of logs takes roughly 15–20 MB.

## Consequences

- Nothing to host beyond static files (GitHub Pages, or a downloaded folder for machines without internet).
- Radio logs never leave the machine that imports them.
- There is no shared database: two people looking at the same Node each import the logs, or one exports a View for the other.
- Data lives as long as the browser keeps it. Clearing site data deletes it; the app asks the browser for persistent storage to reduce the risk of eviction.
- Moving to a shared server later means adding a backend and an upload path; the parsing and analysis code is kept free of storage concerns so it can move with it.
