import { createReleaseServer, readRelease } from './app.mjs';

const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer from 1 to 65535.');
}

const server = createReleaseServer(readRelease(process.env));
server.listen(port, '0.0.0.0', () => console.log('Release Evidence API listening on port', port));
process.on('SIGTERM', () => server.close());
process.on('SIGINT', () => server.close());
