![FYI: surface important facts and trade-offs while a task is running](docs/assets/hero.png)

# FYI

[English](README.md) · [简体中文](README.zh-CN.md)

[![Checks](https://github.com/SherUnlocked-4869/dsh-fyi/actions/workflows/check.yml/badge.svg)](https://github.com/SherUnlocked-4869/dsh-fyi/actions/workflows/check.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A task reminder plugin for DeepSeek Harness. It observes the existing conversation while a task is running and surfaces important facts, trade-offs, and background knowledge you may have missed.

> **Maintained fork.** FYI continues [lolipop-1x1/dsh-you-should-know](https://github.com/lolipop-1x1/dsh-you-should-know) and is maintained for DeepSeek Harness 0.4. Original design and implementation by lolipop-1x1.

- **See the source.** Check the original excerpt and distinguish the step that produced it from the step when FYI noticed it.
- **Set the pace.** Open FYI in the composer to check now, pause a turn, mute a session, review usage, or reopen saved notes.
- **Ask for another explanation.** Request a simpler version, an example, or more depth. You can also bring the displayed text into an empty draft and decide whether to send it.
- **Review past notes.** Open **Session notes** in the FYI panel to expand each note from this session, including its explanation and source.
- **Manage topics.** Keep projects separate by default, share general knowledge explicitly, and search or forget individual topics.
- **Predict the next instruction.** After an assistant reply, an empty composer can show a suggested next message. Press **Tab** to fill it as an editable draft; nothing is sent until you submit it.

<p>
  <img src="docs/assets/v05-note-en.png" alt="A note on duplicate orders with an excerpt from a tool result at step 5" width="440" />
  <img src="docs/assets/v05-saved-en.png" alt="FYI controls, usage, and a saved note" width="310" />
</p>

*Screenshots of the 0.5.0 client components use fictional orders and simulated usage. The header is an AI-generated illustration.*

[Installation](#installation) · [Usage](#usage) · [Settings](#settings) · [How it works](#how-it-works) · [Usage and data](#usage-and-data) · [Development and contributing](#development-and-contributing)

## Installation

### Requirements

| Component | Requirement |
| --- | --- |
| DeepSeek Harness | `^0.4.0-rc.1` |
| Node.js | `^24.22.3 \|\| >=26.13.1` |
| Interface | Web, and desktop clients using the same conversation input area |

Development dependencies are locked to `0.4.0-rc.1`; CI verifies against the same version. The compatibility range covers the 0.4 series; the 0.3 and earlier series are no longer supported. Preview APIs may still change, so re-run the checks after upgrading Desktop. Profiles without a supported input area do not start automatic observation.

### Install from npm

The plugin is published to npm. Add it to the target profile:

```sh
dsh plugin --profile web add -w dsh-fyi
```

Restart the profile and look for **Settings → FYI**. The profile records the plugin as a registry dependency, so when a newer version is published you can choose **Update** on its plugin page, or upgrade from the command line:

```sh
dsh plugin --profile web add -w dsh-fyi@latest
```

Updates keep existing settings and topics. Desktop users can also install `dsh-fyi` through the plugin installer.

If you previously installed from Git or a local tarball, reinstall once with the command above so the profile records a registry dependency; only then does the npm update become available.

### Build an installation package from source

```sh
git clone https://github.com/SherUnlocked-4869/dsh-fyi.git
cd dsh-fyi
npm ci
npm run check
npm pack
```

Add the generated package to your Harness profile:

```sh
  dsh plugin --profile web add -w /absolute/path/dsh-fyi-0.8.0.tgz
```

Replace `web` with the target profile and use the absolute path to your local package. The `-w` flag allows pnpm to install in the profile's workspace root. Desktop users can use the plugin installer or bundled CLI. Restart the profile, confirm FYI under **Settings → FYI**, and look for **Session notes** in the FYI panel. A prebuilt package needs no compilation. Git installs run `prepare` and may require build approval in pnpm 10 or later.

### Upgrading

FYI and `dsh-you-should-know` use the same `you_should_know` storage domain. Enable only one in a profile. Existing settings and topics are preserved. The new default separates workspaces. Find older topics under “Global and legacy topics” and select the “Global” scope if you want that history used for deduplication.

## Usage

Start a task in a web or desktop session with a composer. The default first automatic check is at model step 7. For shorter tasks, use **FYI → Check now** after the first model step begins. By default, FYI shows at most one new note per turn. You can change this in settings.

| Control | What it does |
| --- | --- |
| FYI → Observation status | Shows the current step, why a check is waiting or skipped, the next opportunity, the latest result, checks and notes against their limits, and usage for the turn |
| FYI → Session notes | A collapsed list of up to 200 notes from this session, newest first. Open the list, then expand any note for its full text, explanation, display time, turn/step, and source |
| Pause this turn / Mute this session | Cancels an active check and stops new observations for this session. A pause lifts on the next turn. A mute lasts across turns. Resume at any time |
| View source | Expands a uniquely matched excerpt from a user message, assistant reply, or tool result. Without a reliable match, FYI shows only the observation location |
| Learn more → More options | Reuses an available explanation. Simplify, Give an example, and Go deeper each make another request. An unsuccessful rewrite keeps the previous explanation |
| Read later | Saves a note without counting it as ignored. Reopen or remove up to 10 recent notes per session from the FYI panel. Finish an active note before restoring another |
| Knew this already / Understood | Records the topic in its original scope. Use “Known in all workspaces” to share it explicitly |
| Chat in main session | Inserts the note and displayed explanation into an idle composer with no draft or attachments. You still send the message. This does not mark the topic as understood |
| Discuss note only | Inserts the short note when the original turn's context is no longer available |
| Minimize / Dismiss | Minimize affects only the current UI. Dismiss opens feedback for 20 seconds or until the next turn |
| Suggested next message | After an assistant reply, an empty composer can show a dim single-line prediction with a **Tab** hint. Press **Tab** to fill it as an editable draft; it is never sent automatically. **Escape**, typing, sending, switching sessions, or turning off input suggestions dismisses it |

If you type, add an attachment, or enter command mode while “Chat in main session” or “Discuss note only” is pending, FYI leaves the composer untouched and keeps the note open. You can try again when the composer is idle and empty.

Input suggestions appear only when the composer is empty, has no attachments or queued messages, is in the plain state, and the page is visible. They are not requested for subagent sessions, while an answer is still running, or while IME composition is active. If a reply finishes while the page is hidden, the prediction is requested once when the page is visible again. Turning FYI off or setting **Input suggestions** off stops new predictions.

On the first user input in a new turn, FYI moves earlier expanded, pending, failed, or reopened explanations to Read later. Obsolete requests are cancelled. An unopened note counts as ignored after two user inputs. Starting at the third consecutive ignore, FYI skips 1, 2, 4, 8, then up to 16 eligible opportunities. Acting on a note resets this delay.

## Settings

Changes under **Settings → FYI** save automatically. Dropdown menus follow the light or dark theme in Harness.

| Setting | Default | Options |
| --- | --- | --- |
| Enable FYI | On | Turning it off stops checks and polling. To check only on demand, keep FYI on and choose Manual only |
| Input suggestions | On | Predict the next instruction in an empty composer after an assistant reply. Press Tab to fill the draft; it is never sent automatically. Uses the observer model route and adds a model call. Turning FYI off also turns this off |
| Language | Follow system | Chinese locales use Simplified Chinese. Other locales use English. A manual choice changes the UI and future generations |
| Observer model | Follow the main session model | Choose a provider and model configured in Harness. Search appears with more than eight choices |
| Observation mode | Fixed interval | Fixed interval, Adaptive interval, Manual only |
| Topic scope | Separate by workspace | Global is also available. The session working directory defines the workspace. Sessions without a directory stay separate |
| Observation interval | 6 model steps | 6, 12, 18, or a custom positive integer. Tool calls do not count as steps |
| Checks per turn | Unlimited (0) | Unlimited, 1, 3, 5, or a custom non-negative integer. Automatic and manual checks share the limit. Extra explanations are counted separately |
| Notes per turn | 1 note | Unlimited, 1, 2, 3, 5, or a custom non-negative integer. Zero means unlimited. Only new notes count |

For multiple notes during a long turn, set **Notes per turn** to 3 or Unlimited. Finish the current note to allow another check at the next opportunity. Reopening a saved note or asking for an explanation does not use a note slot.

Reaching either limit stops both manual and automatic checks. Changing a limit keeps the current counts. They reset on the next turn.

<details>
<summary>Preview the settings page</summary>

<img src="docs/assets/v05-settings-en.png" width="640" alt="FYI settings with model search, scheduling, topic scope, and topic search" />
</details>

In **Topic history**, choose a scope to search both lists, forget one topic, or confirm clearing a list. Each list holds up to 50 recent topics. Both lists suppress duplicates. Forget removes a matching topic from both lists in the selected scope. Other scopes keep their entries. Clearing just one list, removing a saved note, or dismissing it does not guarantee another reminder.

**Session notes** stays collapsed by default in the observation panel, and its contents are requested only when the list is opened. Expand any entry for the full note, any existing explanation, its display time, turn/step, and a source excerpt verified on demand. Dismissing a note, saving or removing it from Read later, and clearing topic history do not delete it. Each session keeps the latest 200 entries and clears them when the session is disposed. On upgrade, the current note and saved notes still held by older state are added to the history.

## How it works

With the default interval of six, consecutive quiet or duplicate results produce the following opportunities when all other conditions allow.

| Mode | First automatic checks | Behavior |
| --- | --- | --- |
| Fixed interval | Steps 7, 13, 19, 25 | Keeps checking at a regular interval throughout the task |
| Adaptive interval | Steps 7, 19, 43, 91 | Doubles the interval after quiet results, up to eight times the base interval. Resets each turn |
| Manual only | None | Checks only when requested. Ending a turn never adds a check |

FYI skips subagents, sessions with no visible client, concurrent checks, active notes, and turns that have reached their limit. A manual check can run before the next scheduled step. Pauses, mutes, open notes, and both per-turn limits still apply. Hidden pages report that they have left, stop polling, and refresh immediately on return.

Input suggestions make one auxiliary model call after an eligible assistant reply, reuse the observer model settings (using the lowest supported reasoning effort when following the session model), and refuse tool calls. Requests for the same reply are coalesced and cached in memory by the last assistant message ID, so multiple clients or repeated focus changes do not add calls. Only the completed reply is predicted; an empty or failed response shows nothing. The call is not written to the session log and is not counted in FYI’s per-turn checks or notes. If another composer-prediction plugin is enabled, keep only one to avoid competing ghost text and Tab handlers.

## Usage and data

**Checks, explanations, and rewrites can incur additional usage.** Failed or cancelled checks that have started count even if no note appears. Each check or explanation can involve up to two generations. If the observer requests a tool, FYI returns a refusal and never executes the tool. Cancellation may not stop remote billing.

The panel shows check and note counts alongside their limits. It also lists manual checks, generations, and additional explanations. When switching observer models cancels a running check, the first status response includes the cancellation and the number of generations already started. Token totals include only input and output reported by the provider. Missing reports are marked as unknown or partial. These figures cannot determine the exact bill.

**An independently selected provider receives the full main-session request context**, including messages and tool information. Observation prompts also include the relevant topic history. Workspace separation controls which topics are appended. FYI stores no separate API keys and adds no telemetry or feedback uploads.

**Input suggestions add an extra model call** after eligible replies and may incur provider charges even though they do not appear in the session log or the FYI usage counters. The same session context and observer model route are sent as for a check. The suggestion and its cache stay in memory; no suggestion text is persisted.

The Harness storage domain holds notes, explanations, session note history, topics, counters, source locations, and interaction state. Full request snapshots stay in memory. Opening a source verifies the excerpt against the original message again. FYI keeps no separate persistent copy of the source quote. Sensitive-text filters can miss values and do not redact the context sent to the provider. Check important conclusions against the original conversation.

## Development and contributing

Report bugs or suggest improvements through [Issues](https://github.com/SherUnlocked-4869/dsh-fyi/issues), or contribute a Pull Request. Include the Harness and plugin versions, operating system, profile, reproduction steps, and expected result. Remove credentials, private conversations, and personal paths.

```sh
npm ci
npm run check
```

`check` verifies the lockfile, types, behavior tests, build, and runtime entry points. For client interaction changes, start the browser regression page:

```sh
npm run test:browser
```

Open the printed URL and click “运行回归” (Run regression). The default port is 3100, configurable through `YSK_TEST_PORT`. This page uses real components with mock APIs and does not connect to actual sessions; it now covers the session-note list, the input-suggestion ghost, Tab acceptance without sending, dismissal, visibility, and the settings switch. Model quality, usage, and compatibility still need validation in the target Harness.

| Directory | Responsibility |
| --- | --- |
| `src/core/` | Prompts, parsing, and state rules |
| `src/host/` | Model calls, scheduling, and host integration |
| `src/client/` | Floating notes, settings, and Chinese/English UI |
| `tests/` | Behavior tests and browser regression page |

See the [contribution guide](CONTRIBUTING.md) and [design document](docs/设计文档.md), both currently in Chinese, for detailed conventions, behavior, storage, and advanced configuration.

## License

This project is licensed under [MIT](LICENSE). The input-suggestion integration references two MIT-licensed DeepSeek Harness prediction plugins; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for their notices and the reviewed projects.
