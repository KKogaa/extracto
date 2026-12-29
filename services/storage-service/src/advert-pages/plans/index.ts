import type { AdvertPlan } from '../plan';

export const ADVERT_PLANS: readonly AdvertPlan[] = [];

export function advertPlanOf(domain: string): AdvertPlan | undefined {
  return ADVERT_PLANS.find((plan) => plan.domain === domain);
}
