# Piano v3: divisione di una materia in argomenti (dialog dedicato + probing all'avvio)

Sostituisce il flusso v2 ([`topic-split-design.md`](topic-split-design.md)), in cui la divisione viveva nascosta dentro il prober e sondava tutti gli argomenti insieme in una chat di preparazione usa-e-getta.

Stato: **bozza per review** (scelta del mockup UI ancora aperta tra le proposte A, B e C in §6).

## Obiettivo e decisioni dell'utente

1. **Ingresso esplicito, niente split nel prober.** Dalla Home (modalità Teach), quando lo studente allega uno o più documenti (PDF/MD/TXT), compare un pulsante esplicito **Split into topics**. Il vecchio split dentro il prober viene rimosso del tutto.
2. **Solo divisione nel dialog, zero probing globale.** Un planner dedicato legge gli outline dei documenti e propone una scaletta ordinata di argomenti (titolo, obiettivo, file e numero di pagine). Lo studente può spuntare, riordinare, modificare inline titolo e obiettivo, e usare un campo di rifinitura AI per cambiare struttura o pagine (es. "spezza il 3 in due", "accorpa 4 e 5", "togli la bibliografia").
3. **Aggiunta di dispense durante il semestre.** Dal menu contestuale di una cartella materia esistente (**Add documents to subject**), lo studente apre lo stesso dialog per aggiungere nuovi argomenti in coda allo stesso `studyGroup`.
4. **Chat dormienti a costo zero con scelta di stile e avvio flessibile.** Nessuna chiamata al modello finché lo studente non avvia la lezione. Sulla schermata dormiente lo studente può scegliere il `teachingStyle` per quel singolo argomento e avviarlo in due modi:
   - **Start lesson**: avvia il normale **Prober** sulla fetta di materiale, leggendo il knowledge graph aggiornato dalle lezioni già svolte.
   - **Start from zero**: salta il probing (strand fissa `"Foundations": "No prior knowledge, start from the basics"`) e passa direttamente al **Teacher**.
5. **Atterraggio.** Alla conferma (**Create N topics** / **Add N topics**), lo studente atterra sulla prima chat dormiente appena creata con un toast riepilogativo.
6. **UI copy in English**, coerente con il resto dell'app, con le regole di [`docs/pill-buttons.md`](../pill-buttons.md), [`docs/themes.md`](../themes.md#surface-roles) e [`docs/dialog-overlay-contract.md`](../dialog-overlay-contract.md).

## Fatti verificati nel codice

- **Avvio di una chat dormiente:** passa già da `POST /api/chat` con `input: { type: "start-lesson" }` (`src/core/input-events.ts:84`, `src/server/chat-handler/gates.ts:69`, `src/server/chat-handler/admission.ts:105`, `components/session-core.ts:750`). Estendere questo evento eredita streaming, recovery 409, controllo readiness e consenso subscription senza nuove route di avvio.
- **Seme del transcript (`topicSeedMarker`):** `src/core/native-messages.ts:279` definisce già `topicSeedMarker` con `content: "Lesson topic: <title>. Goal: <goal>"`, `display: true` e causa `"neutral"` (`src/core/native-messages/input-cause.ts:33`). Seminato da solo (senza `probe_done`), lascia il turno al **Prober** con `sourceDocuments` impostato sulla fetta del topic.
- **Staging documenti:** `stageSessionDocuments` (`src/server/session-documents.ts:56`) è sincrono, valida i limiti (25 MiB, 1000 pagine PDF) e scrive `data/graph/materials/<sourceId>.md` con ID deterministico `src_<hash12>`. `startDocumentExtraction` è separato e asincrono.
- **Subagent monoscopo:** `runSubagent` (`src/agent/subagents/pi-run.ts`) è il runner condiviso usato da `topic-assign.ts` e `extraction.ts`.
- **Menu contestuale cartelle:** vive in `components/sidebar-context-menus.tsx`.
- **Outline documenti:** `buildDocumentOutline` (`src/agent/source-documents.ts:20`) tronca oggi a `OUTLINE_MAX_CHARS = 8_000` per file, senza ripartizione del budget quando si allegano molti PDF.

## Design

### 1. Forme dei dati (`src/core/contracts/topic-split.ts`, `src/core/topic-split.ts`)

```ts
/** Porzione di un documento (invariato rispetto a v2). */
type MaterialRange =
  | { kind: "pages"; sourceId: string; fromPage: number; toPage: number }
  | { kind: "whole"; sourceId: string };

/** Un argomento nella bozza del dialog (senza assessment). */
interface TopicDraft {
  id: string;                // stabile nella bozza, es. "t1", "t2"
  title: string;             // 1..80 char
  goal: string;              // 1..600 char
  material: MaterialRange[]; // 1..8 range
}

/** Bozza restituita da /plan e /refine. */
interface SplitDraft {
  draftId: string;           // UUID generato in /plan, usato per idempotenza in /commit
  subject: string;           // 1..80 char
  topics: TopicDraft[];      // 1..20
  documents: Array<{ sourceId: string; name: string; pages?: number }>;
}

/** In attesa di avvio. assessment diventa opzionale per retrocompatibilità con v2. */
interface PendingStart {
  topicTitle: string;
  goal: string;
  assessment?: ProbeAssessment;
}
```

