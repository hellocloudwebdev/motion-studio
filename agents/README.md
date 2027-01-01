# Specialist agents

Agent role files define responsibilities, boundaries, and output contracts under [`PROTOCOL.md`](PROTOCOL.md). This repo ships **19** specialist role files (15 core production roles + 4 AI voice/audio roles: `voice-director`, `voice-casting`, `narration`, `audio-qa`). The orchestrator assigns work based on dependencies and scene requirements. Agents must use Canonical Video IR and shared artifact contracts, avoid conflicting writes, and never report unverified renders as complete.
