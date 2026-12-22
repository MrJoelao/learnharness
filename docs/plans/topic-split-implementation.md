# Piano di implementazione dettagliato: topic split (v4)

Base: design v2 approvato ([`topic-split-design.md`](topic-split-design.md)) + "un solo argomento = niente cartella, la chat argomento prende il posto della chat di preparazione".
v4 = v3 corretto con il secondo giro di revisioni (Gemini, GPT, Claude). Tabella delle correzioni in fondo.
Checkout: /home/joel/.t3/worktrees/learnharness/t3-a7c2fd15-3c21a9547627707e.

Convenzioni: layering da AGENTS.md; nessun nuovo `eslint-disable`/`any`/`@ts-expect-error`/skip; `npm run verify` verde a fine fase; un commit per fase. Testi dell'interfaccia: **in italiano** (decisione dell'utente), elencati in Fase 4. L'app non ha un sistema di traduzioni: le stringhe vanno scritte direttamente nei componenti. I testi rivolti al modello (prompt, marker `topic-seed`, ack dei tool) restano in inglese come il resto dei prompt.

Updated 2026-12-22: the user decided the UI copy is in English. The Italian lists below are kept as the original plan.

## Principio centrale (cambiato in v4)

**I tool non producono effetti. Il commit è il turno salvato.**
- `prepare_topic` e `split_into_topics` validano soltanto (contro il record salvato PIÙ i messaggi vivi del turno in corso) e restituiscono un ack.
- Le chat figlie vengono create **solo dopo** che `persistTurn` ha scritto su disco il turno con la `split_into_topics` riuscita, leggendo tutto dal transcript durevole.
- Se il turno viene abortito prima che la chiamata e il suo risultato siano salvati, non è successo niente: nessun orfano.

Un unico predicato governa tutto: una chat è **sigillata** se è dormiente (`pendingStart`) oppure se ha una split riuscita non ancora ritirata. Una chat sigillata non accetta turni, wake, side chat, branch né rewind.

## Fatti del codice usati

