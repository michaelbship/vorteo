### Features

- Open questions can be opened as a full page from the All open questions modal: every waiting question, oldest first, with the same filters, outline and reply controls.

## Maintenance review

The `/questions` route and `screens/questions-screen.tsx` render `ExpandedOpenQuestionsWorkspace`, now shared with `ExpandedOpenQuestionsModal`, from the same feed the modal uses (`useGlobalOpenQuestionsFeed` in `open-questions/global-card.tsx`, which now orders entries oldest first across threads). This repository's sidebar card, modal and notification modal stay, and the modal keeps its size and 820-wide card column; the only new entry point is a Full page button in the modal header. The page alone uses a 1,080-wide column. A Home sidebar row that opens the page directly belongs with the layout settings and is not part of this change. No protocol change. Inventory updated; README overview unchanged.
