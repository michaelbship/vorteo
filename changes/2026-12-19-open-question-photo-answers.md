### Features

- Owners can attach photos and screenshots to an Open question answer. The images reach the agent inline, in the same queued order as every other owner message.

## Maintenance review

Protocol: optional `attachments` on the answer request and `answerMedia` on questions, with the `agentQuestionAnswerMedia` capability (advertised only when preview storage exists), under `COMPAT(agentQuestionAnswerMedia)`. Server: `questions/answer-media.ts` freezes uploads from the daemon's upload folder (no links followed, size and byte-type checks, rollback on failure) into private question media; the queue copies the frozen files as message attachments, so a restart never depends on the upload folder; delivered photos are listed with host paths by `get_questions`, and media no question refers to any more is removed on update, withdraw and delivery trimming. Adapted to this repository's answer order: an answer is never steered into a running turn, and answer photos stay hidden from agent tools until delivered. Client: refuses to send attachments to a daemon without the capability. Tests: server answer-media suite (adapted to queued delivery) and the client capability test. The app controls follow in the next commit. Protocol compatibility guide and inventory updated; README overview unchanged.
