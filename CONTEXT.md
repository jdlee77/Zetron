# Zetron Voting Log Analyzer

Turns the log files written by a Zetron voting and simulcast system into a searchable record of radio traffic: which Sites heard each Call, which Site the voter selected, which Sites transmitted it, and whether it was analog or digital.

## Radio system

**System**:
One complete radio network (e.g. a county's dispatch system), made up of one or more Nodes.

**Node**:
One voting controller within a System. Each Log File comes from exactly one Node.

**Site**:
A physical radio location, such as Slide, Hood or CB-Blossom.
_Avoid_: tower, location

**Site Position**:
Where a Site is (latitude, longitude), set by the user per System for the map. Not in the logs.

**Voted Channel**:
A logical channel the Node votes on, always labeled with the identifier the System's own logs use (e.g. `CB-Ch1-PD1`, `Ch2-LAW2`). Each System has its own set. Several Sites feed one Voted Channel.
_Avoid_: channel (on its own), talkgroup

**Channel Map**:
A System's receiver configuration: each Transceiver's Label, its Voted Channel, IP Address and Tx Enable, as in the system's Receivers table. The authority on Channel Assignment.
_Avoid_: receiver list, config

**Channel Assignment**:
Which Voted Channel a Transceiver belongs to. Taken from the Channel Map; without one, from what the logs state, then by matching to one of the System's channel identifiers.

**Unassigned**:
A Transceiver whose Voted Channel neither the Channel Map nor the logs give. It is shown on its own, never under an invented channel label.

**Transceiver**:
One Site's radio on one Voted Channel, named `<Site>-Ch<n>` (e.g. `Slide-Ch2`).
_Avoid_: receiver, voter input

**Console Interface**:
The dispatch console connection a Console Call comes through, as logged (e.g. `DFSI-Ch3-NC911`). It transmits on a Voted Channel.

**Call**:
One radio keyed up on one Voted Channel, from first audio to last.
_Avoid_: transmission, traffic, keyup

**Traffic Type**:
Whether a Call is Analog or Digital. Analog Calls carry a squelch sub-type: CTCSS (tone) or CDCSS (digital code).

## Voting

**Heard**:
A Transceiver heard a Call when it reported voice detected during that Call.

**Vote Sample**:
The once-a-second report for each Transceiver of its usable quality and the percentage of that second it was voted.

**Selected Site**:
The Transceiver the voter chose as best audio at a given moment. It can change mid-Call.
_Avoid_: winner, voted site

## Simulcast

**Simulcast Transmit**:
A Site transmitting a Call back out on its Voted Channel as part of the simulcast.

**Late Start**:
A Site that began its Simulcast Transmit after the rest of the Sites.

## Logs

**Log File**:
A file written by a Node, in one of three types: BSC.log (Base Station Controller), SF.log (Simulcast Function) or VF.log (Voting Function).

**Import**:
Loading a Log File into the analyzer for a chosen System and Node. Lines already imported are skipped, so re-importing a growing log adds only the new lines.
_Avoid_: upload, amend

**View**:
A chosen set of filters (System, Node, date, time, Voted Channels, Sites) and the timeline they produce. A View can be exported as a file and reopened.
