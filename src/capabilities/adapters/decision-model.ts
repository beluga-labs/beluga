import http from 'node:http';
import { z } from 'zod';
import { DecisionLate, type DecisionModel, DecisionRefused } from '../ports/decision-model.js';

/**
 * A decision model on this computer puts the best candidates of a search in order. It asks a server
 * you run yourself (llama.cpp's `llama-server`, POST /v1/systemone) which of them handles the
 * request, and gets a probability for each. What you wrote goes to no other computer: another
 * address is refused, a redirect is not followed, and no proxy is used.
 */

/** Longer than this and the first method's order stays. A search waits no longer than that for it. */
export const DECISION_MS = 3_000;
/** Each candidate's text: 20 of them and the request fit what these models read at once. */
const TEXT_MAX = 2_000;
const ANSWER_MAX = 1_000_000;
const INSTRUCTIONS = 'Which tool should be called to handle this request?';

const Answer = z.object({ answers: z.object({ tool: z.object({ probabilities: z.record(z.string(), z.number()) }) }) });

/** An address on this computer, and nowhere else. */
export function onThisComputer(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, username, password } = new URL(address);
  return protocol === 'http:' && !username && !password && (hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname));
}

export interface DecisionServer {
  readonly baseUrl: string;
  readonly key?: string;
  readonly model: string;
}

export function decisionModel(id: string, server: DecisionServer, opts: { readonly ms?: number } = {}): DecisionModel {
  if (!onThisComputer(server.baseUrl)) throw new Error('Pick a model server on this computer: what you wrote never goes to another one.');
  const url = new URL(`${server.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')}/v1/systemone`);
  return {
    id,
    order: async (query, candidates) => {
      if (candidates.length < 2) return candidates.map((c) => c.id);
      const criteria = Object.fromEntries(candidates.map((c, i) => [`t${i}`, c.text.slice(0, TEXT_MAX)]));
      const body = JSON.stringify({ model: server.model, state: query, questions: { tool: { type: 'choice', instructions: INSTRUCTIONS, criteria } } });
      const answer = Answer.safeParse(parsed(await post(url, body, server.key, opts.ms ?? DECISION_MS)));
      if (!answer.success) throw new Error('It answered in a way Beluga doesn’t know. It has to be a decision model.');
      const { probabilities } = answer.data.answers.tool;
      const score = (i: number): number => probabilities[`t${i}`] ?? 0;
      // Equal ones stay as the first method had them.
      return candidates.map((c, i) => ({ id: c.id, score: score(i) })).sort((a, b) => b.score - a.score).map((c) => c.id);
    },
  };
}

/** Its own agent: the shared one may be told by the environment to use a proxy. */
const direct = new http.Agent({ keepAlive: true, maxSockets: 1 });

function post(url: URL, body: string, key: string | undefined, ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', agent: direct, signal: AbortSignal.timeout(ms), headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(key ? { authorization: `Bearer ${key}` } : {}) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (part: string) => {
        text += part;
        if (text.length > ANSWER_MAX) req.destroy(new Error('Its answer is too long.'));
      });
      res.on('error', reject);
      res.on('end', () => (res.statusCode === 200 ? resolve(text) : reject(failure(res.statusCode ?? 0, text))));
    });
    req.on('error', (err: NodeJS.ErrnoException) => reject(err.name === 'TimeoutError' || err.name === 'AbortError' ? new DecisionLate(`It took longer than ${ms / 1000} seconds.`) : err.code === 'ECONNREFUSED' ? new Error('It isn’t running.') : err));
    req.end(body);
  });
}

const REFUSALS = new Set([400, 413, 422]);
/** llama-server calls a request that doesn't fit a server error (500): only its words tell it from a broken server. */
const TOO_LONG = /too (?:large|long)|exceed/i;

function failure(status: number, text: string): Error {
  if (status === 404) return new Error('That server can’t rank: it has no /v1/systemone. llama.cpp’s llama-server has it.');
  return REFUSALS.has(status) || (status === 500 && TOO_LONG.test(text)) ? new DecisionRefused(`It refused the request (${status}).`) : new Error(`It answered ${status}.`);
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
