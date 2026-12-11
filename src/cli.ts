import {
  importDesktopExport,
  JsonStateStore,
  MaxChannelClient,
  processTelegramUpdates,
  startHealthServer,
  TelegramClient,
} from './index.js';

export async function runCli(argv: readonly string[]): Promise<number> {
  const args = [...argv];
  const cmd = args[0];

  if (!cmd || cmd === '-h' || cmd === '--help') {
    console.log(
      [
        'Usage:',
        '  tg2max-channel watch',
        '  tg2max-channel import --export result.json [--from-date 2026-01-01] [--rate 20/min]',
        '',
        'Environment: TG_BOT_TOKEN, TG_CHANNEL, MAX_BOT_TOKEN, MAX_CHAT_ID, STATE_FILE, HEALTH_PORT',
      ].join('\n'),
    );
    return 0;
  }

  const maxToken = process.env.MAX_BOT_TOKEN ?? '';
  const maxChatId = process.env.MAX_CHAT_ID ?? '';
  const stateFile = process.env.STATE_FILE ?? 'state.json';

  if (!maxToken || !maxChatId) {
    console.error('MAX_BOT_TOKEN and MAX_CHAT_ID must be set.');
    return 1;
  }

  const state = new JsonStateStore(stateFile);
  const max = new MaxChannelClient({ token: maxToken, chatId: maxChatId });

  if (cmd === 'import') {
    let exportPath = '';
    let fromDate: string | undefined;
    let rate = '20/min';
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--export') exportPath = args[++i] ?? '';
      else if (args[i] === '--from-date') fromDate = args[++i];
      else if (args[i] === '--rate') rate = args[++i] ?? '20/min';
    }
    if (!exportPath) {
      console.error('Missing --export <path-to-result.json>');
      return 2;
    }
    const res = await importDesktopExport({ exportPath, max, state, fromDate, rate });
    console.log(`Import finished: imported=${res.imported}, skipped=${res.skipped}`);
    return 0;
  }

  if (cmd === 'watch') {
    const tgToken = process.env.TG_BOT_TOKEN ?? '';
    if (!tgToken) {
      console.error('TG_BOT_TOKEN must be set for watch mode.');
      return 1;
    }
    const tg = new TelegramClient({ token: tgToken });
    const channelFilter = process.env.TG_CHANNEL;
    const healthPort = Number(process.env.HEALTH_PORT ?? 8080);

    const server = startHealthServer(healthPort, () => ({
      mirroredCount: state.count(),
      lastUpdateId: state.getLastUpdateId(),
    }));

    let stopping = false;
    process.on('SIGINT', () => {
      stopping = true;
      server.close();
    });
    process.on('SIGTERM', () => {
      stopping = true;
      server.close();
    });

    console.log(`Watching Telegram channel (${channelFilter ?? 'any'}) -> MAX chat ${maxChatId}`);
    while (!stopping) {
      try {
        const offset = state.getLastUpdateId() > 0 ? state.getLastUpdateId() + 1 : undefined;
        const updates = await tg.getUpdates(offset, 25);
        if (updates.length > 0) {
          const res = await processTelegramUpdates(updates, { tg, max, state, channelFilter });
          console.log(`Batch processed: sent=${res.sent}, edited=${res.edited}, skipped=${res.skipped}`);
        }
      } catch (err) {
        console.error(`Watch loop error: ${err instanceof Error ? err.message : String(err)}`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    return 0;
  }

  console.error(`Unknown command: ${cmd}`);
  return 2;
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('tg2max-channel'));

if (isDirectExecution) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
