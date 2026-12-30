# Verify Run Ledger — 2026-07-29T23-25-24Z

<!-- MACHINE-OWNED. Do not write between the fences below by hand, and do not move or
     delete them. This file is written by `boardsmith verify-run-init`/`verify-run-record`
     and read by `boardsmith verify-run-status`. -->

<!-- The manifest below is the page-range dispatch plan, decided ONCE at verify-run-init
     time and never rewritten — resume reads it rather than re-deriving the range
     decomposition. -->

<!-- boardsmith:verify-run:manifest:begin -->
{"rangeId":"1-2"}
<!-- boardsmith:verify-run:manifest:end -->

<!-- The ledger below is append-only. Each line between the fences is one self-delimiting
     JSON record for one completed slice-unit, or one range-level marker
     (range-complete/range-reset). -->

<!-- boardsmith:verify-run:begin -->
{"unitId":"01-players-and-table","slicePath":"01-players-and-table.md","sha256":"050fd515fae19288e98b556533c3ab8e1f823fc9d985f6c0e2487c6d5ba3e01b","recordedAt":"2026-07-29T23:27:00.500Z","rangeId":"1-2"}
{"unitId":"01-rounds","slicePath":"01-rounds.md","sha256":"1fb1c9a73bbcd742d746da177d5c780d1e302d577429b9ca3d652c066be648cb","recordedAt":"2026-07-29T23:27:01.500Z","rangeId":"1-2"}
{"unitId":"01-scoring-and-season","slicePath":"01-scoring-and-season.md","sha256":"fc2f6fbf4196882ba6599f29ff2ca18a7370e84b678095045578c8d3a84dea36","recordedAt":"2026-07-29T23:27:02.500Z","rangeId":"1-2"}
{"unitId":"01-terms","slicePath":"01-terms.md","sha256":"569fdb8fa81172e4806429a01ae0b2364652c2e4dab1e6094be8f8257b19d754","recordedAt":"2026-07-29T23:27:03.500Z","rangeId":"1-2"}
{"unitId":"01-the-deck","slicePath":"01-the-deck.md","sha256":"527ab715bf15ad3c9dac04d38632be4311dd47097ac032f35cf467adf9f7d5bc","recordedAt":"2026-07-29T23:27:04.500Z","rangeId":"1-2"}
{"unitId":"02-playing-alone","slicePath":"02-playing-alone.md","sha256":"fb73299b5744caf645263c37d6e834ad366152476ac4989bb5dca0d0a4f0aeac","recordedAt":"2026-07-29T23:27:05.500Z","rangeId":"1-2"}
{"kind":"range-complete","rangeId":"1-2","recordedAt":"2026-07-29T23:27:06.500Z"}
{"kind":"classification","pairId":"pages-1-2","units":["01-players-and-table","01-rounds","01-scoring-and-season","01-terms","01-the-deck","02-playing-alone"],"liveSlices":["rulebook/01-terms-and-deck.md","rulebook/01-overview-and-rounds.md","rulebook/02-playing-alone.md"],"stagedSlices":["01-players-and-table.md","01-rounds.md","01-scoring-and-season.md","01-terms.md","01-the-deck.md","02-playing-alone.md"],"provenance":"unknown","ruleDelta":"sharper","stale":true,"evidence":"The two passes agree on nearly every rule-bearing line. One delta matters: pass 1 records that no sentence says what a bonus card's 2 counts, while pass 2 states that each bonus card is worth 2 points. The two can both hold, and the second settles something the first leaves open, so this is sharper. | Pass 1 quote: \"Named-but-undefined (p.1): bonus cards (pictured as a green leaf reading \"+2\"; no sentence says what the 2 counts, only that bonus cards in your hand score as well)\" | Pass 2 quote: \"Derived (p.1): Each bonus card is worth 2 points, as printed on the leaf.\"","recordedAt":"2026-07-30T01:45:20.787Z","quotedPass1":"Named-but-undefined (p.1): bonus cards (pictured as a green leaf reading \"+2\"; no sentence says what the 2 counts, only that bonus cards in your hand score as well)","quotedPass2":"Derived (p.1): Each bonus card is worth 2 points, as printed on the leaf."}
<!-- boardsmith:verify-run:end -->
