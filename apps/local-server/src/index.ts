import { buildLocalServer } from './server';

const port = Number(process.env.MOMENTO_LOCAL_SERVER_PORT || 4000);
const host = process.env.MOMENTO_LOCAL_SERVER_HOST || '127.0.0.1';

async function main() {
  const { app } = buildLocalServer();
  await app.listen({ port, host });
  console.log(`MOMENTO Local Server listening on http://${host}:${port}`);
}

main().catch((err) => {
  console.error('Failed to start MOMENTO Local Server:', err);
  process.exit(1);
});
