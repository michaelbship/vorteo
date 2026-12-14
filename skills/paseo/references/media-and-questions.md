# Media previews and question attachments

Read this reference when linking playable audio/video clips in a conversation or attaching comparison media to `update_questions` choices.

## Share media in a conversation or question

For a clip the owner can play in the thread, link its original file with ordinary Markdown. Use a path on the host that owns the workspace. For example, `[Listen to the opening](./media/opening.mp3)` or `[Watch the rough cut](./media/rough-cut.mp4)`. A supported clip opens an inline player with seeking and Download. Videos also have a full-screen control. Keep the source file in place for subsequent playback.

When the owner needs to compare alternatives, call `update_questions` with a `choice` or `multi` input. Put each clip in the corresponding option’s `media` array. Each new item takes an absolute path readable by the question’s daemon and an optional caption. Images use the same field. Audio and video reference a specific file revision. If a render changes, attach the new revision to the choice.

For example, adapt these paths to real files, generate a fresh question UUID, and include the relevant checklist IDs in `blocks` when the decision holds up work.

```json
{
  "mutation": {
    "operation": "ask",
    "id": "b879ec29-7af8-4d68-a56d-f0cbb6370eb5",
    "question": "Which opening should we use for the weekly video?",
    "why": "The editor needs the opening before timing the rest of the cut.",
    "recommendedDefault": "Use the synth opening.",
    "recommendedOptionIds": ["synth"],
    "input": {
      "kind": "choice",
      "options": [
        {
          "id": "synth",
          "label": "Synth opening",
          "media": [
            { "path": "/workspace/media/synth.mp3", "caption": "Soundtrack" },
            { "path": "/workspace/media/synth-cut.mp4", "caption": "Cut with soundtrack" }
          ]
        },
        {
          "id": "chimes",
          "label": "Chime opening",
          "media": [{ "path": "/workspace/media/chime-cut.mp4", "caption": "Alternate cut" }]
        }
      ]
    }
  }
}
```
