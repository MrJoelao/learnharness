# Piano v3 per dividere una materia in argomenti

Sostituisce il flusso v2 ([`topic-split-design.md`](topic-split-design.md)), in cui la divisione viveva nascosta dentro il prober e sondava tutti gli argomenti insieme in una chat di preparazione usa-e-getta.

Il [mockup interattivo](assets/topic-split-v3/mockup-interattivo.html) è la base approvata per la UI. Le scelte aperte si affinano durante l'implementazione (§6).

## Obiettivo e decisioni dell'utente

1. **Ingresso esplicito dalla Home in Teach.** Il composer suggerisce **Split into topics** prima dell'invio quando il materiale allegato è lungo. La proposta considera il volume del materiale (§6). Invio avvia direttamente la lezione anche quando compare il suggerimento. Il vecchio split nel Prober viene rimosso.
2. **Scaletta nel composer a tutto schermo.** Un planner dedicato legge gli outline dei documenti e propone argomenti ordinati con titolo, obiettivo e riferimenti al materiale. Lo studente può spuntare, riordinare, modificare inline titolo e obiettivo, e usare un campo di rifinitura AI per cambiare struttura o pagine (es. "spezza il 3 in due", "accorpa 4 e 5", "togli la bibliografia"). Il probing si svolge all'avvio di ciascuna lezione.
3. **Aggiunta di dispense durante il semestre.** Dal menu contestuale di una cartella materia esistente (**Add documents to subject**), lo studente usa lo stesso editor della scaletta per aggiungere nuovi argomenti in coda allo stesso `studyGroup`. La presentazione dal menu cartella è una scelta aperta (§6).
4. **Chat dormienti con scelta di stile e avvio flessibile.** Aprire una chat dormiente non avvia chiamate del Prober o del Teacher. La proposta e la rifinitura usano il modello prima della conferma. La conferma può avviare l'estrazione in background. Sulla schermata dormiente lo studente può scegliere il `teachingStyle` per quel singolo argomento e avviarlo in due modi:
   - **Start lesson**: avvia il normale **Prober** sulla fetta di materiale, leggendo il knowledge graph aggiornato dalle lezioni già svolte.
   - **Start from zero**: salta il probing (strand fissa `"Foundations": "No prior knowledge, start from the basics"`) e passa direttamente al **Teacher**.
5. **Atterraggio.** Alla conferma (**Create N topics** / **Add N topics**), lo studente atterra sulla prima chat dormiente appena creata con un toast riepilogativo.
6. **UI copy in English**, coerente con il resto dell'app, con le regole di [`docs/pill-buttons.md`](../pill-buttons.md), [`docs/themes.md`](../themes.md#surface-roles) e [`docs/dialog-overlay-contract.md`](../dialog-overlay-contract.md).

## Fatti verificati nel codice

- **Avvio di una chat dormiente:** passa già da `POST /api/chat` con `input: { type: "start-lesson" }`. Il client si riallinea allo stream se un'altra vista ha già avviato la lezione (`components/session-core.ts:1153`). La ripresa dopo un'interruzione tra salvataggio del seme e avvio del Prober richiede un contratto dedicato (§4).
- **Seme del transcript (`topicSeedMarker`):** `src/core/native-messages.ts:279` definisce già `topicSeedMarker` con `content: "Lesson topic: <title>. Goal: <goal>"`, `display: true` e causa `"neutral"` (`src/core/native-messages/input-cause.ts:33`). Seminato da solo (senza `probe_done`), lascia il turno al **Prober** con `sourceDocuments` impostato sulla fetta del topic.
- **Staging documenti:** `stageSessionDocuments` (`src/server/session-documents.ts:56`) valida e converte i file durante la richiesta (25 MiB complessivi, 1000 pagine per PDF). Lo staging attuale scrive in `data/graph/materials/<sourceId>.md` con un ID derivato dal nome del file, quindi un nuovo file omonimo può sovrascrivere quello di una chat esistente. `startDocumentExtraction` avvia un lavoro separato in background.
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

