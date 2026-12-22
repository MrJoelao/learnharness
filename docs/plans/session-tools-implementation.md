# Piano: via la barra della chat, dentro la tendina degli strumenti (v4)

Stato: v4, pronta. Rivista da Opus 5.6 e gpt-6.2-sol, difetti trovati corretti qui; riallineata alla PR #96 (`3067460c`, originale 0.9.3 sopra la #95). Righe e nomi di file si riferiscono a quel commit. Bozza approvata dall'utente: `.orch/design/quick-panel.html` (locale, non committata).

## Obiettivo

Nella chat la barra in alto (60 px, titolo + pulsanti) sparisce. Al suo posto:

- una **capsula** in alto a destra con al massimo tre icone e il pulsante della griglia;
- una **tendina** (pannello con griglia a 3 colonne) che si apre dalla capsula, con tutti gli strumenti, nostri e dei plugin, e il loro stato;
- una modalità **Edit** per riordinare, scegliere cosa resta nella capsula, nascondere;
- il **titolo** come intestazione all'inizio della conversazione, che scorre via con il testo.

Solo la chat (`/chat/[id]`). Activities, archivio, viste dei plugin, tabella delle catene e workspace tengono `TopBar`.

## Decisioni dell'utente

| Decisione | Origine |
| --- | --- |
| La barra deve andare via | richiesta iniziale |
| Pulsanti dentro una griglia, riordinabili; mai posizionamento libero | "sempre dentro a una griglia" |
| Direzione: la primissima bozza, la capsula | risposta esplicita |
| App per PC: si progetta per mouse e tastiera su schermo largo | "l'app è per pc" |
| PR stacked, prima la barra e poi la UX dei topic | richiesta iniziale |
| Testi dell'interfaccia in inglese | decisione precedente |

Scelte prese dalla bozza approvata: tre icone nella capsula; la capsula si ritira scorrendo in giù e torna risalendo; con la sidebar chiusa il titolo si vede solo in cima alla conversazione; un plugin nuovo va in fondo al pannello, mai nella capsula.

## Stack

| # | Branch | Base | Contenuto |
| --- | --- | --- | --- |
| #95 | `t3/topic-based-probing-chats` | `dev` | topic split (esiste) |
| #96 | `sync/upstream-0f4252e2` | #95 | allineamento con l'originale (esiste) |
| F | `t3/session-fixes` | #96 | i difetti trovati durante l'allineamento |
| A | `t3/session-tools` | F | via la barra, capsula, tendina, titolo, riga dei topic |
| B | `t3/session-tools-layout` | A | Edit e salvataggio della disposizione |
| C | `t3/topic-ux` | B | UX dei topic sulla nuova struttura |

I topic sono già nella base, quindi non serve più un passo di integrazione. Le PR si uniscono nell'ordine della tabella con **merge commit**, mai squash (vale già per #95 e #96).

Un commit per fase. Durante il lavoro ogni worker esegue typecheck, lint e i soli test toccati; la suite completa, e2e e a11y li fa la CI della PR, e in locale si esegue una volta alla fine solo ciò che la CI non copre. PR in bozza. Merge delle PR, push fuori da questo stack e release solo su richiesta.

## Fatti del codice

| Fatto | Dove |
| --- | --- |
| Home e New session sono già senza barra: maschera di trascinamento prima nel DOM, `<header>` flottante dopo la regione principale con `SidebarToggle` e `RightPanelRevealButton floating`, rango da `useSurfaceChromeStyle` | `components/home.tsx:230,359`, `components/new-session.tsx:189,254` |
| Le superfici (Plan, mermaid, plugin) coprono `data-page-main-body` e lo rendono inerte; il loro pulsante di chiusura evita già i controlli nativi quando esiste `.lh-wco-reveal` | `components/page-surface-frame.tsx`, `app/globals.css:1355-1370` |
| `.lh-wco-floating` posiziona a destra sommando `--lh-wco-right` e `--lh-panel-reveal-offset`; da sola non evita il pulsante del pannello destro: qualcuno deve impostare la seconda variabile | `app/globals.css:1331` |
| Il pannello Notes della fork non esiste più: le note sono il plugin **Session Notes**, spento finché non lo si attiva. Mette nella barra un pulsante normale (`placeAction`, `iconOnly`) | `plugins/session-notes/src/main.ts:181` |
| A destra della colonna può esserci solo il pannello destro; i plugin possono fissarci dentro le loro finestre. La X e il nuovo pulsante Pin delle coperture hanno già le regole per i controlli nativi, anche durante l'animazione | `app/globals.css:1355-1370` |
| `iconOnly` su un pulsante della barra nasconde solo l'etichetta in linea; nei menu resta il nome | `src/core/plugins.ts`, `components/plugin-chrome.tsx:40` |
| Un editor dentro un plugin può prendersi Tab con `registerEditorTabHandler`; passa prima di ogni gestione dell'app | `components/interaction-layers.tsx:411-427` |
| La riga dei topic è in `ChatTopBar` (`StudyGroupBar`) | `components/chat-top-bar.tsx` |
| Le azioni dei plugin leggono un contesto fresco a ogni render e si aggiornano con `refreshRef` senza ridisegnare `Chat` | `components/plugin-chrome.tsx:155`, `tests/chat-plugin-action-refresh.test.tsx` |
| `registerTopBarItem`: controllo su misura, max 192 px, alto 36 px; il contratto ammette già il montaggio dentro "More" con un nuovo segnale | `src/core/plugins.ts:462`, `docs/plugin-authoring.md:691` |
| `AnchoredPopover` gestisce livelli, Esc, focus, clic fuori e popover annidati | `components/anchored-popover.tsx` |
| Sources è un pulsante che possiede stato e pannello insieme | `components/sources-panel.tsx:70` |
| L'anello di copertura interroga il server ogni 2 s durante un'estrazione, finché è montato | `components/extraction-coverage.tsx:339` |
| `isAtBottom` è vero anche durante lo streaming agganciato in fondo | `use-stick-to-bottom`, contesto di `Conversation` |
| `PUT /api/settings/[section]` sostituisce una sezione intera; sezioni diverse non si pestano | `app/api/settings/[section]/route.ts` |
| F2 rinomina attraverso `useChatTitle` | `components/use-chat-title.ts` |

