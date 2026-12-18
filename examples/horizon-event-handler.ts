import { HorizonEventHandler, expressHorizonHandler } from 'soroban-ts-sdk';

const handler = HorizonEventHandler.create({
  secret: process.env['HORIZON_WEBHOOK_SECRET'] ?? 'dev-secret',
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
