# Tandem

A Windows assistant you give a task in plain words. It operates your apps, asks before anything risky, and shows proof when it is done.

> Early version. After every change, a real Windows machine runs real tasks in Notepad, File Explorer, Calculator, Settings, Chrome and Edge, with fixed steps in place of the AI model. In WhatsApp and the new Outlook it is tested only on the sign-in pages, because the test machine has no accounts. Excel opened there, but asked for a sign-in, so work in a sheet is not tested. Live AI models have finished a practice email task in the pretend app, but have not been tested on Windows with real apps.

## Start
You need Windows 10 or 11 and [Node.js](https://nodejs.org) 22 or newer.

```bash
npm install
npm run demo       # try the bar with a pretend app: no key, nothing touched
npm run selftest   # check that reading, typing and clicking work here: no key, no cost
npm start          # the real thing
```

Then choose who does the thinking, in Settings:

- **Claude desktop app:** uses your Claude plan, no key. Press "Save and add to Claude", install the extension there, and ask Claude "Use Tandem to…". Tandem still shows each step and asks before risky ones. Claude cannot approve its own steps, and Tandem never reads or clicks Claude's own window.
- **API key:** Anthropic, or any OpenAI-compatible service. Tandem works on its own, with a spending cap.
- **NVIDIA key:** make one at [build.nvidia.com](https://build.nvidia.com), then choose NVIDIA in Settings. It is a trial service for testing: it limits requests per minute and some models are often too busy to answer. When its picture service is down, Tandem works from the names of the controls only, so drawing and games will not work well.

**Ctrl+Shift+Space** opens the bar. Press it again to talk, then just stop talking: the task starts a moment later unless you press Esc or edit it.

**Change your mind on the way:** press Ctrl+Shift+Space during a task. It pauses and listens. Say or type what should change, such as "no, use the blue one", and it goes on from there. Say "stop" to end it. In Settings you can choose hands-free listening instead. **Esc** stops a task. **Ctrl+Shift+Y** approves a request without leaving the app.

**Your key stays yours.** Tandem comes without a key: everyone adds their own. It is encrypted by Windows in your user account, never written to this folder, and sent only to the service you chose.

`npm run package` makes an installer. It is not signed, so Windows will warn about it.

## How it stays safe
- **Asks first:** sending, posting, paying, deleting, installing, terminals, and unnamed spots on screen. `src/core/policy.ts` decides this, not the AI model. The model can only add questions.
- **Checks after asking:** if the screen changed while you decided, the action is cancelled.
- **Off limits:** password fields, password managers, and any program you list in Settings.
- **Proof:** "Done" appears only when the quoted text is really on screen. That shows the text is there, not that it means what the model thinks, so check important results.
- **Your words win:** a step that is waiting or half done is dropped when you say something new.
- **Spending cap:** checked before every AI call, so one call can go slightly over.

## What leaves your computer
The text and controls of the front window, the titles of other open windows, and sometimes a picture of the front window go to the AI service you choose. Nothing goes anywhere else. Your voice never leaves the computer: speech is turned into text locally, after one download of about 160 MB from Hugging Face. Claude Opus 5.6 requires 30-day data retention at Anthropic.

## Known limits
- Risky words are recognised in English. In other languages Tandem relies on the model to flag a risky step.
- Apps running as administrator cannot be operated.
- Games, drawing and video apps are worked by picture: Tandem can draw, drag, hold keys, zoom and turn the view, and gets a new picture after each set of moves. That suits turn-based and slow games, not fast action. It asks once per task before it clicks things Windows has no name for. Some full-screen games show only a black picture; use windowed mode.
- Online games with anti-cheat may ban accounts for automated play. Tandem is told not to play them.
- Hands-free listening hears anyone near the microphone, and videos. They could redirect or stop a task, but never approve a step.
- With the Claude desktop app, a change you speak reaches Claude at its next step.
- Voice cannot approve a request: a video or a person nearby could say "yes".
- Voice is most accurate in English.
- Not tested: chats in WhatsApp, mail in Outlook, sheets in Excel.
- Not built yet: "teach once" replay, Mac.

## Code
| Folder | What it does |
|---|---|
| `src/core` | The task loop, safety rules, evidence check, spending cap |
| `src/models` | Claude, and any OpenAI-compatible server |
| `src/drivers`, `native` | Windows access through a small .NET helper |
| `src/app` | The bar, voice, and the private channel for Claude |
| `src/bridge`, `extension` | The extension for the Claude desktop app |

[docs/design.md](docs/design.md) explains the main choices.

## Contributing
Issues and pull requests are welcome. Run `npm run typecheck` and `npm test` first. Never put a key in the code, an issue or a screenshot; a test fails if one is found in a file. If a key ever gets out, delete it at the service that issued it.

## Licence
[MIT](LICENSE), copyright 2026 Ajmal Hussain. The libraries inside keep their own licences, listed in `THIRD-PARTY-NOTICES.txt` in every build. Tandem is an independent project, not made or endorsed by Anthropic, OpenAI, NVIDIA or Microsoft.