Estensione dell'input event (`src/core/input-events.ts`):

```ts
| { type: "start-lesson"; mode?: "probe" | "from-zero"; styleId?: string }
```

Utility pura in `src/core/topic-split.ts`:
- `materialPageCount(material, docs)` per calcolare il numero reale di pagine di ogni `TopicDraft` (usato nelle card del dialog e per segnalare blocchi molto densi).

### 2. Outline e subagent planner (`src/agent/subagents/topic-planner.ts`)

- **Outline a budget equo:** `buildDocumentOutline(filePath, maxChars)` ripartisce un budget totale (es. `24_000` caratteri) tra tutti i documenti caricati, garantendo a ogni file una quota minima così il primo PDF non oscura i successivi.
- **`planTopics` / `refineTopics`:**
  - Usa `runSubagent` sullo slot `strong` (stessa risoluzione modello/chiave dei turni interattivi; escluso dal pool background `workerRequestConcurrency`).
  - Rispetta `AbortSignal` (`req.signal`), così chiudere o annullare il dialog interrompe la chiamata al modello.
  - Strumenti concessi: `read` (limitato ai soli file staged della richiesta) + `submit_topic_plan` (tool terminale validato da `preparedTopicProblems`: se il modello propone una pagina fuori range o un `sourceId` inesistente, riceve l'errore e si corregge nello stesso run, con cap massimo di iterazioni).
  - Rispetta `settings.teaching.maxTopics` (default 8, clamp 2-20).
  - Con `targetGroupId` ("Add documents to subject"): il prompt include i titoli degli argomenti già presenti nella cartella così il planner non duplica argomenti esistenti e propone solo quelli per le nuove dispense.
  - Riconoscimento syllabus: il prompt istruisce il planner a usare un eventuale documento di programma d'esame / syllabus per guidare titoli, confini e ordine invece di trasformarlo in un argomento a sé.

### 3. API server (`app/api/topic-split/*` e `src/server/topic-split.ts`)

Tre route dedicate:

1. **`POST /api/topic-split/plan`** (`multipart/form-data`)
   - Campi: `files` (limiti 25 MiB / `MAX_IMPORT_BODY_BYTES`, identici a `POST /api/chats`), campo opzionale JSON `request` con `{ targetGroupId?, instructions? }`.
   - Verifica readiness del modello `strong` (se assente: `503` con `code: "models_not_configured"`, così la UI apre il setup dialog esistente).
   - Se `targetGroupId` è presente, verifica che la cartella esista e non sia archiviata.
   - Chiama `stageSessionDocuments(files)`. **Non** avvia `startDocumentExtraction` qui (se lo studente annulla il dialog, il grafo non viene toccato).
   - Chiama `planTopics` e restituisce `{ draft }` con conteggi pagina e nomi file.

2. **`POST /api/topic-split/refine`** (`application/json`)
   - Body: `{ draftId, subject, topics, documentIds, instruction, targetGroupId? }`.
   - Sicurezza: accetta solo `sourceId` validati contro `^src_[a-f0-9]{12}$` e li risolve sempre tramite `materialPathFor(sourceId)` (nessun path arbitrario dal client).
   - Richiama `refineTopics` sulla bozza corrente e restituisce la nuova `{ draft }` mantenendo lo stesso `draftId`.

3. **`POST /api/topic-split/commit`** (`application/json`)
   - Body: `{ draftId, subject, topics, documentIds, styleId?, targetGroupId? }`.
   - Valida `topics` (1..20), `styleId` (`teachingStyleRefFor`), `documentIds` (stessa regola `^src_[a-f0-9]{12}$`), `targetGroupId`.
   - Chiama `commitTopicSplit` in `src/server/topic-split.ts`:
     - ID deterministici da `draftId` (`groupId` se nuovo, `chatId` per ogni `topic.id`, `materialId` per ogni fetta): un doppio click o una retry è idempotente e non duplica cartelle né chat.
     - Scrive atomicamente i file fetta `mat_<hash>.md` con `topicMaterial`.
     - Crea le chat dormienti con `pendingStart: { topicTitle, goal }`, `sourceDocuments` sulla fetta, `teachingStyle`, e `settings` copiati dallo slot `strong`.
     - **Posizionamento:**
       - Con `targetGroupId`: appende le nuove chat nella cartella esistente con `order` a partire da `max(order esistenti) + 1`, tutte con `studyGroup: { groupId: targetGroupId }`.
       - Senza `targetGroupId` e `topics.length > 1`: crea la cartella `subject` e inserisce le chat in ordine con `studyGroup`.
       - Senza `targetGroupId` e `topics.length === 1`: crea una singola chat dormiente senza cartella superflua.
     - Avvia `startDocumentExtraction` sui documenti originali (come `POST /api/chats`).
     - Emette `chats-changed` e `chat-organization-changed`.
     - Restituisce `{ groupId, firstChatId, chatIds }`.

### 4. Avvio della chat dormiente (`admission.ts`, `gates.ts`, `topic-start.tsx`)

In `planStartLesson` (`src/server/chat-handler/admission.ts:105`):
- Se `input.styleId` è passato e valido, aggiorna `teachingStyle` sul record (e `rememberLastTeachingStyle`) prima di seminare.
- Sceglie il percorso in base a `input.mode`:
  - **`mode === "from-zero"`** oppure **chat legacy v2 con `pendingStart.assessment` presente**: semina `[topicSeedMarker, synthetic probe_done, toolResult]` (usando l'assessment salvato se presente, altrimenti la strand fissa `"Foundations": "No prior knowledge, start from the basics"`) e accoda `buildProbeHandoffSteer(chatId)` per avviare subito il **Teacher**.
  - **`mode === "probe"`** (default per le nuove chat v3): rimuove `pendingStart` e semina il solo `[topicSeedMarker(chatId, pendingStart)]`, poi lascia eseguire il turno al **Prober** sulla fetta `sourceDocuments` e sul knowledge graph aggiornato.
- I tagli/rewind proteggono il seme iniziale (1 messaggio in modalità `probe`, 3 messaggi in modalità `from-zero`).

### 5. Rimozioni e pulizia (codice v2 rimosso)

- `src/agent/tools/topic-split.ts` (intero file: `prepare_topic`, `split_into_topics`, `limitTopicOptions`).
- Wiring in `src/agent/tools.ts`, `src/agent/teacher-agent.ts` (lista tool e `makeQuestionStopper` per `SPLIT_INTO_TOPICS_TOOL`), `src/server/chat-handler/agent.ts` (contesto `topicSplit` del prober).
- `splittingSection` in `src/agent/source-documents.ts`.
- Logica di ritiro chat di preparazione: `retireSetupChat`, `recoverTopicSplits`, `replacementFor`, `carrySessionNotes`, `materializeSplit` da transcript in `src/server/topic-split.ts`, `replacementForBoot` in `src/server/boot.ts`, chiamate in `settlement.ts`, `jobs.ts`, `app/chat/[id]/page.tsx`.
- Evento `chat-replaced` (`src/core/events.ts`), `components/chat-replaced.tsx` (e mount in `app/layout.tsx`), `PrepareTopicCard` / `SplitTopicsCard` in `components/topic-cards.tsx` (si mantengono `TopicSeedCard`, `pagesLabel`, `sourceLabel`).
- Fold `endsInCommittedSplit` in `src/core/native-messages/continuation.ts`; `isSealed` torna a verificare solo `record.pendingStart !== undefined`.
- Campi `replacesChatId` e `topicSplitMaterializedAt` non più scritti sui nuovi record (ignorati/ripuliti al confine di lettura per vecchi file su disco).

### 6. Proposte UI / Mockup (da scegliere prima della Fase 3)

Sono state preparate tre direzioni di mockup complete (Home entry, Split dialog, Dormant topic) da valutare visivamente prima di congelare la UI:

| Proposta | Carattere | Punto di forza |
| --- | --- | --- |
| **A. Editorial Syllabus** | Indice pulito tipo libro, colonna singola con numeri `01`, `02`, `03` | Massima calma visiva, coerente al 100% con lo stile Hallmark di LearnHarness |
| **B. Course Studio** | Dialog a due colonne: lista con barra proporzionale del peso in pagine + editor laterale | Fa notare a colpo d'occhio se un argomento è troppo denso (es. 48 pp. vs 14 pp.) |
| **C. Guided Roadmap** | Percorso verticale a tappe collegate (`1 → 2 → 3`) con chip rapido "Dense · Split this topic" | Incentiva di più l'uso e rende subito concreto l'ordine di studio |

## Fasi (ognuna verificabile)

1. **Core:** nuovi contratti (`TopicDraft`, `SplitDraft`, `PendingStart.assessment?`, `start-lesson` esteso), `materialPageCount`, rimozione `endsInCommittedSplit` / `committedSplit` / `preparedTopics`. Test unitari.
2. **Agent + Server:** outline a budget equo, `topic-planner.ts`, route `plan` / `refine` / `commit`, `commitTopicSplit` (nuova cartella + `targetGroupId` + idempotenza su `draftId`), `planStartLesson` (`probe` vs `from-zero` + `styleId`), pulizia del codice v2. Test con store in memoria e provider finto (doppio commit idempotente, path traversal rifiutato, `targetGroupId`, `probe` vs `from-zero`, retrocompatibilità chat v2).
3. **UI (secondo il mockup scelto):** `TopicSplitDialog`, ingresso in `home.tsx`, voce **Add documents to subject** in `sidebar-context-menus.tsx`, `TopicStart` / `TopicStartDock`, rimozione `ChatReplaced`. Verifica in browser reale su istanza isolata (`ui-review`).
4. **Verifica finale:** `npm run verify -- --full` e `npm run test:e2e`.