| Fatto | Dove |
| --- | --- |
| I tool leggono lo stato da `chatStore.getChat(chatId).messages` (solo il salvato) | `src/agent/tools/probe.ts:69` |
| Il turno arriva su disco solo in `persistTurn`, dentro `settleTurn` (anche l'output trattenuto su abort) | `src/server/chat-handler/settlement.ts:107-112`, `src/server/turn-service.ts:59` |
| Materiale risolto da `materialPathFor(doc.sourceId)`, fallback `doc.path` | `src/server/chat-handler/agent.ts:110` |
| `createChat` genera id e scrive; `branchChat` copia tutto salvo usage/resume | `src/store/chats.ts:43,189` |
| Lettura record: controlla la versione e poi fa cast del JSON | `src/store/chats.ts:76` |
| `listChats` proietta ogni transcript | `src/store/chats.ts:102` |
| `ChatDirectoryItem` (`src/core/chat-organization.ts:30`), `ChatDirectoryEntry` (`src/core/directory.ts:14`), proiezione `chatItems` (`src/server/chat-organization.ts:56`), `src/server/directory.ts:117` | |
| `applyOrganizationAction(state, action, itemKeys, newFolder: {id, createdAt})` accetta id cartella esplicito; store `organizationV2Store` | `src/core/organization.ts:594`, `src/store/chat-organization.ts` |
| Ingresso turni: `openingGate` | `src/server/chat-handler/gates.ts:105` |
| 403 per `steers` su provider in abbonamento senza consenso background | `src/server/chat-handler/gates.ts:130` |
| Pump dei wake e `restoreProbeHandoff` | `src/server/jobs.ts:625-651,849` |
| `TurnInput = ChatInput \| SteerInput`, `ChatInput` include `text`, `continue`, … | `src/core/input-events.ts:65-91` |
| Clean-stop: `makeQuestionStopper` | `src/agent/teacher-agent.ts:229` |
| Continuazione client: `needsContinuation` | `src/core/native-messages/continuation.ts:152` |
| Convenzione per assistant sintetici: `api: "faux", provider: "synthetic"`, usage zero, `stopReason: "toolUse"` | `src/core/native-messages.ts:420-439`, `input-cause.ts:78-81` |
| I marker custom arrivano al modello come messaggio utente | `src/core/native-messages/llm-projection.ts:138-149` |
| ACP rende i marker come contesto host | `src/agent/antigravity/handoff.ts:31` |
| Proiezione UI dei marker: `projectMarker` | `src/core/view.ts:438-441` |
| Il parse della card `probe_done` usa lo stesso schema del tool | `src/core/tool-parts.ts:57,156` |
| Risposta ask: `answers[{label,value,index}]`, vuota con solo "Other"/"don't know"; `value` opzionale (default = label) | `src/core/question-core.ts:46,855-879` |
| Barrel `src/core/index.ts` promette moduli browser-safe | `src/core/index.ts:1-4` |
| Pagina chat: `getChat` o `notFound`; recupera i widget all'apertura | `app/chat/[id]/page.tsx:15-30` |
| Eventi: `ServerEvents` + `SERVER_EVENT_TYPES` | `src/core/events.ts:23,63` |

---

## Fase 1: core (puro, browser-safe)

### 1.1 Schemi

`src/core/contracts/probe.ts`: estrarre `probeAssessmentSchema` **identico** a oggi (nessun limite nuovo) e ricomporre `probeDoneInputSchema`. Il lock resta. `probe_done` e la sua card non cambiano.

`src/core/contracts/topic-split.ts` (nuovo):
- `boundedAssessmentSchema`: come `probeAssessmentSchema` ma con `strands maxItems 12`, `strand maxLength 200`, `assessment maxLength 2000`, `summary maxLength 2000`. Usato solo da `prepare_topic`.
- `materialRangeSchema` (union `pages` / `whole`), `prepareTopicInputSchema` `{ topicId: /^t\d{1,2}$/, title 1..80, goal 1..600, material 1..8, assessment: boundedAssessmentSchema }`, `splitIntoTopicsInputSchema` `{ subject 1..80 }`, lock tipo/schema.

### 1.2 `src/core/topic-split.ts` (nuovo, esportato dal barrel)

```ts
export type MaterialRange = { kind: "pages"; sourceId: string; fromPage: number; toPage: number } | { kind: "whole"; sourceId: string };
export interface PreparedTopic { topicId: string; title: string; goal: string; material: MaterialRange[]; assessment: ProbeAssessment }
export interface PendingStart { topicTitle: string; goal: string; assessment: ProbeAssessment }
export interface StudyGroupLink { groupId: string }
export interface SplitCommit { subject: string; topics: PreparedTopic[] } // ordine = ordine delle opzioni della domanda

export const TOPIC_OPTION_VALUE = /^t\d{1,2}$/;
export const MAX_TOPICS_HARD = 20;

/** La domanda degli argomenti: l'ultima ask_user_question multiSelect RISPOSTA i cui
 *  value delle opzioni corrispondono TUTTI a TOPIC_OPTION_VALUE. Altre multiSelect
 *  del probing non la sostituiscono. */
export function topicQuestion(messages: readonly LhMessage[]): { offered: string[]; chosen: string[] } | null;

/** prepare_topic riuscite (call + result non-errore, details.ok), ultima per topicId. */
export function preparedTopics(messages: readonly LhMessage[]): Map<string, PreparedTopic>;

/** La split riuscita nel transcript (call + result ok), con il SplitCommit risolto
 *  dagli input congelati nel risultato (vedi 3.1). */
export function committedSplit(messages: readonly LhMessage[]): SplitCommit | null;

/** Controllo economico sulla coda: l'ultimo toolResult è una split riuscita. */
export function endsInCommittedSplit(messages: readonly LhMessage[]): boolean;

/** Problemi della split: domanda mancante o con risposta vuota; insieme preparato
 *  ≠ insieme scelto; > MAX_TOPICS_HARD; split già presente. */
export function splitProblems(messages: readonly LhMessage[]): string[];

/** Pagine dai marcatori `--- Page N ---`; validazione contro primo/ultimo presente; buchi ammessi. */
export function pageIndex(markdown: string): ...; export function slicePages(...): ...;
export function topicMaterial(topic: PreparedTopic, docs: ...): { ok: true; text: string } | { ok: false; error: string };
export function preparedTopicProblems(topic: PreparedTopic, docs: ...): string[]; // sourceId noti; "pages" solo con marcatori

/** Sigillo: dormiente o split non ritirata. */
export function isSealed(record: Pick<ChatRecord, "pendingStart" | "messages">): boolean;
```

Nessun hash qui (gli id stanno nel server, 2.2).

### 1.3 Record, summary, confine di lettura

`src/core/contracts/chat.ts`:
- `ChatRecord.pendingStart?: PendingStart`, `studyGroup?: StudyGroupLink`, `replacesChatId?: string` (su **ogni** chat argomento: id della chat di preparazione), `topicSplitMaterializedAt?: string` (sulla chat di preparazione).
- `SourceDocumentRef.origin?: MaterialRange[]`.
- `ChatSummary.dormant: boolean`, `studyGroupId?: string`, `replacesChatId?: string`; `ChatDirectoryItem` e `ChatDirectoryEntry`: `dormant?: boolean`, `studyGroupId?: string`.

Confine: `src/store/chats.ts` `getStoredChat` chiama `sanitizeTopicFields(record)` (core, puro): elimina `pendingStart` se `kind === "practice"` o `messages.length > 0`, o se non passa lo schema; elimina `studyGroup`/`replacesChatId`/`origin` malformati; log una riga. Lo stesso controllo vale alla creazione (2.1). `CURRENT_CHAT_VERSION` resta 2.

### 1.4 Continuazione e marker `topic-seed`

- `continuation.ts`: `needsContinuation` → false quando la coda è una split riuscita (`endsInCommittedSplit`).
- Nuovo `customType: "topic-seed"` (details `{ topicTitle, goal }`, content = testo in inglese "Lesson topic: <title>. Goal: <goal>"). Punti da aggiornare, tutti con test:
  - `src/core/native-messages.ts` (union dei customType, costruttore `topicSeedMarker`);
  - `src/core/native-messages/input-cause.ts` `CUSTOM_CAUSES` → `"neutral"`;
  - `src/core/view.ts` `projectMarker` → card "Argomento della lezione" (titolo + obiettivo), non una bolla dello studente;
  - `src/server/pi/native-confirmed-inputs.ts:26`, `src/core/session-markdown.ts` (export: sezione "Argomento della lezione" con l'obiettivo), `src/core/side-chat/lesson-markdown.ts` (segmenti della lezione);
  - `llm-projection.ts`: già lo appiattisce in messaggio utente, nessuna modifica; ACP (`antigravity/handoff.ts`): contesto host, nessuna modifica;
  - compattazione: verificare che il riassunto conservi l'obiettivo senza attribuirlo allo studente.
  Dove i rami sono catene di `if`, aggiungere un test di proiezione per ciascuno (il compilatore non segnala il caso mancante).
- `src/core/chat-cut.ts` `branchCut`: nessun punto di branch dentro il seme (marker + assistant `probe_done` sintetico + toolResult). `rewindableMessageIds` non cambia (considera solo messaggi `user`).

### 1.5 Settings

`TeachingSettings.maxTopics?: number`, sanitizer intero clamp 2..20; `DEFAULT_MAX_TOPICS = 8`, `effectiveMaxTopics`. Usato solo nel prompt e come numero massimo di opzioni della domanda; la split controlla `MAX_TOPICS_HARD` e l'insieme offerto (cambiare l'impostazione a metà non blocca la split).

### Test fase 1

`tests/topic-split.test.ts` + casi nei test esistenti di continuation/settings/probe/view/session-markdown:
- `topicQuestion`: una multiSelect di probing successiva non sostituisce quella degli argomenti; value non `t\d+` ignorati; risposta solo "Other" → `chosen: []`.
- `preparedTopics`: ultima vince; risultati d'errore ignorati.
- `splitProblems`: manca/avanza argomento, scelta di 1, scelta vuota, > 20, split già presente.
- `committedSplit`/`endsInCommittedSplit`.
- Pagine: buchi, fuori range, from>to; `whole` su MD; più documenti.
- `sanitizeTopicFields`: practice+pendingStart, pendingStart+messaggi, campi malformati.
- `needsContinuation` false dopo split ok, true dopo split rifiutata.
- `probeDoneInputSchema` invariato: una fixture con assessment > 2000 caratteri continua a fare il parse.
- Proiezioni del `topic-seed` (view, markdown, lesson segments, llm).

---

## Fase 2: server

### 2.1 Store

`src/store/chats.ts` e porta `ChatStore` (`src/core/ports.ts`):
- `createChatRecord(record)`: id esplicito, scrive solo se il file non esiste, applica `sanitizeTopicFields`, emette `chats-changed` solo se crea. Restituisce `{ created, record }`.
- `seedPendingChat(id, seed: LhMessage[]): "seeded" | "not-dormant" | "missing"`: una scrittura atomica (`writeChat(..., true)`) che imposta `messages = seed` e rimuove `pendingStart`, solo se `pendingStart` presente.
- `markSplitMaterialized(id, at)`.
- `listChats`: aggiungere i nuovi campi alla destrutturazione; proiettare `dormant`, `studyGroupId`, `replacesChatId`.
- `branchChat`: non copia `pendingStart`, `studyGroup`, `replacesChatId`, `topicSplitMaterializedAt`.
- Aggiornare i test doubles e le fixture di `ChatSummary` che ora richiedono `dormant` (es. `tests/plugin-integration.test.ts:102`).

### 2.2 `src/server/topic-split.ts` (nuovo)

```ts
export type SplitOutcome = { ok: true; firstChatId: string; chatIds: string[] } | { ok: false; error: string };

// id deterministici (node:crypto, solo server)
function groupIdFor(setupId: string): string;                    // "folder_grp_" + 12 hex
function topicChatIdFor(setupId: string, topicId: string): string; // "chat_tp_" + 16 hex
function topicMaterialIdFor(setupId: string, topicId: string): string; // "mat_" + 12 hex

/** Crea ciò che manca dal SplitCommit DUREVOLE della chat di preparazione. */
export function materializeSplit(setupId: string): SplitOutcome;
/** Obbligo di ritiro: materializza (se non già fatto), annulla i job della chat, cancella, verifica, emette. */
export async function retireSetupChat(setupId: string): Promise<"retired" | "not-owed" | "retry-later">;
/** Avvio: scansione con endsInCommittedSplit. */
export async function recoverTopicSplits(): Promise<void>;
/** Redirect: prima chat (ordine del gruppo) esistente e non archiviata con replacesChatId === id. */
export function replacementFor(chatId: string): string | null;
```

`materializeSplit(setupId)`:
1. `record = getChat(setupId)`; `commit = committedSplit(record.messages)`; null → errore.
2. Se `record.topicSplitMaterializedAt` → restituisce gli id calcolati senza creare nulla (i retry successivi e un secondo dispositivo con il record sincronizzato non ricreano chat cancellate dallo studente).
3. File di materiale: `topicMaterial(...)` leggendo ogni documento con la stessa regola di `agent.ts:110` (`materialPathFor(sourceId)` se esiste, altrimenti `doc.path`); scrittura atomica se diverso.
4. Chat figlie, nell'ordine del commit, con `createChatRecord`: `id = topicChatIdFor`, `title`, `createdAt = now + i ms`, `messages: []`, `teachingStyle` e `settings` della chat di preparazione, `sourceDocuments: [{ sourceId: materialId, name: title, path: materialPathFor(materialId), origin }]`, `pendingStart`, `studyGroup` (solo se N>1), `replacesChatId: setupId`.
5. Organizzazione con `organizationV2Store.read()` → una sola `write()`:
   - genitore = cartella della chat di preparazione se esiste e non è archiviata, altrimenti radice;
   - N>1: `applyOrganizationAction(org, { action: "create-folder", name: subject, parentId }, itemKeys, { id: groupId, createdAt })` solo se la cartella non esiste; poi placement `chat:<id>` `{ folderId: groupId, order: i }` per le figlie senza placement;
   - N=1: placement della figlia = quello della chat di preparazione (stessa cartella e `order`), se non ne ha già uno.
6. `markSplitMaterialized(setupId, now)`.

`retireSetupChat(setupId)` (serializzato per chat con una mappa di promesse in corso):
- non dovuta se il record non esiste o `committedSplit` è null;
- `isTurnRunning` → `retry-later`;
- `materializeSplit`; errore → `retry-later` + log;
- annulla i job ancora in corso della chat di preparazione (sono inutili dopo la split) con il meccanismo esistente di abort dei job (`fireJobAbort`/job store);
- `deleteChatSession(setupId, "preserve-graph")`; esito non ok → `retry-later`;
- record ancora presente → `retry-later`;
- `emit("chat-replaced", { from: setupId, to: firstChatId })` → `retired`.

Chiamanti:
- `settleTurn`: dopo `persistTurn`, rilegge il record; se `endsInCommittedSplit(record.messages)` → salta `maybeExtract` e `kickSettledCompaction`. Ordine esistente invariato (`releaseOwnership`, `unregisterLiveAgent`, `settleSteers`, `reconcileUserSteers`); alla fine `void retireSetupChat(chatId)`. Lo steer repump di `settleSteers` trova la chat sigillata e parcheggia (2.3).
- `listJobs` (poll del client): se `endsInCommittedSplit` → `void retireSetupChat(chatId)`.
- `instrumentation.ts`: `void recoverTopicSplits()` dopo i plugin, in try/catch con log.

### 2.3 Gate del sigillo (`isSealed`)

- `openingGate`: chat sigillata → 409 `{ code: "sealed" }` per ogni input, **tranne** `{ type: "start-lesson" }` su chat dormiente (2.4).
- Pump dei wake (`jobs.ts`, prima di `restoreProbeHandoff`): sigillata → `parked = true; return`.
- Side chat (`src/server/side-chat.ts`, ingresso ask): 409.
- Branch e rewind (`app/api/chats/[id]/branch`, `rewind`): 409.
- Pagina chat: niente `widgets.recover` su chat dormienti.
- Client: composer e dettatura disattivati su chat dormiente (fase 4).

### 2.4 Avvio come turno dello studente

Nuova variante `ChatInput` `{ type: "start-lesson" }` (`src/core/input-events.ts`, causa `learner`, foreground). Nessuna route separata: passa da `runChatTurn` come ogni input dello studente, quindi ammissione, archivio e provider sono gli stessi di un messaggio normale (nessun 403 da consenso background).

In `runChatTurn`/handler, per `start-lesson`:
1. `openingGate`: ammesso solo se `pendingStart` presente; altrimenti 409 `already-started` (doppio click o due finestre: innocuo).
2. Seme: `[topicSeedMarker(...), assistant sintetico { api: "faux", provider: "synthetic", model: "synthetic-probe-done", usage zero, stopReason: "toolUse", content: [toolCall probe_done { assessment }] }, toolResult probe_done { details: { ok: true }, PROBE_DONE_ACK_TEXT }]`, id dei messaggi deterministici dal chatId. `seedPendingChat`.
3. L'input del turno è lo steer `buildProbeHandoffSteer(chatId)` (lo stesso dell'handoff normale), quindi il turno costruisce il TEACHER (la seam `probe_done` è ora nel transcript) e scrive il piano.
4. Se il turno fallisce dopo il seme, la chat non è più dormiente e finisce con `probe_done`: si applicano il recupero esistente (`restoreProbeHandoff`) e l'interfaccia d'errore esistente per riprovare.

