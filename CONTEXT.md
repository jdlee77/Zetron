# Zetron Voting Log Analyzer

Turns the log files written by a Zetron voting and simulcast system into a searchable record of radio traffic: which sites heard each call, which site the voter selected, and whether the call was analog or digital.

## Radio system

**Node**:
One voting controller in the system; each Node votes for its own set of Channels.

**Site**:
A physical radio location with a receiver, such as Slide, Hood or Edson.
_Avoid_: tower, location

**Channel**:
A radio channel carried by one or more Sites, such as Ch1.

**Transceiver**:
One Site's radio on one Channel, named `<Site>-<Channel>` (e.g. `Slide-Ch1`).
_Avoid_: receiver, voter input

**Call**:
One radio keyed up on one Channel, from first audio to last.
_Avoid_: transmission, traffic, keyup

**Traffic Type**:
Whether a Call is Analog or Digital.

## Voting

**Heard**:
A Transceiver is said to have heard a Call when it reported usable audio during that Call.

**Selected Site**:
The Transceiver the voter chose as best audio at a given moment. It can change mid-Call.
_Avoid_: winner, voted site

## Logs

**Log File**:
A file written by the system in one of three types: BSC.log, SF.log (Simulcast Function) or VF.log (Voting Function).

**Import**:
Loading a Log File into the analyzer. Lines already imported are skipped, so re-importing a growing log adds only the new lines.
_Avoid_: upload, amend

**View**:
A chosen set of filters (date, time, Channels, Sites) and the timeline they produce. A View can be exported as a file and reopened.
