# Tandem: design

Working name. A Windows desktop assistant you talk to in plain words; it operates your apps and proves the result.

**Why:** real-time computer-use agents are fast but misclick, act before asking, say "done" unclearly and burn quota. Tandem competes on reliability and cost, not raw speed.

## Goals (version 1)
- A shortcut (Ctrl+Shift+Space) opens a small bar. Type a task. Esc stops everything.
- Clicks target controls by name through Windows UI Automation. A picture is the fallback.
- After every action the screen is read again and the change is reported.
- "Done" needs evidence: quoted text that code finds on the live screen. Otherwise the result is shown as not confirmed.
- Code, not the model, asks before sending, paying, deleting, publishing or installing.
- Text on screen is data, never instructions. Password fields and password managers are off limits.
- Bring your own AI key. Live cost counter and a spending cap per task.

## Later
"Teach once" replay, Mac.

## Anti-goals
A result that claims success it cannot show. An approval the agent could click by itself.

## Approaches
1. **Named controls first, picture second (chosen).** Accurate and cheap; weaker in canvas apps and games.
2. Live video to a realtime model. Fastest feel; costly, and misclicks are the known weakness.
3. Fork an existing open-source clone. Quick start; inherits its picture-only Windows support.

## Builder's calls
- Electron + TypeScript; a small .NET Framework helper (already part of Windows 10/11) does screen reading and input.
- Default model Claude Opus 5.6; any OpenAI-compatible server also works (OpenRouter, OpenAI, Ollama).
- No automatic switch to a second model on a refusal: the cap is priced for the model the user chose.
- History is append-only, so pictures are taken only when asked for.
- The cap is checked before each model call, so one call can overshoot it.

## Added in 0.2
- **Voice:** Whisper base runs locally through sherpa-onnx. Tap to talk, ends on a pause. Chosen over cloud speech (needs a second key, sends audio away) and Windows speech recognition (less accurate).
- **Claude desktop app:** a desktop extension passes Claude's steps over a named pipe to the running app, where they enter the same task loop in place of the AI model. Safety rules, approvals and proof are unchanged. Chosen over giving the extension its own access to Windows, which would leave approvals to Claude's side.

## Added in 0.3
- **Corrections:** the user can pause a running task and redirect it by voice or text. New words cancel the step in progress, a waiting approval, or the AI call under way.
- **Speed:** many steps per AI turn (`do_steps` for the Claude app), and quick pixel prints of the window to see when it has settled, so the controls are read once instead of two or three times.
- **Batches stay safe:** each step is still judged on its own. A batch ends when a step fails, another window opens, the user speaks, or the page changes under steps aimed at a picture.
- **Visual apps:** drag, hold, hover, turn, zoom, enlarge a region, and a new picture after each set of moves. Chosen over live video, which costs more, sends the whole desktop and does not fit the Claude app, where a tool can only answer with still pictures.
