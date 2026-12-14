# Widget generation benchmark

Measure from the closed chat fence to the first successful keyboard interaction with the revision that ultimately passes, and separately to the persisted verified record. Both revisions use the same synthetic spec, generated HTML, real Chromium, production widget service, chat store, builder loop, verification code, and sandboxed frame renderer. The harness mounts the real card in a scratch Chromium page and checks the slider output and chart geometry. It bypasses Next.js navigation and SSE transport in the timed path. The repo's browser smoke suite covers Next.js separately.

The simulated provider spends 900 ms per HTML revision and 180 ms on each control request in warm, cold, and repair runs. The fast scenario uses 150 ms and 75 ms. Warm, repair, and fast runs reuse a prewarmed verification page. Cold runs time a fresh Chromium launch and retirement, with the learner browser already open. The repair fixture throws 500 ms after loading its first document and requires a corrected document. The passing document and observation window are identical across revisions. The harness uses scratch chat data, empty auth, separate browser profiles, and a simulated provider.

## Reproduce

Use the project's supported Node version, run `npm ci`, and set `CHROME_PATH` to an installed Chrome or Chromium executable. From the optimized checkout, export the baseline sources into a temporary directory. The baseline uses the same lockfile, so it can share the dependency installation.

```bash
candidate="$PWD"
baseline="$(mktemp -d)"
git archive 16518046 | tar -x -C "$baseline"
ln -s "$candidate/node_modules" "$baseline/node_modules"
mkdir -p "$baseline/scripts/benchmarks"
cp scripts/benchmarks/widget-generation.ts "$baseline/scripts/benchmarks/"
for run in {1..5}; do
  for scenario in warm cold repair fast; do
    (cd "$baseline" && node --import tsx scripts/benchmarks/widget-generation.ts "$scenario")
    node --import tsx scripts/benchmarks/widget-generation.ts "$scenario"
  done
done
```

The JSON emits browser load and verification time, time spent in simulated generation and control requests, request count, widget admission and queue wait, first delivery, first usable interaction, and verified persistence.

## Results

Five alternating runs per treatment and scenario on Linux with Node 26.15.0 and Chromium 159.0.8154.6. Times are median seconds, with min–max in parentheses.

| Scenario | First usable before → after | Fully verified before → after | Model requests before → after |
| --- | --- | --- | --- |
| Warm | 3.50 (3.47–3.56) → 1.03 (1.02–1.15) | 3.38 (3.34–3.43) → 2.99 (2.97–3.08) | 3 → 1 |
| Fast simulated provider, warm browser | 2.51 (2.45–2.51) → 0.38 (0.28–0.42) | 2.40 (2.37–2.40) → 2.28 (2.22–2.30) | 3 → 1 |
| Cold | 3.78 (3.76–3.91) → 1.28 (1.26–1.58) | 3.68 (3.64–3.82) → 3.30 (3.28–3.55) | 3 → 1 |
| Delayed error and repair | 6.61 (6.60–6.64) → 3.98 (3.97–4.10) | 6.49 (6.46–6.53) → 5.95 (5.93–6.06) | 5 → 2 |

In warm runs, median browser verification was 2.034 → 2.038 seconds and simulated generation stayed near 0.901 seconds. The removed control requests accounted for 0.361 seconds. The preview overlaps the two-second observation window with learner use. Cold startup takes roughly another quarter second to reach initial browser load. Median queue wait was under 1 ms in these unloaded runs. In the repair scenario, the learner still waits for the first revision's diagnostics before the builder can generate the corrected revision.

Live model latency and generated-content quality across providers remain unmeasured. As model generation takes longer, the same saved control requests and overlapped browser observation account for a smaller fraction of total latency.
