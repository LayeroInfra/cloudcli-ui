// Stdio entry point launched only by a provider. The parent owns a private,
// short-lived Unix socket per turn. No device or account credentials here.
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const peer = createConnection(process.argv[2]);
await once(peer, 'connect');
peer.on('close', () => process.exit(0));
peer.on('error', () => process.exit(1));
process.stdin.on('end', () => peer.end());
createInterface({ input: process.stdin }).on('line', line => peer.write(line + '\n'));
peer.pipe(process.stdout);
