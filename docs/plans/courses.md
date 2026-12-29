# Piano per i Corsi

## Stato e perimetro

Decisioni di prodotto confermate. La revisione grafica della sidebar è già stata svolta separatamente. La prima fase integra la voce Corso nella sidebar esistente e riusa la scaletta e la sua chat. Una pagina dedicata alla gestione del Corso verrà realizzata in una fase successiva.

## Modelli considerati

- **Cartella con impostazioni.** È il cambiamento più piccolo. La sidebar resta il punto d'accesso, ma l'ordine didattico rischia di seguire il semplice riordino delle chat.
- **Raccolta di fonti.** Si parte dalle dispense e si scelgono le fonti pertinenti per la conversazione. È il modello dei notebook di Google e risponde bene alla consultazione dei PDF. [Gestione delle fonti in Gemini Notebook](https://support.google.com/gemininotebook/answer/16215270?hl=en)
- **Corso con scaletta propria.** La voce si espande nella sidebar per raggiungere le lezioni. Il corso conserva fonti condivise, istruzioni al tutor e ordine didattico. I Projects di ChatGPT sono un precedente per chat, fonti e istruzioni condivise. LearnHarness può partire dalla propria scaletta di argomenti e dalla navigazione tra lezioni. [Projects in ChatGPT](https://help.openai.com/en/articles/10169521-projects-in-chatgpt)

## Prima versione

- **Con le dispense già pronte.** Confermare la scaletta di *Split into topics* crea un Corso con le dispense e gli argomenti selezionati, anche se ce n'è uno solo.
- **Da riempire nel tempo.** *Nuovo corso* dalla sidebar crea un Corso con un nome, senza richiedere dispense o lezioni. Quando arriva nuovo materiale si può aggiungerlo al Corso esistente e usarlo per proporre una prima scaletta o estendere quella già presente.
- I due flussi creano lo stesso tipo di Corso. Le sessioni restano il punto in cui si studia.
- La prima fase rende scaletta, dispense e istruzioni gestibili attraverso le superfici esistenti. Il pulsante di creazione della sidebar apre una scelta tra cartella e corso. Il menu contestuale del corso apre la gestione. Il menu contestuale di una chat consente di spostarla in un corso. La futura pagina Corso riunirà queste operazioni.
- La gestione si apre sulla scaletta, con schede per le dispense e le impostazioni. La creazione raccoglie nome, anno accademico, docente, descrizione e istruzioni per il tutor. Accanto al nome, un selettore con ricerca offre emoji e icone. I dati e l’icona si possono aggiornare dalle impostazioni del corso. Per aggiungere dispense si selezionano prima i file e poi come usarli.
- Aggiungere dispense offre la scelta tra renderle disponibili alle lezioni esistenti e usarle per proporre nuovi argomenti. Conservare i riferimenti alle fonti condivise e alle pagine rilevanti per ogni lezione.
- L'identità del Corso e l'ordine didattico sopravvivono allo spostamento della sua voce nella sidebar. Per i gruppi esistenti, preservare chat e ordine e riconoscere i gruppi tramite i collegamenti di studio già salvati.
- Tenere distinto il livello dichiarato nelle istruzioni dai progressi osservati. Rimandare un profilo di padronanza automatico finché non è chiaro quali segnali lo sostengono.

## Aggiungere argomenti e chat esistenti

- **Creare un argomento a mano.** Dalla scaletta del Corso si può aggiungere un argomento anche senza dispense, per esempio «Ripasso delle derivate».
- **Spostare una chat esistente nel Corso.** La chat lascia la posizione precedente nella sidebar ed entra nella scaletta come argomento, mantenendo la cronologia originale. Dal turno successivo il tutor usa le istruzioni del Corso e può consultare le sue dispense condivise.

## Perimetro della lezione

Le istruzioni del Corso guidano il tutor sul livello di partenza, sul modo di spiegare e sulle priorità. Il titolo e l'obiettivo dell'argomento delimitano ciò che il tutor insegna nella singola chat, anche quando questa è stata spostata da fuori del Corso. Dalle dispense condivise il tutor consulta i passaggi pertinenti alla lezione. Può richiamare brevemente un prerequisito quando serve e poi tornare all'argomento.

Esempio. Nel Corso «Analisi I», la chat «Derivata del prodotto» usa le istruzioni e le dispense del Corso per spiegare e far esercitare sulla regola del prodotto.

## Agente della chat della scaletta

Proposta di personalità. Un curatore didattico concreto, cordiale e breve. Conosce la scaletta corrente, gli obiettivi e le dispense disponibili. Aiuta a decidere cosa studiare e in quale ordine. La spiegazione approfondita avviene nella chat dell'argomento.

- Se l'utente fa una domanda sulla scaletta, risponde usando la bozza e le fonti disponibili. «Perché hai separato limiti e continuità?» chiede una spiegazione e lascia intatta la bozza.
- Se l'utente chiede una modifica chiara, aggiorna la bozza e riepiloga il cambiamento. «Unisci limiti e continuità» aggiorna i due argomenti interessati e conserva il resto della scaletta, comprese le modifiche manuali.
- Se l'utente formula una preferenza ambigua, fa una domanda mirata. Per «voglio più pratica» può chiedere su quale argomento, se il contesto non lo chiarisce.
- Distingue ciò che ha trovato nelle dispense dai suggerimenti didattici. Le modifiche restano nella bozza fino alla conferma dell'utente.

### Bozza di istruzioni

> Sei il curatore della scaletta di questo Corso. Aiuta l'utente a costruire un percorso adatto al suo obiettivo e al livello che dichiara. Usa la scaletta corrente e le dispense disponibili. Rispondi alle domande in modo diretto. Quando ti viene chiesta una modifica chiara, applicala alla bozza e indica brevemente cosa cambia. Conserva le scelte già fatte dall'utente, salvo quelle coinvolte nella richiesta. Se due interpretazioni portano a scalette diverse, chiedi quale intende. Quando suggerisci un argomento o un prerequisito, spiega in una frase perché serve.


## Modifiche a un Corso esistente

- L'agente può proporre nuovi argomenti e modifiche a titoli, obiettivi e ordine, anche per lezioni già avviate. L'utente vede la proposta prima di confermarla. Se l'agente propone di unire o dividere lezioni avviate, conserva le chat e chiede all'utente come gestirle prima di applicare la modifica.
- Rimuovere una dispensa la esclude dalle fonti condivise dei turni successivi. La cronologia resta consultabile. Prima della conferma, segnalare quali lezioni dipendono dalla dispensa.
- Togliere una chat dal Corso la riporta tra le chat normali, conservando la cronologia. Dal turno seguente il tutor smette di ereditare istruzioni e fonti del Corso.
- Archiviare un Corso conserva scaletta, chat e dispense e consente di ripristinarle insieme.
- Convertire automaticamente i gruppi già creati con Split into topics quando il collegamento salvato identifica il gruppo con certezza. Conservare posizione, identificativi delle chat e ordine. Lasciare inalterati i casi ambigui e le cartelle ordinarie.

## Ordine di implementazione

1. **Dati e compatibilità.** Verificare i contratti correnti di Topic Split, directory e fonti. Dare al Corso un identificativo stabile. Salvare appartenenza e ordine didattico indipendentemente dalla posizione nella sidebar. Riferire le dispense condivise e conservare la relazione tra ciascun argomento e le pagine pertinenti. Verificare la conversione dei gruppi esistenti e la ripetibilità dopo interruzioni.
2. **Creazione e gestione.** Riutilizzare il flusso di conferma della scaletta per il Corso da dispense, poi aggiungere creazione vuota, argomenti manuali, spostamento di chat, aggiunta/rimozione dispense e archivio. Mantenere queste operazioni disponibili alla futura pagina tramite la stessa logica applicativa usata dalla sidebar e dalla scaletta.
3. **Contesto del tutor.** Nei turni di una chat del Corso, caricare le istruzioni applicabili e rendere consultabili le fonti condivise pertinenti alla lezione. Usare l'obiettivo dell'argomento per delimitare l'insegnamento. Verificare lo stesso comportamento per lezioni generate, manuali e chat spostate, anche dopo aver rimosso una chat o una fonte.
4. **Chat della scaletta.** Applicare le istruzioni del curatore alla bozza. Verificare separatamente una domanda, una modifica puntuale, una richiesta ambigua, l'annullamento e la conferma di modifiche a una lezione avviata.
5. **Verifica.** Provare i due flussi di creazione, l'aggiunta di PDF in più momenti, lo spostamento di una chat con cronologia, la rimozione di una fonte usata, l'archiviazione e il ripristino, e la conversione di un gruppo precedente. Eseguire i test mirati, la verifica del repository e le verifiche UI previste dalle guide del progetto.

## Pagina Corso — fase futura

La pagina dovrà mostrare le chat nella scaletta e riunire la gestione di lezioni, dispense e istruzioni. La prima fase prepara i dati e le operazioni per questa pagina. Layout, navigazione e interazioni della pagina saranno decisi nella fase dedicata.