Verifica obbligatoria in implementazione: payload reali verso ogni engine (API pi, Claude Code, Antigravity ACP, ChatGPT) con il seme sintetico, tramite il test-provider e una prova manuale per gli engine nativi. Se un engine lo rifiuta, fermarsi e riportare (fallback da decidere con l'utente).

### 2.5 Redirect

- `app/chat/[id]/page.tsx`: se `getChat(id)` è null → `replacementFor(id)` → `redirect(...)`, altrimenti `notFound()`. La scansione costa una lettura delle chat, ma avviene solo per un id inesistente.
- Client: una 404 del refetch del record sulla chat aperta, quando arriva prima di `chat-replaced`, chiama la pagina (navigazione) che fa il redirect; nessuno stato in memoria.

### 2.6 Evento

`"chat-replaced": { from: string; to: string }` in `ServerEvents` e `SERVER_EVENT_TYPES`.

### Test fase 2

- `materializeSplit`: N=3 (chat dormienti, file con solo le pagine giuste, cartella con id deterministico e ordine); rieseguita non duplica; placement modificato dall'utente rispettato; con `topicSplitMaterializedAt` non ricrea una chat cancellata; N=1 senza cartella e con il placement della chat di preparazione; cartella del setup archiviata → radice.
- Crash: un'eccezione dopo la seconda chat, poi `retireSetupChat` completa e cancella.
- Turno abortito prima di salvare la split: nessuna chat creata, nessun obbligo.
- `retireSetupChat`: turno in corso, job in corso (vengono annullati), 503 di estrazione → retry; successo → record assente + evento.
- Gate: chat sigillata (dormiente e split non ritirata) rifiuta testo, continue, steers, side chat, branch, rewind; il pump parcheggia.
- `start-lesson`: primo avvio scrive il seme e fa partire il teacher; secondo → 409 `already-started`; provider in abbonamento senza consenso background → il turno parte comunque.
- `branchChat` non copia i campi del gruppo.
- `replacementFor`: prima figlia cancellata → seconda; tutte cancellate → 404.
- Sync: round-trip di una chat dormiente e di una chat di preparazione materializzata.

---

## Fase 3: agent

### 3.1 Tool (`src/agent/tools/topic-split.ts`)

```ts
export interface TopicSplitContext {
  chatId: string;
  chatStore: ChatStore;
  /** Messaggi del turno in corso non ancora salvati (dall'agent vivo). */
  liveMessages: () => readonly LhMessage[];
}
```

Stato visto dai tool = `chatStore.getChat(chatId).messages` + `liveMessages()`. Il chiamante (`proberAgent`) passa una closure sullo stato dell'agent (`agent.state.messages` o l'equivalente in pi-agent-core: verificare l'API, e il fatto che un toolResult della stessa batch sia già visibile).

- `prepare_topic`: rifiuta se `isSealed`-equivalente (split presente), probe concluso, `topicQuestion` assente, `topicId` non tra `chosen`, `preparedTopicProblems` (documenti dal record). Ok → `{ text: "Topic prepared: <title>.", details: { ok: true } }`. Nessun effetto.
- `split_into_topics`: rifiuta se domanda aperta, probe concluso, `splitProblems(...)`. Ok → `{ text: SPLIT_ACK_TEXT, details: { ok: true, commit: SplitCommit } }`: il risultato **congela** argomenti e materiale (la materializzazione legge da qui, non dalle `prepare_topic`, così un rewind o una compattazione non cambiano cosa viene creato). Nessun effetto.
- `probe_done`: rifiutato se una split è presente.

Wiring:
- `createProberTools` (`src/agent/tools.ts:295`): `topicSplitTools(ctx.topicSplit)` dopo il filtro, solo se `ctx.topicSplit` (chat teach con `sourceDocuments`).
- `proberAgent` (`src/server/chat-handler/agent.ts:202`): costruisce `topicSplit`.
- `makeQuestionStopper`: una `split_into_topics` con `details.ok === true` ferma il turno.
- Liste dei tool noti (`teacher-agent.ts:76`) e parse delle card (`src/core/tool-parts.ts`).

### 3.2 Prompt

- `sourceDocumentsSegment(documents, { kind, maxTopics })` (`src/agent/source-documents.ts`): per `kind === "prober"` appende "Splitting broad material"; il teacher invariato. Chiamante `teacher-agent.ts:397`, nuova opzione `maxTopics` in `AgentBuildOptions`.
- Contenuto: valutare se ci sono più macro argomenti densi; raggruppare fino a `maxTopics`; silenzio se è uno solo; una `ask_user_question` `multiSelect` con `value` `t1…tN` in ordine di studio e la spiegazione che le chat non avviate non costano nulla; se la scelta è vuota o rifiutata, probing normale senza riproporre; probing degli argomenti scelti; una `prepare_topic` per argomento (pagine dai marcatori, `whole` senza marcatori); `split_into_topics` con il nome della materia; regola "Starting from zero" (una strand "Foundations: no prior knowledge, start from the basics").
- `10-probe-doctrine.md`: paragrafo "Starting from zero" anche per le sessioni non divise.

### Test fase 3

- Stesso turno: `prepare_topic` ×3 poi `split_into_topics` → accettata (stato vivo).
- `prepare_topic` prima della risposta alla domanda → rifiuto; `topicId` non scelto → rifiuto; multiSelect di probing successiva → la split resta legata alla domanda degli argomenti.
- `split_into_topics`: insieme non esatto, domanda aperta, seconda split → rifiuto; ok → `details.commit` completo.
- Stopper; `probe_done` rifiutato dopo split; segmento di prompt solo per il prober.

---

## Fase 4: UI

Testi dell'interfaccia (italiano, decisi dall'utente):
- bottone: "Prepara la lezione"
- stato in sidebar: "Da iniziare"
- barra in alto e stato dormiente: "<Materia> · Argomento 2 di 5"
- toast dopo la divisione: "Ho creato 5 argomenti in «<Materia>». Quelli non avviati non costano nulla." (singolare con 1: "Ho preparato l'argomento «<titolo>».")
- placeholder del composer dormiente: "Premi «Prepara la lezione» per iniziare"
- card `prepare_topic`: "Argomento pronto: <titolo>" (+ pagine "pp. 12–40")
- card `split_into_topics`: "Creo N chat di argomento…", poi "Argomenti creati"
- card del marker `topic-seed`: "Argomento della lezione" (titolo + "Obiettivo: …")
- impostazione: "Argomenti massimi quando divido una materia"
- errore 409 `already-started` mostrato all'utente: "La lezione è già stata avviata."
- export Markdown del marker: sezione "Argomento della lezione"

