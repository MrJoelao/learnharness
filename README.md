<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lh_banner_dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/lh_banner_light.png">
    <img src="docs/assets/lh_banner_light.png" alt="LearnHarness" width="640">
  </picture>
</p>

<p align="center"><strong>An AI tutor that starts from what you already understand.</strong><br>A community fork of LearnHarness with folders, widget questions and study tracking.</p>

<p align="center">
  <a href="https://github.com/MrJoelao/learnharness/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/MrJoelao/learnharness?label=release&color=3d3d3d"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-3d3d3d"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-3d3d3d">
</p>

<p align="center">
  <a href="https://github.com/MrJoelao/learnharness/releases/latest">Download</a> ·
  <a href="#whats-different-in-this-fork">What's new</a> ·
  <a href="#how-it-teaches">How it teaches</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="https://github.com/MrJoelao/learnharness/issues">Issues</a>
</p>

<p align="center">
  <img src="docs/assets/fork-teaching-notes.png" alt="A lesson on how cells make ATP, with nested folders in the sidebar, the session tools floating over the chat, and Session Notes open on the right with a rendered formula">
</p>

## What's different in this fork

This is an independent fork of [LearnHarness](https://github.com/amosblomqvist/learnharness) by Amos Blomqvist. The tutor and the knowledge graph come from there. I added the things I kept wanting while studying, and merged community pull requests that hadn't landed upstream yet.

**Folders inside folders.** Group sessions by subject, then by topic, as deep as you like. Drag chats and folders to move them.

**Session tools.** Open the toolbar in the upper-right of a lesson to find the plan, sources, notes, and controls from enabled plugins. Use **Edit** to choose which shortcuts stay in the toolbar and which appear in the expanded panel.

<p align="center">
  <img src="docs/assets/fork-session-tools.png" alt="The expanded session toolbar with Plan, Sources, Open Notes, plugin actions, a calculator control, and an Edit button" width="88%">
</p>

**Study time.** The app counts time while a chat window is focused and you're actually doing something, and stops after 5 minutes without input. You get today, this week and all time, a split by chat, an hour-of-day chart and a year of activity.

<p align="center">
  <img src="docs/assets/fork-study-time.png" alt="Study time panel: today, this week and total, time per chat, time of day and a 52-week activity grid" width="88%">
</p>

**Questions you answer with a widget.** The tutor already puts interactive widgets inside its replies. In the one below, a slider stretches the unit square and the area updates as it moves.

<p align="center">
  <img src="docs/assets/fork-widget-lesson.png" alt="A reply about determinants with an embedded widget: a slider morphs the unit square into a parallelogram and shows its area" width="88%">
</p>

In this fork a question can be a widget too. You turn, drag or set something until it looks right, then press **Send answer**. The thinking field is still there for your reasoning, and so are **I don't know** and **Skip**. The tutor grades the value the widget reports, and it doesn't say whether you're right until you send. A question like "find a direction the matrix only stretches" works much better this way than as four multiple-choice options.

<p align="center">
  <img src="docs/assets/fork-widget-question.png" alt="An exercise card: turn the vector v with a slider until Av lands on the same dashed line, with a thinking field and Send answer below" width="88%">
</p>

From community pull requests:

- a redesigned archive, where archived folders keep their chats, with search, a type filter and restore on one page
- session documents and references (the Sources button)
- the Hallmark visual style, applied across the app
- flashcard fixes
- more keyboard shortcuts (press `?` for the list)

<p align="center">
  <img src="docs/assets/fork-archive.png" alt="The archive page: an archived folder called Last semester and five archived sessions, with search and an All / Teaching / Practice filter" width="88%">
</p>

## How it teaches

LearnHarness doesn't open with an explanation. It asks first, and uses your answers to decide what comes next.

1. **Measure.** It probes each idea the lesson depends on and finds where your understanding stops. Your answers, your confidence and your reasoning all count.
2. **Plan.** It builds a dependency map from there to your goal. You can see the plan, and it changes when you turn out to know more or less than expected.
3. **Teach.** Each step builds on something you already have, and each step gets checked. A confusion is fixed before anything sits on top of it.
4. **Practice.** Separate sessions give you varied problems that don't say which idea to use. You have to recall it yourself.

You pick a teaching style before you start. *Socratic* predicts, learns, then checks. *Guided lesson* explains with an example before asking anything. *Worked examples* walks through solved problems and hands you more of the steps each time. *Productive failure* gives you a real problem first without hints, compares your attempt with the canonical idea, then checks transfer. The **+** card makes a new style from plain instructions.

The thinking fields are where you explain your reasoning in your own words, by typing or dictation. That's how the tutor learns *why* you got something wrong, not only that you did. If it keeps making the same mistake, Settings → Agent has one free-text field that gets appended to its instructions everywhere.

In the desktop app you can attach PDFs, photos or any other file. The file stays where it is, and the agent reads it from its path. It can crop figures out of your PDFs, draw arrows and labels on your images, research questions in the background, and build small interactive widgets inside the lesson.

## The knowledge graph

Everything you learn is saved as propositions (single claims) and chains (which claims lead to which). The graph on the home screen shows them grouped by topic, each linked back to the session it came from. You can also import your own notes.

New lessons read the graph, so they don't start from zero. Practice sessions draw their problems from it. It stores ideas and how they connect. It doesn't score you.

<p align="center">
  <img src="docs/assets/fork-knowledge-graph.png" alt="Home screen with a knowledge graph grouped into topics like Cellular respiration and Linear algebra, and teaching style cards above the input">
</p>

## Install

Grab the latest build from [Releases](https://github.com/MrJoelao/learnharness/releases/latest).

| Platform | File | Notes |
| --- | --- | --- |
| macOS, Apple Silicon | `.dmg` | Unsigned, see below. Intel Macs aren't supported. |
| Windows x64 | `-setup.exe` | Unsigned, so SmartScreen may warn about an unknown publisher. |
| Linux x64 | `.AppImage` or `.deb` | Make the AppImage executable, or install the `.deb`. |

Windows and Linux update themselves. On macOS the app tells you when there's a new version, and you download it from Releases.

> [!IMPORTANT]
> **macOS builds aren't signed or notarized.** I don't pay for an Apple Developer account. The first time, right-click `LearnHarness-forked.app` in Finder and choose **Open**, or run:
>
> ```bash
> xattr -cr /Applications/LearnHarness-forked.app
> ```

> [!WARNING]
> This fork merges a lot of new code. I can't promise it won't lose or damage your data, and I take no responsibility if it does. Back up your data folder.

## Getting started

Choose your models, then start a session with whatever you want to understand. Any of these work:

- an API key from a provider
- a subscription connection (desktop app)
- an installed [Claude Code CLI](docs/claude-code.md)
- a [custom OpenAI-compatible endpoint](docs/custom-providers.md), including a model server on your own machine

Dictation can use a cloud service, your own transcription server, or on-device Parakeet once you download the speech model. Web research needs a separate key from Tavily, Brave, Exa, Firecrawl, Ollama or DeepSeek Search, set in Settings → Providers → Search. Ollama search goes through Ollama's hosted service, not a local model. DeepSeek Search sends queries to DeepSeek and uses your account balance. Adding a DeepSeek model key alone does not activate search.

Installing plugins from the plugin store needs Node.js and npm. On Windows they have to be on the PATH LearnHarness starts with. A version manager that only sets PATH inside a terminal won't be seen.

[Getting started](docs/getting-started.md) covers model setup, dictation, files and notes imports. [Context, caching and costs](docs/compaction-accounting.md) covers cache settings.

## Your keys, your data

There's no LearnHarness subscription and no markup. You pay your provider directly, or nothing if you run a local model. The cost meter estimates API spend, but it can't see subscription, CLI or custom-endpoint charges.

Chats, the graph, settings and API keys are stored on your computer, and the learning records are plain files you can open. Local storage doesn't mean offline, though. Each model request sends the context the task needs to your provider, and web research and dictation call their own services.

System prompts are visible and you can edit them. The code is AGPL-3.0.

## Development

```bash
npm ci
npm run plugins:setup
npm run dev        # http://localhost:3000
npm test           # fixtures and fake providers
```

The [documentation index](docs/README.md) lists every guide. Good starting points are [development](docs/development.md), [architecture](docs/architecture.md), [keyboard shortcuts](docs/keyboard.md), [themes](docs/themes.md) and [desktop builds and releases](docs/desktop-release.md).

To write a plugin, start with the [authoring guide](docs/plugin-authoring.md), or open **Settings → Plugins → ⋯ → Advanced settings → Download** for the guide, examples and SDK in one ZIP. To publish a release ZIP for automatic catalog discovery, see [Get your plugin discovered](docs/plugin-authoring.md#get-your-plugin-discovered). Small runnable templates live in [`examples/plugins/`](examples/plugins/), the built-in features in [`plugins/`](plugins/), and the internals in [plugin architecture](docs/plugin-architecture.md).

Bugs and feature requests for this fork go to [Issues](https://github.com/MrJoelao/learnharness/issues). Report security problems privately, as [SECURITY.md](SECURITY.md) explains, not in a public issue.

## License

[AGPL-3.0](LICENSE). LearnHarness is by [Amos Blomqvist](https://github.com/amosblomqvist/learnharness), and this fork keeps the same license.