/** Un argomento nella bozza della scaletta (senza assessment). */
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
- `materialPageCount(material, docs)` per calcolare il numero reale di pagine di ogni `TopicDraft` (usato nella scaletta e per segnalare blocchi molto densi).
- I PDF possono essere divisi per pagine. Con il contratto attuale, un MD/TXT privo di marcatori di pagina può essere assegnato solo per intero e il conteggio pagine non è disponibile. La possibilità di dividere un singolo MD/TXT è una decisione aperta (§6).

### 2. Outline e subagent planner (`src/agent/subagents/topic-planner.ts`)

- **Outline a budget equo:** `buildDocumentOutline(filePath, maxChars)` ripartisce un budget totale (es. `24_000` caratteri) tra tutti i documenti caricati, garantendo a ogni file una quota minima così il primo PDF non oscura i successivi.
- **`planTopics` / `refineTopics`:**
  - Usa `runSubagent` sullo slot `strong` (stessa risoluzione modello/chiave dei turni interattivi; escluso dal pool background `workerRequestConcurrency`).
  - Rispetta `AbortSignal` (`req.signal`), così chiudere o annullare la scaletta interrompe la chiamata al modello.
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
   - Riusa la conversione e i limiti di importazione esistenti. Salva il materiale convertito in uno spazio isolato per `draftId`, con un elenco dei documenti gestito dal server e identificativi univoci nella bozza anche per file omonimi. Le copie restano immutabili durante proposta, rifinitura e conferma.
   - Annullamento, errore e scadenza della bozza rilasciano il materiale temporaneo quando nessuna operazione lo usa. L'anteprima non scrive nei materiali condivisi e non avvia l'estrazione. Una conferma accettata conserva le copie necessarie fino al completamento o alla ripresa.
   - Chiama `planTopics` e restituisce `{ draft }` con conteggi pagina e nomi file.

2. **`POST /api/topic-split/refine`** (`application/json`)
   - Body: `{ draftId, subject, topics, instruction }`. Il server recupera documenti e destinazione dalla bozza.
   - Valida tutti i riferimenti ai documenti contro l'elenco della bozza e gli intervalli contro le copie convertite. Il planner può leggere soltanto quelle copie. Il client non fornisce percorsi.
   - Richiama `refineTopics` sulla bozza corrente e restituisce la nuova `{ draft }` mantenendo lo stesso `draftId`.

3. **`POST /api/topic-split/commit`** (`application/json`)
   - Body: `{ draftId, subject, topics, styleId? }`. `topics` contiene solo gli argomenti selezionati, nell'ordine confermato. Il server recupera documenti e destinazione dalla bozza.
   - Valida `topics` (1..20, ID univoci, limiti di titolo, obiettivo e intervalli), appartenenza dei materiali alla bozza, `styleId` (`teachingStyleRefFor`) e disponibilità della cartella di destinazione al momento della scrittura.
   - Chiama `commitTopicSplit` in `src/server/topic-split.ts`:
     - Prima degli effetti, registra in modo durevole il contenuto della prima conferma valida, inclusi ordine, materiali e destinazione. Gli ID di nuova cartella, chat e fette derivano da `draftId` e, dove serve, da `topic.id`.
     - Una richiesta identica riprende il lavoro incompleto o restituisce lo stesso risultato se completato. Una richiesta diversa con lo stesso `draftId` riceve `409` senza modificare gli artefatti. La ripresa completa solo gli effetti mancanti e non ricrea chat che lo studente ha eliminato dopo il completamento.
     - Scrive atomicamente i file fetta `mat_<hash>.md` con `topicMaterial`.
     - Crea le chat dormienti con `pendingStart: { topicTitle, goal }`, `sourceDocuments` sulla fetta, `teachingStyle`, e `settings` copiati dallo slot `strong`.
     - **Posizionamento:**
       - Con `targetGroupId`: appende le nuove chat nella cartella esistente con `order` a partire da `max(order esistenti) + 1`, tutte con `studyGroup: { groupId: targetGroupId }`. Il calcolo e la scrittura dell'ordine avvengono insieme rispetto agli altri aggiornamenti dell'organizzazione, anche quando due bozze vengono confermate nella stessa cartella.
       - Senza `targetGroupId` e `topics.length > 1`: crea la cartella `subject` e inserisce le chat in ordine con `studyGroup`.
       - Senza `targetGroupId` e con un solo argomento: il posizionamento dipende dalla decisione su come aggiungere dispense in seguito (§6).
     - Dopo aver salvato chat e posizionamento, registra l'avvio di `startDocumentExtraction` sui documenti originali della bozza. La ripresa deve poter completare l'avvio senza accodare due volte lo stesso lavoro, usando il testo approvato anche in presenza di file omonimi.
     - Emette `chats-changed` e `chat-organization-changed` quando chat e posizionamento sono coerenti.
     - Restituisce `{ groupId, firstChatId, chatIds }`.

