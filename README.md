# Zetron Voting Log Analyzer

A browser app for reading the logs a Zetron voting and simulcast system writes (**BSC.log**, **SF.log**, **VF.log**) and seeing, for every call:

- which Sites **heard** it, and how well (per-second quality, like the Voting Function Monitor's bars)
- which Site the voter **selected** for best audio, including changes mid-call
- whether it was **Analog** (CTCSS / CDCSS, with the tone or code) or **Digital**, and whether it came from a radio or a dispatch **console**
- which Sites **transmitted** it in the simulcast, with late starts, sync losses and alarms flagged

Filter by System, Node, date, time (`hh:mm:ss.sss`), Voted Channels and Sites. Export what you're looking at as a **View** (`.json`, opens in the app without the logs) or the call list as **CSV**.

## Try it with demo data

**[▶ Watch the 2-minute narrated demo video](https://jdlee77.github.io/zetron/zetron-demo.mp4)**, also linked in the app's header.

**Import logs… → Load demo data** (also in **Manage data**) generates a fictional radio system set in Coos County, Oregon, imports it and opens on a featured incident. It covers both analog squelch types, digital, console, mid-call handoffs, simulcast late starts, sync losses, alarms and a placed map. The same files are in [`sample/`](sample/) to share or import by hand; see [sample/README.md](sample/README.md). All of it is made up.

## Privacy

Everything runs in your browser. Log files are read on your computer and stored in the browser's own storage (IndexedDB); nothing is uploaded. See [docs/adr/0001-browser-only-storage.md](docs/adr/0001-browser-only-storage.md).

## Using it

- **Online:** open the GitHub Pages site for this repository.
- **Offline:** download `index.html` from a build (or run `npm run build` and take `dist/index.html`) and open it in Chrome or Edge. It is a single self-contained file.

1. **Import logs…** → choose (or type) the System and Node, pick the BSC/SF/VF files, Import. Re-importing a log that has grown adds only the new lines.
2. Pick a date and optionally a time range, then **Apply**.
3. The timeline shows one row per Voted Channel, newest at the right. Click a channel name to expand its Sites; ☆ pins it to the top. Scroll to zoom (10 s – 24 h), drag or Shift+scroll to move, or type a time in **Jump to**.
4. Click a call in the timeline or the list to see its details.

5. The **Map** beside the timeline shows where the Sites are (hide it with the **Map** button). See below.

**Reading an expanded Site row:** bar height is usable quality; dark bars are when the voter selected that Site (darker = higher % voted), grey bars are heard but not selected. The blue strip underneath is the Site's simulcast transmit; ▼ marks a late start, | a sync loss, ◆ an alarm.

## Site map

The map shows each Site at its position, as it was at the dashed line on the timeline:

- **Live:** the dashed line follows the pointer over the timeline; otherwise it sits at the right edge (newest). Clicking a call shows every Site of that call until the timeline moves. **▶** plays the timeline forward at 1–100×.
  - large dark circle = Selected Site (darker = higher % voted)
  - grey circle = heard, larger = better quality
  - blue ring = simulcast transmitting
  - small open circle = not hearing
- **Totals:** over the calls in the visible window: circle size = how many calls the Site heard, darkness = how often it was selected, blue ring = transmitted.
- The channel picker limits the map to one Voted Channel; by default it uses every channel shown on the timeline.

**Placing Sites.** Click **Place sites**, pick an unplaced Site, then click the map where it is. Drag a pin to move it; click a pin to type its latitude/longitude or remove it. Or **Import positions…** from a CSV:

```
Site,Latitude,Longitude
CB-Blossom,43.123456,-124.123456
```

Positions are saved per System in this browser, included in exported Views, and can be downloaded as the same CSV. The base map is OpenStreetMap when online; offline (or if tiles are blocked) the Sites are drawn on a plain grid.

## How the logs are read

| Log | Used for |
|---|---|
| BSC.log | Call start/stop per Voted Channel, CTCSS tone / CDCSS code, console (DFSI) transmits, alarms |
| VF.log | Which Transceivers heard the call, Selected Site changes, per-second quality and % voted (`Active Receiver Output`) |
| SF.log | Simulcast transmit per Site, late starts, sync lost, Tx failures |

Network statistics lines (`TX Retry Stats`, `STATS_UPDATE`), about 85% of each file, are skipped. Log times are shown exactly as logged; no time-zone conversion.

**Channel labels.** Voted Channels are always labeled with the System's own identifiers (e.g. `CB-Ch1-PD1`, `Ch2-LAW2`), gathered across all of the System's Nodes. VF.log does not say which channel a Transceiver belongs to, so the analyzer uses, in order:

0. the System's **Channel Map**, if you have set one (Manage data → Channel Map): paste the Receivers table or load a CSV with `Voted Channel, Label, IP Address, Tx Enable`. It also sets the channel order and the order of Site rows, and shows each receiver's IP and Tx Enable. The editor lists receivers seen in the logs that the map is missing, and any the logs place differently;
1. what the logs state: BSC receiver bindings (`Receiver_CB-Blossom-Ch1_CB-Ch1-PD1`) and SF slave lines (`Channel(Ch2-LAW2): … slave Dean-Ch2`);
2. the stated channel of another site in the same group on the same channel number (all `CB-*-Ch1` follow `CB-Blossom-Ch1`);
3. the one channel identifier with the same prefix and number (`NB-DHS-Ch2` → `NB-Ch2-Fire`).

A Transceiver that none of these place is shown on its own row as `Unassigned · <transceiver>`; no channel label is ever invented. Terms are defined in [CONTEXT.md](CONTEXT.md).

## Development

```bash
npm install
npm run dev      # local dev server
npm test         # unit tests
npm run sample   # regenerate the demo dataset in sample/
npm run build    # dist/index.html
```

Pushing to `main` runs the tests and deploys to GitHub Pages.
