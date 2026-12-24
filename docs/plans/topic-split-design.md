# Piano v2: divisione di una materia in argomenti (topic split)

v2 = v1 corretto con le tre revisioni (Gemini/Pragmatist, GPT/Architect, Claude/Critic). In fondo, la tabella "Cosa è cambiato e perché".

Updated 2026-12-22: the user decided the UI copy is in English. The Italian lists below are kept as the original plan.

## Obiettivo (decisioni dell'utente)

1. Dalla Home lo studente crea una sessione Teach con molti PDF ("Lesson documents"). Il prober li legge una volta. Se il materiale copre più MACRO argomenti, propone una lista con una domanda a scelta multipla e dice che le chat non avviate non costano nulla. Se il materiale è un argomento solo, non dice niente. Se lo studente rifiuta, probing normale.
2. Massimo argomenti: impostazione utente (default 8, 2–20).
3. Argomenti non spuntati: non creati.
4. Probing di tutti gli argomenti scelti in un'unica sessione di domande. "Non so niente" (in generale o per un argomento) = niente domande, si parte dalle basi. Nessun pulsante.
5. Cartella con una chat per argomento, ordinate dall'AI per dipendenza, riordinabili dall'utente.
6. Chat DORMIENTI: zero chiamate al modello finché lo studente non preme "Prepara la lezione". Aprirle per sbaglio non costa nulla; anche scrivere nel composer non le avvia (composer disattivato finché dormiente).
7. La chat di preparazione viene cancellata; lo studente atterra sul primo argomento.
8. UI che mostra il collegamento tra le chat, chi è avviata e chi no, e permette di passare da un argomento all'altro.

## Fatti verificati nel codice (che il piano usa)

- `sourceDocuments()` in `src/server/chat-handler/agent.ts:110` risolve il materiale con `materialPathFor(doc.sourceId)` prima del `path` salvato: il `sourceId` È l'identità del materiale, e il percorso è portabile tra dispositivi (la sync include `graph/`, `src/core/sync.ts:18`).
- `needsContinuation` (`src/core/native-messages/continuation.ts:152`) fa ripartire il turno dopo qualsiasi risultato di tool che chiude tutte le chiamate, salvo eccezioni esplicite (`probeHandoffOwed`, `acksPosedProblem`). Il clean-stop dei tool è in `makeQuestionStopper` (`src/agent/teacher-agent.ts:229`).
- `restoreProbeHandoff` (`src/server/jobs.ts:849`) è chiamato da `pump` (`:633`) e `listJobs` (`:865`): risveglia ogni chat che finisce con un `probe_done` riuscito.
- Fine turno: `settleTurn` in `src/server/chat-handler/settlement.ts:107` chiama `maybeExtract` (`:116`) prima di `releaseOwnership` (`:133`). `deleteChatSession` (`src/server/chats.ts:110`) rifiuta con lavoro in corso e restituisce 503 durante il wind-down dell'estrazione.
- `ask_user_question` ha `multiSelect` e opzioni con `value` stabile (`src/core/question-core.ts:44-47`).
- `pdf-markdown.ts:296` scrive `--- Page N ---` solo per le pagine con testo (le scansionate mancano). MD/TXT non hanno marcatori.
- `probe_done.assessment.strands` ha `minItems: 1`; `summary` è "goal + where teaching should start" (`src/core/contracts/probe.ts`).
- La sidebar usa `ChatSummary` → `ChatDirectoryEntry` (`src/core/directory.ts`, `src/server/directory.ts:117`), non solo `ChatDirectoryItem`.
- `branchChat` copia i metadati del record (`src/store/chats.ts:189`); i tagli/rewind sono in `src/server/chat-cuts.ts` e `src/core/chat-cut.ts`.

## Design

### 1. Forme dei dati

`src/core/topic-split.ts` (puro) e `src/core/contracts/chat.ts`:

```ts
/** Porzione di un documento. Per i PDF: pagine incluse, validate contro il primo
 *  e l'ultimo marcatore presente (le pagine scansionate mancanti non invalidano
 *  il range). Per MD/TXT: solo il documento intero. Range sovrapposti permessi. */
type MaterialRange =
  | { kind: "pages"; sourceId: string; fromPage: number; toPage: number }
  | { kind: "whole"; sourceId: string };

/** In attesa di avvio. Esiste SOLO sulle chat dormienti; "avviata" = campo assente.
 *  Nessun messaggio nel transcript finché esiste. */
interface PendingStart {
  goal: string;                 // obiettivo dell'argomento, diventa il primo messaggio
  assessment: ProbeAssessment;  // schema di probe_done, riusato (non duplicato)
}

interface StudyGroupLink { groupId: string }  // groupId === id della cartella creata
```

