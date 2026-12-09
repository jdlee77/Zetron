// Synthetic log lines in the same formats as real Zetron logs, with made-up
// site and channel names. (Real logs describe live radio infrastructure and
// are kept out of this public repository.)

export const BSC = `
2026-03-01 10:00:00.100 TCVR(1) [Receiver_LK-Alpha-Ch1_LK-Ch1-PD1] Advisory Id=ETHERNET_IO SubType=CS8900_STATS_UPDATE timestamp=1 data=0,1,0,0
2026-03-01 10:00:00.200 TCVR(1) [Ch4-ROADS] Advisory Id=ETHERNET_IO SubType=CS8900_STATS_UPDATE timestamp=1 data=0,1,0,0
2026-03-01 10:00:05.000 TCVR(2) [Ch2-LAW2] Analog : CTCSS Detection Tone: 1799
2026-03-01 10:00:05.000 TCVR(2) [Ch2-LAW2] Start analog voice rx
2026-03-01 10:00:05.000 CTRL(2) [Conventional] Analog Start voice event
2026-03-01 10:00:09.500 TCVR(2) [Ch2-LAW2] Analog : Detection Stopped
2026-03-01 10:00:09.500 TCVR(2) [Ch2-LAW2] Stop analog voice rx
2026-03-01 10:00:09.500 CTRL(2) [Conventional] Analog Stop voice event
2026-03-01 10:00:12.000 CTRL(2) [Conventional] Analog Start voice event
2026-03-01 10:00:12.000 TCVR(2) [DFSI-Ch2-LAW2] TransmitStartInd from host, NAC=0x000 connectionId 2
2026-03-01 10:00:12.002 TCVR(2) [DFSI-Ch2-LAW2] Squelch Mode unsupported, returning failure to Host
2026-03-01 10:00:13.400 TCVR(2) [DFSI-Ch2-LAW2] TransmitStopInd from host, connectionId 2
2026-03-01 10:00:13.400 CTRL(2) [Conventional] Analog Stop voice event
2026-03-01 10:00:20.000 FMAN(2) RaiseAlarm: Transceiver Simulcast_Ch2-LAW2 configuration failed, sourceId=baseStationController, sev=3, alarmId=0x1
`.trim();

export const VF = `
2026-03-01 10:00:04.900 SOCK(2) Xudp(Listen:20072): TX Retry Stats : 550,0,0,0,0,0,0,0,0,0
2026-03-01 10:00:04.950 TCVR(2) [Alpha-Ch2] Rx state Analog CTCSS, code 1799 (0x707)
2026-03-01 10:00:05.010 VF  (2) [Alpha-Ch2] analog voice detected (91)
2026-03-01 10:00:05.010 VF  (2) [Alpha-Ch2] (voice ID 1) Analog voice started
2026-03-01 10:00:05.010 VF  (2) [Alpha-Ch2] (voice ID 1) new analog start voice sent to Bsc
2026-03-01 10:00:05.200 VF  (2) [Bravo-Ch2] analog voice detected (91)
2026-03-01 10:00:05.300 VF  (2) [Charlie-Ch2] analog voice detected (91)
2026-03-01 10:00:06.000 VF  (2) Active Receiver Output: Alpha-Ch2,0,0,30000,100,1,1,AC
2026-03-01 10:00:06.000 VF  (2) Active Receiver Output: Bravo-Ch2,0,0,34000,0,1,1,AC
2026-03-01 10:00:06.000 VF  (2) Active Receiver Output: Charlie-Ch2,0,0,20000,0,1,1,AC
2026-03-01 10:00:06.100 VF  (2) Switching active analog channel to Bravo-Ch2 due to better signal
2026-03-01 10:00:07.000 VF  (2) Active Receiver Output: Alpha-Ch2,0,0,30000,10,1,1,AC
2026-03-01 10:00:07.000 VF  (2) Active Receiver Output: Bravo-Ch2,0,0,34500,90,1,1,AC
2026-03-01 10:00:08.000 VF  (2) [Charlie-Ch2] analog voice stop
2026-03-01 10:00:08.000 VF  (2) [Charlie-Ch2] Analog voice stop on non active channel
2026-03-01 10:00:09.400 VF  (2) [Alpha-Ch2] analog voice stop
2026-03-01 10:00:09.400 VF  (2) [Alpha-Ch2] Analog voice stop on non active channel
2026-03-01 10:00:09.450 VF  (2) [Bravo-Ch2] analog voice stop
2026-03-01 10:00:09.450 VF  (2) [Bravo-Ch2] Analog voice STOP
2026-03-01 10:00:30.000 TCVR(2) [LK-Alpha-Ch1] Rx state Analog CDCSS, code 150 (0x96)
2026-03-01 10:00:30.050 VF  (2) [LK-Alpha-Ch1] analog voice detected (91)
2026-03-01 10:00:30.050 VF  (2) [LK-Alpha-Ch1] (voice ID 1) Analog voice started
2026-03-01 10:00:31.000 VF  (2) Active Receiver Output: LK-Alpha-Ch1,0,0,31000,100,1,1,AD
2026-03-01 10:00:32.000 VF  (2) [LK-Alpha-Ch1] analog voice stop
2026-03-01 10:00:32.000 VF  (2) [LK-Alpha-Ch1] Analog voice STOP
2026-03-01 10:00:40.000 VF  (2) [LK-Bravo-Ch4] analog voice detected (90)
2026-03-01 10:00:40.000 VF  (2) [LK-Bravo-Ch4] (voice ID 1) Analog voice started
2026-03-01 10:00:42.000 VF  (2) [LK-Bravo-Ch4] analog voice stop
2026-03-01 10:00:42.000 VF  (2) [LK-Bravo-Ch4] Analog voice stop on non active channel
`.trim();

export const SF = `
2026-03-01 10:00:04.000 Xudp(192.168.8.5:3042): TX Retry Stats : 10,0,0,0,0,0,0,0,0,0
2026-03-01 10:00:05.050 Channel(Ch2-LAW2): Analog transmission starting
2026-03-01 10:00:05.052 SimulcastSlave(Alpha-Ch2): EventInd sessionId: 1 slaveTime 1 Activated Analog
2026-03-01 10:00:05.053 SimulcastSlave(Delta-Ch2): EventInd sessionId: 1 slaveTime 1 Activated Analog
2026-03-01 10:00:05.400 Channel(Ch2-LAW2): Late start call on slave Echo-Ch2
2026-03-01 10:00:05.401 SimulcastSlave(Echo-Ch2): EventInd sessionId: 1 slaveTime 1 Activated Analog
2026-03-01 10:00:09.600 Channel(Ch2-LAW2): Analog transmission stopped
2026-03-01 10:00:09.700 SimulcastSlave(Alpha-Ch2): EventInd sessionId: 1 slaveTime 1 Session Closed
2026-03-01 10:00:09.700 SimulcastSlave(Delta-Ch2): EventInd sessionId: 1 slaveTime 1 Session Closed
2026-03-01 10:00:09.701 SimulcastSlave(Echo-Ch2): EventInd sessionId: 1 slaveTime 1 Session Closed
2026-03-01 10:00:50.000 SimulcastSlave(Delta-Ch2): EventInd sessionId: 0 slaveTime 1 Sync Lost
2026-03-01 10:00:50.500 Channel(Ch3-FIRE): Slave(Golf-Ch9) now assigned
2026-03-01 10:00:51.000 SimulcastSlave(andonFire-Ch2): EventInd sessionId: 2 slaveTime 1 Activated Analog
`.trim();
