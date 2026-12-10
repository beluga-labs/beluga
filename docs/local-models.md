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

## A decision model for the capability search

With **Settings › Experimental › Your own connections** on, Beluga measures how well a search would have
found the tools and skills your agents used. A small decision model on this computer can put the best 20
matches in order, and Beluga then compares it with the other methods. It needs a server with
`POST /v1/systemone`: llama.cpp's `llama-server` has it, Ollama does not.

1. Get a decision model as a GGUF file. `vllm-d3-lite-Q8_0` (Apache-2.0, 1.1 GB) did well in our test: on 106
   written requests it put the right tool first for 90%, and hybrid search alone for 70%.
2. Start the server, with a short name for the model:
   `llama-server -m vllm-d3-lite-Q8_0.gguf --alias d3-lite --offline --port 8080 -np 1 -c 16384 -b 16384 -ub 16384`
3. Add `http://localhost:8080` in **Settings › Claude › Local models › Add Endpoint**.
4. Pick it in **Settings › Experimental › Your own connections › Local decision model**. Beluga tries it once first.

Beluga takes only an address on this computer (`localhost`, `127.…` or `[::1]`), follows no redirect and uses no
proxy, so your words go to no other computer. An answer that takes longer than 3 seconds, or a server that
stopped, keeps the order of hybrid search. A request that the model refuses, for example because it is too long, is
left out of that model's numbers and is not sent to it again. So the model can show fewer calls than the other methods.

## How it works

An endpoint is config, not a new agent (`src/agent/runtime/local.ts`): a run on one is the Claude
runtime with `ANTHROPIC_BASE_URL` pointed at the endpoint, every model alias (Opus, Sonnet, Haiku,
sub-agents, the small fast model) set to the endpoint's model, the endpoint's key (or a placeholder)
as `ANTHROPIC_AUTH_TOKEN` so your Claude sign-in never goes to someone else's server, and Claude
Code's own traffic (telemetry, error reports, updates) switched off. The picker's value is
`<endpoint>/<model>`, kept as the worktree's model. Side calls (naming a worktree, drafting a task)
stay with your default agent.
