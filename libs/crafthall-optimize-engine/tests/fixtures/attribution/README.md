# Attribution fixture

One session in the layout Claude Code writes (`<session>.jsonl` and `<session>/subagents/agent-*.jsonl` with
`agent-*.meta.json`), made by hand with the record fields Claude Code 2.1.33x writes for attribution: `attributionAgent`
and `attributionSkill` on assistant records, `agentType` in a subagent's meta file. Usage per request: input 10,
output 100 (300 on the third main request), cache read 1,000, cache write 500 in subagent requests.

- main conversation: 4 requests, two charged to the skill `release-notes` → 1,110 + 1,110 + 1,110 + 1,310 = 4,640 tokens
- docs-writer: 3 requests (attributionAgent and meta), the first charged to the skill `style-guide` → 3 × 1,610 = 4,830
- code-reviewer: 2 requests (attributionAgent and meta) → 3,220
- test-runner: 2 requests (meta only, no attributionAgent) → 3,220
- agent-a4: 1 request with no cache write, no meta and no attribution → "subagent, type not recorded", 1,110
- total 17,020 tokens in 12 requests; skills: release-notes 2,420, style-guide 1,610