- Card `prepare_topic` (testo in italiano, vedi elenco) e `split_into_topics` (testo in italiano, vedi elenco).
- `components/server-events.tsx`: `chat-replaced` con `from` = chat aperta → `router.replace` + toast.
- Chat dormiente (`components/chat.tsx` + `components/topic-start.tsx`): titolo, "<Materia> · Argomento k di n", chip della fetta, card della valutazione (riuso del componente della card `probe_done` con `pendingStart.assessment`), bottone primario "Prepara la lezione" che invia `{ type: "start-lesson" }` con il normale `send` della sessione. Composer e dettatura disattivati con placeholder in italiano (vedi elenco sopra).
- Sidebar (`components/sidebar/session-row.tsx`): `dormant` → "Da iniziare" (slot di riga 56) e titolo attenuato.
- Barra in alto (`components/chat-top-bar.tsx`): con `studyGroupId`, "<Materia> · Argomento k di n" e frecce prev/next; fratelli e ordine dalla directory già caricata; nome dalla cartella `groupId`.
- Impostazione (`components/settings/agent-section.tsx`): campo 2..20.
- Regole `docs/pill-buttons.md`, `docs/themes.md`; verifica con `ui-review` su `npm run ui:dev -- --profile demo` e test-provider: flusso completo, N=1, reload della vecchia URL, doppio click, sidebar, prev/next. Screenshot e a11y.

