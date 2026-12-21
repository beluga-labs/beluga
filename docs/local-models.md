# Local and bring-your-own models

Beluga can run your agent on your own models instead of Anthropic's: Ollama on this Mac first, or
any Anthropic- or OpenAI-compatible address (LiteLLM, a company proxy, a gateway). It's still Claude Code doing the work,
with the same tools, room features, approvals and safety rules; only the model behind it changes.
How good the answers are depends on that model, and the picker says so.

## Ollama (the first route)

1. Install Ollama (ollama.com, or `brew install ollama`) and start it with room for Claude Code's
   instructions: `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`. With Ollama's default (a few thousand
   tokens) those get cut off, and the model ignores the task and its tools.
2. Pull a model that is good with tools, for example `ollama pull qwen3-coder`.
3. In Beluga, open the agent box you type in, then pick **Local model** on its left. Ollama on this
   Mac shows up by itself, with the models it has. Pick one.

That worktree now runs on that model. Nothing is sent to Anthropic for its runs.

Small models answer, read files and use Beluga's tools, but slowly and less reliably than Claude:
on a busy M-series Mac, `qwen3:4b` took a few minutes for a read-a-file-and-post-to-chat task.
A larger coding model (`qwen3-coder`, `gpt-oss:20b`) is the better pick if your Mac has the memory.

## Any Anthropic-compatible address

**Settings › Claude › Local models › Add Endpoint**: a name, its address, a key if it needs one,
and its models (leave empty to use the ones it lists). Ollama on another machine
(`http://box:11434`), LiteLLM (`http://localhost:4000`) and company proxies work the same way.

The address and key are kept on this Mac in `~/.beluga/env.json` with your other environment
variables (readable only by you). The key is never shown again, only whether one is saved; neither
goes into chat, reports or anything the room sees. The picker shows only an endpoint's name and models.

An endpoint that doesn't answer stays in the picker, greyed, saying so. Beluga looks again every
30 seconds, and at once with **Check Again**.

## A computer's models (Use Its Models Here)

Ollama on one of your computers (a server, a factory) listens only on that computer's own
`127.0.0.1:11434`. You don't need a VPN or an ssh tunnel to use it from this Mac:
**Settings › Your Computers › the computer › ••• › Use Its Models Here**.

Beluga listens on a free port on this Mac's `127.0.0.1` and carries each request to that
computer's Ollama over Beluga's own end-to-end link (`src/machines/models-here.ts`). Nothing is
opened on the computer. An endpoint named after it (*build-box's models*) appears in the picker
under **Local model**, with the models it has, and `thread_status` lists them for threads. While
the computer is offline, its models stay in the picker, greyed.

The port asks for a key of its own, made on this Mac and kept with the endpoint, beside your other
endpoints' keys. Another program or user here can't use the port without it. **Copy Models
Address** and **Copy Models Key** (same ••• menu) give both to your own scripts and tools; send the
key as `x-api-key` or `Authorization: Bearer`. Beluga takes the key off each request before it goes
on. The port stays the same after a restart when it is free. Turn the switch off and the endpoint
goes and the port closes.

On a factory, every member's requests go to the same model, beside the queue. A busy model answers
slowly.

### A factory's local models

A factory you're in offers its own local models on your Mac by itself, on by default. Each local
model an admin added (**factory.runners.add**, kind `local`) whose endpoint is on the factory's own
loopback (`http://127.0.0.1:<port>/…`, `localhost` or `[::1]`) becomes one endpoint here per port,
named after the factory (*lucebox's models*). Its path stays (`/v1`), its models are the runners'
models, and its format is **OpenAI**: Claude Code goes through the translator, and Codex and
OpenCode list it in their **Local models** group. It works for any OpenAI-compatible server, such
as llama.cpp, vLLM or Ollama, on any port.

The factory opens a member's stream only to the ports of its own local runners, checked at each
request (`serveMemberModels` in `src/machines/forward.ts`). A member can't reach any other port on
the factory, and a runner removed there closes at once. The port here asks for its own key, as
above. To stop, open **Settings › Your Computers** › the factory › **Its Models on This Mac**, and
turn off **Use Its Models Here**. It stays off until you turn it on again.

## Codex and OpenCode on a local model

Codex and OpenCode can run on your endpoints too, not only Claude Code. In the agent picker, their
models end with a **Local models** group: the same endpoints and models that **Local model** lists,
a computer's named after it (*build-box's models · qwen3-coder*).

| Endpoint | Claude Code (Local model) | Codex | OpenCode |
| --- | --- | --- | --- |
| Ollama (this Mac, your network, or a computer's through Use Its Models Here) | yes | yes | yes |
| Format **OpenAI** (a gateway, vLLM, a provider's OpenAI API) | yes, through the translator | yes, when it has `/responses` | yes |
| Anthropic's format only | yes | no | no |

Beluga tells which an endpoint speaks: one set to OpenAI, or one whose `/v1/models` answers in
OpenAI's shape (Ollama's does). An endpoint that speaks only Anthropic's format stays in the group,
greyed: *Works with Claude Code only*.

A run on one is set up for that run only (`src/agent/runtime/local-any.ts`). Codex gets a model
provider of Beluga's with `-c` flags (Responses API; Codex has no other wire API now), and OpenCode
gets an OpenAI-compatible provider in `OPENCODE_CONFIG_CONTENT`, merged over yours. Neither writes
your own `~/.codex/config.toml` or OpenCode config. Both go through the translator on `127.0.0.1`,
which passes their requests on as they are and puts the endpoint's key on there: the tool gets only
the translator's own token. Side calls (naming a worktree, drafting a task) stay with your default
agent.

## An OpenAI-format address

Some gateways and providers only have OpenAI's `/v1/chat/completions`, not Anthropic's
`/v1/messages` (or their `/v1/messages` is broken). Set the endpoint's **Format** to **OpenAI**.
Its address is the one OpenAI's SDK would take, usually ending in `/v1`
(`https://gateway.example.com/v1`); a bare address gets `/v1` added. Its models are read from
`…/models`.

Claude Code still does the work: Beluga runs a small translator on this computer
(`src/agent/runtime/openai-bridge.ts`, on `127.0.0.1`), points the run's `ANTHROPIC_BASE_URL` at
it, and turns each request into `/chat/completions` and each answer back: text, images, tool calls
and tool results, thinking (`reasoning_content`), streaming, stop reasons and token counts. The
endpoint's key stays in the daemon; Claude Code only gets the translator's own token, new each time
Beluga starts, and the translator answers nothing without it. Anthropic-only features (prompt
caching marks, web search and other server tools) don't go along.

## How it works

An endpoint is config, not a new agent (`src/agent/runtime/local.ts`): a run on one is the Claude
runtime with `ANTHROPIC_BASE_URL` pointed at the endpoint, every model alias (Opus, Sonnet, Haiku,
sub-agents, the small fast model) set to the endpoint's model, the endpoint's key (or a placeholder)
as `ANTHROPIC_AUTH_TOKEN` so your Claude sign-in never goes to someone else's server, and Claude
Code's own traffic (telemetry, error reports, updates) switched off. The picker's value is
`<endpoint>/<model>`, kept as the worktree's model. Side calls (naming a worktree, drafting a task)
stay with your default agent.
