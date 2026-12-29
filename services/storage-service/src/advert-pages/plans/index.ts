import type { AdvertPlan } from '../plan';
import { roomverAdvertPlan } from './roomver';

export const ADVERT_PLANS: readonly AdvertPlan[] = [roomverAdvertPlan];

export function advertPlanOf(domain: string): AdvertPlan | undefined {
  return ADVERT_PLANS.find((plan) => plan.domain === domain);
}
