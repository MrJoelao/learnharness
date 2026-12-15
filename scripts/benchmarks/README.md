# Widget generation benchmark

Measure from the closed chat fence to the first successful keyboard interaction with the revision that ultimately passes, and separately to the persisted verified record. Both revisions use the same synthetic spec, generated HTML, real Chromium, production widget service, chat store, builder loop, verification code, and sandboxed frame renderer. The harness mounts the real card in a scratch Chromium page and checks the slider output and chart geometry. It bypasses Next.js navigation and SSE transport in the timed path. The repo's browser smoke suite covers Next.js separately.

The simulated provider spends 900 ms per HTML revision and 180 ms on each control request in warm, cold, and repair runs. The fast scenario uses 150 ms and 75 ms. Warm, repair, and fast runs reuse a prewarmed verification page. Cold runs time a fresh Chromium launch and retirement, with the learner browser already open. The repair fixture throws 500 ms after loading its first document and requires a corrected document. The passing document and observation window are identical across revisions. The harness uses scratch chat data, empty auth, separate browser profiles, and a simulated provider.

## Reproduce

Use the project's supported Node version, run `npm ci`, and set `CHROME_PATH` to an installed Chrome or Chromium executable. From the optimized checkout, export the baseline and first iteration into a temporary directory. Both use the same lockfile, so they can share the dependency installation.

```bash
candidate="$PWD"
comparison="$(mktemp -d)"
for revision in 16518046 775a700a; do
  mkdir "$comparison/$revision"
  git archive "$revision" | tar -x -C "$comparison/$revision"
  ln -s "$candidate/node_modules" "$comparison/$revision/node_modules"
  mkdir -p "$comparison/$revision/scripts/benchmarks"
  cp scripts/benchmarks/widget-generation.ts "$comparison/$revision/scripts/benchmarks/"
done
for run in {1..5}; do
  for scenario in repair warm fast cold; do
    (cd "$comparison/16518046" && node --import tsx scripts/benchmarks/widget-generation.ts "$scenario")
    node --import tsx scripts/benchmarks/widget-generation.ts "$scenario"
    if [[ "$scenario" == repair ]]; then
      (cd "$comparison/775a700a" && node --import tsx scripts/benchmarks/widget-generation.ts "$scenario")
    fi
  done
done
```

The JSON emits browser load and verification time, time spent in simulated generation and control requests, request count, widget admission and queue wait, first delivery, first usable interaction, and verified persistence.

## Results

Five alternating runs per treatment and scenario on Linux with eight available logical CPUs, Node 26.15.0 and Chromium 159.0.8154.6. Times are median seconds, with min–max in parentheses.

| Scenario | First usable before → after | Fully verified before → after | Model requests before → after |
| --- | --- | --- | --- |
| Warm | 3.472 (3.458–3.507) → 1.052 (1.023–1.138) | 3.355 (3.339–3.394) → 2.992 (2.976–3.005) | 3 → 1 |
| Fast simulated provider, warm browser | 2.501 (2.450–2.556) → 0.388 (0.280–0.445) | 2.393 (2.357–2.418) → 2.281 (2.223–2.306) | 3 → 1 |
| Cold | 3.793 (3.767–4.018) → 1.346 (1.283–1.357) | 3.692 (3.669–3.902) → 3.338 (3.316–3.364) | 3 → 1 |
| Delayed error and repair | 6.594 (6.510–6.639) → 2.495 (2.456–2.519) | 6.460 (6.424–6.524) → 4.427 (4.399–4.456) | 5 → 2 |

In warm runs, median browser verification was 2.037 → 2.049 seconds and simulated generation stayed near 0.90 seconds. Removing two control requests saves 0.361 seconds. The preview overlaps the full two-second observation window with learner use. In the first iteration the faulty preview was withdrawn early, but the builder still waited through that window. Starting the repair as soon as the fault is known moved median first usable time from 3.968 (3.959–4.021) to 2.495 seconds, and verified time from 5.903 (5.899–5.981) to 4.427 seconds. Both versions use two model requests and verify the clean revision for the full window.

Median queue wait was approximately 1 ms in these unloaded, single-widget runs. Cold initial verification load took 0.298 seconds versus 0.008 warm. Even fully overlapping that extra startup with generation could save at most about 0.29 seconds in this scenario. A 10× warm result would require first use in 0.347 seconds, while the simulated provider alone spends 0.90 seconds generating the complete document. Further work on that case needs to shorten the output required before first use, such as via reusable drawing primitives or a shorter first interactive revision.

The measured first-use speedups are 3.30× warm, 6.45× with the fast simulated provider, 2.82× cold, and 2.64× after repair. Live model latency, generated-content quality across providers, and contended verification queues remain unmeasured.

## Real models

The sections above measure the earlier tool-based builder against a simulated provider. The builder now streams plain text, so the simulated provider in `widget-generation.ts` does not describe it.

`widget-live/live.ts` times one build with a real model and appends a row to `<outDir>/results.jsonl`:

```bash
node --import tsx scripts/benchmarks/widget-live/live.ts new matrix claude-code/haiku:medium /tmp/widget-live
```

To time another revision, copy the directory into a checkout of it. `checks.ts` lists the defects the host measures in saved widgets, `judge.ts` exercises them and takes screenshots; `grade.ts` has a blind model look for errors.

Ten requests that were not used for tuning, two builds each, `claude-code/haiku` at medium:

| | Builds delivered | First usable, median (max) | Complete, median | Output tokens, median |
| --- | ---: | ---: | ---: | ---: |
| Tool-based builder | 16 of 20 | 58.4 s (124.3 s) | 60.4 s | 14.6k |
| Streaming builder | 20 of 20 | 5.8 s (42.9 s) | 19.4 s | 3.9k |

The grader found a major content error in 5 of the 16 and 7 of the 20 delivered widgets. Token counts leave out cancelled racers. Times start at the builder call, so they exclude the tutor's own turn and the app's transport.