`ChatRecord` riceve due campi opzionali, solo per `kind` teach (il tipo lo impone: variante teaching del record):
- `pendingStart?: PendingStart`
- `studyGroup?: StudyGroupLink`

Ogni argomento ha **un solo file di materiale suo**: `materialId = "mat_" + hash(setupChatId, topicId)`, scritto in `materialPathFor(materialId)` con le pagine di tutti i suoi range concatenate (con intestazione "Analisi.pdf, pp. 12–40" per ogni pezzo). Il `SourceDocumentRef` della chat argomento è `{ sourceId: materialId, name: "<titolo argomento>", path }` e porta `origin: MaterialRange[]` per la provenienza. Così la risoluzione esistente in `agent.ts:110` trova la fetta e non il PDF intero, la chiave React dei chip è unica, e il percorso resta portabile.

Nome della materia e ordine NON sono copiati sulle chat: nome = nome della cartella `groupId`; fratelli = chat con lo stesso `groupId`, ordinati per posizione nella cartella (fallback: ordine di creazione). Rinominare o riordinare non lascia dati vecchi.

Proiezione per la sidebar: `ChatSummary` → `ChatDirectoryEntry` (e `ChatDirectoryItem`) ricevono `dormant: boolean` e `studyGroupId?`.

`TeachingSettings.maxTopics?: number` (default 8, clamp 2–20).

### 2. Tool del prober

Tutti in `src/agent/tools/topic-split.ts`, aggiunti a `createProberTools` solo se la chat ha `sourceDocuments`. Dipendenze iniettate in `proberAgent` (`chat-handler/agent.ts:202`), come `ProbeDoneContext`. Schemi TypeBox in core, riusando lo schema dell'assessment estratto da `probeDoneInputSchema` (`probeAssessmentSchema`), con limiti di lunghezza.

Sequenza, tutta nel transcript (nessuno stato nascosto):

