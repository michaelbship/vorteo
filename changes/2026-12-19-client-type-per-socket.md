### Security

- A socket that resumes an existing session is now judged by the client type it declared itself. Before, it inherited the type of the socket that opened the session, so a command-line socket holding the password could pass as the owner's app, and the owner's app could be refused on a session a command-line client had opened.

## Maintenance review

Server only. The WebSocket server records each socket's declared client type on hello and on resume (`Session.setSourceClientType`; a call with no socket has none), as it already does for the credential, routing and host link. The owner fence (`canMutateExecutionNodes`), web push management, the authenticated owner check for previews and the daemon settings gate read it per socket, and so do the other owner-only checks: owner account-order sends, Factory owner writes, reserved labels, the preset fence save, preview ratings, and answering or deleting open questions (`currentClientType`, the session's own type only when no socket is handling the request). Two session tests run both orders on one session: provider sign-in, and answering and deleting a question. No wire change. Inventory: "Provider sign-in only from the owner's app" notes the per-socket type. README unchanged. Test comments name the behaviour they cover. No non-null assertion in the lookup.
