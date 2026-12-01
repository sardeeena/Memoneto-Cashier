import { closeDatabase } from '@momento/database';
import { resolveServerNetworkConfig } from './network';
import { buildLocalServer } from './server';

async function main() {
  const networkConfig = resolveServerNetworkConfig();
  const { app } = buildLocalServer({ networkConfig });

  await app.listen({ port: networkConfig.port, host: networkConfig.bindHost });
  console.log(
    `MOMENTO Local Server (${networkConfig.mode.toUpperCase()} mode) listening on http://${networkConfig.bindHost}:${networkConfig.port}`
  );
  if (networkConfig.lanUrls.length > 0) {
    console.log(
      `LAN device endpoints: ${networkConfig.lanUrls.map((u) => `${u.url} (${u.interfaceName})`).join(', ')}`
    );
  }

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, shutting down MOMENTO Local Server...`);
    try {
      await app.close();
      closeDatabase();
      process.exit(0);
    } catch (err) {
      console.error('Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start MOMENTO Local Server:', err);
  process.exit(1);
});