### 4. Avvio della chat dormiente (`admission.ts`, `gates.ts`, `topic-start.tsx`)

In `planStartLesson` (`src/server/chat-handler/admission.ts:105`):

- Valida `mode` e `styleId` prima di modificare il record. Salva l'eventuale nuovo `teachingStyle` con il seme quando l'avvio viene accettato, poi aggiorna `rememberLastTeachingStyle`.
- **`mode === "from-zero"`** usa la strand fissa `"Foundations": "No prior knowledge, start from the basics"`, anche sulle chat v2. Semina `[topicSeedMarker, synthetic probe_done, toolResult]` e accoda `buildProbeHandoffSteer(chatId)` per avviare il **Teacher**.
- **`mode === "probe"`** semina il solo `topicSeedMarker` e avvia il **Prober** sulla fetta `sourceDocuments`, con il knowledge graph disponibile al momento del turno. In assenza di `mode`, un assessment v2 salvato conserva il percorso storico verso il Teacher. Una chat nuova senza assessment avvia il Prober.
- Rende durevole l'avvio accettato insieme al seme e alla rimozione di `pendingStart`. Se il processo si interrompe prima del primo turno, una nuova apertura deve poter riprendere la stessa modalità senza duplicare il seme o avviare un secondo turno concorrente. Il percorso `probe` con il solo marker richiede una ripresa esplicita, perché il marker ha causa neutra.
- I tagli del transcript preservano il seme iniziale, composto da un messaggio per il Prober o tre per il Teacher.

### 5. Rimozioni e aggiornamento da v2

L'aggiornamento deve completare gli split v2 già confermati. Gli strumenti che producono nuovi split v2 possono essere rimossi nella stessa versione in cui entra il flusso v3. La lettura del commit v2, il blocco della chat di preparazione, la materializzazione, il trasferimento delle note e il ritiro restano disponibili tramite il recupero esistente o una migrazione equivalente. Il recupero deve funzionare al riavvio e sui dati v2 ripristinati, anche dopo una materializzazione parziale. Le rimozioni delle dipendenze di recupero elencate sotto dipendono da questa garanzia.

- `src/agent/tools/topic-split.ts` (intero file: `prepare_topic`, `split_into_topics`, `limitTopicOptions`).
- Wiring in `src/agent/tools.ts`, `src/agent/teacher-agent.ts` (lista tool e `makeQuestionStopper` per `SPLIT_INTO_TOPICS_TOOL`), `src/server/chat-handler/agent.ts` (contesto `topicSplit` del prober).
- `splittingSection` in `src/agent/source-documents.ts`.
- Logica di ritiro chat di preparazione: `retireSetupChat`, `recoverTopicSplits`, `replacementFor`, `carrySessionNotes`, `materializeSplit` da transcript in `src/server/topic-split.ts`, `replacementForBoot` in `src/server/boot.ts`, chiamate in `settlement.ts`, `jobs.ts`, `app/chat/[id]/page.tsx`.
- Evento `chat-replaced` (`src/core/events.ts`), `components/chat-replaced.tsx` (e mount in `app/layout.tsx`), `PrepareTopicCard` / `SplitTopicsCard` in `components/topic-cards.tsx` (si mantengono `TopicSeedCard`, `pagesLabel`, `sourceLabel`).
- Fold `endsInCommittedSplit` in `src/core/native-messages/continuation.ts`; `isSealed` torna a verificare solo `record.pendingStart !== undefined`.
- I nuovi record v3 non scrivono `replacesChatId` e `topicSplitMaterializedAt`. Il percorso di recupero continua a leggere questi campi sui record v2 finché servono per riprendere uno split o individuare la chat di destinazione.

