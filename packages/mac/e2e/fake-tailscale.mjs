#!/usr/bin/env node
// A stand-in for the Tailscale CLI in the end-to-end tests (the demo daemon runs it as BELUGA_TAILSCALE):
// logged in as kay@example.com on demo-box.tail-e2e.ts.net; `serve` and `funnel` work and change nothing real.
// FAKE_TAILSCALE_FUNNEL=ask: Funnel isn't allowed yet, as the real one says it.
const args = process.argv.slice(2);
if (args[0] === 'status') {
  process.stdout.write(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'demo-box.tail-e2e.ts.net.', UserID: 1 }, User: { 1: { LoginName: 'kay@example.com' } } }));
  process.exit(0);
}
if (args[0] === 'serve') {
  if (!args.includes('off')) process.stdout.write(`Available within your tailnet:\n\nhttps://demo-box.tail-e2e.ts.net/\n|-- proxy ${args.at(-1)}\n`);
  process.exit(0);
}
if (args[0] === 'funnel') {
  if (process.env.FAKE_TAILSCALE_FUNNEL === 'ask' && !args.includes('off')) {
    process.stderr.write('\nFunnel is not enabled on your tailnet.\nTo enable, visit:\n\n\thttps://login.tailscale.com/f/funnel?node=nDEMO\n\n');
    process.exit(1);
  }
  if (!args.includes('off')) process.stdout.write(`Available on the internet:\n\nhttps://demo-box.tail-e2e.ts.net/\n|-- proxy ${args.at(-1)}\n`);
  process.exit(0);
}
process.stderr.write(`fake-tailscale: no ${args.join(' ')}\n`);
process.exit(2);