---

## PR F: difetti trovati durante l'allineamento

| Difetto | Cosa si sa | Dove si risolve |
| --- | --- | --- |
| **Indietro del browser: la chat appare vuota** finché non la si riapre dalla sidebar | Già sulla #95. **Causa probabile, letta nel codice e da confermare:** Indietro riusa i dati di pagina salvati da Next, per quanto vecchi. Quelli di una chat appena creata hanno `messages: []`, perché la lezione arriva dopo, in streaming. Al rimontaggio `components/use-chat-record-sync.ts` rilegge solo statistiche e job, non il record. Primo passo: riprodurlo in due modi, con una chat creata nella stessa sessione della pagina e con due chat già piene; se si presenta anche nel secondo c'è un'altra causa. Fix previsto: al montaggio rileggere il record con lo stesso controllo che `useServerResync` fa già, **prima** di `continueIfOwed(initialMessages)` (`components/chat.tsx:331`), che altrimenti decide su messaggi vecchi. Lo stesso vale per l'altro invio automatico, il messaggio di apertura (`components/chat.tsx:542-571`, anche da `?prompt=`): entrambi partono solo dopo la rilettura e guardano messaggi e turno in corso appena letti, altrimenti Indietro può rimandare il primo messaggio. Se la rilettura fallisce non parte nessun invio automatico. La stessa rilettura aggiorna anche `references` e `title`, a meno che l'utente li abbia cambiati da quando è partita: anche questi tornano vecchi, e ogni modifica alle fonti riscrive la lista intera, quindi aggiungerne una dopo Indietro cancellerebbe quelle salvate nel frattempo. Finché la rilettura non è riuscita le modifiche alle fonti restano spente; se fallisce, il pannello Sources offre di riprovare | F, per primo |
| **Due sessioni dopo un avvio fallito e riprovato** | `SessionStarter` (`components/start-session.ts`) riusa la sessione solo se l'identità è uguale; `styleId` è indefinito finché gli stili non sono caricati, quindi al secondo tentativo cambia. C'è un effetto peggiore: senza `styleId` il server crea la chat **senza stile** (`app/api/chats/route.ts:85`) | F: in modalità Teach, Home e New session aspettano una sola promessa che copre **entrambe** le letture (elenco stili e ultimo stile usato), non `loaded`, che diventa vero prima della seconda e mai in caso di errore. La promessa si conclude anche in errore (si procede senza stile, come oggi) e sopravvive alla pulizia dell'effetto (Teach → Practice → Teach, doppio montaggio in sviluppo). Practice non aspetta gli stili. `startingRef` si imposta prima dell'attesa, così un secondo Invio non fa niente; dopo l'attesa si leggono stile e catalogo **attuali** (non quelli catturati prima) e si usano gli stessi valori per i controlli su modello e chiavi, per la creazione e per l'identità del nuovo tentativo; se uno blocca l'avvio, `startingRef` e `busy` si azzerano. Il modello ha lo stesso problema (`catalog` non ancora letto): si aspetta allo stesso modo la fine della sua prima lettura. Il confronto in `SessionStarter` non cambia: trattare "sconosciuto" come uguale a qualsiasi modello riuserebbe una sessione creata con il modello sbagliato |
| **Etichette in alto tagliate a 640 px** con il pannello destro aperto | Una sola schermata, causa non verificata | Le etichette spariscono con la PR A: nessun fix a parte. La PR A controlla capsula e titolo a 640 px con il pannello aperto |
| **Immagine del README** con il vecchio pannello note | `docs/assets/fork-teaching-notes.png` | Alla fine della PR B, con dati finti: rifarla prima mostrerebbe la barra che stiamo togliendo |

Test: `tests/opening-prompt.test.ts` (invio prima che stili e modello siano letti, avvio fallito, nuovo tentativo = una sola sessione con lo stile giusto; lettura fallita = l'avvio non resta bloccato; stile o modello cambiato dall'utente = sessione nuova). Per Indietro un test e2e: apri A vuota, arrivano messaggi, vai a B, Indietro; più il caso con una risposta ancora in corso, e quello delle fonti: aggiungi X, vai a B, Indietro, aggiungi Y, restano entrambe; e quello del messaggio di apertura: `?prompt=`, risposta finita, vai a B, Indietro, nessun secondo invio.

---

## PR A: capsula, tendina, titolo

### A1. Preparazione dei pezzi (nessun cambiamento visibile)

