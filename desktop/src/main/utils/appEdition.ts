import type { AppEdition } from '@shared/types/appEdition'

export function getPackageEdition(): AppEdition {
  return 'global'
}

export function getApplicationId(): string {
  return 'io.github.cheng200606.openagent.desktop'
}

// Only enable when this distribution has a signed, product-owned update feed.
export function hasManagedUpdateFeed(): boolean {
  return false
}
