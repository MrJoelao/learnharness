# Test provider

A deterministic, scripted model provider for isolated QA runs (the UI launcher, e2e scenarios). It is **disabled by default and meant for launchers only**: nothing in the product selects it.

## Enabling

| Env var | Meaning |
| --- | --- |
| `LH_ENABLE_TEST_PROVIDER=1` | Registers provider `lh-test` in `piModels()` outside production. In production, or when the flag is unset or has any other value, the catalog omits the provider and slot validation rejects it as unknown. |
| `LH_TEST_PROVIDER_SCRIPT` | Absolute path to the active script (JSON). Read on every model call; a missing or invalid file fails that call with a clear error message. |

A plain `npm run dev` or `desktop:dev` started from a shell that exported `LH_ENABLE_TEST_PROVIDER=1` would show `lh-test` against your real data (dev only; production ignores the flag). Use the QA launcher instead, which isolates the data.

The provider has one model, `lh-test/scripted`, needs no credential, and passes the key gate (`providerKeyPresent`) because it has no key entry. Write the launcher's settings slots as:

```json
{ "version": 1, "models": {
  "strong": { "model": { "provider": "lh-test", "id": "scripted" } },
  "cheap":  { "model": { "provider": "lh-test", "id": "scripted" } },
  "vision": { "model": { "provider": "lh-test", "id": "scripted" } } } }
```

## Script

```ts
type Pacing = { tokensPerSecond?: number; chunkSize?: number }; // chunkSize in 4-char tokens
type Common = { when?: { userIncludes: string }; delayMs?: number; pacing?: Pacing };
type Step = Common & (
  | { kind: "text"; content: string; repeat?: number }
  | { kind: "longText"; paragraphs: number; seed?: string; codeBlocks?: number }
  | { kind: "error"; message: string; code?: string }            // error text: "code: message"
  | { kind: "timeout"; afterMs?: number }                        // never answers until aborted; with afterMs, errors "timeout: ..." after it
  | { kind: "toolCall"; name: string; arguments: Record<string, unknown>; id?: string; text?: string }
);
type Script = { steps: Step[] };
```

Unknown keys are rejected. Example:

```json
{ "steps": [
  { "kind": "toolCall", "name": "ls", "arguments": { "path": "." } },
  { "kind": "text", "content": "Done." },
  { "kind": "text", "content": "Easter egg.", "when": { "userIncludes": "magic" } } ] }
```

- `delayMs` (any step) waits before the first token and honors abort. Without `pacing`, text streams as fast as the event loop allows; set `tokensPerSecond` and `chunkSize` to see progressive rendering.
- `longText` is generated from `seed` with a fixed PRNG, so the same script always yields the same text.
- `toolCall` emits a real tool call. The tool runs through the normal runtime and its authorization checks. The next step is the reply after the tool result.
- Structured/JSON-mode output is not a provider feature in this app (structure goes through tool calls), so there is no separate step kind.

## Progress

Progress is tracked **per conversation**, keyed by the stream's `sessionId` (the chat id), falling back to a hash of the first user message, and namespaced by script path (a different script file starts fresh). Each step is used once. Selection per call: the first unused step whose `when.userIncludes` is contained in the last user message; otherwise the first unused step without `when`. When nothing is left, the reply is the fixed text `[lh-test] script exhausted` (a repeated tool call would loop forever). Progress lives in process memory: restarting the server restarts the script.

## Layout

`src/agent/test-provider/` holds the schema (zod), the deterministic text generator and the provider, built on pi-ai's faux core. Example scripts live in `scripts/ui/test-provider-scripts/`. Tests: `tests/provider-test-provider.test.ts`.