**Sources.** In `components/sources-panel.tsx`:
- `useSessionReferences(chatId, initialReferences)`: `references`, `error`, `add`, `remove`. Vive nel componente degli strumenti, così il conteggio resta giusto a pannello chiuso.
- `SourcesPanel({ anchorRef, onClose, ... })`: il contenuto attuale dentro `MenuShell`, ancorato a un ref qualsiasi, con gli stessi `data-testid`, Esc e clic fuori (l'ancora esclusa).
- `SourcesChip` resta come involucro sottile dei due: lo usa `ReferencesChip` (`components/references-panel.tsx:10`, `tests/render-references.test.tsx`).

**Copertura.** Da `SessionCoverageRing` estrarre `useSessionCoverage(chatId, refreshKey)` con gli stessi trigger e lo stesso polling. `CoverageRingDetail` resta. `CoverageRing`, `CoverageRingGlyph` e `ringFill` si eliminano in A3, quando non hanno più chiamanti.

**Plugin.** Da `plugin-chrome.tsx` si esportano `ActionButton`, `TopBarMount`, `placedPluginActions`, `placedPluginTopBarItems`. `ActionButton` usa `manager.tryRunAction`.

**Ammissione di un'azione.** Oggi `onRun` parte durante la cattura del contesto, prima del controllo di `disabled`; e `action.run` parte nella stessa chiamata, quindi una finestra aperta dal plugin registra come punto di ritorno l'elemento attivo in quel momento (`plugin-ui-host.tsx:457`). Serve un punto preciso in mezzo: `tryRunAction(id, action, context, onAdmit?)` in `components/plugin-manager.ts:665-695` chiama `onAdmit` dopo i controlli di occupato e disabilitato e **prima** di `action.run`. Chi apre da un menu, in `onAdmit`, sposta il focus sul pulsante che resta (`All tools`, oppure `More` nelle viste dei plugin) e chiude il menu. Se l'azione è rifiutata `onAdmit` non parte e il menu resta aperto.

### A2. `components/session-tools.tsx`

Un elenco unico di strumenti:

```ts
type SessionTool = { id: string; name: string } & (
  | { kind: "plan"; steps: number }            // 0 = nessun piano, disabilitato
  | { kind: "sources"; count: number }
  | { kind: "action"; item: PlacedPluginAction }
  | { kind: "control"; item: RegisteredTopBarItem }  // mai nella capsula
);
```

Id stabili: `core:plan`, `core:sources`, `action:<pluginId>/<placementId>`, `control:<pluginId>/<itemId>`.
Plan non esiste nelle sessioni di pratica. Session Notes è un'azione di plugin come le altre: esiste solo se il plugin è attivo. Sources è disabilitato in una chat archiviata.

**Collegamento con i plugin** (passa da `PluginSessionTopBarActions` / `PluginTopBarActions` a `SessionTools`, sempre montato):
- iscrizione a `refreshRef` con la sua pulizia: una modifica della bozza ridisegna solo gli strumenti, mai `Chat`;
- a ogni render un contesto nuovo da `readContext()`; al clic il contesto si cattura con `captureContext()`;
- per i controlli su misura, il lettore protetto di oggi: verifica che la pagina sia ancora quella corrente e stacca lo snapshot (`plugin-chrome.tsx:218-225`).
Un'azione ammessa continua anche se il suo riquadro si smonta.

**Capsula** (`data-testid="session-tools"`): icone di 32 px, `Hint` con il nome, `aria-label`. In A contiene Plan, Sources e, se attivo, Session Notes (`action:session-notes/open-notes`): sono i tre della bozza approvata, e quel plugin sostituisce il nostro vecchio pannello Notes. Gli altri plugin stanno nella tendina. `lh-surface-floating`, `lh-no-drag`, `.lh-wco-floating`, `top: 8px`. L'ultimo pulsante è `All tools` (`aria-haspopup="dialog"`, `aria-expanded`), sempre presente. `All tools` e le azioni che aprono qualcosa **non** usano `blurAfterPointerClick`: un plugin registra come punto di ritorno l'elemento con il focus, e dopo il blur sarebbe `body`. Se lo spazio non basta (finestra stretta, controlli nativi e pulsante del pannello insieme) la capsula mostra meno icone, a partire dall'ultima; `All tools` resta sempre, e le icone tolte sono comunque nella tendina.

**Tendina** (`data-testid="session-tools-panel"`, `AnchoredPopover`, titolo "Session tools", `lh-surface-raised`, raggi e tempi dai token `--lh-*`):
- `opener` = `All tools` (non l'ancora, che è un contenitore senza focus), `anchorRef` = capsula, `getAnchorRect` = rettangolo della capsula con `bottom = top`, `gap={0}`, `align="right"`: copre la capsula come nella bozza. Se a destra c'è spazio riservato (`--lh-wco-right` o il pulsante del pannello), la tendina si apre invece **sotto** la capsula, per non finire su quei controlli. `followAnchor`, `returnFocus`, `initialFocusSelector` = primo riquadro attivo.
- Larga 22.5rem. Altezza massima quella comune ai popover (60% della finestra), poi scorre al suo interno. Se la colonna della chat è più stretta della tendina, questa può coprire per un momento la sidebar: resta comunque dentro la finestra.
- Riga in cima: fase (`Probing` / `Planning` / `Teaching` / `Practice`) e, se il grafo è acceso e c'è almeno un token misurato, il pulsante `N% mapped`, che espande sotto la riga, **dentro la tendina**, `CoverageRingDetail` (`aria-expanded`). Non è un altro popup, quindi non ha livelli, focus o Tab propri. `N = round(covered / (covered + uncovered) * 100)`. In pratica niente copertura. A destra `Close`.
- Griglia a 3 colonne, riquadri `lh-surface-subtle`: icona, nome, riga di stato. Plan `4 steps` / `No plan yet`; Sources `2 sources` / `None yet`. Le azioni dei plugin mostrano solo il nome, sempre visibile anche con `iconOnly`.
- I controlli su misura occupano due colonne: nome sopra, controllo di 36 px sotto. Si montano solo a tendina aperta.

**Clic su uno strumento:** Plan apre il piano; se è fissato nel pannello destro, `open()` non fa niente (`components/session-plan-opening.ts:16`), quindi si seleziona la sua scheda (`NATIVE_PLAN_IDENTITY`) e si chiama `show()`, e il focus va lì; Sources apre `SourcesPanel` ancorato alla capsula; un'azione di plugin parte se ammessa. Dopo ognuno la tendina si chiude. Un'azione occupata o disabilitata resta visibile e spenta. Un controllo su misura non chiude la tendina. Una superficie che copre la chat o l'uscita dalla pagina chiudono tendina e Sources.

**Focus.** `returnFocus` di `AnchoredPopover` agisce solo con Esc; il resto è esplicito:

| Evento | Focus |
| --- | --- |
| Esc nella tendina, `Close`, `toggle-tools` che chiude | `All tools` |
| Clic fuori | resta dove l'utente ha cliccato |
| Azione di plugin ammessa | `All tools`, prima di `action.run` (A1) |
| Sources | una sola funzione chiude la tendina e apre `SourcesPanel`, che prende il focus; con Esc torna a `All tools`, con un clic fuori resta dove si è cliccato |
| Plan | `All tools` prende il focus **prima** che Plan si apra, perché Plan registra l'elemento attivo come punto di ritorno (`components/plan-block.tsx:621`); poi da tastiera va al suo pulsante di chiusura; alla chiusura torna a `All tools` |

Esc chiude un livello alla volta: prima l'eventuale popover del plugin, poi la tendina.

**Tastiera.** L'app disattiva il Tab nativo (`interaction-layers.tsx:411-427`), quindi ogni popup lo gestisce da sé.
- **Tab e Shift+Tab** senza altri modificatori appartengono al popup più in alto: passano al suo controllo attivo successivo o precedente, girando. Un solo hook, `usePopupTabLoop`, agisce solo se il popup è il livello in cima e l'evento nasce nel suo DOM, non guarda `defaultPrevented` (l'app lo imposta su ogni Tab, anche se nessuno lo ha preso) e ferma la propagazione, così il tasto non arriva allo smistamento globale (`keyboard-shortcuts.tsx:110`). Chi lo usa:
  - la **tendina**, in fase di cattura: si esce anche da un controllo su misura;
  - **`SourcesPanel`**, in fase di cattura: non può usare `onTab` di `MenuShell`, che ignora gli eventi nati in un campo di testo (`menu-shell.tsx:155`), e il focus parte proprio dal campo dell'URL;
  - i **popover dei plugin** (`plugin-ui-host.tsx:437`), tramite un'opzione `tabLoop` di `AnchoredPopover`, in fase di risalita: oggi non hanno alcuna gestione.
  Un editor registrato con `registerEditorTabHandler` ha sempre la precedenza: il controllore ferma l'evento prima che arrivi all'hook. Il pannello destro resta fuori: l'originale ha tolto apposta il giro di Tab lì dentro (#1444).
  Gli altri popup non cambiano.
- **Frecce, Home, End** spostano il focus tra i riquadri. Dentro un controllo su misura restano al controllo, come tutti i tasti di scrittura.
- **`toggle-tools`**: nuova voce in `KEYBOARD_ACTIONS` (`Session tools`, ambito chat, `mod+.`, riassegnabile). Se la tendina è aperta la chiude, e questo controllo viene prima di quello sull'idoneità della pagina; altrimenti la apre solo se la chat è utilizzabile. Il segnale è annullabile come quello di `toggle-why`: il tasto viene bloccato solo se la chat lo ha gestito.
- **Tasti già scelti dall'utente:** la combinazione predefinita di `toggle-tools` cede il passo a qualsiasi assegnazione salvata dall'utente, nostra o di un plugin, sulla stessa combinazione. La regola sta in una sola funzione di `src/core/keyboard.ts`, usata da `effectiveKeymap`, da `bindingForAction`, da `coreShortcutBindings` (`components/plugin-shortcuts.tsx:16`) e dalle impostazioni (`components/settings/keyboard-section.tsx:131`), così tasto, etichetta e conflitti mostrati coincidono. Se invece è un plugin a proporre `mod+.` come predefinita, vale la regola di oggi: vince l'app, Settings mostra il conflitto e si può riassegnare. Nessun plugin del repo la usa.
- Provare Ctrl+. su questa macchina Linux: alcuni metodi di input la intercettano. Se succede, cambiare la predefinita prima di chiudere A2.

**Visibilità della capsula:** funzione pura `capsuleHidden({ direction, isAtBottom, pinned })`, vera solo se l'ultimo scorrimento dell'utente era verso il basso, non siamo in fondo e `pinned` è falso. `pinned` = tendina o Sources aperti (il focus **non** conta). Un `focusin` nella capsula la mostra; lo scorrimento verso il basso successivo la nasconde e toglie il focus. La capsula tiene un proprio controllo (i ref di `DockOverlay` sono privati): un evento di scorrimento si ignora se `scrollHeight` o `clientHeight` sono cambiati dall'evento precedente, quindi ridimensionamento e streaming non contano. Quando è nascosta: opacità e spostamento, nessun evento del puntatore. Con `prefers-reduced-motion` nessuna animazione. `toggle-tools` la mostra.

**Posizione nell'albero:** dentro `Conversation`, fratello di `DockOverlay`, quindi dentro `data-page-main-body`. Quando Plan o un plugin copre la pagina, la capsula è coperta e inerte e l'angolo resta al pulsante di chiusura.

### A3. Layout della chat

In `components/chat.tsx`, partendo dallo schema di Home:
1. La colonna diventa `relative` con attributo `data-chat-column`. Primo figlio: maschera `lh-drag absolute inset-x-0 top-0 h-8`, trasparente. Resta la prima nel DOM; ogni controllo che può finirci sopra ha `lh-no-drag`, compresi `SelectionToolbar` e i pulsanti nella fascia laterale dei messaggi.
2. `ChatTopBar` sparisce. Dopo la regione principale, `<header>` flottante con `SidebarToggle` e `RightPanelRevealButton floating`.
3. **Coperture.** Home non monta mai Plan e diagrammi, la chat sì. Due regole:
   - `useSurfaceChromeStyle` accetta `{ allCovers: true }`, usato solo dalla chat: conta ogni livello `kind: "view"` dentro `boundary.stack`, non solo quelli dei plugin. Così apertura della sidebar e del pannello destro restano cliccabili sopra Plan e diagrammi, come oggi. Home e New session non cambiano.
   - ogni `[data-page-surface-frame]` dentro la colonna della chat ha `padding-top: 52px`. Il fondo e il pulsante di chiusura restano sul riquadro intero; il contenuto parte sotto la fascia. Il padding da solo non sposta Draw, che è `absolute; inset: 0`: il contenitore del contenuto in `components/plugin-surface-shell.tsx:109` diventa `relative`, così il plugin si misura su quello. Va controllato che nessun altro plugin del repo contasse sul riquadro intero. Senza questo, in Electron un clic sugli strumenti di Draw sposterebbe la finestra (`plugins/drawing-pad/src/styles.css:5-9`).
4. **Controlli della finestra** (`app/globals.css`). Senza più il pannello Notes, a destra c'è solo il pannello destro, e le regole per X e Pin delle coperture (`globals.css:1365-1370`) gestiscono già animazione e pulsante. Non serve misurare niente: `.lh-wco-floating` riserva sempre `--lh-wco-right`, e sulla capsula la variabile diventa `0px` solo con il pannello destro visibile **e fermo**: `[data-page-frame]:has(> [data-right-panel]:not([hidden]):not([data-right-panel-motion]))`.
5. La capsula imposta `--lh-panel-reveal-offset: 3rem` con lo stesso selettore di X e Pin (`.lh-wco-reveal:is(:not([hidden]), [data-right-panel-motion])`, `globals.css:1368`), così non finisce mai sotto il pulsante del pannello, nemmeno durante l'animazione.
6. Con la sidebar chiusa, `SidebarToggle` sta su un fondo `lh-surface-floating` che su macOS comprende i semafori, con le variabili `--lh-traffic-lights-*` divise per `--lh-zoom`. Solo nella chat.
7. `ArchivedBanner` e `SessionFind` restano nel flusso, in un contenitore il cui primo figlio visibile ha 52 px di margine sopra: non finiscono sotto i controlli e non occupano spazio quando non ci sono.
8. Il testo che scorre negli ultimi 32 px in alto resta visibile. Nell'app desktop lì il mouse sposta la finestra: testo, link e pulsanti dei messaggi in quella striscia non rispondono finché non si scorre. Nel browser la maschera non fa niente.
9. `scrollSessionTarget` lascia 56 px sopra il punto di arrivo nello scroller principale (oggi 16), così un salto non finisce sotto la capsula. Gli scroller interni restano a 16.

**Titolo:** `components/chat-heading.tsx`, `<h1>` con `font-title text-3xl`, dentro `ConversationContent`, nella colonna del testo e prima di `data-session-find-root` (la ricerca non deve trovarlo). Spazio sopra: 56 px. Le chat senza messaggi mostrano titolo e stato vuoto. Clic sul titolo: il campo si apre al suo posto, **dentro** l'`h1`, che resta montato con il suo `id`.

**F2 da qualsiasi punto:** la chat si apre in fondo, quindi il titolo di solito non è a schermo. F2 apre lo stesso campo dentro un riquadro flottante (`lh-surface-raised`, in alto a sinistra della colonna, dopo il pulsante della sidebar, `lh-no-drag`). **Nessuno scorrimento**, quindi niente da ripristinare e nessun effetto su aggancio, dock e capsula. In `useChatTitle` `renaming` diventa `false | "inline" | "floating"`: un solo campo montato alla volta, con `aria-label="Session title"`, Invio salva, Esc annulla rivendicando il tasto, blur salva. F2 mentre si rinomina non fa niente. Oggi F2 non funziona mentre si scrive nel composer: la guardia di `components/keyboard-shortcuts.tsx:168` scarta nei campi di testo ogni tasto senza modificatori. I tasti funzione (F1-F12) non scrivono caratteri, quindi la guardia li lascia passare; lettere e `?` restano bloccati. Con Invio ed Esc il focus torna dov'era, se quell'elemento è ancora utilizzabile; con il blur resta dove l'utente ha cliccato.

**Altezza:** titolo e riga dei topic stanno sopra la colonna del testo, quindi la loro altezza va aggiunta a `naturalHeight` in `components/use-dock-exit-floor.ts`, altrimenti lo spazio riservato dal dock si libera in ritardo.

**Riga dei topic:** `StudyGroupBar` va in `components/study-group-bar.tsx` e si mostra sotto il titolo, dentro la conversazione: freccia, `Calculus exam · Topic 2 of 2`, freccia, in `nav aria-label="Topics"`. Scorre con il titolo; sparisce la fascia fissa.

**Chat dormiente:** `TopicStart` perde titolo e riga del soggetto (ora li mostra la chat) e tiene fonti, valutazione e pulsante; `aria-labelledby` punta all'`h1`. `dormant` nasconde fase e copertura nella tendina.

**Si elimina:** `components/chat-top-bar.tsx` (`ArchivedBanner` va in `components/archived-banner.tsx`), `PhaseChip`, l'anello, il ramo `session` di `PluginTopBarActions`, `tests/chat-top-bar-fade.test.ts`. `PhaseDivider` resta. `PluginTopBarActions` resta per le viste dei plugin.

### A4. Contratto dei plugin

Nessuna modifica ai tipi: `location: "top-bar"`, `registerTopBarItem` e `placement: "top-bar"` restano, e i plugin esistenti continuano a funzionare. Cambia dove compaiono nelle sessioni, quindi si aggiornano:
- i commenti di `src/core/plugins.ts` (`PluginTopBarItem`, `registerTopBarItem`), poi `npm run generate:plugin-api`;
- `docs/plugin-authoring.md`, `docs/plugin-architecture.md`, `docs/plugin-view-context.md`, `docs/plugin-ui-ux-guide.md`, `skills/learnharness-plugins/SKILL.md`;
- `docs/architecture.md` e i commenti di `top-bar.tsx` che dichiarano la barra obbligatoria in ogni pagina.

Conseguenza da scrivere nei documenti: in una sessione un controllo su misura vive solo mentre la tendina è aperta.

### A5. Test e verifiche

- `tests/session-tools.test.tsx` (nuovo): elenco per insegnamento, pratica, archivio e chat dormiente, con Session Notes attivo e spento; un plugin scritto per l'API attuale (un pulsante `iconOnly` e un controllo su misura) funziona senza modifiche; ogni riquadro fa la sua azione e chiude; Plan disabilitato senza piano; un controllo su misura è montato una volta sola e rilasciato alla chiusura; popover annidato aperto senza chiudere la tendina; Esc un livello alla volta e ritorno del focus; un'azione rifiutata non chiude; un'azione che apre una finestra la lascia aperta e, chiusa quella, il focus torna a `All tools`; `onAdmit` chiamato prima di `run` e mai per un'azione rifiutata; ogni riga della tabella del focus; Tab che esce da un controllo su misura, dal campo URL di Sources e che gira dentro un popover di plugin aperto dalla tendina; `toggle-tools` che apre e chiude, e che cede a un'assegnazione dell'utente; Tab, frecce, scorciatoia; Plan coperto e scoperto; percentuale e casi a zero token.
- `capsuleHidden`: tabella dei casi.
- `tests/chat-heading.test.tsx` (nuovo): clic, Invio, Esc, blur, F2 senza spostare lo scorrimento, doppio F2, rinomina arrivata dalla sidebar.
- Da adattare mantenendo ciò che proteggono: `chat-plugin-action-refresh` (la bozza non ridisegna `Chat`), `plan-chip-toggle`, `sources-panel`, `render-extraction-coverage`, `page-surface-integration`, `plugin-session-surfaces`, `plugin-chrome`, `plugin-placements`, `plugin-view-actions`, `topic-split-ui` (un solo titolo, una sola riga dei topic).
- `tests/e2e/keyboard.e2e.ts:109` (Tab al composer, Mod+F, F2) resta valido; si aggiunge un caso: F2 con il focus nel composer apre il campo, Esc riporta il focus al composer.
- Script nativi: in `scripts/smoke-right-panel.mjs` vanno **riscritti** gli scenari su anello, fase e fascia che scorre (cercare `coverage-ring`, `phase-chip`, `top-bar`), perché provano cose che non esistono più; restano da coprire ancoraggio, copertura e popover annidati con la tendina. In `scripts/smoke-plugin-browser.mjs`, `scripts/smoke-dockable-widgets.mjs`, `plugins/session-notes/tests/browser.mjs` e `plugins/ui-showcase/tests/native.mjs` cambia il percorso di apertura dei pulsanti. Eseguirli una volta alla fine della PR A.
- `tests/e2e/a11y-baseline.json` nomina pulsanti eliminati e l'immagine della chat in `tests/e2e/visual-baselines` cambia: rigenerare con i comandi del repo, mai a mano, e solo dopo aver guardato le differenze.
- Browser su istanza isolata (`ui-review`, profilo `demo`): 1440x900, 1024x700 e 640 px di larghezza, chiaro e scuro, sidebar aperta e chiusa, pannello destro aperto e nascosto, Draw come copertura e fissato nel pannello, Session Notes nel pannello, Plan fissato e poi nascosto, una finestra flottante di plugin sopra la capsula, 390 px con controlli nativi simulati a 184 px, la capsula accanto ai pulsanti nella fascia laterale dei messaggi, Plan aperto, ricerca aperta, chat archiviata, 6 azioni di plugin; drawing-pad e flashcards aperti con sidebar chiusa; Plan aperto con sidebar chiusa e pannello destro nascosto; pannello destro aperto, nascosto e in movimento, con prova del clic reale su capsula, pulsante del pannello e chiusura, anche **durante** l'apertura e la chiusura del pannello (campionare i rettangoli a ogni fotogramma con `--lh-wco-right` simulata); clic sui primi strumenti di Draw, fuori dalla fascia di trascinamento. A 390 px niente deve uscire dallo schermo.
- Controlli nativi: su questa macchina Linux avviare Electron se c'è una sessione grafica, altrimenti simulare `--lh-wco-right` e i semafori come fa lo smoke e dichiarare NOT_RUN per macOS e Windows veri.
- La CI della PR esegue `verify`; e2e e a11y con il livello deep, una volta sola a fine PR (il fallimento noto in `chat-ai.e2e.ts` esiste già sulla #95).

---

## PR B: Edit e salvataggio

### B1. `src/core/tool-layout.ts` (puro)

```ts
export interface ToolLayout { capsule: string[]; panel: string[]; hidden: string[] }
export type ToolSection = keyof ToolLayout;
export interface AvailableTool { id: string; capsule: boolean }   // capsule: può starci
export const CAPSULE_SIZE = 3;
export const DEFAULT_TOOL_LAYOUT: ToolLayout = { capsule: ["core:plan", "core:sources", "action:session-notes/open-notes"], panel: [], hidden: [] };
/** Solo per mostrare: contiene esclusivamente id disponibili. Non si salva mai. */
export function arrangeTools(available: readonly AvailableTool[], layout: ToolLayout): ToolLayout;
/** Restituisce il nuovo layout da salvare, id non disponibili compresi. */
export function moveTool(layout: ToolLayout, available: readonly AvailableTool[], id: string, to: { section: ToolSection; before?: string }): ToolLayout;
```

Una funzione interna `normalize(layout, available)` fa due cose e la usano entrambe:
1. scrive in fondo a `panel` gli strumenti disponibili mai visti;
2. tra gli id di `capsule` **disponibili e ammessi** tiene i primi tre; gli altri disponibili passano in testa a `panel`, nello stesso ordine. Gli id non disponibili restano dove sono e non contano nel limite.

`arrangeTools` = `normalize`, poi toglie gli id non disponibili.

`moveTool` = `normalize`; toglie `id`; lo inserisce in `to.section` prima di `before`, o in fondo; poi di nuovo `normalize`. Dettagli:
- `before === id`: layout invariato. `before` assente, o non presente in `to.section`: si inserisce in fondo;
- in fondo a una capsula che, **tolto l'id che si muove**, ha ancora tre strumenti disponibili: l'id prende il terzo posto e il terzo di prima va in testa a `panel`;
- `id` non disponibile, o non ammesso nella capsula quando `to.section` è `capsule`: layout invariato;
- togliere uno strumento dalla capsula lascia un posto vuoto.

Casi da provare, con capsula salvata a sinistra (P = Plan, S = Sources, N = Session Notes, D = Draw, C = controllo su misura):

| Prima (capsule / panel / hidden) | Disponibili | Mossa | Dopo |
| --- | --- | --- | --- |
| P S N / – / – | P S N D | nessuna, mostra | P S N / D / – |
| P S N / D / – | P S N D | D prima di P | D P S / N / – |
| P S N / D / – | P S N D | D in fondo alla capsula | P S D / N / – |
| P S N / D / – | P S N D | nascondi P | S N / D / P |
| P S N / D / – | S N D (pratica) | D in fondo alla capsula | P S N D / – / – , mostra S N D |
| P S N D / – / – | P S N D (insegnamento) | nessuna, solo visualizzazione | mostra P S N / D / –; il salvato resta P S N D / – / – |
| P S N / D / – | P S (plugin spenti) | S prima di P | S P N / D / – |
| P S N / C D / – | P S N C D | C nella capsula | invariato |
| P S N / D / – | P S N D | S prima di N | invariato |

### B2. Salvataggio

Nuova sezione impostazioni `sessionTools` (`UserSettings.sessionTools?: ToolLayout`): sezione a parte, così un salvataggio da qui non può sovrascrivere `general`.
- `sanitizeUserSettings`: solo stringhe non vuote, senza doppioni nemmeno tra sezioni diverse (vince la prima in ordine capsule, panel, hidden); valore non valido = sezione assente.
- `parseSessionToolsSettingsBody` in `src/server/settings-body.ts`, registrato in `SETTINGS_SECTIONS`. Corpo non valido = 400.
- `SettingsSection` in `components/settings-signal.ts`.
- **Lettura fallita riconoscibile.** Oggi `GET /api/settings` risponde 200 con `settings: null` sia se il file non esiste sia se non si riesce a leggerlo o interpretarlo. `readSettingsSnapshot()` (`src/store/settings.ts:169`) restituisce anche `readable`: vero se la lettura è riuscita o se l'assenza è confermata (`ENOENT` e `settingsAreAbsent()`), falso negli altri casi. La rotta lo passa nella risposta. Gli altri lettori non cambiano.
- **Scrittura con file illeggibile.** Oggi il `PUT` parte da un record vuoto quando la lettura fallisce (`app/api/settings/[section]/route.ts:77`), quindi salvare la disposizione cancellerebbe tutte le altre impostazioni. Per `sessionTools` il `PUT` usa lo stesso snapshot e, con `readable: false`, risponde 500 con un errore senza scrivere; il ritorno a `saved` e il messaggio nella tendina lo gestiscono già. Le altre sezioni hanno lo stesso difetto da prima: fuori da questa PR, da segnalare a parte.

Archivio nel renderer `components/settings/session-tools-settings.ts`, a livello di modulo, quindi sopravvive al cambio di chat. Stato: `{ status: "loading" | "ready" | "failed", saved, desired }`.
- **Lettura:** alla prima chat e a ogni apertura della tendina, così una modifica fatta in un'altra finestra si vede. Regole contro le risposte vecchie:
  - con scritture in volo o in attesa la lettura si rimanda a coda vuota;
  - ogni mossa locale e ogni PUT concluso, riuscito o no, invalidano le letture partite prima;
  - conta solo l'ultima lettura richiesta.
- **`loading`:** la capsula mostra solo `All tools`, per non far saltare le icone. `Edit` è acceso solo in `ready`.
- **Esito della lettura:** con `readable: true` lo stato è `ready`, e senza sezione salvata vale la disposizione predefinita, modificabile. Errore di rete, risposta non valida o `readable: false` sono un fallimento.
- **`failed`**, cioè nessuna lettura riuscita finora: disposizione predefinita e `Edit` spento. La tendina riprova ogni volta che si apre. Così una lettura fallita non può cancellare la disposizione vera.
- **Rilettura fallita dopo una riuscita:** resta `ready` con l'ultima disposizione confermata, e `Edit` resta acceso.
- **Scrittura:** ottimista a ogni mossa conclusa. Una sola richiesta in volo, più l'ultima disposizione desiderata; quelle intermedie si saltano. Se fallisce: si scarta anche quella in attesa, si torna a `saved` e la tendina mostra `Couldn't save the layout. Try again.` (`role="alert"`), fino alla mossa successiva.
- **Due finestre:** vince l'ultima scrittura sull'intera disposizione. È una preferenza, non serve unire.

### B3. Modalità Edit

- Pulsante `Edit` nella riga in cima, che diventa `Done`. Tre gruppi: `Always visible`, `In the panel`, `Not shown` (solo se non vuoto).
- **Mouse:** trascinamento con pointer events e `setPointerCapture` **sulla radice della tendina**, non sul riquadro, che cambiando gruppo può essere smontato; la cattura parte solo dopo circa 4 px di movimento e mai da un pulsante, altrimenti `−` non riceve il clic; `lostpointercapture` vale come annullamento solo se il trascinamento è ancora attivo, perché arriva anche dopo ogni rilascio normale; la griglia si riordina durante il trascinamento (disposizione provvisoria calcolata con `moveTool` da quella di partenza) e salva al rilascio, se è cambiata. Con il puntatore vicino al bordo alto o basso la tendina scorre da sola finché resta lì, così si raggiunge anche un gruppo fuori vista. Esc o `pointercancel` annulla la mossa e non chiude la tendina.
- **Pulsanti:** `−` nasconde, il riquadro in `Not shown` riaggiunge in fondo al pannello.
- **Tastiera:** Tab gira tra i controlli; le frecce spostano il riquadro con il focus, anche tra un gruppo e l'altro, e il focus lo segue; annuncio `aria-live` ("Draw, position 2 of 3, Always visible").
- In Edit i riquadri non eseguono la loro azione e i controlli su misura mostrano solo il nome.
- `All tools` non si può nascondere né spostare: chi nasconde tutto può sempre tornare indietro.
- Chiudere la tendina esce da Edit.

### B4. Test

`tests/tool-layout.test.ts` (la tabella di B1, più plugin spento e riacceso, doppioni, `before` mancante), parser e sanitizer, rotta (400, indipendenza da `general`, file con JSON non valido lasciato intatto byte per byte), tendina (trascinamento, annullamento, tastiera, errore con una mossa in attesa, lettura iniziale fallita che non sovrascrive, `readable: false` diverso da file assente, rilettura fallita che tiene l'ultima disposizione, lettura partita prima di una scrittura e arrivata dopo, due finestre, disposizione conservata dopo il ricaricamento). Browser: trascinamento reale, riavvio, 12 plugin.

Ultimo passo della PR B: rifare `docs/assets/fork-teaching-notes.png` su un'istanza isolata con dati finti e aggiornare il testo alternativo nel README.

---

## PR C: UX dei topic

- Contatore `? · —` nascosto nella chat dormiente.
- La fonte mostra il nome del PDF, non il titolo dell'argomento. Oggi il nome si perde: `src/server/topic-split.ts` salva `name: topic.title` e `origin` ha solo id e pagine. `materializeSplit` aggiunge `originNames?: string[]` a `SourceDocumentRef`, con i nomi distinti dei documenti di origine letti da `setup.sourceDocuments`. L'interfaccia mostra `calculus-notes.pdf · pp. 14–31`, oppure `calculus-notes.pdf + 1 more`; senza `originNames` (chat già create) resta `name`. Vale per `TopicStart` e per il pannello Sources. `sanitizeTopicFields` (`src/core/topic-split.ts:215`) scarta `originNames` se non è una lista non vuota di stringhe non vuote. Poi `npm run generate:plugin-api`. Ciò che legge il modello non cambia.
- Rivedere insieme all'utente la schermata dormiente dal vivo prima di altri ritocchi.
- Test: nome singolo, più documenti, chat vecchie senza il campo; navigazione e riordino riflessi nella riga.

## Fuori da questo piano

Stato dei plugin nei riquadri (serve una nuova API), linguette, barra di stato, strumenti a margine, widget sempre aperti, altre schermate, sovrapposizione del campo impostazioni a 390 px.

## Rischi

| Rischio | Risposta |
| --- | --- |
| A riposo la capsula copre un po' di testo in alto a destra con larghezza "Full" | la capsula è piccola e il testo si sposta scorrendo; controllare negli screenshot |
| Un pulsante nella fascia laterale dei messaggi può trovarsi sotto la capsula con testo largo o finestra stretta | basta scorrere: la capsula si ritira; il titolo lascia 56 px liberi in cima. Provare che il pulsante riceva il clic dopo lo scorrimento |
| La #95 o la #96 cambiano ancora | le modifiche si portano nello stack con un merge, dal basso verso l'alto, mai con rebase |
| Un plugin che mostrava un valore sempre visibile nella barra ora lo mostra solo nella tendina | documentato; solo `ui-showcase` usa `registerTopBarItem` nel repo |
| Con Plan o un plugin aperto a tutta colonna, capsula e azioni dei plugin non sono raggiungibili (oggi la barra lo era) | si chiude la copertura con Esc; le scorciatoie dei plugin restano |

## Esecuzione

Fasi: F, A1, A2, A3+A4, A5, B1+B2, B3+B4, C. Worker Sonnet 5.6; il difetto di Indietro, A3 e B3, i più delicati, a Opus 5.6 medium. A fine PR A, B e C revisione con Opus 5.6 medium e gpt-6.2-sol medium.
