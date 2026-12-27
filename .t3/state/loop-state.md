# Orchestration State

Goal: Fix issues #26, #75, and #80 in separate worktrees, audit with 1 Gemini Neon (Medium), and open PRs.

| Task ID | Issue | Description | Status | Worktree / Branch | Evidence |
|---------|-------|-------------|--------|-------------------|----------|
| T-1 | #26 | Dictation: split Codex/Antigravity recordings longer than 2 minutes | DONE | `t3/fix-26-split-codex-antigravity-dictation` (`251153c9`) | `npm run verify` PASSED (6/6, 136/136 tests) |
| T-2 | #75 | KUI-1: message actions escape the clipped box of very long user messages | DONE | `t3/fix-75-kui-1-long-user-message-actions` (`05d2218f`) | `npm run verify` 6/6 + `layout.e2e.ts` 17/17 PASSED |
| T-3 | #80 | KUI-6: study tracker sends first 'active' before the chat is persisted (HTTP 400 /api/study) | DONE | `t3/fix-80-kui-6-study-tracker-active-race` (`fb410b57`) | `npm run verify` PASSED (6/6, 287/287 tests) |
| AUDIT-1 | #26, #75, #80 | Single-auditor review (Gemini Neon Medium) across all 3 diffs | DONE | shared | PASS (0 BLOCKER, 0 MAJOR, 3 MINOR) |
| PR-1..3 | #26, #75, #80 | Create and link PRs against `dev` | DONE | - | Created via `pull_request_create` |

## Split into topics — chat dedicata

| Task | Stato | Verifica |
|---|---|---|
| Implementare consenso, scaletta animata, chat e modifiche alla bozza | In corso | Test mirati, verify, browser isolato ed E2E |
| Audit integrato | In attesa | Tre revisioni dopo l'implementazione |

L'implementazione ha superato 199 test mirati e il flusso Chromium con tre layout e zero violazioni axe. I nove errori di `verify` sono riproducibili su HEAD. Audit Terra in corso su UI, contratti, regressioni e attribuzione delle divergenze E2E.

## Lista argomenti, layout e selettore Shell Desk

- Implementazione e audit finale completati.
- Verifica mirata: 193 test e controlli Playwright passati. `verify`: 5/6, tre errori preesistenti confermati su HEAD.

## Ripristino della divisione in argomenti e transizione del piano

- Correzioni implementate e verificate in Chromium. I 49 test mirati passano.
- `verify` 5/6 (exit 1). I nove errori dei test mirati al baseline si riproducono su HEAD.
- E2E layout 13/17 (exit 1). Quattro errori di hydration nella chat esistente.

## Wizard per la creazione manuale del corso

| Task | Stato | Verifica |
|---|---|---|
| Corso, Materiali, Riepilogo in una modale quasi a tutto schermo | Completato | Chromium, 22 test mirati, `npm run verify` 6/6 |
| Audit integrato | A cura dell’utente | L’utente ha chiesto le schermate per la propria revisione |
