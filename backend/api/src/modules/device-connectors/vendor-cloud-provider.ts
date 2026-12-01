import type { DeviceBrand } from '../devices/device.model.js';

export interface VendorCloudChannel {
  externalId: string;
  name: string;
  number: number;
}

export interface VendorCloudConnection {
  deviceExternalId: string;
  channels: VendorCloudChannel[];
  /** An opaque server-side handle. Vendor access tokens must never be returned here. */
  streamHandle?: string;
}

export interface VendorCloudProvider {
  readonly brand: DeviceBrand;
  readonly available: boolean;
  readonly unavailableReason?: string;
  connect(input: {
    serialNumber: string;
    username: string;
    password: string;
  }): Promise<VendorCloudConnection>;
}

class CpPlusCloudProvider implements VendorCloudProvider {
  public readonly brand = 'CP_PLUS' as const;
  public readonly available = false;
  public readonly unavailableReason =
    'CP Plus has not supplied an authorized commercial P2P SDK, application key, or server API agreement.';
  public async connect(): Promise<VendorCloudConnection> {
    throw new Error(this.unavailableReason);
  }
}

export class VendorCloudProviderRegistry {
  private readonly providers = new Map<DeviceBrand, VendorCloudProvider>([
    ['CP_PLUS', new CpPlusCloudProvider()],
  ]);

  public get(brand: DeviceBrand) {
    return this.providers.get(brand);
  }
}
