# Verify Run Ledger — 2026-07-30T01-31-49Z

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
{"unitId":"01-cover-and-contents","slicePath":"01-cover-and-contents.md","sha256":"4e72660e0519d5e380e11d16f20585125beb781564790d8201cdbf8e71d40cbb","recordedAt":"2026-07-30T01:40:00.500Z","rangeId":"1-2"}
{"unitId":"01-setting-the-table","slicePath":"01-setting-the-table.md","sha256":"d361f9c847734a776bc247880d419c95805fe08e42d3f46d65b2c5766f138c38","recordedAt":"2026-07-30T01:40:01.500Z","rangeId":"1-2"}
{"unitId":"01-day-structure","slicePath":"01-day-structure.md","sha256":"de125a5e0a06929a5aef874c94ad0fa878ef3763e5a1dfaae597641571f4125c","recordedAt":"2026-07-30T01:40:02.500Z","rangeId":"1-2"}
{"unitId":"02-order-cards","slicePath":"02-order-cards.md","sha256":"3c569fd23f9e91b5191e4e71f1652ad11f6dfe2ff0e05ee9e5657c41f5bde503","recordedAt":"2026-07-30T01:40:03.500Z","rangeId":"1-2"}
{"unitId":"02-attack-examples","slicePath":"02-attack-examples.md","sha256":"b2c9dafe4de6d44dd9592eca60d7b89a4a75fd9bffd8231ed38fb042da5375d0","recordedAt":"2026-07-30T01:40:04.500Z","rangeId":"1-2"}
{"unitId":"02-fall-of-a-keep","slicePath":"02-fall-of-a-keep.md","sha256":"8a2c890a1871e621b99fba50f2cab0e278691aa5f5571a1b5137e66c8337c69b","recordedAt":"2026-07-30T01:40:05.500Z","rangeId":"1-2"}
{"unitId":"02-advice","slicePath":"02-advice.md","sha256":"cdb8f8e562ee185c3a22b04f682adb08625811256053d9c3e1871287c7a2670e","recordedAt":"2026-07-30T01:40:06.500Z","rangeId":"1-2"}
{"kind":"range-complete","rangeId":"1-2","recordedAt":"2026-07-30T01:40:07.500Z"}
{"kind":"classification","pairId":"pages-1-2","units":["01-cover-and-contents","01-setting-the-table","01-day-structure","02-order-cards","02-attack-examples","02-fall-of-a-keep","02-advice"],"liveSlices":["rulebook/01-setup-and-day-structure.md","rulebook/02-order-cards-and-nightfall.md"],"stagedSlices":["01-cover-and-contents.md","01-setting-the-table.md","01-day-structure.md","02-order-cards.md","02-attack-examples.md","02-fall-of-a-keep.md","02-advice.md"],"provenance":"source-changed","ruleDelta":"contradictory","stale":true,"evidence":"Rule-bearing lines compared one by one after the presentation notes of both passes were set aside. One delta changes play: pass 1 reads 'more bells ... carried out first' in the NOON rule and pass 2 reads 'fewer bells ... carried out first'. Both cannot be true of one printed sentence, and they reverse who goes first whenever the bells differ. The other deltas (the spelling of a credit, 'next to you' for 'in front of you') are cosmetic by the consequence test. | Pass 1 quote: \"The Order with more bells is carried out first. Orders with equal bells are carried out together.\" | Pass 2 quote: \"The Order with fewer bells is carried out first. Orders with equal bells are carried out together.\"","recordedAt":"2026-07-30T01:41:59.573Z","quotedPass1":"The Order with more bells is carried out first. Orders with equal bells are carried out together.","quotedPass2":"The Order with fewer bells is carried out first. Orders with equal bells are carried out together."}
<!-- boardsmith:verify-run:end -->
