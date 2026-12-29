import type { AdvertPlan } from '../plan';
import { roomverAdvertReader } from '../readers/roomver';

export const roomverAdvertPlan: AdvertPlan = {
  domain: 'roomver.com',
  host: 'www.roomver.com',
  pathPrefix: '/aquilerhabitaciones',
  loginPaths: /\/(?:login|signin|sign-in|ingresar|iniciar-sesion|mi-cuenta|account)(?:\/|$)/i,
  paceMs: 60_000,
  dailyLimit: 300,
  firstBatch: 5,
  actions: [
    { type: 'navigate', url: '{{url}}', waitUntil: 'domcontentloaded', timeout: 30_000 },
    { type: 'waitForTimeout', timeout: 3_000 },
  ],
  reader: roomverAdvertReader,
};