### 6. UI e decisioni aperte

Aprire il [mockup interattivo](assets/topic-split-v3/mockup-interattivo.html) in un browser. Si apre con il caso **1 PDF · 300 pagine**. Premere **Split into topics**, modificare un argomento e chiudere con **×** o **Esc**. Il caso **6 PDF · 20 pagine** mostra il riepilogo degli allegati e l'elenco a richiesta.

#### Comportamento approvato

- **Allegati nel composer.** Nella barra sotto il testo si vede il nome dell'ultimo PDF con il numero degli altri file (es. `+5`). Il riepilogo è piatto, senza ombra. Premendolo si apre un elenco compatto, ancorato al riepilogo, con i nomi completi e una rimozione per riga. L'elenco inizia direttamente dai file. La bozza e Invio restano visibili e fermi. La rimozione aggiorna il nome e il conteggio.
- **Suggerimento proporzionato al materiale.** Il mockup mostra due casi di confronto. Un PDF da 300 pagine può meritare l'invito anche da solo. Più PDF per 20 pagine complessive possono seguire il flusso ordinario. La domanda di studio può essere scritta prima o dopo aver allegato i file. Il suggerimento resta una scelta esplicita nella barra sotto il testo e Invio continua a iniziare la lezione in entrambi i casi.
- **Apertura nel pannello principale.** Premendo **Split into topics**, la superficie del composer si espande dalle dimensioni e dalla posizione reali del bubble fino ai bordi del pannello principale (altezza piena, esclusa la sidebar sinistra visibile), con il pulsante **×** ancorato fisicamente in alto a destra con l'inset appropriato. L'animazione trasforma i reali bounds e il raggio della superficie (`cubic-bezier(0.16, 1, 0.3, 1)`, stesso feeling della chatbot a tutto schermo di Shell Desk, senza `clip-path`) mentre titolo, testo introduttivo e azioni salgono con continuità di posizione e opacità dall'interno del bubble. All'apertura compare una conferma introduttiva esplicita con i file selezionati; `POST /api/topic-split/plan` parte solo cliccando **Plan topics** (o **Retry**). **×** o **Esc** invertono l'animazione dalla geometria visiva corrente (anche su apertura/chiusura rapida) verso il rettangolo attuale del composer, ripristinano bozza, allegati (trattenuti in memoria durante la navigazione in-app fino a un invio o commit andato a buon fine) e focus. Con movimento ridotto l'apertura e la chiusura sono immediate. Applicare il contratto di focus e di gestione di **Esc** dell'app.
- **Scaletta.** I numeri collegati riprendono la proposta di Neon. In lettura ogni riga mostra titolo e pagine, con la selezione dell'argomento. Premendo il titolo si modifica anche l'obiettivo nella stessa riga. L'altezza della riga e la posizione delle altre restano stabili. La conferma è **Create N topics** o **Add N topics**.

Il mockup usa dati simulati ed è un riferimento per l'interazione. Riordinamento, rifinitura AI, integrazione con il server e avvio delle chat fanno parte del piano di implementazione. Riferimenti visivi della demo per il [composer](assets/topic-split-v3/composer.png), l'[elenco degli allegati](assets/topic-split-v3/elenco-senza-titolo.png) e la [scaletta a tutto schermo](assets/topic-split-v3/scaletta-schermo-intero.png).

La demo isolata di LearnHarness ha verificato l'origine della transizione, l'espansione ai bordi, il ritorno alla stessa geometria e alla bozza, il focus, il movimento ridotto e la stabilità delle righe in modifica. Il file HTML è stato provato a 728 e 390 px. [Report di accessibilità della scaletta](assets/topic-split-v3/accessibilita.json).

#### Da definire durante l'implementazione