## Fase 5: verifica finale

`npm run verify`, `npm run test:e2e`, `npm run qa:fast`.

## Rischi residui dichiarati

- Engine nativi e assistant sintetico: verificati in fase 2, stop e domanda all'utente se uno lo rifiuta.
- Due dispositivi che eseguono il recupero prima che la sincronizzazione porti `topicSplitMaterializedAt`: id deterministici, quindi nessun duplicato; al massimo ricompare una chat cancellata nel frattempo.
- Visibilità intermedia in sidebar durante `materializeSplit`.
- Cancellare un PDF non tocca le fette.

## Correzioni del secondo giro

| Rilievo | Da | v4 |
| --- | --- | --- |
| I tool vedono solo il salvato: `prepare_topic`+`split` nello stesso turno fallisce sempre | Claude (blocker) | Stato = salvato + `liveMessages()` |
| Chat create dentro il tool: orfani su abort/crash, contenuti vecchi su retry | GPT, Claude (blocker) | Tool senza effetti; materializzazione dopo `persistTurn` dal commit congelato nel risultato |
| Limiti nuovi su `probe_done` rompono card vecchie e sessioni normali | Gemini, Claude | Limiti solo su `prepare_topic` |
| "Prepare lesson" parcheggiato dal consenso background | Claude, GPT | Input `start-lesson` dello studente, nessuna route |
| Chat di preparazione attiva tra split e ritiro (job, composer, branch, rewind) | GPT, Claude | Predicato `isSealed` su tutti gli ingressi; annullo dei job al ritiro |
| "Ultima multiSelect" prende la domanda sbagliata; "Other" | GPT, Claude | Domanda con value `t\d+`; scelta vuota = niente split |
| `maxTopics` cambiato a metà blocca la split | Claude | La split controlla solo 20 e l'insieme offerto |
| Retry e secondo dispositivo ricreano chat cancellate | Claude | `topicSplitMaterializedAt` |
| Redirect perso se la prima figlia sparisce | Claude, GPT | `replacesChatId` su ogni figlia; 404 client → navigazione |
| Scansioni costose | Claude, GPT | `endsInCommittedSplit` sulla coda; scansione completa solo per id inesistenti |
| Hash nel barrel browser | Gemini, GPT | Id nel server |
| `topic-seed` non proiettato ovunque | Gemini, GPT, Claude | Elenco dei punti + test per ciascuno |
| Convenzione assistant sintetico | Gemini | `api: "faux", provider: "synthetic"` |
| Firma di `split` e `SplitOutcome` incoerenti | Gemini, GPT | Firme unificate, union esplicita |
| Organizzazione e casi di cartella | GPT | `applyOrganizationAction` con id esplicito, v2 store, archiviata/assente → radice |
| Contratto del record non applicato alla lettura | GPT | `sanitizeTopicFields` in lettura e creazione |
| Recupero widget e dettatura su chat dormiente | GPT | Disattivati |
| Branch sul seme | Gemini | Guardia in `branchCut` |
| Fixture e test doubles | GPT | Elencati in 2.1 |
