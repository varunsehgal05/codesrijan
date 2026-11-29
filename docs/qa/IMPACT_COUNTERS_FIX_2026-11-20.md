# Homepage Impact counters fix

## Confirmed source defects

- Homepage initialized counts to 4000 hackers, 630 projects, 11500 registrations and 600 colleges. Stats request failure retained these invented numbers.
- Counter loading depended on the separate active-event request, exposing placeholders before stats returned.
- College count forced a minimum of one and included blank/duplicate college values and staff colleges.

## Changes

- Counts start unknown and display a loading ellipsis; only a complete response of nonnegative safe integers updates them. Genuine zero counts display zero.
- Failed requests display an unavailable notice and Retry. Previously loaded counts are explicitly described as potentially stale on failure.
- Poll public stats every minute with request timeout and unmount cancellation. Event loading no longer controls counters.
- Display exact counts without a misleading plus suffix.
- Count distinct nonempty student college names with case/whitespace normalization; empty data returns zero.
- Existing backend definitions remain: hackers are student user records, projects are Project records, registrations exclude records explicitly marked isTest. User schema has no isTest flag, so no new heuristic QA-account exclusion was invented.

## Verification

- Backend syntax check passed.
- Executed isolated source-effect harness: genuine zero, valid counts, malformed response, negative response, offline request, and college empty/normalization checks passed. Harness checked 60-second refresh registration and cleanup.
- Full TypeScript check failed on existing unrelated store, workspace, profile, timeline and role portal diagnostics. No homepage index diagnostic was emitted.
- These are local code fixes; no deployment or production data writes were performed by this workstream. Live browser verification after deployment remains required.