- Stabilire la soglia per l'invito in base al volume e come stimare il volume dei documenti senza pagine. Il mockup mostra due casi di confronto.
- Ricollocare **Study time** fuori dalla zona di scrittura. La destinazione resta da scegliere.
- Definire come si apre l'editor condiviso dal menu **Add documents to subject**, dove manca il composer da espandere.

- Per la **rifinitura AI**, stabilire cosa succede a spunte, ordine, titoli e obiettivi modificati, anche quando la rifinitura divide o accorpa argomenti. La decisione guida l'identità delle righe, il contenuto della richiesta e la gestione delle risposte arrivate dopo ulteriori modifiche.
- Per una **materia con un solo argomento**, stabilire da dove si aggiungono nuove dispense se la prima conferma produce una sola chat. La decisione determina se creare subito una cartella o come raggruppare la chat in seguito.
- Per i **file MD/TXT senza marcatori**, stabilire se l'unità minima è il file intero o se il piano deve introdurre intervalli testuali. Nel secondo caso vanno aggiornati contratto, validazione, slicing e anteprima.

## Fasi (ognuna verificabile)

1. **Core:** aggiungere i contratti v3 e lo schema di lettura compatibile di `PendingStart`, estendere il parser di `start-lesson` e aggiungere `materialPageCount`. Verificare che gli input e i record v2 restino leggibili.
2. **Agent + Server:** introdurre staging isolato, planner, route, conferma riprendibile e avvio dormiente. Conservare il recupero v2, quindi rimuovere i punti di ingresso del vecchio split. Verificare con provider finto e, per la ripresa, con store persistente e interruzioni simulate.
3. **UI:** seguire il mockup approvato per il composer a tutto schermo, l'ingresso in `home.tsx`, **Add documents to subject** e l'avvio dormiente. Verificare in browser reale su istanza isolata (`ui-review`).
4. **Verifica finale:** `npm run verify -- --full` e `npm run test:e2e`.

### Casi di accettazione

- Con sei PDF brevi il riepilogo mostra l'ultimo nome e `+5`. L'elenco apre dai nomi dei file e la rimozione aggiorna il riepilogo senza spostare la bozza. Con un PDF lungo il suggerimento è disponibile e Invio avvia direttamente una lezione.
- **Split into topics** apre la conferma introduttiva espandendo il composer con bounds/raggio reali fino al pannello principale (esclusa la sidebar visibile) con **×** fisicamente in alto a destra e senza avviare `/plan` finché non si preme **Plan topics**. **×** e **Esc** invertono dalla geometria corrente verso il composer, ripristinando bozza, allegati (conservati in memoria tra navigazioni in-app) e focus. Verificare il movimento ridotto e che la modifica di un obiettivo non sposti le altre righe.
- Aprire e annullare una bozza con un PDF omonimo a quello di una chat esistente lascia invariati i materiali della chat. Rifinitura e conferma rifiutano un ID che appartiene a un'altra bozza o un intervallo fuori dai limiti.
- Due conferme identiche producono gli stessi ID. Dopo un'interruzione tra scrittura delle fette, delle chat, dell'ordine o avvio dell'estrazione, la conferma riprende dagli effetti già registrati. Una conferma diversa sulla stessa bozza riceve `409` senza cambiare materiali e chat già accettati.
- Due bozze confermate in parallelo nella stessa cartella conservano l'ordine interno di ciascuna e ricevono posizioni distinte. Una destinazione archiviata o eliminata prima della conferma viene rifiutata.
- Un'interruzione dopo il salvataggio del seme riprende il turno corretto. Due avvii concorrenti producono un solo seme e un solo primo turno. Verificare anche la chat v2 con richiesta senza `mode` e la stessa chat con **Start from zero** esplicito.
- Dopo aggiornamento o ripristino, un transcript v2 con split confermato e materializzazione assente o parziale produce tutte le chat previste una sola volta e conserva le note della preparazione.
- In UI, verificare la prima chat appena creata come destinazione dopo creazione e aggiunta, il toast riepilogativo e i comportamenti concordati per la rifinitura e la materia con un solo argomento.
