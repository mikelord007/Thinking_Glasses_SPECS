# Thinking Glasses session-event protocol (v1)

One JSON object per message. The Replay script inside the Lens and the Live
bridge (WebSocket, `ws://127.0.0.1:8787`) emit exactly the same event shapes,
so the city never knows which one is feeding it.

## Feed -> city

| type | fields | meaning |
|------|--------|---------|
| `session_start` | `provider` (`replay`\|`claude`\|`codex`), `sessionId`, `task`, `buildings` (up to 3 of `{id, name, files: string[]}`) | Reset the city for a new session. Buildings are the repo's landmarks; slot order is stable for the session. Zero workers is a valid city. |
| `building_files` | `building`, `files` (string[], max 4) | Replace the files shown inside one building. |
| `agent_spawn` | `agentId`, `role` (`parent`\|`worker`), `label` | A figure appears. The parent stands in the town square. |
| `agent_activity` | `agentId`, `building` (`web`\|`api`\|`tests`\|`square`), `action` (`edit`\|`read`\|`run`\|`think`), `file?`, `module?`, `detail?` | The figure stands at that building and works. `file` is highlighted inside the building. |
| `input_request` | `requestId`, `agentId`, `question`, `options` (string[]), `replyChannel` (`lens`\|`terminal`) | The worker raises its hand and gets a "?" bubble. `terminal` means the card shows "Reply in terminal" and no answer buttons. |
| `input_ack` | `requestId`, `answer` | The session accepted the answer. The card shows "Sent" and closes. |
| `resume` | `requestId?`, `agentId` | Work resumed. The hand lowers and the bubble clears. |
| `agent_done` | `agentId` | The worker finished; it idles at its building. |
| `session_end` | `sessionId` | The session closed. The city keeps its last state. |

Every feed event also carries `seq`, a number that only grows. `provider` may also be
`simulated` (`node server.js --simulate`: the waitlist scenario over the Live transport, no coding agent).
`action` may also be `idle`. A `session_start` whose `sessionId` equals the current one is a
refresh after a reconnect: the city keeps its figures and any open card.

## Transports (Live)

- Primary: WebSocket `ws://127.0.0.1:8787/`, JSON text frames. The Lens sends `hello` on open and
  receives the current state as ordinary events.
- Fallback: `GET http://127.0.0.1:8787/poll?since=<seq>` -> `{seq, events[]}`, and
  `POST http://127.0.0.1:8787/answer` with a City -> feed message as JSON body -> `{ok, replies[]}`.
- Both need Lens Studio's Project Settings -> "Allow Experimental API" (plain `ws://`/`http://`).

## City -> feed

| type | fields | meaning |
|------|--------|---------|
| `hello` | `client` | Sent on connect; the bridge replays current session state. |
| `answer` | `requestId`, `answer` | The option the user pinched. Delivered to the session exactly once. |

Rules the city relies on:

- `agentId` is stable for the life of a child, also when two children share a role. `agent_spawn` for a known `agentId` is ignored (reconnects never duplicate workers).
- `building` is one of the ids from `session_start.buildings`, or `square` for anything without an attributable path (the parent and shared work stay in the square).
- An `input_request` whose `agentId` is the parent shows the hand and bubble at the parent.
- A failed test or an idle worker is `agent_activity` / `agent_done`, never `input_request`. Only an explicit request for a decision raises a hand.
- `input_ack` and `resume` are always two separate events. "Sent" follows `input_ack`; the hand lowers on `resume`.
- The feed throttles moves: a worker changes building at most once every few seconds.
- An `answer` carries its `requestId`; the feed delivers it to the session once and ignores repeats.

Folder mapping in Live (default from the brief): path contains `web`/`frontend`/`ui`/`client` -> `web`;
`api`/`server`/`backend` -> `api`; `test`/`spec` -> `tests`; anything else -> `square`.