1. Il prober chiama `ask_user_question` con `multiSelect: true`, un'opzione per argomento, `value` = id stabile dell'argomento (`t1`, `t2`, …). Max opzioni = `maxTopics`.
2. Probing degli argomenti scelti.
3. **`prepare_topic`**, una chiamata per argomento: `{ topicId, title, goal, material: MaterialRange[], assessment }`. Validata da sola (range, sourceId della chat, lunghezze). Nessun effetto collaterale: il transcript la conserva. Errori → il modello corregge solo quell'argomento. Ogni chiamata riuscita mostra una card con l'argomento pronto. Questo evita una sola chiamata enorme che viene troncata dal limite di output.
4. **`split_into_topics`** `{ subject }`: raccoglie dal transcript le `prepare_topic` riuscite (l'ultima per `topicId`) e le confronta con l'insieme ESATTO dei `value` scelti nell'ultima `ask_user_question` multiSelect risposta. Rifiuta se: mancano o avanzano argomenti, c'è una domanda aperta, il probe è concluso, o esiste già una split riuscita. Se riesce: esegue §3, poi clean-stop (aggiunto a `makeQuestionStopper`) con ack fisso.

`needsContinuation` riceve un fold `acksSplit` (come `acksPosedProblem`): dopo una split riuscita non c'è nessun turno da continuare. Senza questo, il client rimanderebbe la chat di preparazione in un nuovo turno.

Se lo studente sceglie **un solo argomento**: vedi domanda aperta A.

### 3. Server: `splitSession` (idempotente, nessun rollback)

`src/server/topic-split.ts`. Tutti gli id sono deterministici da `setupChatId`, quindi rieseguire = completare ciò che manca:
- `groupId = "grp_" + hash(setupChatId)` (anche id cartella);
- `childChatId(i) = hash(setupChatId, topicId)`;
- `materialId(i)` come sopra.

Passi:
1. Scrive i file di materiale (scrittura atomica; se il file esiste con lo stesso contenuto, salta).
2. Crea le chat figlie (store: nuovo `createChatWithId` o opzione su `createChat`, che salta se l'id esiste): `kind` teach, `teachingStyle` e `settings` della chat di preparazione, `sourceDocuments` = la fetta, `studyGroup`, `pendingStart`, transcript vuoto.
3. Una sola scrittura dell'organizzazione: cartella `groupId` (dentro la cartella della chat di preparazione, se c'è) + placement ordinato di tutte le figlie.
4. Registra il redirect durevole `redirects[setupChatId] = firstChildId` nel file di organizzazione chat.
5. Restituisce ok al tool.

Nessun `startDocumentExtraction`: il grafo ha già i documenti dalla creazione della chat di preparazione.

**Ritiro della chat di preparazione** = obbligo ricavato dai dati, non un callback in memoria: "la chat ha una `split_into_topics` riuscita ed esiste ancora".
- In `settleTurn`: se l'obbligo esiste, salta `maybeExtract` e `kickSettledCompaction`, poi dopo `releaseOwnership` prova a ritirare.
- Ritiro = ri-esegue `splitSession` (idempotente, completa un'eventuale divisione interrotta da un crash), poi `deleteChatSession(setupId, "preserve-graph")`, poi verifica che il record non esista più, poi `emit("chat-replaced", { from, to })`.
- Riprova anche in `listJobs` (il poll) e all'avvio del server. Un 503 (wind-down) o un 409 vengono semplicemente ritentati al giro dopo.

Visibilità intermedia: per un istante le chat figlie possono apparire nella sidebar prima che la cartella venga scritta. È solo estetico e si risolve entro la stessa operazione; non aggiungiamo una pubblicazione a stadi.

### 4. Dormienza e avvio

Con `pendingStart` il transcript è vuoto, quindi nessun percorso di risveglio esistente (che guarda il transcript) può partire. In più, difesa esplicita in un solo punto di ammissione per ogni ingresso:
- route del turno di chat (`chat-handler/turn.ts`, apertura): rifiuta qualunque input su una chat con `pendingStart` (409 `dormant`);
- ammissione dei wake in `jobs.ts` (`pump`) e `side-chat.ts` (ask): stesso rifiuto;
- `branchChat` e i tagli: rifiutati su chat dormienti (non c'è niente da ramificare).

`POST /api/chats/[id]/start` (serializzato per chat):
1. Se `pendingStart` assente → 200, niente (idempotente: due finestre, doppio click).
2. In un'unica scrittura del record: scrive il transcript seminato (messaggio utente con `goal`, marcato `seeded` così l'estrazione nel grafo lo salta; messaggio assistant con toolCall `probe_done` e `assessment`; toolResult `{ok:true}` con `PROBE_DONE_ACK_TEXT`) e rimuove `pendingStart`.
3. Consegna `buildProbeHandoffSteer(chatId)` via `deliverJobResult`. Se fallisce, `restoreProbeHandoff` lo recupera da solo al poll successivo (il transcript ora finisce con `probe_done`).

I tagli/rewind su una chat avviata non possono rimuovere i tre messaggi seminati (il primo punto di taglio valido è dopo il toolResult).

Branch di una chat argomento avviata: la copia NON eredita `studyGroup` (è un esperimento dello studente, fuori dal gruppo).

Compatibilità: un'app vecchia che legge un record con `pendingStart` lo ignora e vede una chat vuota con la sua fetta; non parte nulla da sola. Nessun bump di versione necessario.

### 5. Prompt

Il frammento sulla divisione NON va in `prompts/prober/` (che si compone per tutte le sessioni), ma nel segmento per-sessione accanto a `sourceDocumentsSegment`, solo per il prober e solo con documenti, con `maxTopics` dentro. Contenuto:
- dopo aver letto, valuta se il materiale copre più macro argomenti densi; raggruppa fino a `maxTopics`; se è uno solo, non dire niente;
- domanda multiSelect con `value` = `t1…tN`, in ordine di studio (prima quello che serve agli altri), spiegando che le chat non avviate non costano nulla;
- probing degli argomenti scelti; poi una `prepare_topic` per argomento; poi `split_into_topics`;
- "parto da zero": nessuna domanda su quell'argomento, una strand "Fondamenta: nessuna conoscenza pregressa, si parte dalle basi".

La regola "parto da zero" va anche nella dottrina generale (`10-probe-doctrine.md`), per le sessioni non divise.

### 6. UI

- Card per `prepare_topic` (argomento pronto) e per `split_into_topics` (creazione in corso).
- `chat-replaced` per la chat aperta → `router.replace` alla prima figlia + toast "Ho creato N argomenti in «Materia». Quelli non avviati non costano nulla." Se la chat di preparazione viene aperta più tardi (altra finestra, reload, altro dispositivo) la pagina segue il redirect durevole invece di dare 404.
- Sidebar: cartella della materia; ogni chat del gruppo ha un indicatore di stato ("Da iniziare" per le dormienti). Riordino con il drag esistente.
- Chat dormiente: stato iniziale con titolo, "Materia · Argomento 2 di 5", chip della fetta, card della valutazione (riusa la card di `probe_done`), pulsante primario "Prepara la lezione". Composer disattivato con un suggerimento che rimanda al pulsante.
- Barra in alto per le chat del gruppo: "Materia · Argomento 2 di 5" con frecce precedente/successivo.
- Impostazioni → Insegnamento: "Argomenti massimi quando divido una materia".
- Regole: `docs/pill-buttons.md`, `docs/themes.md` (surface roles); verifica con `ui-review`.

### 7. Cancellazione delle sorgenti

Cancellare un PDF dalle sorgenti non tocca le fette delle chat argomento: restano il loro materiale, e la chat continua a funzionare. Documentato; nessuna pulizia automatica.

## Fasi (ognuna verificabile)

1. **Core**: tipi, `probeAssessmentSchema` estratto, `MaterialRange` + `sliceMaterial` (marcatori, buchi, whole), validazione `prepare_topic`/split contro la selezione, fold `acksSplit` in `needsContinuation`, sanitizer `maxTopics`. Test unitari.
2. **Server**: `splitSession` idempotente (id deterministici), store con id esplicito, organizzazione + redirect, obbligo di ritiro (settle/listJobs/avvio), gate di dormienza (turn, pump, side-chat, branch, tagli), route `start`. Test con store in memoria, incluso "crash a metà, poi rerun" e "doppio start".
3. **Agent**: tool `prepare_topic` e `split_into_topics`, wiring, clean-stop, segmento di prompt, regola "parto da zero". Test sui rifiuti (selezione non corrispondente, seconda split, domanda aperta).
4. **UI**: card, redirect + toast, sidebar, stato dormiente, navigazione tra fratelli, impostazione. `ui-review` su istanza isolata.
5. `npm run verify`, `npm run test:e2e`.

## Domande aperte per l'utente

A. Se lo studente spunta **un solo argomento**: niente cartella, la chat argomento prende il posto della chat di preparazione (stessa esperienza, senza cartella di un elemento)?

## Cosa è cambiato e perché

| Rilievo | Da | Decisione |
| --- | --- | --- |
| Le fette con il `sourceId` originale farebbero leggere il PDF intero (`agent.ts:110`) | GPT, Claude (blocker) | Un `materialId` per argomento, `origin` per la provenienza |
| La chat di preparazione si rimetterebbe a girare dopo la split (`needsContinuation`) e potrebbe rifare la divisione | Claude (blocker) | Fold `acksSplit`, clean-stop, rifiuto di una seconda split |
| Divisione e ritiro non atomici, persi a un riavvio | GPT, Claude (blocker) | Id deterministici + obbligo ricavato dal transcript, ritentato a settle/poll/avvio |
| Dormienza aggirabile da altri ingressi; app vecchie | GPT (blocker), Gemini, Claude | `pendingStart` al posto del transcript seminato: nessun `probe_done` finché non si preme il pulsante; gate unico per ingresso |
| Scrivere nella chat dormiente la avviava, contro la decisione "solo pulsante" | GPT | Composer disattivato finché dormiente |
| Chiamata unica enorme troncata dal limite di output | Claude | Una `prepare_topic` per argomento, poi `split_into_topics` |
| La split non era legata a cosa lo studente ha spuntato | GPT | Confronto esatto con i `value` della domanda multiSelect |
| Estrazione inutile e 503 al ritiro (`settlement.ts:116`) | Gemini, Claude | Salta `maybeExtract`/compattazione sulla chat da ritirare |
| `subject` e ordine copiati diventano vecchi | Gemini, Claude | Derivati da cartella e posizione |
| Redirect solo via evento: 404 offline/altre finestre | Claude | Redirect durevole |
| Pagine scansionate senza marcatori, MD/TXT senza pagine | GPT, Claude | Validazione su primo/ultimo marcatore; `whole` per MD/TXT |
| Messaggio `goal` letto dal grafo come detto dallo studente | Claude | Marcato `seeded`, saltato dall'estrazione |
| "Parto da zero" rifiutato da `minItems:1` | Claude | Una strand "Fondamenta" esplicita |
| Frammento di prompt composto per tutte le sessioni | GPT | Segmento per-sessione |
| Sidebar legge `ChatSummary`/`ChatDirectoryEntry` | Gemini, GPT | Campi proiettati lì |
| Branch e rewind sul seme | GPT, Claude | Branch rifiutato da dormiente, non eredita il gruppo; i tagli non toccano il seme |
| Una vs due approcci al seme (Gemini/GPT: transcript; Claude: campo) | divergenza | Scelto il campo `pendingStart`: elimina per costruzione ogni risveglio automatico e rende inutile il bump di versione |
