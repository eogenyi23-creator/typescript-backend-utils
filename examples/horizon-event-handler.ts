import { HorizonEventHandler, expressHorizonHandler } from 'soroban-ts-sdk';

const secret = process.env['HORIZON_WEBHOOK_SECRET'];
if (!secret) {
  throw new Error(
    'HORIZON_WEBHOOK_SECRET is not set. ' +
    'Generate a random secret of at least 32 bytes and set it as an environment variable.'
  );
}

const handler = HorizonEventHandler.create({
  secret,
  onEvent: async (event) => {
    if (event.type === 'payment') {
      console.log('processing payment:', event.id);
    }
  },
});

// Use expressHorizonHandler for Express — it reads the raw body from req.body
// (set by express.raw({ type: '*/*' })) and passes errors to next(err).
// app.use('/horizon/events', express.raw({ type: '*/*' }));
// app.post('/horizon/events', expressHorizonHandler(handler));
void handler;
